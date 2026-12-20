import { setTimeout as delay } from 'node:timers/promises';
import { closeSignal, type DeviceConnection, type DeviceTransport, DeviceTransportError, defaultOpenTimeoutMs, defaultWriteTimeoutMs, deviceInbox, withDeadline } from './transport.js';

/**
 * A USB printer through `usb` 3.x, whose API is WebUSB's: find the device by
 * vendor and product id (and serial number when two identical devices are attached), claim the
 * interface with a bulk OUT endpoint (the printer class, 7, first), write to
 * it, and read status answers from its bulk IN endpoint when it has one.
 * `usb` loads only where this entry is imported. On Linux the satellite's
 * install adds a udev rule for the bound device; on macOS no driver claims a
 * printer-class interface.
 */
export interface UsbDeviceOptions {
  readonly vendorId: number;
  readonly productId: number;
  readonly serialNumber?: string;
  /** Finds devices; `usb`'s WebUSB object by default. Tests pass a fake. */
  readonly usb?: UsbLike;
  /** How long finding, opening and claiming the device may take; 5 s by default. */
  readonly openTimeoutMs?: number;
  /** How long one write may take before the device is closed; 10 s by default. */
  readonly writeTimeoutMs?: number;
}

/** The WebUSB subset a printer connection uses. */
export interface UsbLike {
  getDevices(): Promise<readonly UsbDeviceLike[]>;
}

export interface UsbDeviceLike {
  readonly vendorId: number;
  readonly productId: number;
  readonly serialNumber?: string | undefined;
  readonly opened: boolean;
  readonly configuration: UsbConfigurationLike | null | undefined;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface(interfaceNumber: number): Promise<void>;
  transferOut(endpointNumber: number, data: Uint8Array): Promise<{ readonly status: string; readonly bytesWritten: number }>;
  transferIn(endpointNumber: number, length: number): Promise<{ readonly status: string; readonly data?: DataView | undefined }>;
}

export interface UsbConfigurationLike {
  readonly interfaces: readonly {
    readonly interfaceNumber: number;
    readonly alternate: {
      readonly interfaceClass: number;
      readonly endpoints: readonly { readonly endpointNumber: number; readonly direction: 'in' | 'out'; readonly type: string }[];
    };
  }[];
}

const printerClass = 7;

export function usbDeviceTransport(options: UsbDeviceOptions): DeviceTransport {
  const hex = (value: number) => value.toString(16).padStart(4, '0');
  return Object.freeze({
    identity: `usb:${hex(options.vendorId)}:${hex(options.productId)}${options.serialNumber ? `:${options.serialNumber}` : ''}`,
    open(): Promise<DeviceConnection> {
      const openTimeoutMs = options.openTimeoutMs ?? defaultOpenTimeoutMs;
      let timedOut = false;
      const attempt = connectUsb(options, hex);
      // A connection that finished opening after its deadline is closed again.
      attempt.then(connection => {
        if (timedOut) void connection.close();
      }, () => undefined);
      return withDeadline(attempt, openTimeoutMs, () => { timedOut = true; }, () => new DeviceTransportError('DEVICE_UNREACHABLE', `USB device ${hex(options.vendorId)}:${hex(options.productId)} didn't open in ${openTimeoutMs} ms.`, 0));
    },
  });
}

async function connectUsb(options: UsbDeviceOptions, hex: (value: number) => string): Promise<DeviceConnection> {
  const usb = options.usb ?? await defaultUsb();
  const device = (await usb.getDevices()).find(candidate => candidate.vendorId === options.vendorId
    && candidate.productId === options.productId
    && (options.serialNumber === undefined || candidate.serialNumber === options.serialNumber));
  if (!device) throw new DeviceTransportError('DEVICE_UNREACHABLE', `No USB device ${hex(options.vendorId)}:${hex(options.productId)} is attached.`, 0);
  const fail = async (message: string): Promise<never> => {
    await device.close().catch(() => undefined);
    throw new DeviceTransportError('DEVICE_UNREACHABLE', message, 0);
  };
  try {
    if (!device.opened) await device.open();
    if (!device.configuration) await device.selectConfiguration(1);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const candidates = [...(device.configuration?.interfaces ?? [])]
    .filter(entry => entry.alternate.endpoints.some(endpoint => endpoint.direction === 'out' && endpoint.type === 'bulk'))
    .sort((left, right) => Number(right.alternate.interfaceClass === printerClass) - Number(left.alternate.interfaceClass === printerClass));
  const chosen = candidates[0];
  const out = chosen?.alternate.endpoints.find(endpoint => endpoint.direction === 'out' && endpoint.type === 'bulk');
  if (!chosen || !out) return fail('The USB device has no bulk OUT endpoint.');
  const input = chosen.alternate.endpoints.find(endpoint => endpoint.direction === 'in' && endpoint.type === 'bulk');
  try {
    await device.claimInterface(chosen.interfaceNumber);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const inbox = deviceInbox();
  const dropped = closeSignal();
  const writeTimeoutMs = options.writeTimeoutMs ?? defaultWriteTimeoutMs;
  let written = 0;
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    dropped.fire();
    await device.releaseInterface(chosen.interfaceNumber).catch(() => undefined);
    await device.close().catch(() => undefined);
  };
  // At most one bulk IN transfer is pending; its data lands in the inbox whether or not a read still waits.
  let inFlight: Promise<void> | undefined;
  let readFailure: DeviceTransportError | undefined;
  const pump = (endpointNumber: number) => {
    inFlight = device.transferIn(endpointNumber, 64).then(async answer => {
      if (answer.data && answer.data.byteLength > 0) inbox.push(new Uint8Array(answer.data.buffer, answer.data.byteOffset, answer.data.byteLength));
      // No data (a stall, a zero-length packet) is no answer yet; pause so an empty endpoint isn't polled in a hot loop.
      else await delay(10, undefined, { ref: false });
    }, (error: unknown) => {
      if (open) readFailure = new DeviceTransportError('DEVICE_UNREACHABLE', error instanceof Error ? error.message : String(error), written);
    }).finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  };
  const connection: DeviceConnection = {
    get written() { return written; },
    async write(bytes) {
      if (!open) throw new DeviceTransportError('DEVICE_CLOSED', 'The USB connection closed.', written);
      let result: Awaited<ReturnType<UsbDeviceLike['transferOut']>>;
      try {
        result = await withDeadline(device.transferOut(out.endpointNumber, bytes), writeTimeoutMs, close,
          () => new DeviceTransportError('DEVICE_WRITE_FAILED', `The USB write didn't finish in ${writeTimeoutMs} ms.`, written));
      } catch (error) {
        if (error instanceof DeviceTransportError) throw error;
        throw new DeviceTransportError('DEVICE_WRITE_FAILED', error instanceof Error ? error.message : String(error), written);
      }
      written += result.bytesWritten;
      if (result.status !== 'ok' || result.bytesWritten !== bytes.length) {
        throw new DeviceTransportError('DEVICE_WRITE_FAILED', `USB transfer ended ${result.status} after ${result.bytesWritten} of ${bytes.length} bytes.`, written);
      }
    },
    onClose: dropped.on,
    close,
  };
  if (!input) return connection;
  return {
    ...connection,
    get written() { return written; },
    async read(length, timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const have = await inbox.read(length, 0);
        if (have) return have;
        if (readFailure) {
          const failure = readFailure;
          readFailure = undefined;
          throw failure;
        }
        const left = deadline - Date.now();
        if (left <= 0 || !open) return undefined;
        await Promise.race([inFlight ?? pump(input.endpointNumber), delay(left, undefined, { ref: false })]);
      }
    },
  };
}

async function defaultUsb(): Promise<UsbLike> {
  // static-import-exception: the native USB binding loads only for a configured USB device.
  const { WebUSB } = await import('usb');
  const usb = new WebUSB({ allowAllDevices: true });
  return {
    async getDevices() {
      const devices: unknown[] = await usb.getDevices();
      return devices.filter(isUsbDevice);
    },
  };
}

function isUsbDevice(value: unknown): value is UsbDeviceLike {
  return typeof value === 'object' && value !== null
    && typeof Reflect.get(value, 'vendorId') === 'number'
    && typeof Reflect.get(value, 'transferOut') === 'function'
    && typeof Reflect.get(value, 'claimInterface') === 'function';
}
