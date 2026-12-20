// G19 (design 5.1.1, Appendix B): device tokens, ESC/POS drivers over TCP, serial and USB,
// device acts as managed effects, and the virtual devices the journeys use.
import { type EffectContractIdentity, isApplicationRuntimeAccessOperation } from '@archimancy/core';
import { SerialPortMock } from 'serialport';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ReceiptDocument } from '../src/contracts.js';
import { BarcodeScanner, CashDrawer, DeviceBindings, ReceiptPrinter } from '../src/index.js';
import { barcodeScannerCategory, createKeyboardWedgeDecoder, takeBarcodeScan } from '../src/barcode-scanner.js';
import { applicationProviderOperationHostFor, applicationProviderOperationHostPieces } from '@archimancy/archimancy';
import { cashDrawerCategory, openCashDrawer } from '../src/cash-drawer.js';
import { devicesHost, installDeviceBindings } from '../src/host.js';
import { encodeReceiptDocument, printReceipt, receiptPrinterCategory } from '../src/receipt-printer.js';
import { createDeviceRuntime, createMemoryDeviceEffectReceiptStore, type DeviceBinding, deviceEffects, installApplicationDeviceRuntimeResolver, tcpDeviceTransport } from '../src/runtime.js';
import { type SerialPortClass, serialDeviceTransport } from '../src/serial.js';
import type { DeviceConnection, DeviceTransport } from '../src/transport.js';
import { type UsbDeviceLike, usbDeviceTransport } from '../src/usb.js';
import { createVirtualBarcodeScanner, createVirtualReceiptPrinter } from '../src/virtual.js';

const receipt: ReceiptDocument = {
  blocks: [
    { text: 'STORE', align: 'center', bold: true, size: 2 },
    { text: 'Register 1', align: 'center' },
    { rule: 'single' },
    { table: { columns: [{ width: 30 }, { width: 12, align: 'right' }], rows: [['Item one', '1.00'], ['Item two', '2.50']] } },
    { rule: 'single' },
    { text: 'Total 3.50', align: 'right', underline: true },
    { barcode: '012345678905', symbology: 'upca' },
    { qr: 'https://example.test/r/1' },
  ],
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

async function runtimeFor(devices: Record<string, DeviceBinding>, receipts = createMemoryDeviceEffectReceiptStore()) {
  const runtime = await createDeviceRuntime({ scope: 'install-1', devices, receipts, statusTimeoutMs: 200, categories: [receiptPrinterCategory, cashDrawerCategory, barcodeScannerCategory] });
  closers.push(() => runtime.close());
  return { runtime, receipts };
}

const codeOf = (promise: Promise<unknown>) => promise.then(
  () => undefined,
  (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : undefined,
);
const statuses = async (receipts: ReturnType<typeof createMemoryDeviceEffectReceiptStore>, id: string, method: { readonly effect: { readonly identity: EffectContractIdentity } } = deviceEffects.print) =>
  (await receipts.read({ effect: method.effect.identity, scope: 'install-1', logicalId: id })).map(entry => entry.status);

describe('devices (G19)', () => {
  test('the virtual printer decodes what the encoder emits into commands and a text preview', async () => {
    const printer = createVirtualReceiptPrinter();
    const { runtime } = await runtimeFor({ receipt: { category: 'receipt-printer', transport: printer.transport() } });
    expect(await runtime.printReceipt({ device: 'receipt', id: 'sale-1:receipt', document: receipt })).toMatchObject({ replayed: false });
    expect(printer.receipts()).toHaveLength(1);
    // The encoder pads alignment with spaces itself; a double-width glyph takes two columns. Barcodes and QR codes feed a line.
    expect(printer.lastReceipt()).toBe([
      `${' '.repeat(16)}S T O R E`,
      `${' '.repeat(16)}Register 1`,
      '─'.repeat(42),
      `Item one${' '.repeat(30)}1.00`,
      `Item two${' '.repeat(30)}2.50`,
      '─'.repeat(42),
      `${' '.repeat(32)}Total 3.50`,
      `${' '.repeat(10)}[barcode 012345678905]`,
      '',
      `${' '.repeat(6)}[qr https://example.test/r/1]`,
      '',
    ].join('\n'));
    const kinds = new Set(printer.commands().map(command => command.kind));
    expect(kinds).toEqual(new Set(['initialize', 'setting', 'align', 'text', 'newline', 'status-query', 'barcode', 'qr', 'cut']));
    expect(printer.commands().filter(command => command.kind === 'text' && command.bold).map(command => command.kind === 'text' && command.text.trim())).toEqual(['STORE']);
  });

  test('a command split across writes decodes the same', async () => {
    const whole = createVirtualReceiptPrinter();
    const split = createVirtualReceiptPrinter();
    const bytes = encodeReceiptDocument(receipt);
    const one = await whole.transport().open();
    await one.write(bytes);
    const byte = await split.transport().open();
    for (const value of bytes) await byte.write(Uint8Array.of(value));
    expect(split.lastReceipt()).toBe(whole.lastReceipt());
    expect(split.bytes()).toEqual(bytes);
  });

  test('prints to a network printer on TCP, and reads its status', async () => {
    const printer = createVirtualReceiptPrinter();
    closers.push(() => printer.close());
    const { port } = await printer.listen();
    const { runtime } = await runtimeFor({ receipt: { category: 'receipt-printer', transport: tcpDeviceTransport({ host: '127.0.0.1', port }) } });
    await runtime.printReceipt({ device: 'receipt', id: 'sale-2:receipt', document: receipt });
    await vi.waitFor(() => expect(printer.lastReceipt()).toContain('Total 3.50'));
    printer.state.paperNearEnd = true;
    expect(await runtime.receiptPrinterStatus({ device: 'receipt' })).toEqual({ online: true, coverOpen: false, paperOut: false, paperNearEnd: true });
  });

  test('a print acts once per logical id: the same id answers from its receipt, a new id prints again', async () => {
    const printer = createVirtualReceiptPrinter();
    const { runtime, receipts } = await runtimeFor({ receipt: { category: 'receipt-printer', transport: printer.transport() } });
    const first = await runtime.printReceipt({ device: 'receipt', id: 'sale-3:receipt', document: receipt });
    expect(await runtime.printReceipt({ device: 'receipt', id: 'sale-3:receipt', document: receipt })).toEqual({ ...first, replayed: true });
    expect(printer.receipts()).toHaveLength(1);
    expect(await statuses(receipts, 'sale-3:receipt')).toEqual(['admitted', 'succeeded']);
    await runtime.printReceipt({ device: 'receipt', id: 'sale-3:receipt:reprint-1', document: receipt });
    expect(printer.receipts()).toHaveLength(2);
  });

  test('paper out or no connection proves nothing was sent: absent, and the same id prints once the printer is back', async () => {
    const printer = createVirtualReceiptPrinter();
    printer.state.paperOut = true;
    const { runtime, receipts } = await runtimeFor({ receipt: { category: 'receipt-printer', transport: printer.transport() } });
    expect(await codeOf(runtime.printReceipt({ device: 'receipt', id: 'sale-4:receipt', document: receipt }))).toBe('DEVICE_EFFECT_NOT_SENT');
    expect(printer.receipts()).toHaveLength(0);
    expect(await statuses(receipts, 'sale-4:receipt')).toEqual(['admitted', 'unknown', 'absent']);
    printer.state.paperOut = false;
    await runtime.printReceipt({ device: 'receipt', id: 'sale-4:receipt', document: receipt });
    expect(printer.receipts()).toHaveLength(1);
    expect(await statuses(receipts, 'sale-4:receipt')).toEqual(['admitted', 'unknown', 'absent', 'admitted', 'succeeded']);

    const offline = await runtimeFor({ receipt: { category: 'receipt-printer', transport: tcpDeviceTransport({ host: '127.0.0.1', port: 9, connectTimeoutMs: 1_000 }) } });
    expect(await codeOf(offline.runtime.printReceipt({ device: 'receipt', id: 'sale-5:receipt', document: receipt }))).toBe('DEVICE_EFFECT_NOT_SENT');
  });

  test('a failure after bytes left, or a crash mid-print, is unknown and never retried under the same id', async () => {
    const printer = createVirtualReceiptPrinter();
    const breaking: DeviceTransport = {
      identity: 'virtual:breaking',
      async open() {
        const { read: _read, ...inner } = await printer.transport().open();
        return { ...inner, written: 0, async write() { throw new Error('connection reset'); } };
      },
    };
    const { runtime, receipts } = await runtimeFor({ receipt: { category: 'receipt-printer', transport: breaking } });
    expect(await codeOf(runtime.printReceipt({ device: 'receipt', id: 'sale-6:receipt', document: receipt }))).toBe('DEVICE_EFFECT_OUTCOME_UNKNOWN');
    expect(await codeOf(runtime.printReceipt({ device: 'receipt', id: 'sale-6:receipt', document: receipt }))).toBe('DEVICE_EFFECT_OUTCOME_UNKNOWN');
    expect(await statuses(receipts, 'sale-6:receipt')).toEqual(['admitted', 'unknown']);

    // A runtime that stopped mid-print left only the admission: the next runtime records it unknown.
    const hanging: DeviceTransport = { identity: 'virtual:hanging', open: () => new Promise<DeviceConnection>(() => undefined) };
    const store = createMemoryDeviceEffectReceiptStore();
    const stopped = await runtimeFor({ receipt: { category: 'receipt-printer', transport: hanging } }, store);
    void stopped.runtime.printReceipt({ device: 'receipt', id: 'sale-7:receipt', document: receipt });
    await new Promise(resolve => setTimeout(resolve, 20));
    const restarted = await runtimeFor({ receipt: { category: 'receipt-printer', transport: printer.transport() } }, store);
    expect(await codeOf(restarted.runtime.printReceipt({ device: 'receipt', id: 'sale-7:receipt', document: receipt }))).toBe('DEVICE_EFFECT_OUTCOME_UNKNOWN');
    expect(await statuses(store, 'sale-7:receipt')).toEqual(['admitted', 'unknown']);
  });

  test('a cash drawer opens through its printer at most once per id, and its switch reads by the binding\'s polarity', async () => {
    const printer = createVirtualReceiptPrinter({ drawerOpenWhen: 'low' });
    const { runtime, receipts } = await runtimeFor({
      receipt: { category: 'receipt-printer', transport: printer.transport(), drawerOpenWhen: 'low' },
      till: { category: 'cash-drawer', printer: 'receipt', pin: 2 },
    });
    expect(await runtime.cashDrawerStatus({ device: 'till' })).toEqual({ open: false });
    expect(await runtime.openCashDrawer({ device: 'till', id: 'sale-8:drawer' })).toEqual({ replayed: false });
    expect(await runtime.openCashDrawer({ device: 'till', id: 'sale-8:drawer' })).toEqual({ replayed: true });
    expect(printer.kicks()).toEqual([{ pin: 2, onMs: 100, offMs: 500 }]);
    expect(await statuses(receipts, 'sale-8:drawer', deviceEffects.openDrawer)).toEqual(['admitted', 'succeeded']);
    expect(await runtime.cashDrawerStatus({ device: 'till' })).toEqual({ open: true });
    printer.closeDrawer();
    expect(await runtime.cashDrawerStatus({ device: 'till' })).toEqual({ open: false });
    await expect(runtimeFor({ till: { category: 'cash-drawer', printer: 'missing' } })).rejects.toThrow('No device named missing');
  });

  test('acts on one physical device run one at a time; the drawer shares its printer\'s lane', async () => {
    const printer = createVirtualReceiptPrinter();
    const log: string[] = [];
    let open = 0;
    const slow: DeviceTransport = {
      identity: 'virtual:slow',
      async open() {
        open += 1;
        log.push(`open ${open}`);
        if (open > 1 && !log.at(-2)?.startsWith('close')) log.push('overlap');
        const { read: _read, ...inner } = await printer.transport().open();
        return {
          ...inner, written: 0,
          async write(bytes: Uint8Array) {
            await new Promise(resolve => setTimeout(resolve, 15));
            await inner.write(bytes);
          },
          async close() {
            log.push('close');
            await inner.close();
          },
        };
      },
    };
    const { runtime } = await runtimeFor({ receipt: { category: 'receipt-printer', transport: slow }, till: { category: 'cash-drawer', printer: 'receipt' } });
    await Promise.all([
      runtime.printReceipt({ device: 'receipt', id: 'a', document: receipt }),
      runtime.openCashDrawer({ device: 'till', id: 'b' }),
      runtime.printReceipt({ device: 'receipt', id: 'c', document: receipt }),
    ]);
    expect(log).toEqual(['open 1', 'close', 'open 2', 'close', 'open 3', 'close']);
    expect(printer.receipts()).toHaveLength(2);
  });

  test('a serial printer and a serial scanner through serialport', async () => {
    SerialPortMock.binding.reset();
    SerialPortMock.binding.createPort('/dev/virtual-printer', { record: true });
    SerialPortMock.binding.createPort('/dev/virtual-scanner');
    const ports: SerialPortMock[] = [];
    const Port: SerialPortClass = class {
      readonly #port: SerialPortMock;
      constructor(options: { readonly path: string; readonly baudRate: number; readonly autoOpen: false }) {
        this.#port = new SerialPortMock(options);
        ports.push(this.#port);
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
    const { runtime } = await runtimeFor({
      receipt: { category: 'receipt-printer', transport: serialDeviceTransport({ path: '/dev/virtual-printer', port: Port }) },
      scanner: { category: 'barcode-scanner', transport: serialDeviceTransport({ path: '/dev/virtual-scanner', port: Port }) },
    });
    // The scanner port is claimed at start; the printer opens per job.
    const scannerPort = ports[0]?.port;
    if (!scannerPort) throw new Error('expected the scanner port');
    scannerPort.emitData('0123456789012\r');
    expect(await runtime.takeBarcodeScan({ device: 'scanner', timeoutMs: 1_000 })).toMatchObject({ data: '0123456789012' });
    const waiting = runtime.takeBarcodeScan({ device: 'scanner', timeoutMs: 1_000 });
    scannerPort.emitData('(01)0950600013435\u001d(10)ABC\r\n');
    expect(await waiting).toMatchObject({ data: '(01)0950600013435\u001d(10)ABC' });
    expect(await runtime.takeBarcodeScan({ device: 'scanner' })).toBeUndefined();

    await runtime.printReceipt({ device: 'receipt', id: 'serial-1', document: receipt });
    const printerPort = ports[1]?.port;
    if (!printerPort) throw new Error('expected the printer port');
    // A mock port answers no status queries, so the printer gets the receipt alone.
    const printed = createVirtualReceiptPrinter();
    await (await printed.transport().open()).write(new Uint8Array(printerPort.recording.subarray(3)));
    expect(printed.lastReceipt()).toContain('Total 3.50');
  });

  test('a USB printer: the printer-class interface\'s bulk endpoints, status over bulk IN', async () => {
    const printer = createVirtualReceiptPrinter();
    const connection = await printer.transport().open();
    const claimed: number[] = [];
    const device: UsbDeviceLike = {
      vendorId: 0x04b8, productId: 0x0e28, serialNumber: 'A1', opened: false, configuration: null,
      async open() { Object.assign(this, { opened: true }); },
      async close() { Object.assign(this, { opened: false }); },
      async selectConfiguration() {
        Object.assign(this, { configuration: { interfaces: [
          { interfaceNumber: 0, alternate: { interfaceClass: 255, endpoints: [{ endpointNumber: 3, direction: 'out', type: 'bulk' }] } },
          { interfaceNumber: 1, alternate: { interfaceClass: 7, endpoints: [{ endpointNumber: 1, direction: 'out', type: 'bulk' }, { endpointNumber: 2, direction: 'in', type: 'bulk' }] } },
        ] } });
      },
      async claimInterface(number) { claimed.push(number); },
      async releaseInterface() {},
      async transferOut(endpoint, data) {
        expect(endpoint).toBe(1);
        await connection.write(data);
        return { status: 'ok', bytesWritten: data.length };
      },
      async transferIn() {
        const answer = await connection.read?.(1, 100);
        return answer ? { status: 'ok', data: new DataView(answer.buffer) } : { status: 'stall' };
      },
    };
    const { runtime } = await runtimeFor({ receipt: { category: 'receipt-printer', transport: usbDeviceTransport({ vendorId: 0x04b8, productId: 0x0e28, usb: { getDevices: async () => [device] } }) } });
    printer.state.coverOpen = true;
    expect(await codeOf(runtime.printReceipt({ device: 'receipt', id: 'usb-1', document: receipt }))).toBe('DEVICE_EFFECT_NOT_SENT');
    printer.state.coverOpen = false;
    await runtime.printReceipt({ device: 'receipt', id: 'usb-1', document: receipt });
    expect(claimed).toEqual([1, 1]);
    expect(printer.lastReceipt()).toContain('Total 3.50');
    const missing = await runtimeFor({ receipt: { category: 'receipt-printer', transport: usbDeviceTransport({ vendorId: 1, productId: 2, usb: { getDevices: async () => [device] } }) } });
    expect(await codeOf(missing.runtime.printReceipt({ device: 'receipt', id: 'usb-2', document: receipt }))).toBe('DEVICE_EFFECT_NOT_SENT');
  });

  test('a keyboard-wedge scan is told from typing by key timing; its control characters stay data', () => {
    const scanner = createVirtualBarcodeScanner();
    const decoder = createKeyboardWedgeDecoder();
    const results = scanner.keystrokes('012345678905', { startAt: 1_000 }).map(({ key, at }) => decoder.key(key, at));
    expect(results.at(-1)).toMatchObject({ kind: 'scan', scan: { data: '012345678905' } });
    expect(results.slice(0, -1).every(result => result.kind === 'pending')).toBe(true);

    // A person typing the same keys: slower than the scanner gap, so it passes through as typing.
    const typed = [...'1234', 'Enter'].map((key, index) => decoder.key(key, 5_000 + index * 150));
    expect(typed.flatMap(result => result.kind === 'typed' ? result.keys : [])).toEqual(['1', '2', '3', '4', 'Enter']);
    expect(typed.some(result => result.kind === 'scan')).toBe(false);

    // GS1 group separators are part of the code, not commands.
    const gs1 = scanner.keystrokes('(01)09506\u001d(10)AB', { startAt: 9_000 }).map(({ key, at }) => decoder.key(key, at));
    expect(gs1.at(-1)).toMatchObject({ kind: 'scan', scan: { data: '(01)09506\u001d(10)AB' } });
    // Keys that aren't characters end a burst as typing.
    expect(decoder.key('ArrowLeft', 20_000)).toEqual({ kind: 'typed', keys: ['ArrowLeft'] });
    // A burst that never terminates is released as typing.
    decoder.key('7', 30_000);
    expect(decoder.flush(30_100)).toEqual({ kind: 'typed', keys: ['7'] });
  });

  test('tokens: one per category, named per install; a named token calls its operation with the device and the call id', async () => {
    const printer = ReceiptPrinter.named('receipt');
    expect(printer.qualification.name).toBe('receipt');
    expect(ReceiptPrinter.accepts?.(DeviceBindings.install())).toBe(true);
    expect(CashDrawer.accepts?.({ kind: 'other' })).toBe(false);
    expect(Object.keys(BarcodeScanner.callableRuntime?.operations ?? {})).toEqual(['take']);
    expect(ReceiptPrinter.callableRuntime?.operations.print).toMatchObject({ module: '@archimancy/devices/receipt-printer', export: 'printReceipt', receivesCall: true, access: { kind: 'provider', operations: ['device.write', 'device.read'] } });
    expect(Object.keys(ReceiptPrinter.contract?.operations ?? {})).toEqual(['print', 'status']);
    expect(isApplicationRuntimeAccessOperation('device.write') && isApplicationRuntimeAccessOperation('device.read')).toBe(true);

    // A named token's method needs a runtime that binds the provider in-process (a satellite); without one it refuses by name.
    expect(await codeOf(printer.print({ document: receipt }))).toBe('ARCHIMANCY_PROVIDER_OPERATION_UNBOUND');
    // The operation export takes the call first, and reaches the installed device runtime.
    const call = { provider: { interface: 'ReceiptPrinter', name: 'receipt' }, member: 'print', id: 'command-1/Sale.complete.ReceiptPrinter:receipt.print' };
    expect(await codeOf(printReceipt(call, { document: receipt }))).toBe('ARCHIMANCY_DEVICES_UNBOUND');
    const virtual = createVirtualReceiptPrinter();
    const { runtime } = await runtimeFor({ receipt: { category: 'receipt-printer', transport: virtual.transport() } });
    const uninstall = installApplicationDeviceRuntimeResolver(() => runtime);
    try {
      expect(await printReceipt(call, { document: receipt })).toMatchObject({ replayed: false });
      // The same call (a retried command) replays; an id in the input (a reprint) is a new effect.
      expect(await printReceipt(call, { document: receipt })).toMatchObject({ replayed: true });
      expect(await printReceipt(call, { document: receipt, id: 'reprint-1' })).toMatchObject({ replayed: false });
      // Outside an execution the call has no id: the input must name one.
      expect(await codeOf(printReceipt({ provider: call.provider, member: 'print' }, { document: receipt }))).toBe('DEVICE_EFFECT_ID_REQUIRED');
    } finally {
      uninstall();
    }
    expect(virtual.receipts()).toHaveLength(2);
  });

  test('a runtime drives only the categories its build calls: other bindings ship and open nothing', async () => {
    // Each operation export names the host piece and its own category.
    expect(applicationProviderOperationHostFor(printReceipt)).toEqual({ piece: devicesHost, part: receiptPrinterCategory });
    expect(applicationProviderOperationHostPieces([printReceipt, openCashDrawer, printReceipt])).toEqual([{ piece: devicesHost, parts: [receiptPrinterCategory, cashDrawerCategory] }]);
    expect(applicationProviderOperationHostFor(takeBarcodeScan)?.part).toBe(barcodeScannerCategory);

    const printer = createVirtualReceiptPrinter();
    let scannerOpened = false;
    const scanner: DeviceTransport = { identity: 'scanner', async open() { scannerOpened = true; throw new Error('not opened'); } };
    const runtime = await createDeviceRuntime({
      scope: 'install-1', receipts: createMemoryDeviceEffectReceiptStore(), categories: [receiptPrinterCategory],
      devices: { receipt: { category: 'receipt-printer', transport: printer.transport() }, till: { category: 'cash-drawer', printer: 'receipt' }, scanner: { category: 'barcode-scanner', transport: scanner } },
    });
    closers.push(() => runtime.close());
    expect(await runtime.printReceipt({ device: 'receipt', id: 'only-printer', document: receipt })).toMatchObject({ replayed: false });
    expect(await codeOf(runtime.openCashDrawer({ device: 'till', id: 'x' }))).toBe('DEVICES_CATEGORY_NOT_BUILT');
    expect(scannerOpened).toBe(false);

    // The install configuration's devices section: only the called categories are bound, with a drawer's printer.
    const config = {
      receipt: { category: 'receipt-printer', transport: { kind: 'tcp', host: '192.0.2.10', port: 9100 }, columns: 48 },
      till: { category: 'cash-drawer', printer: 'receipt', pin: 2 },
      scanner: { category: 'barcode-scanner', transport: { kind: 'tcp', host: '192.0.2.11' } },
    };
    expect(Object.keys(await installDeviceBindings(config, ['receipt-printer'])).sort()).toEqual(['receipt']);
    const drawerOnly = await installDeviceBindings(config, ['cash-drawer']);
    expect(Object.keys(drawerOnly).sort()).toEqual(['receipt', 'till']);
    expect(drawerOnly.till).toEqual({ category: 'cash-drawer', printer: 'receipt', pin: 2 });
    expect(drawerOnly.receipt).toMatchObject({ category: 'receipt-printer', columns: 48, transport: { open: expect.any(Function) } });
    await expect(installDeviceBindings({ receipt: { category: 'receipt-printer', transport: { kind: 'bluetooth' } } }, ['receipt-printer'])).rejects.toMatchObject({ code: 'DEVICES_INSTALL_CONFIG_INVALID' });
    await expect(installDeviceBindings({ scale: { category: 'scale', transport: { kind: 'tcp', host: 'scale.local' } } }, ['receipt-printer'])).rejects.toMatchObject({ code: 'DEVICES_INSTALL_CONFIG_INVALID' });
  });
});
