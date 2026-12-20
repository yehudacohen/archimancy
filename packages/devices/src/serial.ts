import { closeSignal, type DeviceConnection, type DeviceTransport, DeviceTransportError, defaultOpenTimeoutMs, defaultWriteTimeoutMs, deviceInbox, withDeadline } from './transport.js';

/**
 * A serial device (printer or scanner) through `serialport`. It loads only
 * where this entry is imported, so a satellite without serial devices ships
 * no native serial binding. `bun build --compile` needs the satellite build's
 * serialport plugin (spike usb-serial: the types-only bindings-interface
 * package must map to an empty module).
 */
export interface SerialDeviceOptions {
  readonly path: string;
  readonly baudRate?: number;
  /** The port class; `serialport`'s `SerialPort` by default. Tests pass `SerialPortMock`. */
  readonly port?: SerialPortClass;
  /** How long opening the port may take; 5 s by default. */
  readonly openTimeoutMs?: number;
  /** How long a write and its drain may take before the port is closed; 10 s by default. */
  readonly writeTimeoutMs?: number;
}

/** The part of serialport's stream class a device connection uses. */
export interface SerialPortClass {
  new (options: { readonly path: string; readonly baudRate: number; readonly autoOpen: false }): SerialPortLike;
}

export interface SerialPortLike {
  open(callback: (error: Error | null) => void): void;
  write(data: Uint8Array, callback: (error: Error | null | undefined) => void): boolean;
  drain(callback: (error: Error | null) => void): void;
  close(callback: (error: Error | null) => void): void;
  on(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  readonly isOpen: boolean;
}

export function serialDeviceTransport(options: SerialDeviceOptions): DeviceTransport {
  return Object.freeze({
    identity: `serial:${options.path}`,
    async open(): Promise<DeviceConnection> {
      const Port = options.port ?? await defaultPort();
      const port = new Port({ path: options.path, baudRate: options.baudRate ?? 9600, autoOpen: false });
      const dropped = closeSignal();
      // A port error with no listener would end the process; it closes the connection instead.
      port.on('error', error => dropped.fire(error));
      port.on('close', () => dropped.fire());
      const openTimeoutMs = options.openTimeoutMs ?? defaultOpenTimeoutMs;
      let timedOut = false;
      await withDeadline(new Promise<void>((resolve, reject) => port.open(error => {
        if (error) reject(new DeviceTransportError('DEVICE_UNREACHABLE', error.message, 0));
        else {
          // An open that finished after its deadline is closed again.
          if (timedOut) port.close(() => undefined);
          resolve();
        }
      })), openTimeoutMs, () => {
        timedOut = true;
        port.close(() => undefined);
      }, () => new DeviceTransportError('DEVICE_UNREACHABLE', `${options.path} didn't open in ${openTimeoutMs} ms.`, 0));
      const inbox = deviceInbox();
      port.on('data', chunk => inbox.push(new Uint8Array(chunk)));
      const writeTimeoutMs = options.writeTimeoutMs ?? defaultWriteTimeoutMs;
      let written = 0;
      const closedError = () => new DeviceTransportError('DEVICE_CLOSED', dropped.failure ? `The port failed: ${dropped.failure.message}` : 'The port closed.', written);
      return {
        get written() { return written; },
        write: bytes => withDeadline(new Promise<void>((resolve, reject) => {
          if (dropped.fired || !port.isOpen) {
            reject(closedError());
            return;
          }
          port.write(bytes, error => {
            if (error) {
              reject(new DeviceTransportError('DEVICE_WRITE_FAILED', error.message, written));
              return;
            }
            port.drain(drained => {
              if (drained) reject(new DeviceTransportError('DEVICE_WRITE_FAILED', drained.message, written));
              else {
                written += bytes.length;
                resolve();
              }
            });
          });
        }), writeTimeoutMs, () => {
          dropped.fire(new Error('a write passed its deadline'));
          port.close(() => undefined);
        }, () => new DeviceTransportError('DEVICE_WRITE_FAILED', `The write to ${options.path} didn't finish in ${writeTimeoutMs} ms.`, written)),
        async read(length, timeoutMs) {
          const bytes = await inbox.read(length, timeoutMs);
          if (!bytes && dropped.fired) throw closedError();
          return bytes;
        },
        onData: inbox.onData,
        onClose: dropped.on,
        close: () => new Promise<void>(resolve => {
          if (!port.isOpen) {
            resolve();
            return;
          }
          port.close(() => resolve());
        }),
      };
    },
  });
}

async function defaultPort(): Promise<SerialPortClass> {
  // static-import-exception: the native serial binding loads only for a configured serial device.
  const { SerialPort } = await import('serialport');
  return class implements SerialPortLike {
    readonly #port: InstanceType<typeof SerialPort>;
    constructor(options: { readonly path: string; readonly baudRate: number; readonly autoOpen: false }) {
      this.#port = new SerialPort({ path: options.path, baudRate: options.baudRate, autoOpen: false });
    }
    get isOpen() { return this.#port.isOpen; }
    open(callback: (error: Error | null) => void) { this.#port.open(callback); }
    write(data: Uint8Array, callback: (error: Error | null | undefined) => void) { return this.#port.write(Buffer.from(data), callback); }
    drain(callback: (error: Error | null) => void) { this.#port.drain(callback); }
    close(callback: (error: Error | null) => void) { this.#port.close(callback); }
    on(event: 'data', listener: (chunk: Uint8Array) => void): unknown;
    on(event: 'error', listener: (error: Error) => void): unknown;
    on(event: 'close', listener: () => void): unknown;
    on(event: 'data' | 'error' | 'close', listener: never): unknown { return this.#port.on(event, listener); }
  };
}
