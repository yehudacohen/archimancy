import { type ApplicationProviderOperationCall, bindApplicationProviderOperationHost } from '@archimancy/archimancy';
import type { ReceiptDocument, ReceiptPrinterStatus } from './contracts.js';
import { DeviceEffectError, deviceEffects } from './effects.js';
import { encodeReceiptDocument } from './escpos.js';
import { readEscPosStatus } from './escpos-realtime.js';
import { devicesHost } from './host.js';
import { type DeviceCategoryDriver, deviceEffectId, installedDeviceRuntime } from './runtime.js';

export { type EscPosEncodingOptions, encodeReceiptDocument } from './escpos.js';

/** Receipt printers: printing (a managed effect) and status, through the ESC/POS encoder. */
export const receiptPrinterCategory: DeviceCategoryDriver = Object.freeze<DeviceCategoryDriver>({
  category: 'receipt-printer' as const,
  async bind(context) {
    return {
      methods: {
        async printReceipt(request) {
          const printer = context.binding(request.device, 'receipt-printer');
          const bytes = encodeReceiptDocument(request.document, { ...(printer.columns ? { columns: printer.columns } : {}), ...(printer.printerModel ? { printerModel: printer.printerModel } : {}) });
          const outcome = await context.runner.run({
            method: deviceEffects.print, lane: printer.transport.identity, device: request.device, logicalId: request.id, fingerprint: bytes,
            act: journal => context.withConnection(printer.transport, async connection => {
              const status = await readEscPosStatus(connection, context.statusTimeoutMs, printer.drawerOpenWhen ? { drawerOpenWhen: printer.drawerOpenWhen } : {});
              if (status && (!status.online || status.paperOut || status.coverOpen)) {
                const reason = status.paperOut ? 'paper out' : status.coverOpen ? 'cover open' : 'offline';
                throw new DeviceEffectError('DEVICE_EFFECT_NOT_SENT', `${request.device} is ${reason}.`, true);
              }
              // From the first byte of the receipt on, a failure can't prove the receipt didn't print.
              journal.written = bytes.length;
              await connection.write(bytes);
              return { bytes: bytes.length };
            }),
          });
          return { bytes: outcome.result.bytes, replayed: outcome.replayed };
        },
        async receiptPrinterStatus(request): Promise<ReceiptPrinterStatus | undefined> {
          const printer = context.binding(request.device, 'receipt-printer');
          const status = await context.withConnection(printer.transport, connection => readEscPosStatus(connection, context.statusTimeoutMs, printer.drawerOpenWhen ? { drawerOpenWhen: printer.drawerOpenWhen } : {}));
          if (!status) return undefined;
          const { drawerOpen: _drawer, ...rest } = status;
          return rest;
        },
      },
    };
  },
});

const host = { piece: devicesHost, part: receiptPrinterCategory };

export const printReceipt = bindApplicationProviderOperationHost(
  async (call: ApplicationProviderOperationCall, input: { readonly document: ReceiptDocument; readonly id?: string }) => installedDeviceRuntime().printReceipt({ device: call.provider.name, id: deviceEffectId(call, input), document: input.document }),
  host,
);
export const receiptPrinterStatus = bindApplicationProviderOperationHost(
  async (call: ApplicationProviderOperationCall) => installedDeviceRuntime().receiptPrinterStatus({ device: call.provider.name }),
  host,
);
