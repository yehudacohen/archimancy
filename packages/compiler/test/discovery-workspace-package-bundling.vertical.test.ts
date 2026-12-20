import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { build } from '../src/bundling/observed-esbuild.js';
import { compilerDiscoveryBuildOptions } from '../src/pipeline/entrypoint-discovery-build.js';
import { absoluteExternalPackagePlugin } from '../src/pipeline/runtime-entrypoint.js';

// Only neutral authored files are compiled, with write:false. No emitted module,
// hook, unit, application or provider executes. Keep these tiny owned fixtures
// for the outer joined test receipt; no live helper's input root is deleted.
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-discovery-workspace-')));
  const source = join(root, 'src'), dependencies = join(root, 'node_modules');
  const local = join(root, 'packages', 'contract'), vendor = join(dependencies, 'neutral-vendor');
  await Promise.all([mkdir(source), mkdir(join(dependencies, '@neutral'), { recursive: true }),
    mkdir(local, { recursive: true }), mkdir(vendor, { recursive: true })]);
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'neutral-application',
    type: 'module', workspaces: ['packages/*'], dependencies: { '@neutral/contract': 'workspace:*' } }));
  await writeFile(join(local, 'package.json'), JSON.stringify({ name: '@neutral/contract',
    version: '1.0.0', type: 'module', exports: './index.mjs' }));
  const member = join(local, 'index.mjs');
  await writeFile(member, 'export const value = "neutral-one";');
  await symlink(local, join(dependencies, '@neutral', 'contract'), 'dir');
  await writeFile(join(vendor, 'package.json'), JSON.stringify({ name: 'neutral-vendor',
    version: '1.0.0', main: './index.cjs' }));
  const vendorMember = join(vendor, 'index.cjs');
  await writeFile(vendorMember, 'module.exports = { value: "neutral-vendor" };');
  const entry = join(source, 'application.ts'), output = join(root, 'bundle.mjs');
  return { root, member, vendorMember, entry, output };
}
async function bundle(f: Awaited<ReturnType<typeof fixture>>, specifier: string) {
  await writeFile(f.entry, `import { value } from ${JSON.stringify(specifier)}; export const read = () => value;`);
  const result = await build({ ...compilerDiscoveryBuildOptions(f.entry, f.output), write: false, metafile: true });
  if (!result.metafile || !result.outputFiles?.[0]) throw new Error('NEUTRAL_DISCOVERY_BUNDLE_REQUIRED');
  return { inputs: Object.keys(result.metafile.inputs).map(file => resolve(file)),
    imports: Object.values(result.metafile.outputs).flatMap(row => row.imports).filter(row => row.external).map(row => row.path),
    digest: createHash('sha256').update(result.outputFiles[0].contents).digest('hex') };
}

it('bundles a normally resolved bare workspace module and observes its changed bytes without a new read root', async () => {
  const f = await fixture(), before = await bundle(f, '@neutral/contract');
  expect(before.inputs).toContain(f.member);
  expect(before.imports).not.toContain(pathToFileURL(f.member).href);
  await writeFile(f.member, 'export const value = "neutral-two";');
  const after = await bundle(f, '@neutral/contract');
  expect(after.inputs).toContain(f.member);
  expect(after.imports).not.toContain(pathToFileURL(f.member).href);
  expect(after.digest).not.toBe(before.digest);
});

it('preserves normal bundling through a relative workspace link', async () => {
  const f = await fixture(), result = await bundle(f, '../node_modules/@neutral/contract/index.mjs');
  expect(result.inputs).toContain(f.member);
  expect(result.imports).not.toContain(pathToFileURL(f.member).href);
});

it.each(['neutral-vendor', '../node_modules/neutral-vendor/index.cjs'])(
  'retains a physical node_modules vendor as an external for %s', async specifier => {
    const f = await fixture(), result = await bundle(f, specifier);
    expect(result.imports).toContain(pathToFileURL(f.vendorMember).href);
    expect(result.inputs).not.toContain(f.vendorMember);
  },
);

it('preserves an existing relative file-namespace virtual module without a filesystem read', async () => {
  const f = await fixture(), virtual = join(f.root, 'not-created', 'virtual.mjs');
  await writeFile(f.entry, 'import { value } from "./virtual.mjs"; export const read = () => value;');
  const result = await build({ entryPoints: [f.entry], bundle: true, platform: 'node', format: 'esm',
    outfile: f.output, write: false, metafile: true, plugins: [absoluteExternalPackagePlugin(), {
      name: 'neutral-existing-file-namespace-source', setup(context) {
        context.onResolve({ filter: /^\.\/virtual\.mjs$/ }, () => ({ path: virtual, namespace: 'file' }));
        context.onLoad({ filter: /virtual\.mjs$/ }, args => args.path === virtual
          ? { contents: 'export const value = "neutral-virtual";', loader: 'js' } : undefined);
      },
    }] });
  expect(Object.keys(result.metafile?.inputs ?? {}).map(file => resolve(file))).toContain(virtual);
  expect(result.outputFiles?.[0]?.text).toContain('neutral-virtual');
});
