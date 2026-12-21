import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createCompilationObservation } from '@archimancy/compiler';
import { isIssuedLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { assertLocalRuntimeOutputReuseCurrent, createLocalRuntimeOutputReuseLifetime } from '../../compiler/src/pipeline/local-runtime-output-reuse.js';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';

const boundary = vi.hoisted(() => ({ parentEmission: 0, processes: 0, workloads: undefined as unknown, retention: false, retentionLimit: undefined as 'count' | 'inventory' | 'pin' | undefined, retentionOwner: undefined as ReturnType<typeof createLocalRuntimeOutputReuseLifetime> | undefined, changed: undefined as 'graphDigest' | 'sourcePlanDigest' | 'sourceBundleDigest' | 'expectedRuntimeSourceIdentity' | undefined })); // typecast: Test records a genuine returned workload object; never constructs a proof.
vi.mock('../../compiler/src/pipeline/index.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../compiler/src/pipeline/index.js')>();
  return { ...original, compileTypeKroComposition: () => { boundary.parentEmission++; throw new Error('PARENT_ARTIFACT_EMISSION_FORBIDDEN'); } };
});
vi.mock('../../compiler/src/pipeline/local-runtime-compiler-process.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../compiler/src/pipeline/local-runtime-compiler-process.js')>();
  return { ...original, async runIsolatedLocalRuntimeCompiler(...args: Parameters<typeof original.runIsolatedLocalRuntimeCompiler>) {
    boundary.processes++; const [input, ...rest] = args;
    return original.runIsolatedLocalRuntimeCompiler(boundary.changed ? { ...input, [boundary.changed]: 'sha256:' + 'f'.repeat(64), ...(boundary.changed === 'graphDigest' && input.graphFingerprint ? { graphFingerprint: { ...input.graphFingerprint, graphDigest: 'sha256:' + 'f'.repeat(64) } } : {}) } : input, ...rest);
  } };
});
vi.mock('@archimancy/compiler', async importOriginal => {
  const original = await importOriginal<typeof import('@archimancy/compiler')>();
  return { ...original, async compileApiLocalApplicationRuntime(...args: Parameters<typeof original.compileApiLocalApplicationRuntime>) {
    const input = args[0];
    // Test-only constructor injection exercises the real optional native branch.
    // The public issuer still leaves generation retention disabled.
    if (boundary.retention && !boundary.retentionOwner) boundary.retentionOwner = createLocalRuntimeOutputReuseLifetime(
      join(input.privateArtifactRoot, 'generation-placement'), 'eligible-http-and-query', {
        maximumGenerations: boundary.retentionLimit === 'count' ? 0 : 2, maximumStoredBytes: 512 * 1024 * 1024, maximumPins: boundary.retentionLimit === 'pin' ? 0 : 8,
        inventory: { maximumEntries: boundary.retentionLimit === 'inventory' ? 0 : 4096, maximumBytes: 256 * 1024 * 1024, maximumDepth: 64 },
      });
    const owner = boundary.retention && boundary.retentionOwner ? await boundary.retentionOwner : undefined;
    const result = await original.compileApiLocalApplicationRuntime(owner ? { ...input, outputReuseLifetime: owner } : input);
    boundary.workloads = result; return result;
  } };
});

function retainedOwner(): ReturnType<typeof createLocalRuntimeOutputReuseLifetime> | undefined { return boundary.retentionOwner; }

it('real source admission emits in the canonical child and retains parent nominal lowering, timings and source-update cache identity', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-api-compiler-handoff-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.native-compiler-handoff-'));
  const entrypoint = join(sourceRoot, 'app.ts');
  const authored = await readFile(resolve('packages/server/test/fixtures/local-native-source-update-app.ts'), 'utf8');
  boundary.parentEmission = 0; boundary.processes = 0; boundary.workloads = undefined;
  let ticks = 0; const timer = setInterval(() => { ticks++; }, 5);
  try {
    await writeFile(entrypoint, authored);
    const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'source-update-neutral',
      entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
      releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, environment: 'retained', genericSupervisorRecordPaths: [join(root, 'legacy.json')],
      localRuntimeCompilerHostPolicy: { heapMiB: 2048, timeoutMs: 120000 } });
    const observation = createCompilationObservation();
    const issued = await observation.run(() => issuer.issue('development'));
    expect(issued).toBeDefined(); expect(boundary.parentEmission).toBe(0); expect(boundary.processes).toBe(1);
    expect(isIssuedLocalRuntimeWorkloadContributions(boundary.workloads)).toBe(true);
    expect(ticks).toBeGreaterThan(5);
    const snapshot = observation.snapshot();
    expect(snapshot.compilerProcess?.observation?.state).toBe('complete');
    expect(snapshot.compilerProcess?.bundling.length).toBeGreaterThan(0);
    expect(snapshot.compilerProcess?.bundling.every(row => /^sha256:[a-f0-9]{64}$/u.test(row.outputPathDigest) && row.entryCount >= 1 && row.durationMs >= 0)).toBe(true);
    expect(snapshot.phases.some(row => row.phase === 'compile-emit')).toBe(true);
    const first = boundary.workloads;
    await issuer.issue('development'); expect(boundary.processes).toBe(1); expect(boundary.workloads).toBe(first);
    await writeFile(entrypoint, authored.replace('alpha-initial', 'alpha-updated'));
    await issuer.issue('development'); expect(boundary.processes).toBe(2); expect(boundary.workloads).not.toBe(first);
    expect(boundary.parentEmission).toBe(0);
  } finally { clearInterval(timer); await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 240000);

it.each(['proof', 'count', 'inventory', 'pin'] as const)('binds real native completion or keeps clean original paths for optional %s capacity', async mode => { // typecast: Fixed native capacity matrix; actual compiler child, not a receipt seam.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-api-generation-custody-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.native-generation-custody-'));
  const entrypoint = join(sourceRoot, 'app.ts');
  const authored = await readFile(resolve('packages/server/test/fixtures/local-native-source-update-app.ts'), 'utf8');
  const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'source-update-neutral',
    entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
    releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, environment: 'retained',
    genericSupervisorRecordPaths: [join(root, 'legacy.json')], localRuntimeCompilerHostPolicy: { heapMiB: 2048, timeoutMs: 120000 } });
  boundary.retention = true; boundary.retentionLimit = mode === 'proof' ? undefined : mode; boundary.retentionOwner = undefined; boundary.workloads = undefined;
  try {
    await writeFile(entrypoint, authored);
    await issuer.issue('development');
    const workloads = boundary.workloads;
    if (!isIssuedLocalRuntimeWorkloadContributions(workloads)) throw new Error('MISSING_GENUINE_NATIVE_WORKLOADS');
    await assertLocalRuntimeOutputReuseCurrent(workloads);
    const names = await readdir(join(root, 'runtime'));
    const emitted = workloads.processes[0]?.props.cwd;
    if (!emitted) throw new Error('MISSING_ORIGINAL_NATIVE_GENERATION');
    const generation = basename(emitted);
    expect(names).toContain(generation);
    expect(names.length).toBeLessThanOrEqual(2);
    // This new file is not an entrypoint, so only the joined whole-generation
    // pin can detect it. No copied proof, fake compiler result or AST extraction.
    await writeFile(join(root, 'runtime', generation, 'extra-asset'), 'changed', { mode: 0o600 });
    if (mode === 'proof') await expect(assertLocalRuntimeOutputReuseCurrent(workloads)).rejects.toThrow('INVENTORY_CHANGED');
    else {
      // Capacity fallback grants no retained comparison proof and keeps every
      // emitted process in its fresh generation rather than publication storage.
      const directory = join(root, 'runtime', generation);
      expect(workloads.processes.length).toBeGreaterThan(0);
      for (const process of workloads.processes) {
        expect(process.artifact.source.startsWith(directory + '/')).toBe(true);
        expect(process.props.cwd).toBe(directory);
      }
      await assertLocalRuntimeOutputReuseCurrent(workloads);
    }
  } finally {
    boundary.retention = false; boundary.retentionLimit = undefined;
    await issuer.close();
    const owner = retainedOwner(); if (owner) await (await owner).close();
    boundary.retentionOwner = undefined;
    await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true });
  }
}, 180000);

it.each(['graphDigest', 'sourcePlanDigest', 'sourceBundleDigest', 'expectedRuntimeSourceIdentity'] as const)('real child refuses changed %s instead of emitting under another selected source identity', async changed => { // typecast: Fixed neutral descriptor-key matrix, no caller dynamic lookup.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-api-compiler-refusal-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.native-compiler-refusal-'));
  const entrypoint = join(sourceRoot, 'app.ts');
  const authored = await readFile(resolve('packages/server/test/fixtures/local-native-source-update-app.ts'), 'utf8');
  boundary.changed = changed;
  try {
    await writeFile(entrypoint, authored);
    const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'source-update-neutral',
      entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
      releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, environment: 'retained', genericSupervisorRecordPaths: [join(root, 'legacy.json')] });
    const codes = { graphDigest: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH', sourcePlanDigest: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_PLAN_MISMATCH',
      sourceBundleDigest: 'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH', expectedRuntimeSourceIdentity: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_RUNTIME_SNAPSHOT_MISMATCH' };
    await expect(issuer.issue('development')).rejects.toThrow(codes[changed]);
  } finally { boundary.changed = undefined; await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 120000);
