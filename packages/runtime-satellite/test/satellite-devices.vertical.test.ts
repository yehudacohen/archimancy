// G19 on a satellite: the device runtime is a host piece of the device operations the build
// bundles, composed only with their categories; its effect receipts live in the install's store
// (so they survive restarts and travel with snapshots and the rollback import), and a named
// token's call is keyed by the execution and its call site (design 07, 3.7).
import { CashDrawer, ReceiptPrinter } from '@archimancy/devices';
import { openCashDrawer } from '@archimancy/devices/cash-drawer';
import { printReceipt } from '@archimancy/devices/receipt-printer';
import { createVirtualReceiptPrinter } from '@archimancy/devices/virtual';
import { afterEach, describe, expect, test } from 'vitest';
import { runInSatelliteProviderCallScope } from '../src/provider-operations.js';
import { exportSatelliteRows } from '../src/row-replay.js';
import { closeAll, closeRuntime, compose, dataDirectory, rows, sqlOf } from './support.js';

const pgliteTimeout = { timeout: 30_000 };

afterEach(closeAll);

const document = { blocks: [{ text: 'Done', align: 'center' as const }] };

// What the build generates for a satellite whose graph provides these tokens.
const providerOperations = {
  '@archimancy/devices/receipt-printer#printReceipt': printReceipt,
  '@archimancy/devices/cash-drawer#openCashDrawer': openCashDrawer,
};

/** A command's handler: a print and a drawer kick, keyed to its execution. */
const complete = (execution: string) => runInSatelliteProviderCallScope({ declaration: 'Task.complete', execution }, async () => ({
  printed: await ReceiptPrinter.named('printer').print({ document }),
  opened: await CashDrawer.named('drawer').open(),
}));

describe('devices on a satellite', pgliteTimeout, () => {
  test('device tokens compose a device runtime on the store; a document printed before a restart is not printed again', async () => {
    const printer = createVirtualReceiptPrinter();
    const { host, port } = await printer.listen();
    // The install configuration's devices section, as the install config file carries it.
    const sections = { devices: {
      printer: { category: 'receipt-printer', transport: { kind: 'tcp', host, port } },
      drawer: { category: 'cash-drawer', printer: 'printer' },
    } };
    const directory = await dataDirectory();
    const first = await compose({ uses: { models: true, events: false }, sections, dataDirectory: directory, providerOperations });
    expect(first.composed).toEqual(['store:pglite', 'operations', 'host:archimancy.devices']);
    // The named tokens' calls run in this install's device runtime, keyed by the execution and call site.
    expect(await complete('command-1')).toEqual({ printed: { bytes: expect.any(Number), replayed: false }, opened: { replayed: false } });
    expect(await rows(first, 'SELECT logical_id, status FROM archimancy_device_effect_receipts ORDER BY logical_id, position')).toEqual([
      { logical_id: 'command-1/Task.complete.CashDrawer:drawer.open', status: 'admitted' },
      { logical_id: 'command-1/Task.complete.CashDrawer:drawer.open', status: 'succeeded' },
      { logical_id: 'command-1/Task.complete.ReceiptPrinter:printer.print', status: 'admitted' },
      { logical_id: 'command-1/Task.complete.ReceiptPrinter:printer.print', status: 'succeeded' },
    ]);
    // Named sites of one member are separate calls.
    await runInSatelliteProviderCallScope({ declaration: 'Task.complete', execution: 'command-2' }, async () => {
      await ReceiptPrinter.named('printer').print({ document }, { site: 'first' });
      await ReceiptPrinter.named('printer').print({ document }, { site: 'second' });
    });
    // A print settles when its bytes are written; the printer reads them off the socket after.
    await expect.poll(() => printer.receipts()).toHaveLength(3);
    // Device receipts are ordinary store rows: the 3.3 export carries them.
    expect((await exportSatelliteRows(sqlOf(first))).tables.map(table => table.name)).toContain('archimancy_device_effect_receipts');
    await closeRuntime(first);
    await expect(complete('command-1')).rejects.toMatchObject({ code: 'ARCHIMANCY_PROVIDER_OPERATION_UNBOUND' });

    // A retried command makes the same calls with the same ids: nothing prints or opens twice.
    const restarted = await compose({ uses: { models: true, events: false }, sections, dataDirectory: directory, providerOperations });
    expect(await complete('command-1')).toEqual({ printed: { bytes: expect.any(Number), replayed: true }, opened: { replayed: true } });
    expect(printer.receipts()).toHaveLength(3);
    expect(printer.kicks()).toHaveLength(1);
    await closeRuntime(restarted);
    await printer.close();
  });

  test('a release that calls devices refuses to start without the install\'s devices section, and composes no device code it doesn\'t call', async () => {
    await expect(compose({ uses: { models: false, events: false }, providerOperations })).rejects.toMatchObject({ code: 'DEVICES_INSTALL_CONFIG_INVALID' });
    // Without device operations the runtime has no device piece and no store for it.
    expect((await compose({ uses: { models: false, events: false } })).composed).toEqual(['store:none']);
  });
});
