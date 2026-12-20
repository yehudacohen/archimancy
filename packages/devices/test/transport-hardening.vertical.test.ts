import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, test } from 'vitest';
import type { ReceiptDocument } from '../src/contracts.js';
import { barcodeScannerCategory } from '../src/barcode-scanner.js';
import { createKeyboardWedgeDecoder, createSerialScanFramer } from '../src/scanner.js';
import { createDeviceRuntime, createMemoryDeviceEffectReceiptStore } from '../src/runtime.js';
import { receiptPrinterCategory } from '../src/receipt-printer.js';
import { type SerialPortClass, type SerialPortLike, serialDeviceTransport } from '../src/serial.js';
import { type DeviceConnection, type DeviceTransport, deviceInbox } from '../src/transport.js';
import { type UsbDeviceLike, usbDeviceTransport } from '../src/usb.js';
import { createVirtualReceiptPrinter } from '../src/virtual.js';

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

const codeOf = (promise: Promise<unknown>) => promise.then(
  () => undefined,
  (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : undefined,
);
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

class FakePort extends EventEmitter implements SerialPortLike {
  isOpen = false;
  closed = 0;
  constructor(readonly behaviour: { openNeverReturns?: boolean; writeNeverReturns?: boolean } = {}) { super(); }
  open(callback: (error: Error | null) => void) {
    if (this.behaviour.openNeverReturns) return;
    this.isOpen = true;
    callback(null);
  }
  write(_data: Uint8Array, callback: (error: Error | null | undefined) => void) {
    if (!this.behaviour.writeNeverReturns) callback(null);
    return true;
  }
  drain(callback: (error: Error | null) => void) { callback(null); }
  close(callback: (error: Error | null) => void) {
    this.closed += 1;
    this.isOpen = false;
    callback(null);
  }
}
// typecast: test constructor proxy returns a pre-built FakePort instance for serial failure testing.
const portClass = (port: FakePort): SerialPortClass => new Proxy(FakePort, { construct: () => port }) as unknown as SerialPortClass;

describe('device transports under failure', () => {
  test('a serial port error closes the connection instead of ending the process', async () => {
    const port = new FakePort();
    const connection = await serialDeviceTransport({ path: '/dev/neutral', port: portClass(port) }).open();
    let dropped: Error | undefined;
    connection.onClose?.(error => { dropped = error; });
    port.emit('error', new Error('device vanished'));
    expect(dropped?.message).toBe('device vanished');
    await expect(connection.write(Uint8Array.of(1))).rejects.toMatchObject({ code: 'DEVICE_CLOSED', message: expect.stringContaining('device vanished') });
    await expect(connection.read?.(1, 10)).rejects.toMatchObject({ code: 'DEVICE_CLOSED' });
  });

  test('a serial write that never finishes is destroyed at its deadline, and an open that never finishes fails', async () => {
    const stuck = new FakePort({ writeNeverReturns: true });
    const connection = await serialDeviceTransport({ path: '/dev/neutral', port: portClass(stuck), writeTimeoutMs: 20 }).open();
    await expect(connection.write(Uint8Array.of(1))).rejects.toMatchObject({ code: 'DEVICE_WRITE_FAILED' });
    expect(stuck.closed).toBe(1);
    await expect(connection.write(Uint8Array.of(1))).rejects.toMatchObject({ code: 'DEVICE_CLOSED' });

    const never = new FakePort({ openNeverReturns: true });
    await expect(serialDeviceTransport({ path: '/dev/neutral', port: portClass(never), openTimeoutMs: 20 }).open()).rejects.toMatchObject({ code: 'DEVICE_UNREACHABLE' });
  });

  function usbFixture(overrides: Partial<UsbDeviceLike> = {}) {
    const calls = { closed: 0, transferIn: 0, released: 0 };
    const device: UsbDeviceLike = {
      vendorId: 1, productId: 2, serialNumber: undefined, opened: true,
      configuration: { interfaces: [{ interfaceNumber: 0, alternate: { interfaceClass: 7, endpoints: [{ endpointNumber: 1, direction: 'out', type: 'bulk' }, { endpointNumber: 2, direction: 'in', type: 'bulk' }] } }] },
      async open() {},
      async close() { calls.closed += 1; },
      async selectConfiguration() {},
      async claimInterface() {},
      async releaseInterface() { calls.released += 1; },
      async transferOut(_endpoint, data) { return { status: 'ok', bytesWritten: data.length }; },
      async transferIn() { calls.transferIn += 1; return { status: 'stall' }; },
      ...overrides,
    };
    const transport = (extra: { openTimeoutMs?: number; writeTimeoutMs?: number } = {}) => usbDeviceTransport({ vendorId: 1, productId: 2, usb: { getDevices: async () => [device] }, ...extra });
    return { device, calls, transport };
  }

  test('a failed interface claim closes the opened device', async () => {
    const { calls, transport } = usbFixture({ async claimInterface() { throw new Error('busy'); } });
    await expect(transport().open()).rejects.toMatchObject({ code: 'DEVICE_UNREACHABLE', message: expect.stringContaining('busy') });
    expect(calls.closed).toBe(1);
  });

  test('a USB write that never finishes is destroyed at its deadline; an open that never finishes fails', async () => {
    const { calls, transport } = usbFixture({ transferOut: () => new Promise(() => undefined) });
    const connection = await transport({ writeTimeoutMs: 20 }).open();
    await expect(connection.write(Uint8Array.of(1))).rejects.toMatchObject({ code: 'DEVICE_WRITE_FAILED' });
    expect(calls.closed).toBe(1);
    await expect(connection.write(Uint8Array.of(1))).rejects.toMatchObject({ code: 'DEVICE_CLOSED' });

    const slow = usbFixture({ open: () => new Promise(() => undefined), opened: false });
    await expect(slow.transport({ openTimeoutMs: 20 }).open()).rejects.toMatchObject({ code: 'DEVICE_UNREACHABLE' });
  });

  test('a USB read that times out keeps its transfer, and the late data reaches the next read', async () => {
    let release: (() => void) | undefined;
    const { calls, transport } = usbFixture({
      transferIn: () => {
        calls.transferIn += 1;
        return new Promise(resolve => { release = () => resolve({ status: 'ok', data: new DataView(Uint8Array.of(7, 8).buffer) }); });
      },
    });
    const connection = await transport().open();
    expect(await connection.read?.(2, 20)).toBeUndefined();
    release?.();
    expect(await connection.read?.(2, 200)).toEqual(Uint8Array.of(7, 8));
    expect(calls.transferIn).toBe(1);
  });

  test('a dropped scanner is reopened, and reads refuse while it is down', async () => {
    const opened: { push(bytes: Uint8Array): void; drop(): void }[] = [];
    const transport: DeviceTransport = {
      identity: 'neutral-scanner',
      async open() {
        const inbox = deviceInbox();
        const listeners = new Set<() => void>();
        opened.push({ push: inbox.push, drop: () => { for (const listener of listeners) listener(); } });
        const connection: DeviceConnection = {
          written: 0, async write() {}, onData: inbox.onData,
          onClose: listener => { listeners.add(listener); return () => listeners.delete(listener); },
          async close() {},
        };
        return connection;
      },
    };
    const runtime = await createDeviceRuntime({ scope: 's', receipts: createMemoryDeviceEffectReceiptStore(), categories: [barcodeScannerCategory], devices: { scanner: { category: 'barcode-scanner', transport, reconnectMs: 10 } } });
    closers.push(() => runtime.close());
    opened[0]?.push(new TextEncoder().encode('AAAA1\r'));
    expect(await runtime.takeBarcodeScan({ device: 'scanner' })).toMatchObject({ data: 'AAAA1' });
    opened[0]?.drop();
    expect(await codeOf(runtime.takeBarcodeScan({ device: 'scanner' }))).toBe('DEVICE_CLOSED');
    await wait(60);
    expect(opened).toHaveLength(2);
    opened[1]?.push(new TextEncoder().encode('BBBB2\r'));
    expect(await runtime.takeBarcodeScan({ device: 'scanner' })).toMatchObject({ data: 'BBBB2' });
  });
});

describe('scanner framing', () => {
  test('bytes decode as ISO-8859-1, not windows-1252', () => {
    const scans: string[] = [];
    createSerialScanFramer(scan => scans.push(scan.data))(Uint8Array.of(0x80, 0xe9, 0x9f, 0x0d));
    expect(scans).toEqual(['\u0080é\u009f']);
  });

  test('an over-long line is discarded up to its terminator, not emitted in part', () => {
    const scans: string[] = [];
    const feed = createSerialScanFramer(scan => scans.push(scan.data), { maxLength: 4 });
    feed(new TextEncoder().encode('ABCDEFGHIJ'));
    feed(new TextEncoder().encode('KLM\nOK12\n'));
    expect(scans).toEqual(['OK12']);
  });

  test('a wedge scan carries the epoch time it was given', () => {
    const decoder = createKeyboardWedgeDecoder();
    const base = Date.UTC(2026, 0, 1);
    const results = [...'1234', 'Enter'].map((key, index) => decoder.key(key, base + index));
    expect(results.at(-1)).toMatchObject({ kind: 'scan', scan: { at: '2026-01-01T00:00:00.004Z' } });
  });
});

describe('device inbox', () => {
  test('is bounded and takes a large chunk without a spread RangeError', async () => {
    const inbox = deviceInbox(1_000);
    const big = new Uint8Array(2_000_000).fill(5);
    big[big.length - 1] = 9;
    inbox.push(big);
    const kept = await inbox.read(1_000, 0);
    expect(kept?.length).toBe(1_000);
    expect(kept?.at(-1)).toBe(9);
    expect(await inbox.read(1, 0)).toBeUndefined();
  });
});

describe('effect ids', () => {
  const doc = (text: string): ReceiptDocument => ({ blocks: [{ text }] });
  test('an id that already succeeded refuses different input instead of reporting a replay', async () => {
    const printer = createVirtualReceiptPrinter();
    const runtime = await createDeviceRuntime({ scope: 's', receipts: createMemoryDeviceEffectReceiptStore(), categories: [receiptPrinterCategory], devices: { receipt: { category: 'receipt-printer', transport: printer.transport() } } });
    closers.push(() => runtime.close());
    expect(await runtime.printReceipt({ device: 'receipt', id: 'one', document: doc('first') })).toMatchObject({ replayed: false });
    expect(await runtime.printReceipt({ device: 'receipt', id: 'one', document: doc('first') })).toMatchObject({ replayed: true });
    expect(await codeOf(runtime.printReceipt({ device: 'receipt', id: 'one', document: doc('second') }))).toBe('DEVICE_EFFECT_ID_REUSED');
    expect(printer.receipts()).toHaveLength(1);
  });
});
