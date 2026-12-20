import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { expect, it } from 'vitest';
import { archimancyVite, type ArchimancyVitePlugin } from '../src/index.js';
import { workspaceAliases } from '../../../vitest.workspace-aliases.js';
import { withDiscoveryTemporaryRoot } from '../../compiler/src/pipeline/entrypoint-discovery-cleanup.js';

const fixtureRoot = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

it('partitions canonical UI imports from an extending entrypoint without widening exports or weakening browser custody', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-reexport-'));
  try {
    await mkdir(join(root, 'src'), { mode: 0o700 });
    for (const name of ['application.ts', 'identity.ts']) {
      let body = await readFile(join(fixtureRoot, name), 'utf8');
      if (name === 'application.ts') {
        // Valid authored namespace: real model alias plus ordinary constant
        // whose spelling equals the model's generated logical facade name.
        body = body.replace('export const GuestBookEntry = BaseEntry;',
          "export const ActualEntries = BaseEntry; export const GuestBookEntry = 'ordinary';")
          .replace('GuestBookEntry.create', 'ActualEntries.create')
          .replace('GuestBookEntry.view', 'ActualEntries.view');
        body += [
          "export const GuestBookEntryPublished = 'ordinary-query';",
          "import { ObjectStorage } from '@archimancy/archimancy';",
          "app.provide(ObjectStorage, ObjectStorage.s3({ name: 'neutral-object-provider', bucket: 'neutral-fixture', region: 'us-east-1', endpoint: 'https://objects.example.test', credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-fixture', namespace: 'neutral-fixture' }, ownership: 'external' }));",
          "export const ActualObjects = app.objectStore('neutral-objects', { maxObjectBytes: 1000, contentTypes: ['text/plain'], mode: 'immutable', browser: { upload: 'signed', download: 'signed' } });",
          "export const NeutralObjects = 'ordinary-store';",
        ].join('\n');
      }
      await writeFile(join(root, 'src', name), body, { flag: 'wx', mode: 0o600 });
    }
    const entrypoint = join(root, 'extended.ts');
    const wrapper = [
      "import { app, ActualEntries } from './src/application';",
      "import { type } from '@archimancy/archimancy/dsl';",
      "export { app, ActualEntries, GuestBookEntry, GuestBookEntryPublished, ActualObjects as SelectedObjects, NeutralObjects, CreateEntry, PublishedEntries as SelectedEntries } from './src/application';",
      'export const ExtendedEntries = ActualEntries.view({',
      "  input: type({ limit: 'number.integer >= 1' }),",
      "  output: type({ id: 'string', message: 'string' }).array(),",
      '  authorize: () => true, select: { namespace: "default", limit: input => input.limit },',
      '}, function extended(value) { return { id: value.metadata.name, message: value.spec.message }; });',
      '',
    ].join('\n');
    await writeFile(entrypoint, wrapper, { flag: 'wx', mode: 0o600 });
    // This stays a canonical UI import. No consumer alias or source rewriting.
    await writeFile(join(root, 'client.ts'), [
      "import { ActualEntries, ActualObjects, CreateEntry, PublishedEntries } from './src/application';",
      'export const clientOperations = { ActualEntries, ActualObjects, CreateEntry, PublishedEntries };',
    ].join('\n'), { flag: 'wx', mode: 0o600 });
    const plugin: ArchimancyVitePlugin = archimancyVite({ application: 'extended.ts', compositionName: 'app' });
    await withDiscoveryTemporaryRoot(join(root, 'compiler-discovery'), () => build({
      // Supplier-package source aliases are the existing workspace test basis;
      // no authored application module is aliased or rewritten.
      resolve: { alias: workspaceAliases() },
      root, configFile: false, logLevel: 'silent', plugins: [plugin],
      build: { outDir: 'dist/client', rollupOptions: { input: join(root, 'client.ts') } },
    }));
    const importer = join(root, 'client.ts'), canonical = join(root, 'src/application.ts');
    const context = { resolve: async (specifier: string, from?: string) => {
      if (specifier === '#canonical') return { id: canonical };
      if (specifier.startsWith('/')) return { id: specifier };
      if (!from || !specifier.startsWith('.')) return null;
      const base = resolve(dirname(from), specifier);
      const candidate = extname(base) ? base : base + '.ts';
      return existsSync(candidate) ? { id: candidate } : null;
    } };
    const browser = await plugin.resolveId.call(context, '#canonical', importer, { ssr: false });
    const server = await plugin.resolveId.call(context, '#canonical', importer, { ssr: true });
    expect(browser).toMatch(/^\0archimancy:module-facade:browser:/u);
    expect(server).toMatch(/^\0archimancy:module-facade:server:/u);
    const browserSource = plugin.load(browser ?? '') ?? '';
    expect(browserSource).toContain('"SelectedEntries" as "PublishedEntries"');
    expect(browserSource).toContain('"CreateEntry" as "CreateEntry"');
    expect(browserSource).not.toContain('ExtendedEntries');
    expect(browserSource).toContain('"GuestBookEntry" as "ActualEntries"');
    expect(browserSource).not.toContain(' as "GuestBookEntry"');
    expect(browserSource).not.toContain(' as "GuestBookEntryPublished"');
    expect(browserSource).not.toContain(' as "NeutralObjects"');
    expect(browserSource).toContain('"SelectedObjects" as "ActualObjects"');
    expect(browserSource).not.toContain(' as "app"');
    expect(plugin.load(server ?? '')).toContain('"SelectedEntries" as "PublishedEntries"');
    expect(await plugin.resolveId.call(context, join(root, 'extended.ts'), importer, { ssr: false }))
      .toBe('\0archimancy:browser-facade');
    const facade = JSON.parse(await readFile(join(root, '.archimancy/application-facade.json'), 'utf8'));
    expect(JSON.stringify(facade)).toContain('ExtendedEntries');
    const browserManifest = JSON.parse(await readFile(join(root, '.archimancy/web-artifacts/browser.json'), 'utf8'));
    expect(browserManifest.target).toBe('browser');

    const generated = join(root, '.archimancy/generated/gateway.generated.ts');
    expect(await plugin.resolveId.call(context, '#canonical', generated, { ssr: true })).toBeUndefined();
    // A fabricated generated-looking filename cannot request the server-helper distinction.
    expect(await plugin.resolveId.call(context, '#canonical', join(root, '.archimancy/generated/unowned.generated.ts'), { ssr: true })).toBe(server);
    await expect(plugin.generateBundle.handler({}, {
      'assets/forbidden.js': { type: 'chunk', fileName: 'assets/forbidden.js', code: '',
        modules: { [join(root, 'node_modules/@archimancy/core/dist/index.js')]: {} } },
    })).rejects.toThrow(/browser dependency-zone violation|server-only package/u);

    await writeFile(entrypoint, wrapper.replace('as SelectedEntries', 'as CurrentEntries'));
    await withDiscoveryTemporaryRoot(join(root, 'compiler-discovery'), () => plugin.buildStart());
    expect(plugin.load(browser ?? '')).toBeUndefined(); // old derived payload retired
    const current = await plugin.resolveId.call(context, '#canonical', importer, { ssr: false });
    expect(plugin.load(current ?? '')).toContain('"CurrentEntries" as "PublishedEntries"');
    expect(plugin.load(current ?? '')).not.toContain('"SelectedEntries"');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);

it('keeps the ordinary exact-entrypoint default and does not infer a partition before discovery', async () => {
  const plugin = archimancyVite();
  plugin.config({}, { command: 'build' });
  const root = '/workspace/neutral';
  await plugin.configResolved({ root, build: { outDir: 'dist/client' } });
  const context = { resolve: async (specifier: string) => ({ id: resolve(root, specifier) }) };
  expect(await plugin.resolveId.call(context, 'src/application.ts', join(root, 'client.ts'), { ssr: false }))
    .toBe('\0archimancy:browser-facade');
  expect(await plugin.resolveId.call(context, 'src/other.ts', join(root, 'client.ts'), { ssr: false }))
    .toBeUndefined();
});
