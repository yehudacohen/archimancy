import { type ApplicationProviderOperationHostPiece, type } from '@archimancy/archimancy';
import { createPostgresDeviceEffectReceiptStore, deviceEffectReceiptPostgresSchemaStatements } from './effects.js';
import { createDeviceRuntime, type DeviceBinding, type DeviceCategoryDriver, installApplicationDeviceRuntimeResolver } from './runtime.js';
import { tcpDeviceTransport } from './transport.js';

const transport = type({ kind: "'tcp'", host: 'string > 0', 'port?': '1 <= number.integer <= 65535', '+': 'reject' })
  .or({ kind: "'usb'", vendorId: '0 <= number.integer <= 65535', productId: '0 <= number.integer <= 65535', 'serialNumber?': 'string > 0', '+': 'reject' })
  .or({ kind: "'serial'", path: 'string > 0', 'baudRate?': 'number.integer > 0', '+': 'reject' });

const device = type({ category: "'receipt-printer'", transport, 'columns?': 'number.integer > 0', 'printerModel?': 'string > 0', 'drawerOpenWhen?': "'high' | 'low'", '+': 'reject' })
  .or({ category: "'cash-drawer'", printer: 'string > 0', 'pin?': '2 | 5', 'pulseMs?': { on: 'number.integer > 0', off: 'number.integer > 0', '+': 'reject' }, '+': 'reject' })
  .or({ category: "'barcode-scanner'", transport, 'queue?': 'number.integer > 0', '+': 'reject' });

/** An install configuration's `devices`: each device name the release uses, bound to this machine's device. */
export const installDevicesSchema = type({ '[string]': device });

export type InstallDevices = typeof installDevicesSchema.infer;
type DeviceTransportConfig = typeof transport.infer;

export class InstallDevicesInvalid extends Error {
  readonly code = 'DEVICES_INSTALL_CONFIG_INVALID';
}

async function deviceTransport(config: DeviceTransportConfig) {
  if (config.kind === 'tcp') return tcpDeviceTransport({ host: config.host, ...(config.port ? { port: config.port } : {}) });
  // static-import-exception: a USB or serial transport loads its native driver only for an install that binds a device over it.
  if (config.kind === 'usb') return (await import('./usb.js')).usbDeviceTransport({ vendorId: config.vendorId, productId: config.productId, ...(config.serialNumber ? { serialNumber: config.serialNumber } : {}) });
  // static-import-exception: as above.
  return (await import('./serial.js')).serialDeviceTransport({ path: config.path, ...(config.baudRate ? { baudRate: config.baudRate } : {}) });
}

/**
 * The install's bindings for the categories its build drives: a device of
 * another category is bound but never called, so nothing is opened for it.
 * A drawer's printer is bound with it, since the drawer acts through it.
 */
export async function installDeviceBindings(config: unknown, categories: readonly DeviceBinding['category'][]): Promise<Readonly<Record<string, DeviceBinding>>> {
  const devices = installDevicesSchema(config);
  if (devices instanceof type.errors) throw new InstallDevicesInvalid(`The install's devices are invalid: ${devices.summary}`);
  const wanted = new Set<string>(categories);
  for (const bound of Object.values(devices)) if (bound.category === 'cash-drawer' && wanted.has('cash-drawer')) wanted.add(`printer:${bound.printer}`);
  const bindings: Record<string, DeviceBinding> = {};
  for (const [name, bound] of Object.entries(devices)) {
    if (!wanted.has(bound.category) && !wanted.has(`printer:${name}`)) continue;
    bindings[name] = bound.category === 'cash-drawer'
      ? { category: 'cash-drawer', printer: bound.printer, ...(bound.pin ? { pin: bound.pin } : {}), ...(bound.pulseMs ? { pulseMs: bound.pulseMs } : {}) }
      : bound.category === 'receipt-printer'
        ? { category: 'receipt-printer', transport: await deviceTransport(bound.transport), ...(bound.columns ? { columns: bound.columns } : {}), ...(bound.printerModel ? { printerModel: bound.printerModel } : {}), ...(bound.drawerOpenWhen ? { drawerOpenWhen: bound.drawerOpenWhen } : {}) }
        : { category: 'barcode-scanner', transport: await deviceTransport(bound.transport), ...(bound.queue ? { queue: bound.queue } : {}) };
  }
  return Object.freeze(bindings);
}

/**
 * The device runtime as a host piece: the device tokens' operations bind it
 * with their category, so a host (a satellite) built with only some of them
 * starts it with only those categories, its receipt table in the host's store
 * and the install configuration's `devices` section.
 */
export const devicesHost: ApplicationProviderOperationHostPiece<DeviceCategoryDriver> = Object.freeze<ApplicationProviderOperationHostPiece<DeviceCategoryDriver>>({
  id: 'archimancy.devices',
  migrations: Object.freeze([{ key: 'effect-receipts', statements: deviceEffectReceiptPostgresSchemaStatements }]),
  configuration: 'devices',
  async start(host, categories) {
    if (host.configuration === undefined) throw new InstallDevicesInvalid('This release calls devices, and the install configuration binds none: add its devices section.');
    const devices = await installDeviceBindings(host.configuration, categories.map(driver => driver.category));
    const runtime = await createDeviceRuntime({
      scope: host.scope, devices, categories,
      receipts: createPostgresDeviceEffectReceiptStore({ sql: host.sql }),
      ...(host.now ? { now: host.now } : {}),
    });
    const uninstall = installApplicationDeviceRuntimeResolver(() => runtime);
    return {
      async close() {
        uninstall();
        await runtime.close();
      },
    };
  },
});
