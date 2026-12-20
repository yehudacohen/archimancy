import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const sourceRoot = resolve(import.meta.dirname, '..');
const root = resolve(process.env.ARCHIMANCY_CLOSURE_ROOT ?? sourceRoot);
const require = createRequire(import.meta.url);
const readJson = async (path) => JSON.parse((await readFile(path, 'utf8')).replace(/,\s*([}\]])/g, '$1'));
const packageRoot = (entry, expectedName) => {
  let current = dirname(entry);
  while (current !== dirname(current)) {
    const manifestPath = resolve(current, 'package.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (!expectedName || manifest.name === expectedName) return { root: current, manifest };
    }
    current = dirname(current);
  }
  throw new Error(`Could not locate package root for ${expectedName}`);
};
const locate = (name, paths) => {
  try { return packageRoot(require.resolve(name, { paths })); } catch (error) {
    for (const path of paths) {
      const manifestPath = resolve(path, name, 'package.json');
      if (existsSync(manifestPath)) return { root: dirname(manifestPath), manifest: JSON.parse(readFileSync(manifestPath, 'utf8')) };
    }
    throw error;
  }
};
const lock = await readJson(resolve(root, 'bun.lock'));
const sourceManifestPath = resolve(sourceRoot, 'packages/tanstack-start/package.json');
const sourceManifest = existsSync(sourceManifestPath) ? await readJson(sourceManifestPath) : null;
const installed = locate('@archimancy/tanstack-start', [resolve(root, 'node_modules'), root]);
const manifest = existsSync(resolve(root, 'packages/tanstack-start/package.json'))
  ? await readJson(resolve(root, 'packages/tanstack-start/package.json')) : installed.manifest;
const tanstackWorkspace = lock.workspaces?.['packages/tanstack-start'];
if (manifest.dependencies?.srvx !== '1.0.4' || manifest.dependencies?.zod !== '4.4.3') throw new Error('TanStack Start must own srvx@1.0.4 and zod@4.4.3');
if (tanstackWorkspace?.dependencies?.srvx !== '1.0.4' || tanstackWorkspace?.dependencies?.zod !== '4.4.3') throw new Error('Frozen lock workspace must retain the direct compatible closure');
const srvxLock = lock.packages?.srvx;
const nitroSrvxLock = lock.packages?.['nitro/srvx'];
if (srvxLock?.[0] !== 'srvx@1.0.4' || nitroSrvxLock?.[0] !== 'srvx@0.11.22') throw new Error('Frozen lock graph must keep srvx@1.0.4 alongside nitro srvx@0.11.22');
const nitro = locate('nitro', [installed.root, root]);
const h3 = locate('h3', [nitro.root, installed.root, root]);
const srvx = locate('srvx', [installed.root, root]);
const zod4Lock = lock.packages?.['packages/tanstack-start/zod'];
if (zod4Lock?.[0] !== 'zod@4.4.3') throw new Error('Frozen lock must retain TanStack Start zod@4.4.3 ownership');
const storeManifest = (version) => {
  const path = resolve(root, `node_modules/.bun/zod@${version}/node_modules/zod/package.json`);
  return JSON.parse(readFileSync(path, 'utf8'));
};
const tanstackZod = storeManifest('4.4.3');
const rootZod = storeManifest('3.25.76');
if (!h3.manifest.version.startsWith('2.0.1-rc.')) throw new Error(`Unexpected h3 version: ${h3.manifest.version}`);
if (!srvx.manifest.exports?.['./body-limit']) throw new Error(`Resolved srvx@${srvx.manifest.version} lacks ./body-limit`);
if (!tanstackZod.version.startsWith('4.')) throw new Error(`TanStack Start lock resolved zod ${tanstackZod.version}`);
if (!rootZod.version.startsWith('3.')) throw new Error(`Retained root consumer resolved zod ${rootZod.version}`);
// static-import-exception: inspect the exact h3 resolved from the checked consumer/Nitro closure, not the checker host's package instance.
await import(require.resolve('h3', { paths: [nitro.root, installed.root, root] }));
// static-import-exception: load body-limit from the validated consumer srvx realm rather than ambient checker resolution.
await import(require.resolve('srvx/body-limit', { paths: [installed.root, root] }));
const h3Source = await readFile(resolve(h3.root, h3.manifest.module ?? 'dist/h3.mjs'), 'utf8').catch(() => '');
console.log(JSON.stringify({ frozen: true, sourceManifest: sourceManifest?.version ?? manifest.version, h3: h3.manifest.version, srvx: srvx.manifest.version, bodyLimitExport: true, h3ImportsBodyLimit: h3Source.includes('srvx/body-limit'), tanstackZod: tanstackZod.version, retainedRootZod: rootZod.version, retainedNitroSrvx: nitroSrvxLock[0] }, null, 2));
