// Inert canonical resolver callbacks only: no esbuild helper, Node hooks,
// application evaluation, provider or child process runs.
import { mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import type { PluginBuild, ResolveResult } from 'esbuild';
import { afterEach, expect, it } from 'vitest';
import { ArtifactWitnessSession, revalidateArtifactFileWitnesses } from '../src/bundling/artifact-build-witnesses.js';
import { absoluteExternalPackagePlugin } from '../src/pipeline/runtime-entrypoint.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-external-canonical-'))); roots.push(root);
  const modules = join(root, 'node_modules'), first = join(modules, '.store/vendor-one'), second = join(modules, '.store/vendor-two');
  for (const directory of [first, second]) {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'neutral-vendor', type: 'module' }));
    await writeFile(join(directory, 'index.js'), 'export const value = 1;');
  }
  const link = join(modules, 'neutral-vendor'); await symlink(first, link, 'dir');
  return { root, first, second, link, named: join(link, 'index.js'), canonical: join(first, 'index.js') };
}

async function resolveVendor(path: string, extra: Partial<ResolveResult> = {}, witness = new ArtifactWitnessSession()) {
  let callback: Parameters<PluginBuild['onResolve']>[1] | undefined;
  const unexpected = () => { throw Error('NEUTRAL_UNEXPECTED_HOOK'); };
  await absoluteExternalPackagePlugin().setup({
    // onStart only clears the plugin's per-build package cache (eccf57d44); a fresh plugin per call needs no start.
    // static-import-exception: loaded inside this test's isolated scope.
    initialOptions: {}, esbuild: await import('esbuild'), onStart() {}, onEnd: unexpected,
    onLoad: unexpected, onDispose: unexpected,
    onResolve(_options, value) { callback = value; },
    resolve: async () => ({ path, namespace: 'file', external: false, errors: [], warnings: [], suffix: '', sideEffects: true, pluginData: undefined, ...extra }),
  });
  if (!callback) throw Error('NEUTRAL_HOOK_MISSING');
  const selected = callback;
  return witness.run(() => selected({ path: 'neutral-vendor', importer: join(dirname(path), 'app.ts'),
    namespace: 'file', resolveDir: dirname(path), kind: 'import-statement', pluginData: undefined, with: {} }));
}

it('emits the canonical installed member for a custom-resolved package symlink, recording its named link', async () => {
  const f = await fixture(), witness = new ArtifactWitnessSession();
  expect(await resolveVendor(f.named, {}, witness)).toEqual({ path: pathToFileURL(f.canonical).href, external: true, warnings: [] });
  expect(witness.snapshot().links).toContainEqual({ path: f.named, realPath: f.canonical });
  expect(await revalidateArtifactFileWitnesses(witness.snapshot())).toBeUndefined();
});

it('invalidates the original resolution witness when the package link is retargeted, even with identical bytes', async () => {
  const f = await fixture(), witness = new ArtifactWitnessSession();
  await resolveVendor(f.named, {}, witness); const original = witness.snapshot();
  await unlink(f.link); await symlink(f.second, f.link, 'dir');
  expect(await revalidateArtifactFileWitnesses(original)).toBe('symlink-changed');
});

it('preserves canonical external members without adding a new spelling', async () => {
  const f = await fixture();
  expect(await resolveVendor(f.canonical)).toEqual({ path: pathToFileURL(f.canonical).href, external: true, warnings: [] });
});

it('refuses an unavailable named member rather than returning an unproved external', async () => {
  const f = await fixture(); await unlink(f.link);
  await expect(resolveVendor(f.named)).rejects.toThrow();
});

it.each([{ path: 'node:fs', external: true }, { path: 'virtual-member', namespace: 'neutral-virtual' }])('preserves non-file/external resolver outcomes: %j', async extra => {
  const result = await resolveVendor('unused', extra);
  expect(result).toMatchObject(extra);
});

it('keeps provider-author files bundled in the framework instance', async () => {
  const f = await fixture();
  await writeFile(join(f.first, 'package.json'), JSON.stringify({ name: 'neutral-vendor', dependencies: { '@archimancy/core': '0.1.0' } }));
  expect(await resolveVendor(f.named)).toEqual({ path: f.named, warnings: [] });
});

it('resolves again only the imports that can select a node_modules member', async () => {
  let callback: Parameters<PluginBuild['onResolve']>[1] | undefined;
  const resolved: string[] = [];
  const unexpected = () => { throw Error('NEUTRAL_UNEXPECTED_HOOK'); };
  await absoluteExternalPackagePlugin().setup({
    // static-import-exception: loaded inside this test's isolated scope.
    initialOptions: {}, esbuild: await import('esbuild'), onStart() {}, onEnd: unexpected,
    onLoad: unexpected, onDispose: unexpected,
    onResolve(_options, value) { callback = value; },
    resolve: async path => {
      resolved.push(path);
      return { path: '/neutral/source/member.ts', namespace: 'file', external: false, errors: [], warnings: [], suffix: '', sideEffects: true, pluginData: undefined };
    },
  });
  const selected = callback;
  if (!selected) throw Error('NEUTRAL_HOOK_MISSING');
  const run = (path: string, importer: string) => selected({ path, importer, namespace: 'file',
    resolveDir: dirname(importer), kind: 'import-statement', pluginData: undefined, with: {} });

  expect(await run('./member.js', '/neutral/source/app.ts')).toBeUndefined();
  expect(await run('/neutral/source/member.ts', '/neutral/source/app.ts')).toBeUndefined();
  await run('../node_modules/neutral-vendor/index.js', '/neutral/source/app.ts');
  await run('./impl/value.cjs', '/neutral/node_modules/neutral-vendor/index.cjs');
  await run('neutral-vendor', '/neutral/source/app.ts');
  expect(resolved).toEqual(['../node_modules/neutral-vendor/index.js', './impl/value.cjs', 'neutral-vendor']);
});
