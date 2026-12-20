import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stop } from 'esbuild';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { isOwnedNativeRuntimeFile } from '../src/bundling/native-runtime-package.js';
import { assertLocalRuntimeEntrypointInParser } from '../src/pipeline/local-runtime-preflight-core.js';

// A neutral runtime package the application declares, and the native loader it depends on. The loader is native
// because it declares the platforms it runs on, as prebuilt addon packages do.
const runtime = { name: '@neutral/runtime', version: '1.0.0', type: 'module', dependencies: { 'neutral-native': '1.0.0' } };
const native = { name: 'neutral-native', version: '1.0.0', type: 'module', os: ['darwin', 'linux'] };

const roots: string[] = [];
afterAll(() => stop());
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function writePackage(directory: string, manifest: object): Promise<string> {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'package.json'), JSON.stringify(manifest));
  await mkdir(join(directory, 'dist'), { recursive: true });
  await writeFile(join(directory, 'dist', 'index.js'), 'export {};\n');
  return join(directory, 'dist', 'index.js');
}

async function link(target: string, path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await symlink(relative(dirname(path), target), path, 'dir');
}

/** An application that declares `@neutral/runtime` (or nothing), installed in the given layout. */
async function application(layout: 'hoisted' | 'bun-isolated' | 'pnpm', declares = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-native-layout-')));
  roots.push(root);
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src', 'application.ts'), 'export {};\n');
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'neutral-application', type: 'module', ...(declares ? { dependencies: { '@neutral/runtime': '1.0.0' } } : {}),
  }));
  const modules = join(root, 'node_modules');
  let loader: string;
  if (layout === 'hoisted') {
    await writePackage(join(modules, '@neutral', 'runtime'), runtime);
    loader = await writePackage(join(modules, 'neutral-native'), native);
  } else {
    // Bun's isolated linker names store entries `<name>@<version>+<hash>`, with `+` for a scoped name's slash;
    // pnpm names them `<name>@<version>`, also with `+` for the slash. Each entry links its dependencies beside it.
    const store = join(modules, layout === 'pnpm' ? '.pnpm' : '.bun');
    const suffix = layout === 'pnpm' ? '' : '+3c5d0e1f2a4b6c7d';
    const runtimeEntry = join(store, `@neutral+runtime@1.0.0${suffix}`, 'node_modules');
    const nativeEntry = join(store, `neutral-native@1.0.0${suffix}`, 'node_modules');
    await writePackage(join(runtimeEntry, '@neutral', 'runtime'), runtime);
    loader = await writePackage(join(nativeEntry, 'neutral-native'), native);
    await link(join(nativeEntry, 'neutral-native'), join(runtimeEntry, 'neutral-native'));
    await link(join(runtimeEntry, '@neutral', 'runtime'), join(modules, '@neutral', 'runtime'));
  }
  return { root, entrypoint: join(root, 'src', 'application.ts'), loader };
}

/** A generated module that imports the loader by file URL, as the emitter writes a native external. */
async function generatedModule(root: string, loader: string) {
  const directory = join(root, '.archimancy', 'workflow');
  await mkdir(directory, { recursive: true });
  const source = join(directory, 'module-0.mjs');
  const text = `import ${JSON.stringify(pathToFileURL(loader).href)};\nexport {};\n`;
  await writeFile(source, text);
  return { workload: 'workflow:neutral-worker:module-0', source, importRoot: directory, allowedModuleFiles: [source],
    digest: `sha256:${createHash('sha256').update(text).digest('hex')}` };
}

describe('native loaders the generated module table may import', () => {
  for (const layout of ['hoisted', 'bun-isolated', 'pnpm'] as const) {
    it(`accepts a loader in the application's declared closure, installed ${layout}`, async () => {
      const { entrypoint, loader } = await application(layout);
      expect(isOwnedNativeRuntimeFile(entrypoint, loader)).toBe(true);
    });
  }

  it('refuses a loader the application reaches only through an undeclared package', async () => {
    const { entrypoint, loader } = await application('bun-isolated', false);
    expect(isOwnedNativeRuntimeFile(entrypoint, loader)).toBe(false);
  });

  it('admits the import in a generated module, and names the exact store path when it refuses one', async () => {
    const declared = await application('bun-isolated');
    await expect(assertLocalRuntimeEntrypointInParser({
      ...await generatedModule(declared.root, declared.loader), nativePackageOwner: declared.entrypoint,
    })).resolves.toBeUndefined();
    const undeclared = await application('bun-isolated', false);
    await expect(assertLocalRuntimeEntrypointInParser({
      ...await generatedModule(undeclared.root, undeclared.loader), nativePackageOwner: undeclared.entrypoint,
    })).rejects.toThrow(`LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED: workload=workflow:neutral-worker:module-0 specifier=${pathToFileURL(undeclared.loader).href.slice(0, 256)}`);
  });
});
