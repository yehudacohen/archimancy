import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { compilerExecutionUnitDigestForApi } from '../src/bundling/compiler-execution-unit.js';
import { localDevRuntimeFootprintRoots } from '../src/pipeline/local-dev-runtime-footprint-roots.js';
import { prepareCachedCompilerResultForStore, restoreCachedCompilerResult } from '../src/pipeline/local-compiled-generation-cache-footprint.js';
import {
  assertLocalRuntimeCompilerGenerationCompletion,
  isIssuedLocalRuntimeCompilerEmissionResult,
  issueVerifiedCachedLocalRuntimeCompilerResult,
  localRuntimeCompilerEmissionInput,
  localRuntimeCompilerGenerationCompletion,
  snapshotLocalRuntimeCompilerEmissionDescriptor,
  snapshotLocalRuntimeCompilerEmissionResult,
} from '../src/pipeline/local-runtime-compiler-process.js';

const sha = (value: string | Buffer) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const hex = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

async function fixture(run: (ctx: {
  readonly root: string;
  readonly entrypoint: string;
  readonly externalFile: string;
  readonly outDirA: string;
  readonly outDirB: string;
  readonly discoveryA: string;
  readonly discoveryB: string;
  readonly baseRoots: readonly string[];
  readonly sealDigest: string;
  readonly apiA: { readonly apiURL: string; readonly apiDigest: string; readonly currentnessDigest: string };
  readonly apiB: { readonly apiURL: string; readonly apiDigest: string; readonly currentnessDigest: string };
  makeCompiled: (options?: {
    readonly ownedToolchain?: boolean;
    readonly outDir?: string;
    readonly discovery?: string;
    readonly api?: { readonly apiURL: string; readonly apiDigest: string; readonly currentnessDigest: string };
  }) => Promise<ReturnType<typeof snapshotLocalRuntimeCompilerEmissionResult>>;
}) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-warm-cache-footprint-')));
  try {
    const appDir = join(root, 'app');
    const outDirA = join(root, 'a-state', 'runtime', `${'a'.repeat(64)}-11111111-1111-4111-8111-111111111111`);
    const outDirB = join(root, 'z-state', 'runtime', `${'a'.repeat(64)}-22222222-2222-4222-8222-222222222222`);
    const discoveryA = join(root, 'a-state', 'runtime', `${'b'.repeat(64)}-11111111-1111-4111-8111-111111111111`);
    const discoveryB = join(root, 'z-state', 'runtime', `${'b'.repeat(64)}-22222222-2222-4222-8222-222222222222`);
    for (const dir of [appDir, outDirA, outDirB, discoveryA, discoveryB]) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
    }
    const entrypoint = join(appDir, 'application.ts');
    const externalFile = join(appDir, 'helper.mjs');
    await writeFile(entrypoint, 'export const neutral = 1;\n', { mode: 0o600 });
    await writeFile(externalFile, 'export const helper = 42;\n', { mode: 0o600 });
    const baseRoots = await localDevRuntimeFootprintRoots(dirname(entrypoint));
    const sealDigest = sha('compiler-unit-seal');
    const apiDigest = sha('esbuild-api-bytes');
    const apiA = { apiURL: pathToFileURL(join(root, 'a-state', 'compiler-toolchain', 'object-1', 'main.js')).href, apiDigest, currentnessDigest: sha('lease-a') };
    const apiB = { apiURL: pathToFileURL(join(root, 'z-state', 'compiler-toolchain', 'object-2', 'main.js')).href, apiDigest, currentnessDigest: sha('lease-b') };

    const makeCompiled = async (options?: {
      readonly ownedToolchain?: boolean;
      readonly outDir?: string;
      readonly discovery?: string;
      readonly api?: { readonly apiURL: string; readonly apiDigest: string; readonly currentnessDigest: string };
    }) => {
      const outDir = options?.outDir ?? outDirA;
      const discovery = options?.discovery ?? discoveryA;
      const api = options?.ownedToolchain ? (options.api ?? apiA) : undefined;
      const info = await stat(externalFile);
      const manifestDigest = sha('unit-manifest');
      const layoutDigest = sha('unit-layout');
      const tupleDigest = sha('unit-tuple');
      const digest = compilerExecutionUnitDigestForApi({ manifestDigest, layoutDigest, tupleDigest }, sealDigest, api);
      const roots = [...new Set([...baseRoots, discovery])].sort();
      return snapshotLocalRuntimeCompilerEmissionResult({
        manifestJsonPath: join(outDir, 'typekro', 'typekro-composition.json'),
        manifestDigest: sha('manifest'),
        consumedWeb: false,
        privateConfigurationFiles: [{ path: join(outDir, 'private-configuration', 'config.json'), digest: sha('cfg') }],
        privateCredentialRegistrations: [],
        capturedHostMembers: [],
        resourceAuthority: { source: join(outDir, 'local-resource-authority.mjs'), digest: sha('auth') },
        compilerUnitSealDigest: sealDigest,
        runtimeFootprint: {
          state: 'complete',
          sourceBundleDigest: sha('source-bundle'),
          bundleURL: pathToFileURL(join(discovery, 'discovery-1234', 'entrypoint.mjs')).href,
          roots,
          compilerUnit: { digest, manifestDigest, layoutDigest, tupleDigest, files: 12 },
          baseline: {
            tuple: '["22.0.0"]',
            imports: [{ path: pathToFileURL(externalFile).href, kind: 'import-statement', external: true }],
            files: [{
              path: externalFile,
              realPath: externalFile,
              before: {
                dev: info.dev, ino: info.ino, mode: info.mode, uid: info.uid, gid: info.gid,
                nlink: info.nlink, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs,
              },
              digest: hex('export const helper = 42;\n'),
            }],
          },
          resolutions: [],
          hostEntrypoint: externalFile,
        },
      });
    };

    await run({ root, entrypoint, externalFile, outDirA, outDirB, discoveryA, discoveryB, baseRoots, sealDigest, apiA, apiB, makeCompiled });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('relocates warm footprint across state roots and rebinds owned-toolchain compilerUnit leases deterministically', async () => {
  await fixture(async ({ entrypoint, outDirA, outDirB, discoveryA, discoveryB, sealDigest, apiA, apiB, makeCompiled }) => {
    const compiledA = await makeCompiled({ ownedToolchain: true, outDir: outDirA, discovery: discoveryA, api: apiA });
    const compiledB = await makeCompiled({ ownedToolchain: true, outDir: outDirB, discovery: discoveryB, api: apiB });
    const storedA = await prepareCachedCompilerResultForStore(compiledA, {
      outDir: outDirA, captureRuntimeFootprint: true, entrypoint, discoveryRootDirectory: discoveryA, ownedToolchain: true, toolchainApi: apiA,
    });
    const storedB = await prepareCachedCompilerResultForStore(compiledB, {
      outDir: outDirB, captureRuntimeFootprint: true, entrypoint, discoveryRootDirectory: discoveryB, ownedToolchain: true, toolchainApi: apiB,
    });
    expect(storedA).toBeDefined();
    // Independent roots and toolchain leases serialize to the exact same cache header.
    expect(JSON.stringify(storedA)).toBe(JSON.stringify(storedB));

    const restored = await restoreCachedCompilerResult(storedA, {
      outDir: outDirB, captureRuntimeFootprint: true, entrypoint, discoveryRootDirectory: discoveryB, ownedToolchain: true, toolchainApi: apiB,
    });
    expect(restored.manifestJsonPath).toBe(join(outDirB, 'typekro', 'typekro-composition.json'));
    expect(restored.privateConfigurationFiles[0]?.path).toBe(join(outDirB, 'private-configuration', 'config.json'));
    expect(restored.resourceAuthority?.source).toBe(join(outDirB, 'local-resource-authority.mjs'));
    expect(restored.runtimeFootprint?.state).toBe('complete');
    if (restored.runtimeFootprint?.state !== 'complete' || !restored.runtimeFootprint.compilerUnit) throw new Error('Expected complete footprint');
    expect(restored.runtimeFootprint.roots).toContain(discoveryB);
    expect(restored.runtimeFootprint.roots).not.toContain(discoveryA);
    expect(restored.runtimeFootprint.bundleURL).toBe(pathToFileURL(join(discoveryB, 'discovery', 'entrypoint.mjs')).href);
    expect(restored.runtimeFootprint.compilerUnit.digest).toBe(
      compilerExecutionUnitDigestForApi(restored.runtimeFootprint.compilerUnit, sealDigest, apiB),
    );
  });
});

test('re-verifies stat-drifted external files by SHA-256 and refuses real content or API drift', async () => {
  await fixture(async ({ entrypoint, externalFile, outDirA, outDirB, discoveryA, discoveryB, apiA, apiB, makeCompiled }) => {
    const compiled = await makeCompiled({ ownedToolchain: true, outDir: outDirA, discovery: discoveryA, api: apiA });
    const stored = await prepareCachedCompilerResultForStore(compiled, {
      outDir: outDirA, captureRuntimeFootprint: true, entrypoint, discoveryRootDirectory: discoveryA, ownedToolchain: true, toolchainApi: apiA,
    });
    // Touch mtime without changing bytes -> accepted with refreshed stat snapshot.
    const future = new Date(Date.now() + 60_000);
    await utimes(externalFile, future, future);
    const updatedInfo = await stat(externalFile);
    const restored = await restoreCachedCompilerResult(stored, {
      outDir: outDirB, captureRuntimeFootprint: true, entrypoint, discoveryRootDirectory: discoveryB, ownedToolchain: true, toolchainApi: apiB,
    });
    if (restored.runtimeFootprint?.state !== 'complete') throw new Error('Expected complete footprint');
    expect(restored.runtimeFootprint.baseline.files[0]?.before.mtimeMs).toBe(updatedInfo.mtimeMs);

    // Different owned API digest -> source changed.
    await expect(restoreCachedCompilerResult(stored, {
      outDir: outDirB, captureRuntimeFootprint: true, entrypoint, discoveryRootDirectory: discoveryB,
      ownedToolchain: true, toolchainApi: { ...apiB, apiDigest: sha('different-api') },
    })).rejects.toThrow('LOCAL_COMPILE_CACHE_SOURCE_CHANGED');

    // Mutated external file bytes -> source changed.
    await writeFile(externalFile, 'export const helper = 99;\n', { mode: 0o600 });
    await expect(restoreCachedCompilerResult(stored, {
      outDir: outDirB, captureRuntimeFootprint: true, entrypoint, discoveryRootDirectory: discoveryB, ownedToolchain: true, toolchainApi: apiB,
    })).rejects.toThrow('LOCAL_COMPILE_CACHE_SOURCE_CHANGED');
  });
});

test('refuses tampered cached compilerUnit seal and issues nominal completion for verified hits', async () => {
  await fixture(async ({ entrypoint, outDirA, outDirB, discoveryA, discoveryB, apiA, apiB, makeCompiled }) => {
    const compiled = await makeCompiled({ ownedToolchain: true, outDir: outDirA, discovery: discoveryA, api: apiA });
    const stored = await prepareCachedCompilerResultForStore(compiled, {
      outDir: outDirA, captureRuntimeFootprint: true, entrypoint, discoveryRootDirectory: discoveryA, ownedToolchain: true, toolchainApi: apiA,
    });
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
      throw new Error('Expected stored cached compiler result object.');
    }
    const tampered = { ...structuredClone(stored), compilerUnitSealDigest: sha('forged-seal') };
    await expect(restoreCachedCompilerResult(tampered, {
      outDir: outDirB, captureRuntimeFootprint: true, entrypoint, discoveryRootDirectory: discoveryB, ownedToolchain: true, toolchainApi: apiB,
    })).rejects.toThrow('LOCAL_COMPILE_CACHE_ENTRY_CORRUPT');

    const restored = await restoreCachedCompilerResult(stored, {
      outDir: outDirB, captureRuntimeFootprint: true, entrypoint, discoveryRootDirectory: discoveryB, ownedToolchain: true, toolchainApi: apiB,
    });
    const descriptor = snapshotLocalRuntimeCompilerEmissionDescriptor({
      entrypoint,
      compositionName: 'composition',
      profile: 'local',
      outDir: outDirB,
      captureRuntimeFootprint: true,
      requireRootQueryBaseline: true,
      sourceBundleDigest: sha('source-bundle'),
      graphDigest: sha('graph'),
      sourcePlanDigest: sha('plan'),
      requirementsDigest: sha('reqs'),
      expectedRuntimeSourceIdentity: sha('runtime-sources'),
      retainedOutputBudgetBytes: 64 * 1024 * 1024,
      configurationEnvironment: {},
      privateConfiguration: [],
      privateCredentialMetadata: [],
      localResourceAuthorityModule: entrypoint,
    });
    expect(isIssuedLocalRuntimeCompilerEmissionResult(restored)).toBe(false);
    const issued = issueVerifiedCachedLocalRuntimeCompilerResult(descriptor, restored);
    expect(isIssuedLocalRuntimeCompilerEmissionResult(issued)).toBe(true);
    const completion = localRuntimeCompilerGenerationCompletion(issued);
    assertLocalRuntimeCompilerGenerationCompletion(completion, outDirB);
    expect(localRuntimeCompilerEmissionInput(issued)).toBe(descriptor);
  });
});
