import type { ApplicationDeviceRuntime } from './contracts.js';
import { createDeviceEffectRunner, DeviceEffectError, type DeviceEffectReceiptStore } from './effects.js';
import type { DeviceConnection, DeviceTransport } from './transport.js';

export type { ApplicationDeviceRuntime } from './contracts.js';
export { createDeviceEffectRunner, createMemoryDeviceEffectReceiptStore, createPostgresDeviceEffectReceiptStore, DeviceEffectError, type DeviceEffectErrorCode, type DeviceEffectReceiptStore, deviceEffectReceiptPostgresSchemaStatements, deviceEffectReceiptTable, deviceEffects } from './effects.js';
export { type DeviceConnection, type DeviceTransport, DeviceTransportError, tcpDeviceTransport } from './transport.js';

/** How one install binds its named devices (chosen at enrollment, confirmed by an administrator). */
export type DeviceBinding =
  | {
      readonly category: 'receipt-printer';
      readonly transport: DeviceTransport;
      /** Characters per line; 42 by default. */
      readonly columns?: number;
      readonly printerModel?: string;
      /** Polarity of the drawer switch on the printer's drawer port. */
      readonly drawerOpenWhen?: 'high' | 'low';
    }
  | {
      readonly category: 'cash-drawer';
      /** The receipt printer whose drawer port the drawer is wired to. */
      readonly printer: string;
      readonly pin?: 2 | 5;
      readonly pulseMs?: { readonly on: number; readonly off: number };
    }
  | {
      readonly category: 'barcode-scanner';
      readonly transport: DeviceTransport;
      readonly queue?: number;
      /** First wait, in ms, before reopening a dropped scanner; doubles up to 30 s. 1000 by default. */
      readonly reconnectMs?: number;
    };

export type DeviceCategory = DeviceBinding['category'];
type DeviceMethods = Omit<ApplicationDeviceRuntime, 'close'>;

/** What a category driver acts through: the install's bindings, the effect runner and transports. */
export interface DeviceRuntimeContext {
  readonly runner: ReturnType<typeof createDeviceEffectRunner>;
  /** How long a status query waits for each answer. */
  readonly statusTimeoutMs: number;
  readonly now?: () => Date;
  /** The bound device of that name and category; refuses any other. */
  binding<C extends DeviceCategory>(device: string, category: C): Extract<DeviceBinding, { category: C }>;
  /** Every bound device of a category. */
  bindings<C extends DeviceCategory>(category: C): readonly (readonly [string, Extract<DeviceBinding, { category: C }>])[];
  /** Opens the transport for one act and closes it after. */
  withConnection<T>(transport: DeviceTransport, use: (connection: DeviceConnection) => Promise<T>): Promise<T>;
}

/**
 * One device category's behaviour (`receipt-printer.ts`, `cash-drawer.ts`,
 * `barcode-scanner.ts`). A runtime is composed from the categories its
 * build calls, so a build that only prints carries no scanner or drawer code.
 */
export interface DeviceCategoryDriver {
  readonly category: DeviceCategory;
  bind(context: DeviceRuntimeContext): Promise<{ readonly methods: Partial<DeviceMethods>; close?(): Promise<void> }>;
}

export interface DeviceRuntimeOptions {
  /** The install the device acts belong to (receipt scope). */
  readonly scope: string;
  readonly devices: Readonly<Record<string, DeviceBinding>>;
  readonly receipts: DeviceEffectReceiptStore;
  /** The categories this runtime drives; bindings of other categories are not used. */
  readonly categories: readonly DeviceCategoryDriver[];
  /** How long a status query waits for each answer; 500 ms by default. */
  readonly statusTimeoutMs?: number;
  readonly now?: () => Date;
}

function isBindingOf<C extends DeviceCategory>(bound: DeviceBinding, category: C): bound is Extract<DeviceBinding, { category: C }> {
  return bound.category === category;
}

/**
 * The device runtime of one install. Printing and drawer kicks are managed
 * effects (`effects.ts`); status reads and scans are plain reads. Each
 * category's operations come from its driver; calling a category the runtime
 * wasn't composed with refuses by name.
 */
export async function createDeviceRuntime(options: DeviceRuntimeOptions): Promise<ApplicationDeviceRuntime> {
  for (const name of Object.keys(options.devices)) {
    if (!/^[a-z][a-z0-9-]*$/u.test(name)) throw new Error(`Device name ${name} must be lowercase letters, digits and dashes.`);
  }
  const context: DeviceRuntimeContext = {
    runner: createDeviceEffectRunner({ scope: options.scope, receipts: options.receipts, ...(options.now ? { now: options.now } : {}) }),
    statusTimeoutMs: options.statusTimeoutMs ?? 500,
    ...(options.now ? { now: options.now } : {}),
    binding(device, category) {
      const bound = options.devices[device];
      if (!bound) throw new DeviceEffectError('DEVICE_EFFECT_FAILED', `No device named ${device} is bound on this install.`, false);
      if (!isBindingOf(bound, category)) throw new DeviceEffectError('DEVICE_EFFECT_FAILED', `Device ${device} is a ${bound.category}, not a ${category}.`, false);
      return bound;
    },
    bindings(category) {
      return Object.entries(options.devices).filter((entry): entry is [string, Extract<DeviceBinding, { category: typeof category }>] => isBindingOf(entry[1], category));
    },
    async withConnection(transport, use) {
      const connection = await transport.open();
      try {
        return await use(connection);
      } finally {
        await connection.close();
      }
    },
  };
  const methods: Partial<DeviceMethods> = {};
  const closers: (() => Promise<void>)[] = [];
  try {
    for (const driver of new Set(options.categories)) {
      const bound = await driver.bind(context);
      Object.assign(methods, bound.methods);
      if (bound.close) closers.push(bound.close);
    }
  } catch (error) {
    await Promise.allSettled(closers.map(close => close()));
    throw error;
  }
  const missing = (method: keyof DeviceMethods) => () => Promise.reject(Object.assign(new Error(`This device runtime has no ${method}: its build calls no operation of that device category.`), { code: 'DEVICES_CATEGORY_NOT_BUILT' }));
  const runtime: ApplicationDeviceRuntime = {
    printReceipt: methods.printReceipt ?? missing('printReceipt'),
    receiptPrinterStatus: methods.receiptPrinterStatus ?? missing('receiptPrinterStatus'),
    openCashDrawer: methods.openCashDrawer ?? missing('openCashDrawer'),
    cashDrawerStatus: methods.cashDrawerStatus ?? missing('cashDrawerStatus'),
    takeBarcodeScan: methods.takeBarcodeScan ?? missing('takeBarcodeScan'),
    async close() {
      await Promise.allSettled(closers.splice(0).map(close => close()));
    },
  };
  return Object.freeze(runtime);
}

// The tokens' call-first operations (the category modules' exports) reach the install's runtime through this resolver.
let installed: (() => ApplicationDeviceRuntime) | undefined;

export function installApplicationDeviceRuntimeResolver(resolver: () => ApplicationDeviceRuntime): () => void {
  const previous = installed;
  installed = resolver;
  return () => {
    installed = previous;
  };
}

/** @internal The installed runtime, for the category modules' operation exports. */
export function installedDeviceRuntime(): ApplicationDeviceRuntime {
  if (!installed) throw Object.assign(new Error('No device runtime is installed: devices run on a satellite (or `archimancy dev` with virtual devices).'), { code: 'ARCHIMANCY_DEVICES_UNBOUND' });
  return installed();
}

/** @internal The effect id of a call: the input's id, else the call's own (the execution and call site). */
export function deviceEffectId(call: { readonly provider: { readonly name: string }; readonly id?: string }, input: { readonly id?: string } | undefined): string {
  const id = input?.id ?? call.id;
  if (!id) throw Object.assign(new Error(`A device effect on ${JSON.stringify(call.provider.name)} outside a command or processor needs an id in its input.`), { code: 'DEVICE_EFFECT_ID_REQUIRED' });
  return id;
}
