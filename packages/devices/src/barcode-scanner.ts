import { type ApplicationProviderOperationCall, bindApplicationProviderOperationHost } from '@archimancy/archimancy';
import type { BarcodeScan } from './contracts.js';
import { devicesHost } from './host.js';
import { type DeviceCategoryDriver, installedDeviceRuntime } from './runtime.js';
import { createSerialScanFramer } from './scanner.js';
import { type DeviceConnection, DeviceTransportError } from './transport.js';

export { createKeyboardWedgeDecoder, createSerialScanFramer, type KeyboardWedgeDecoder, type KeyboardWedgeOptions, type KeyboardWedgeResult } from './scanner.js';

interface ClaimedScanner {
  readonly queue: BarcodeScan[];
  readonly waiting: ((scan: BarcodeScan) => void)[];
  /** The open connection, or undefined while the port is down and being reopened. */
  connection: DeviceConnection | undefined;
  stop: () => void;
  stopWatching: () => void;
  reconnect: ReturnType<typeof setTimeout> | undefined;
  closed: boolean;
}

const maxReconnectMs = 30_000;

/**
 * Barcode scanners: claimed (their port held open) from start to close, scans
 * queued for `takeBarcodeScan`. A port that drops is reopened with a doubling
 * wait (`reconnectMs`, up to 30 s); while it is down `takeBarcodeScan`
 * refuses with DEVICE_CLOSED once its queue is empty, rather than looking like
 * a scanner nobody used.
 */
export const barcodeScannerCategory: DeviceCategoryDriver = Object.freeze<DeviceCategoryDriver>({
  category: 'barcode-scanner' as const,
  async bind(context) {
    const scanners = new Map<string, ClaimedScanner>();
    const close = async () => {
      const claimed = [...scanners.values()];
      scanners.clear();
      await Promise.allSettled(claimed.map(async scanner => {
        scanner.closed = true;
        clearTimeout(scanner.reconnect);
        scanner.stop();
        scanner.stopWatching();
        await scanner.connection?.close();
      }));
    };
    try {
      for (const [name, bound] of context.bindings('barcode-scanner')) {
        const state: ClaimedScanner = { queue: [], waiting: [], connection: undefined, stop: () => {}, stopWatching: () => {}, reconnect: undefined, closed: false };
        const limit = bound.queue ?? 100;
        const framer = createSerialScanFramer(scan => {
          const waiter = state.waiting.shift();
          if (waiter) waiter(scan);
          else {
            state.queue.push(scan);
            // Oldest scans go first when nobody reads them.
            if (state.queue.length > limit) state.queue.shift();
          }
        }, context.now ? { now: context.now } : {});
        const attach = async () => {
          const connection = await bound.transport.open();
          if (!connection.onData) {
            await connection.close();
            throw new Error(`Scanner ${name}'s transport can't deliver data.`);
          }
          if (state.closed) {
            await connection.close();
            return;
          }
          state.connection = connection;
          state.stop = connection.onData(framer);
          state.stopWatching = connection.onClose?.(() => {
            state.stop();
            state.connection = undefined;
            if (!state.closed) scheduleReopen(bound.reconnectMs ?? 1_000);
          }) ?? (() => {});
        };
        const scheduleReopen = (delayMs: number) => {
          state.reconnect = setTimeout(() => {
            attach().catch(() => {
              if (!state.closed) scheduleReopen(Math.min(delayMs * 2, maxReconnectMs));
            });
          }, delayMs);
          state.reconnect.unref();
        };
        scanners.set(name, state);
        await attach();
      }
    } catch (error) {
      await close();
      throw error;
    }
    return {
      methods: {
        async takeBarcodeScan(request) {
          context.binding(request.device, 'barcode-scanner');
          const scanner = scanners.get(request.device);
          if (!scanner) return undefined;
          const queued = scanner.queue.shift();
          if (queued) return queued;
          if (!scanner.connection) throw new DeviceTransportError('DEVICE_CLOSED', `Scanner ${request.device} is disconnected; reopening.`, 0);
          const timeout = request.timeoutMs ?? 0;
          if (timeout <= 0) return undefined;
          return new Promise<BarcodeScan | undefined>(resolve => {
            const waiter = (scan: BarcodeScan) => {
              clearTimeout(timer);
              resolve(scan);
            };
            const timer = setTimeout(() => {
              scanner.waiting.splice(scanner.waiting.indexOf(waiter), 1);
              resolve(undefined);
            }, timeout);
            scanner.waiting.push(waiter);
          });
        },
      },
      close,
    };
  },
});

export const takeBarcodeScan = bindApplicationProviderOperationHost(
  async (call: ApplicationProviderOperationCall, input?: { readonly timeoutMs?: number }) => installedDeviceRuntime().takeBarcodeScan({ device: call.provider.name, ...(input?.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}) }),
  { piece: devicesHost, part: barcodeScannerCategory },
);
