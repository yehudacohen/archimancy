import { type ApplicationProviderOperationCall, bindApplicationProviderOperationHost } from '@archimancy/archimancy';
import type { CashDrawerStatus } from './contracts.js';
import { deviceEffects } from './effects.js';
import { encodeDrawerKick, readEscPosStatus } from './escpos-realtime.js';
import { devicesHost } from './host.js';
import { type DeviceCategoryDriver, deviceEffectId, installedDeviceRuntime } from './runtime.js';

/** Cash drawers: a drawer-kick pulse (a managed effect) and the drawer switch, through the receipt printer they're wired to. */
export const cashDrawerCategory: DeviceCategoryDriver = Object.freeze<DeviceCategoryDriver>({
  category: 'cash-drawer' as const,
  async bind(context) {
    for (const [, drawer] of context.bindings('cash-drawer')) context.binding(drawer.printer, 'receipt-printer');
    return {
      methods: {
        async openCashDrawer(request) {
          const drawer = context.binding(request.device, 'cash-drawer');
          const printer = context.binding(drawer.printer, 'receipt-printer');
          const kick = encodeDrawerKick({ ...(drawer.pin ? { pin: drawer.pin } : {}), ...(drawer.pulseMs ? { onMs: drawer.pulseMs.on, offMs: drawer.pulseMs.off } : {}) });
          const outcome = await context.runner.run({
            method: deviceEffects.openDrawer, lane: printer.transport.identity, device: request.device, logicalId: request.id, fingerprint: kick,
            act: journal => context.withConnection(printer.transport, async connection => {
              journal.written = kick.length;
              await connection.write(kick);
              return { pulses: 1 };
            }),
          });
          return { replayed: outcome.replayed };
        },
        async cashDrawerStatus(request): Promise<CashDrawerStatus> {
          const drawer = context.binding(request.device, 'cash-drawer');
          const printer = context.binding(drawer.printer, 'receipt-printer');
          const status = await context.withConnection(printer.transport, connection => readEscPosStatus(connection, context.statusTimeoutMs, printer.drawerOpenWhen ? { drawerOpenWhen: printer.drawerOpenWhen } : {}));
          return { open: status?.drawerOpen };
        },
      },
    };
  },
});

const host = { piece: devicesHost, part: cashDrawerCategory };

export const openCashDrawer = bindApplicationProviderOperationHost(
  async (call: ApplicationProviderOperationCall, input?: { readonly id?: string }) => installedDeviceRuntime().openCashDrawer({ device: call.provider.name, id: deviceEffectId(call, input) }),
  host,
);
export const cashDrawerStatus = bindApplicationProviderOperationHost(
  async (call: ApplicationProviderOperationCall) => installedDeviceRuntime().cashDrawerStatus({ device: call.provider.name }),
  host,
);
