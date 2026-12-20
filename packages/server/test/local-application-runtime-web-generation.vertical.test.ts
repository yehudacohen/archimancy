import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createCompilationObservation, type LocalRuntimePreflightHostPolicy } from '@archimancy/compiler';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { afterEach, expect, it, vi } from 'vitest';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';

// Controlled interleaving of the real capture boundary: the wrapped capture
// returns the actual observation and then lets the test publish another build
// generation, as an asynchronous rebuild would between independent reads.
const capture = vi.hoisted(() => {
  const state: { calls: number; after?: ((call: number) => Promise<void>) | undefined } = { calls: 0 };
  return state;
});
type RuntimeInput = Parameters<typeof import('@archimancy/compiler').compileApiLocalApplicationRuntime>[0];
type Workloads = Awaited<ReturnType<typeof import('@archimancy/compiler').compileApiLocalApplicationRuntime>>;
type ParserArguments = Parameters<typeof import('../../compiler/src/pipeline/local-runtime-preflight-process.js').runIsolatedLocalRuntimePreflight>;
const parser = vi.hoisted((): { calls: { source: string; policy: ParserArguments[1]; frozen: boolean }[] } => ({ calls: [] }));
const compiled = vi.hoisted((): {
  results: { workloads: Workloads; parserCalls: number }[];
  after?: ((input: RuntimeInput, workloads: Workloads) => Promise<void>) | undefined;
} => ({ results: [] }));
vi.mock('../../compiler/src/pipeline/local-runtime-preflight-process.js', async importOriginal => {
  const original = await importOriginal<typeof import('../../compiler/src/pipeline/local-runtime-preflight-process.js')>();
  return { ...original, async runIsolatedLocalRuntimePreflight(...args: ParserArguments) {
    parser.calls.push({ source: args[0].source, policy: args[1], frozen: Object.isFrozen(args[1]) });
    return original.runIsolatedLocalRuntimePreflight(...args);
  } };
});
vi.mock('@archimancy/compiler', async importOriginal => {
  const original = await importOriginal<typeof import('@archimancy/compiler')>();
  return { ...original, async compileApiLocalApplicationRuntime(input: RuntimeInput) {
    const workloads = await original.compileApiLocalApplicationRuntime(input);
    compiled.results.push({ workloads, parserCalls: parser.calls.length });
    await compiled.after?.(input, workloads);
    return workloads;
  } };
});
vi.mock('../../compiler/src/application-host/local-web-artifact.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../compiler/src/application-host/local-web-artifact.js')>();
  return { ...original, captureLocalApplicationWebArtifact: async (entrypoint: string) => {
    const captured = await original.captureLocalApplicationWebArtifact(entrypoint);
    capture.calls += 1;
    await capture.after?.(capture.calls);
    return captured;
  } };
});
afterEach(() => {
  capture.calls = 0; capture.after = undefined;
  parser.calls.length = 0; compiled.results.length = 0; compiled.after = undefined;
});

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const generation = (name: string) => `export const builtWebGeneration = ${JSON.stringify(name)};`;

function expectCacheDecision(observation: ReturnType<typeof createCompilationObservation>, hit: boolean) {
  expect(observation.snapshot().phases.filter(value => value.phase === 'cache-hit' || value.phase === 'cache-miss')
    .map(value => ({ phase: value.phase, calls: value.calls, active: value.active, failures: value.failures })))
    .toEqual([{ phase: hit ? 'cache-hit' : 'cache-miss', calls: 1, active: 0, failures: 0 }]);
}

async function fixture(name: string, localRuntimePreflightHostPolicy?: LocalRuntimePreflightHostPolicy) {
  const root = await realpath(await mkdtemp(join(tmpdir(), `archimancy-api-web-generation-${name}-`)));
  const sourceRoot = await mkdtemp(resolve(`packages/e2e/test/fixtures/.api-web-generation-${name}-`));
  const entrypoint = join(sourceRoot, 'app.ts');
  // Genuine authored provider callbacks remain captured through discovery. The
  // old IdentityProvider.from fixture is not a native private constructor.
  const authored = await readFile(resolve('packages/server/test/fixtures/local-native-source-update-app.ts'), 'utf8');
  const host = "const host = ApplicationHost.managed({ name: 'neutral-web-generation-host' });\napplication.provide(ApplicationHost, host);\n";
  await writeFile(entrypoint, authored.replace("app('source-update-neutral')", "app('native-http-application')")
    .replace('import { app, Database,', 'import { app, ApplicationHost, Database,')
    .replace("application.profile('local',", host + "application.profile('local',")
    .replace('profile => { profile.provide(TransactionalDatabase, primary);', 'profile => { profile.provide(ApplicationHost, host); profile.provide(TransactionalDatabase, primary);'));
  const publish = async (code: string, sidecar?: string) => {
    const file = join(sourceRoot, '.output/server/index.mjs');
    await mkdir(dirname(file), { recursive: true });
    await mkdir(join(sourceRoot, '.archimancy/web-artifacts'), { recursive: true });
    await writeFile(file, code);
    const artifacts = [{ path: 'server/index.mjs', bytes: Buffer.byteLength(code), digest: sha(code) }];
    if (sidecar !== undefined) {
      await writeFile(join(sourceRoot, '.output/server/config.json'), sidecar);
      artifacts.push({ path: 'server/config.json', bytes: Buffer.byteLength(sidecar), digest: sha(sidecar) });
    }
    await writeFile(join(sourceRoot, '.archimancy/web-artifacts/server.json'), JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol,
      apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'app.ts', output: '.output', target: 'server',
      entrypoint: 'server/index.mjs', artifacts, digest: `sha256:${sha(JSON.stringify(artifacts))}`,
    }));
  };
  const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'native-http-application',
    entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
    releasedSnapshotRoot: join(root, 'released-v071'), configurationEnvironment: {}, environment: 'fresh', ...(localRuntimePreflightHostPolicy ? { localRuntimePreflightHostPolicy } : {}),
    genericSupervisorRecordPaths: [join(root, 'legacy-state.json')] });
  const emittedGeneration = async (observation = createCompilationObservation()) => {
    const issued = await observation.run(() => issuer.issue('development'));
    const host = issued?.compilerExecution?.workloads?.processes.find(process => process.props.environmentNames.includes('HOST'));
    if (!host) throw new Error('Missing API-issued built web workload');
    return readFile(join(dirname(host.artifact.source), 'context/server/index.mjs'), 'utf8');
  };
  const cleanup = async () => {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  };
  const unpublish = () => unlink(join(sourceRoot, '.archimancy/web-artifacts/server.json'));
  return { publish, unpublish, issuer, emittedGeneration, cleanup };
}

it('never caches a web generation captured after the issuer keyed another generation', async () => {
  const { publish, issuer, emittedGeneration, cleanup } = await fixture('issuer');
  try {
    await publish(generation('A'));
    // The issuer keys on A; B is published before the compiler observes sources.
    capture.after = async (call) => { if (call === 1) await publish(generation('B')); };
    const refused = createCompilationObservation();
    await expect(refused.run(() => issuer.issue('development'))).rejects.toThrow('LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_RUNTIME_SNAPSHOT_MISMATCH');
    expect(refused.snapshot().state).toBe('failed');
    capture.after = undefined;
    // The source returns to A: A's key must compile A, never reuse a B result.
    await publish(generation('A'));
    const firstSource = createCompilationObservation();
    expect(await emittedGeneration(firstSource)).toBe(generation('A'));
    expect(firstSource.snapshot().state).toBe('complete');
    expectCacheDecision(firstSource, false);
    await publish(generation('B'));
    const changedSource = createCompilationObservation();
    expect(await emittedGeneration(changedSource)).toBe(generation('B'));
    expect(changedSource.snapshot().state).toBe('complete');
    expectCacheDecision(changedSource, false);
  } finally { await cleanup(); }
}, 120_000);

it('emits exactly the captured web snapshot that defined the compilation key', async () => {
  const { publish, emittedGeneration, cleanup, issuer } = await fixture('emitter');
  try {
    await publish(generation('A'));
    // Compiler keys on A, then B is published and A restored before the final
    // observation: an independent emitter capture would package B under A.
    capture.after = async (call) => {
      if (call === 2) await publish(generation('B'));
      if (call === 3) await publish(generation('A'));
    };
    const refused = createCompilationObservation();
    await expect(refused.run(() => issuer.issue('development'))).rejects.toThrow('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_RUNTIME_SNAPSHOT_MISMATCH');
    expect(refused.snapshot().state).toBe('failed');
    capture.after = undefined;
    // The child detects B before the old third parent observation would restore
    // A. Restore it explicitly and prove the refused A key never cached B.
    await publish(generation('A'));
    expect(await emittedGeneration()).toBe(generation('A'));
  } finally { await cleanup(); }
}, 120_000);

it('refuses a withdrawn web snapshot at the child runtime snapshot check', async () => {
  const { publish, unpublish, issuer, cleanup } = await fixture('unconsumed');
  try {
    await publish(generation('A'));
    // The parent snapshot holds A. Withdrawal now refuses at the child source
    // check before it can emit an unconsumed/replacement generation.
    capture.after = async (call) => { if (call === 2) await unpublish(); };
    const refused = createCompilationObservation();
    await expect(refused.run(() => issuer.issue('development'))).rejects.toThrow(
      'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_RUNTIME_SNAPSHOT_MISMATCH');
    expect(refused.snapshot().state).toBe('failed');
  } finally { await cleanup(); }
}, 120_000);

it('refuses a changed captured JSON sidecar on genuine public issuer cache replay', async () => {
  const { publish, issuer, cleanup } = await fixture('sidecar');
  try {
    await publish(generation('A'), '{"value":"original"}');
    const firstIssue = createCompilationObservation();
    const initial = await firstIssue.run(() => issuer.issue('development'));
    expect(firstIssue.snapshot().state).toBe('complete');
    expectCacheDecision(firstIssue, false);
    const host = initial?.compilerExecution?.workloads?.processes.find(process => process.props.environmentNames.includes('HOST'));
    if (!host) throw new Error('Missing genuine captured host');
    const unchanged = createCompilationObservation();
    expect((await unchanged.run(() => issuer.issue('development')))?.compilerExecution?.workloads).toBe(initial?.compilerExecution?.workloads);
    expect(unchanged.snapshot().state).toBe('complete');
    expectCacheDecision(unchanged, true);
    const sidecar = join(dirname(host.artifact.source), 'context/server/config.json');
    await writeFile(sidecar, '{"value":"tampered"}');
    const tamperedReplay = createCompilationObservation();
    await expect(tamperedReplay.run(() => issuer.issue('development'))).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
    expect(tamperedReplay.snapshot().state).toBe('failed');
    expectCacheDecision(tamperedReplay, true);
    expect(tamperedReplay.snapshot().phases.find(value => value.phase === 'cache-revalidation'))
      .toMatchObject({ calls: 1, active: 0, failures: 1 });
    expect(await readFile(sidecar, 'utf8')).toBe('{"value":"tampered"}');
  } finally { await cleanup(); }
}, 120_000);

it('omits duplicate cold parsing, fully checks cached replay and retains the captured supplier host policy', async () => {
  const selected = { heapMiB: 1536, timeoutMs: 90_000 };
  const callerPolicy = { ...selected };
  const { publish, issuer, cleanup } = await fixture('parser-policy', callerPolicy);
  // A host constructor has captured this policy before asynchronous discovery.
  callerPolicy.heapMiB = 3072;
  callerPolicy.timeoutMs = 120_000;
  try {
    await publish(generation('policy'));
    const coldObservation = createCompilationObservation();
    const initial = await coldObservation.run(() => issuer.issue('development'));
    const result = compiled.results[0];
    if (!result || !initial?.compilerExecution?.workloads) throw new Error('Missing genuine cold runtime compilation');
    expect(compiled.results).toHaveLength(1);
    expect(result.parserCalls).toBeGreaterThan(0);
    // The wrapper records the count immediately after actual compilation,
    // before the issuer's final check. No source parser launches may follow it.
    expect(parser.calls).toHaveLength(result.parserCalls);
    expectCacheDecision(coldObservation, false);
    expect(initial.compilerExecution.workloads).toBe(result.workloads);
    expect(parser.calls.every(call => call.frozen)).toBe(true);
    for (const call of parser.calls) expect(call.policy).toEqual(selected);
    const host = result.workloads.processes.find(process => process.props.environmentNames.includes('HOST'));
    if (!host) throw new Error('Missing genuine emitted host');
    const countAfterCold = parser.calls.length;
    const replayObservation = createCompilationObservation();
    const replay = await replayObservation.run(() => issuer.issue('development'));
    expectCacheDecision(replayObservation, true);
    expect(compiled.results).toHaveLength(1);
    expect(replay?.compilerExecution?.workloads).toBe(result.workloads);
    const replayCalls = parser.calls.slice(countAfterCold);
    expect(replayCalls.length).toBeGreaterThan(0);
    expect(replayCalls.some(call => call.source === host.artifact.source)).toBe(true);
    expect(replayCalls.some(call => call.source === join(dirname(host.artifact.source), 'context/server/index.mjs'))).toBe(true);
    for (const call of replayCalls) expect(call.policy).toEqual(selected);
  } finally { await cleanup(); }
}, 120_000);

it.each(['generated-js', 'captured-sidecar'])('refuses %s changed after real cold compilation before final issue without repair', async member => {
  const { publish, issuer, cleanup } = await fixture(`cold-integrity-${member}`);
  let changedPath: string | undefined;
  let changedBytes: string | undefined;
  let issued: Awaited<ReturnType<typeof issuer.issue>> | undefined;
  try {
    await publish(generation('cold-integrity'), '{"value":"original"}');
    compiled.after = async (_input, workloads) => {
      const host = workloads.processes.find(process => process.props.environmentNames.includes('HOST'));
      if (!host) throw new Error('Missing genuine emitted host');
      changedPath = member === 'generated-js' ? host.artifact.source : join(dirname(host.artifact.source), 'context/server/config.json');
      changedBytes = member === 'generated-js'
        ? (await readFile(changedPath, 'utf8')) + '\n// neutral post-compile mutation\n'
        : '{"value":"changed-after-compile"}';
      await writeFile(changedPath, changedBytes);
    };
    const observation = createCompilationObservation();
    await expect(observation.run(async () => { issued = await issuer.issue('development'); }))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
    expect(issued).toBeUndefined();
    expect(observation.snapshot().state).toBe('failed');
    expectCacheDecision(observation, false);
    expect(observation.snapshot().phases.find(value => value.phase === 'cache-revalidation'))
      .toMatchObject({ calls: 1, active: 0, failures: 1 });
    const result = compiled.results[0];
    if (!result || changedPath === undefined || changedBytes === undefined) throw new Error('Missing actual post-compile mutation');
    expect(compiled.results).toHaveLength(1);
    expect(parser.calls).toHaveLength(result.parserCalls);
    expect(await readFile(changedPath, 'utf8')).toBe(changedBytes);
  } finally { await cleanup(); }
}, 120_000);
