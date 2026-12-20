// typecast-file-boundary: the generated hub and satellite modules are imported at run time and typed by this test.
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVirtualReceiptPrinter } from '@archimancy/devices/virtual';
import { runInSatelliteProviderCallScope } from '@archimancy/runtime-satellite';
import { resetSatelliteHub, satellitePulledSubscriptions } from '@archimancy/runtime-satellite/hub';
import { createFakeSatelliteHub, createMemorySatelliteCredentialStore } from '@archimancy/runtime-satellite/testing';
import { afterAll, describe, expect, test } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { buildApplicationSatellite, satellitePgliteAssetPlan, satellitePgliteAssetsSource } from '../src/application-satellites/index.js';

const fixture = fileURLToPath(new URL('./fixtures/satellite-hub/', import.meta.url));
const directories: string[] = [];

afterAll(async () => {
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

/** Device code in a bundle: the devices package, its ESC/POS encoder, and the serial and USB drivers. */
function isDeviceModule(module: string): boolean {
  return /packages\/devices\/|receipt-printer-encoder|[/@]serialport[/@]|\/node_modules\/usb\//u.test(module);
}

interface BuiltSatellite {
  readonly satelliteEntry: { readonly exports: Record<string, unknown> };
  readonly start: (options: unknown) => Promise<{
    readonly composed: readonly string[];
    readonly operations?: { execute(request: object): Promise<unknown> };
    readonly invoke?: unknown;
    readonly executor: { runUntilIdle(): Promise<unknown> };
    close(): Promise<void>;
  }>;
}

describe('the generated satellite entry', () => {
  test('composes the runtime from use, runs a local processor whose hub call fails fast offline, and relays only the relay manifest', async () => {
    const build = await buildApplicationSatellite({ root: fixture, entry: join(fixture, 'satellites/field/satellite.ts'), version: '1.4.0' });
    expect(build.stubs).toEqual(['SiteSummary', 'Visits']);
    expect(build.composed).toEqual(['store:pglite', 'operations', 'processors', 'outbox-relay']);
    expect(build.runtime).toMatchObject({
      name: 'field',
      release: build.manifest.release,
      uses: { models: true, events: true, jobs: false },
      processors: [expect.any(String)],
      schedules: [],
      relay: ['neutral.reading-taken'],
      migrations: [expect.objectContaining({ kind: 'application', key: '0000.sql' }), expect.objectContaining({ kind: 'framework' })],
    });
    // Tree-shaken: the bundle carries the stubs, never the hub's members, role or server code.
    const bundled = await readFile(build.bundle, 'utf8');
    expect(bundled).not.toMatch(/RetireSite|RenameSite|neutral-survey-hub|field-operator/u);

    // static-import-exception: generated modules exist only after this test prepares or builds them.
    const satellite = await import(build.bundle) as BuiltSatellite;
    const hub = createFakeSatelliteHub({ relayManifests: { [build.manifest.release]: build.runtime.relay } });
    const dataDirectory = await mkdtemp(join(tmpdir(), 'archimancy-satellite-build-'));
    directories.push(dataDirectory);
    const runtime = await satellite.start({
      install: { satellite: 'field', install: 'install-1', scope: { workspaceId: 'ws-1' } },
      me: { install: { id: 'install-1', release: build.manifest.release, labels: {}, timezone: 'UTC' }, operator: { id: 'operator-1', kind: 'human', role: 'field-operator' }, workspace: 'ws-1' },
      credentials: createMemorySatelliteCredentialStore({ 'archimancy.satellite/context-digest-secret': 'neutral-satellite-build-secret-0001' }),
      hub: { relay: hub.channel('install-1') },
      dataDirectory,
    });
    try {
      expect(runtime.composed).toEqual(build.composed);
      // The entry finds its satellite application among its exports, so local code can run operations.
      expect(runtime.invoke).toBeTypeOf('function');
      const exports = satellite.satelliteEntry.exports;
      await runtime.operations?.execute({
        composition: exports.field as object,
        operation: exports.TakeReading as object,
        principal: testApplicationPrincipal('local-operator'),
        input: { id: 'reading-1', request: { siteId: 'site-1', value: 7 } },
        deliveryId: 'delivery:reading-1',
      });
      await runtime.executor.runUntilIdle();

      // The processor's context.hub call had no channel: it failed fast, typed, and nothing queued.
      expect(exports.tallies).toEqual([{ siteId: 'site-1', hub: 'SatelliteHubUnreachable' }]);
      // Only the relayed contract left the machine; the local event stayed.
      expect(hub.ingested.map(entry => entry.event.contract.name)).toEqual(['neutral.reading-taken']);
      expect(hub.ingested[0]?.event.payload).toEqual({ siteId: 'site-1', value: 7 });
      // The pulled subscription is registered by its stable id (the pull loop is stage C).
      expect(satellitePulledSubscriptions().map(subscription => [subscription.id, subscription.member])).toEqual([['field.acceptVisit', 'Visits']]);
    } finally {
      await runtime.close();
    }
  }, 120_000);
});

describe('runtime pieces the satellite runtime decides', () => {
  test('a satellite composes the device host only for the device calls its handlers make, with its tables in its migration steps', async () => {
    resetSatelliteHub();
    const outDir = await mkdtemp(join(fixture, '.archimancy', 'station-'));
    directories.push(outDir);
    const build = await buildApplicationSatellite({ root: fixture, entry: join(fixture, 'satellites/station/satellite.ts'), version: '1.4.0', outDir });
    expect(build.runtime.uses).toEqual({ models: false, events: false, jobs: false });
    expect(build.composed).toEqual(['store:pglite', 'host:archimancy.devices']);
    expect(build.runtime.migrations.map(step => `${step.kind} ${step.key}`)).toEqual(['framework archimancy.devices/effect-receipts']);
    expect(build.runtime.migrations[0]?.sql).toContain('archimancy_device_effect_receipts');
    // The scanner is bound and never called: a note, and none of its code.
    expect(build.notes).toEqual(['BarcodeScanner is provided, and no handler calls it: none of its operations ship in this build.']);

    // The entry imports only the call-first operations the handlers call, and the runtime binds them.
    const entry = await readFile(join(outDir, 'entry.ts'), 'utf8');
    expect(entry).toContain('providerOperations: { "@archimancy/devices/receipt-printer#printReceipt": __providerOperation0 }');
    expect(entry).not.toMatch(/barcode-scanner|cash-drawer|receiptPrinterStatus/u);
    // static-import-exception: generated modules exist only after this test builds them.
    const satellite = await import(build.bundle) as BuiltSatellite;
    const printer = createVirtualReceiptPrinter();
    const { host, port } = await printer.listen();
    const dataDirectory = await mkdtemp(join(tmpdir(), 'archimancy-satellite-station-'));
    directories.push(dataDirectory);
    const runtime = await satellite.start({
      install: { satellite: 'station', install: 'install-1', scope: { workspaceId: 'ws-1' } },
      me: { install: { id: 'install-1', release: build.manifest.release, labels: {}, timezone: 'UTC' }, operator: { id: 'operator-1', kind: 'human', role: 'field-operator' }, workspace: 'ws-1' },
      // The install configuration's devices section; the scanner it binds is never opened.
      sections: { devices: { receipt: { category: 'receipt-printer', transport: { kind: 'tcp', host, port } }, front: { category: 'barcode-scanner', transport: { kind: 'tcp', host: '192.0.2.1' } } } },
      dataDirectory,
    });
    try {
      expect(runtime.composed).toEqual(build.composed);
      // typecast: the fixture exports printCopies(document).
      const printCopies = satellite.satelliteEntry.exports.printCopies as (document: object) => Promise<void>;
      const document = { blocks: [{ text: 'Thank you' }] };
      // Two named sites are two prints; the same execution again (a retry) prints nothing more.
      await runInSatelliteProviderCallScope({ declaration: 'Sale.complete', execution: 'command-1' }, () => printCopies(document));
      await runInSatelliteProviderCallScope({ declaration: 'Sale.complete', execution: 'command-1' }, () => printCopies(document));
      await expect.poll(() => printer.receipts()).toHaveLength(2);
    } finally {
      await runtime.close();
      await printer.close();
    }
  }, 120_000);

  test('refuses two calls of one call-first provider member in one handler unless each names its site', async () => {
    resetSatelliteHub();
    const directory = await mkdtemp(join(fixture, '.archimancy', 'unnamed-sites-'));
    directories.push(directory);
    const src = relative(directory, join(fixture, 'src'));
    await writeFile(join(directory, 'satellite.ts'), [
      "import { satellite } from '@archimancy/archimancy';",
      "import { DeviceBindings, ReceiptPrinter } from '@archimancy/devices';",
      `import * as hub from '${src}/members.js';`,
      `import { FieldOperator } from '${src}/roles.js';`,
      "export const station = satellite(hub, 'station', { role: FieldOperator });",
      "export const printer = station.provide(ReceiptPrinter.named('receipt'), DeviceBindings.install());",
      "const receipt = ReceiptPrinter.named('receipt');",
      'export async function printCopies(document: never) {',
      '  await receipt.print({ document });',
      "  await ReceiptPrinter.named('receipt').print({ document }, { site: 'merchant' });",
      "  await ReceiptPrinter.named('receipt').print({ document }, { site: 'merchant' });",
      '  await receipt.status();',
      '}',
      'export async function printOne(document: never, site: string) {',
      "  await ReceiptPrinter.named('receipt').print({ document }, { site });",
      '}',
      '',
    ].join('\n'));
    const refused = await buildApplicationSatellite({ root: fixture, entry: join(directory, 'satellite.ts'), version: '1.4.0', outDir: join(directory, 'out') }).then(() => undefined, (error: unknown) => error as { readonly diagnostics?: readonly { readonly code: string; readonly line?: number }[] });
    expect(refused?.diagnostics?.map(diagnostic => [diagnostic.code, diagnostic.line])).toEqual([
      ['SATELLITE_PROVIDER_SITE_REQUIRED', 9],
      ['SATELLITE_PROVIDER_SITE_REQUIRED', 11],
      ['SATELLITE_PROVIDER_SITE_REQUIRED', 15],
    ]);
  }, 120_000);
});

describe('PGlite embedding for a compiled satellite', () => {
  test('binary mode imports installed native addon loaders from where they are installed, and writes the install main', async () => {
    // The previous test loaded this satellite in this process; its pulled subscriptions are registered.
    resetSatelliteHub();
    const outDir = await mkdtemp(join(fixture, '.archimancy', 'binary-'));
    directories.push(outDir);
    const build = await buildApplicationSatellite({ root: fixture, entry: join(fixture, 'satellites/field/satellite.ts'), version: '1.4.0', mode: 'binary', outDir });
    const bundle = await readFile(build.bundle, 'utf8');
    // An addon loader's platform requires stay inside its package, which Bun resolves and embeds; none is inlined.
    expect(bundle).not.toMatch(/require\(["'][^"']+\.node["']\)/u);
    // A loader that is a dependency's own dependency isn't visible from the output directory, so the import names its file.
    const specifiers = [...bundle.matchAll(/\bimport\("([^"]+)"\)/gu)].map(match => match[1]!).filter(specifier => !isBuiltin(specifier) && !specifier.startsWith('.'));
    expect(specifiers.filter(specifier => !specifier.startsWith('/'))).toEqual([]);
    const loaders = specifiers.filter(specifier => specifier.includes('/node_modules/'));
    expect(loaders.length).toBeGreaterThan(0);
    for (const specifier of loaders) expect(existsSync(specifier), specifier).toBe(true);
    // A compiled runtime: callbacks carry their source from the build, so an install never reads the authoring tree.
    expect(bundle).toMatch(/applicationCompiledRuntime = true/u);
    expect(bundle).toContain('archimancy.applicationCallbackSource');
    expect(build.composed).toContain('store:pglite');
    expect(await readFile(build.main!, 'utf8')).toContain("import { main } from './satellite.binary.mjs';");
    // The satellite export condition installs no deployment emission or cluster event transport, so none of their code is bundled.
    const modules = [...bundle.matchAll(/^\/\/ (\S+)$/gmu)].map(match => match[1]!);
    expect(modules.length).toBeGreaterThan(100);
    expect(modules.filter(module => /\/(?:typekro|alchemy|@kubernetes|@aws-sdk|@smithy|@nats-io)[+@/]|packages\/runtime-(?:kubernetes|aws|nats)\/|application-deployment-typekro/u.test(module))).toEqual([]);
    // The field satellite calls no device: no device code, encoder, serial or USB code, and no device step for its store.
    expect(modules.filter(isDeviceModule)).toEqual([]);
    expect(build.runtime.migrations.filter(step => step.key.startsWith('archimancy.devices/'))).toEqual([]);
    // The entry starts the runtime from its own module, not the package index: the release channel, LAN certificates and
    // the other pieces nothing in the build uses aren't bundled.
    expect(modules.filter(module => /[/@](?:tuf-js|@tufjs|pkijs|asn1js|make-fetch-happen)[/@]|packages\/runtime-satellite\/src\/(?:release-|lan-|local-identity|data-snapshots)/u.test(module))).toEqual([]);

    // The binary embeds the files of the PGlite the runtime's store imports, and the release's
    // prepared database built with them, so an install never runs initdb.
    const assets = await readFile(join(outDir, 'pglite-assets.ts'), 'utf8');
    const embedded = [...assets.matchAll(/^import \w+ from "([^"]+)" with \{ type: 'file' \};$/gmu)].map(match => match[1]!);
    const runtimePglite = realpathSync(fileURLToPath(new URL('../../runtime-satellite/node_modules/@electric-sql/pglite/', import.meta.url)));
    expect(embedded.filter(file => file.endsWith('.wasm') || file.endsWith('.data')).every(file => realpathSync(file).startsWith(runtimePglite))).toBe(true);
    const seed = embedded.find(file => /pglite-seed-[0-9a-f]+\.tar\.gz$/u.test(file));
    expect(seed && existsSync(seed)).toBe(true);
    expect(await readFile(build.bundle, 'utf8')).toContain('pgliteSeed');
    // A rebuild with the same migrations and PGlite keeps the seed it has.
    const built = (await stat(seed!)).mtimeMs;
    resetSatelliteHub();
    await buildApplicationSatellite({ root: fixture, entry: join(fixture, 'satellites/field/satellite.ts'), version: '1.4.0', mode: 'binary', outDir });
    expect((await stat(seed!)).mtimeMs).toBe(built);

    // The bundle runs as the binary does, with no deployment emission installed: the satellite starts
    // on a new data directory from the seed and runs its operations and processors from its declaration.
    // With no hub channel it composes no relay.
    const dataDirectory = await mkdtemp(join(tmpdir(), 'archimancy-satellite-binary-'));
    directories.push(dataDirectory);
    const script = join(outDir, 'run-binary-bundle.ts');
    await writeFile(script, [
      `import { start, satelliteEntry } from ${JSON.stringify(build.bundle)};`,
      `import { createMemorySatelliteCredentialStore } from ${JSON.stringify(fileURLToPath(new URL('../../runtime-satellite/src/testing.ts', import.meta.url)))};`,
      `import { testApplicationPrincipal } from ${JSON.stringify(fileURLToPath(new URL('../../../test-support/application-principal.ts', import.meta.url)))};`,
      `const runtime = await start({`,
      `  install: { satellite: 'field', install: 'install-1', scope: { workspaceId: 'ws-1' } },`,
      `  me: { install: { id: 'install-1', release: ${JSON.stringify(build.manifest.release)}, labels: {}, timezone: 'UTC' }, operator: { id: 'operator-1', kind: 'human', role: 'field-operator' }, workspace: 'ws-1' },`,
      `  credentials: createMemorySatelliteCredentialStore({ 'archimancy.satellite/context-digest-secret': 'neutral-satellite-build-secret-0001' }),`,
      `  dataDirectory: ${JSON.stringify(dataDirectory)},`,
      `});`,
      `const exports = satelliteEntry.exports;`,
      `await runtime.operations.execute({ composition: exports.field, operation: exports.TakeReading, principal: testApplicationPrincipal('local-operator'),`,
      `  input: { id: 'reading-1', request: { siteId: 'site-1', value: 7 } }, deliveryId: 'delivery:reading-1' });`,
      `await runtime.executor.runUntilIdle();`,
      // The store started from the seed: no device table, since the release calls no device.
      `const [deviceTable] = await runtime.store.sql.unsafe("SELECT to_regclass('archimancy_device_effect_receipts')::text AS name", []);`,
      `console.log(JSON.stringify({ composed: runtime.composed, tallies: exports.tallies, deviceTable: deviceTable.name }));`,
      `await runtime.close();`,
    ].join('\n'));
    const run = spawnSync('bun', [script], { cwd: outDir, encoding: 'utf8', timeout: 60_000 });
    expect(run.stderr).not.toMatch(/deployment emission/u);
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim().split('\n').at(-1)!)).toEqual({ composed: build.composed.filter(piece => piece !== 'outbox-relay'), tallies: [{ siteId: 'site-1', hub: 'SatelliteHubUnreachable' }], deviceTable: null });
    expect(existsSync(join(dataDirectory, 'pglite', 'PG_VERSION'))).toBe(true);
  }, 120_000);

  test('a binary carries the device code of the device calls its handlers make, and no other category', async () => {
    resetSatelliteHub();
    const outDir = await mkdtemp(join(fixture, '.archimancy', 'station-binary-'));
    directories.push(outDir);
    const build = await buildApplicationSatellite({ root: fixture, entry: join(fixture, 'satellites/station/satellite.ts'), version: '1.4.0', mode: 'binary', outDir });
    const modules = [...(await readFile(build.bundle, 'utf8')).matchAll(/^\/\/ (\S+)$/gmu)].map(match => match[1]!);
    const devices = modules.filter(isDeviceModule);
    // The printer path: its category, the encoder and its status read, and the transports an install may bind it over.
    expect(devices.some(module => module.endsWith('packages/devices/src/receipt-printer.ts'))).toBe(true);
    expect(devices.some(module => /receipt-printer-encoder/u.test(module))).toBe(true);
    // The scanner is bound and never called; nothing calls a drawer.
    expect(devices.filter(module => /packages\/devices\/src\/(?:barcode-scanner|cash-drawer|scanner)/u.test(module))).toEqual([]);
    expect(build.runtime.migrations.map(step => step.key)).toEqual(['archimancy.devices/effect-receipts']);
  }, 120_000);

  test("takes the installed PGlite's asset names and refuses a PGlite missing a file", async () => {
    const pglite = join(fileURLToPath(new URL('../../../node_modules/@electric-sql/pglite/', import.meta.url)));
    const plan = satellitePgliteAssetPlan(pglite);
    expect(plan.map(asset => asset.option).sort()).toEqual(expect.arrayContaining(['fsBundle']));
    expect(plan.some(asset => asset.option === 'wasmModule' || asset.option === 'pgliteWasmModule')).toBe(true);
    const source = satellitePgliteAssetsSource(plan);
    expect(source).toContain("with { type: 'file' }");
    expect(source).toContain('SATELLITE_PGLITE_ASSET_MISSING');

    const empty = await mkdtemp(join(tmpdir(), 'archimancy-pglite-missing-'));
    directories.push(empty);
    expect(() => satellitePgliteAssetPlan(empty)).toThrow(/SATELLITE_PGLITE_ASSET_MISSING: PGlite at .* lacks pglite\.wasm, pglite\.data/u);
  });
});
