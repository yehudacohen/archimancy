import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Artifacts, createArtifactStore, makeScopedArtifacts } from 'alchemy/Artifacts';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';
import type { ApplicationBuildSnapshot, ApplicationIncrementalBuildPlan } from '../src/application-build-incremental-plan.js';
vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const original = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports.
  const layer = await import('effect/Layer');
  return { ...original, AlchemyContextLive: layer.succeed(original.AlchemyContext, { dotAlchemy: 'inert-build-stack', dev: true, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({ loadConfigProvider: () => { throw new Error('No ambient build configuration'); } }));
import { ArchimancyBuild, type ArchimancyBuildOutput, archimancyBuildProvider } from '../src/application-build-resource.js';
import { withConfiguredApplicationAlchemyStack } from '../src/application-stack-runtime.js';
import { applicationAlchemyState } from '../src/state.js';
const snapshot: ApplicationBuildSnapshot = { globalFingerprint: 'fixture-compiler-and-options', closed: true,
  inputs: [{ id: 'query', fingerprint: 'body1', dependencies: [] }],
  targets: [{ id: 'gateway', fingerprint: 'contract', inputs: ['query'] }] };
const output: ArchimancyBuildOutput = { baselineReference: '00000000-0000-0000-0000-000000000001', artifactReference: '00000000-0000-0000-0000-000000000002' };
async function fixture(selectedOutput = output) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-build-resource-')));
  let failCompile = false, invalidatePrepared = false, discoveries = 0, commits = 0, missingOutput: string | undefined;
  let current = snapshot;
  const successful = new Map<string, ApplicationBuildSnapshot>();
  const plans: ApplicationIncrementalBuildPlan[] = [], previous: (ArchimancyBuildOutput | undefined)[] = [];
  const providers = () => archimancyBuildProvider({ prepare: async (props, before) => {
    discoveries++; previous.push(before);
    const prior = before === undefined ? undefined : successful.get(before.baselineReference);
    expect(props.entrypoint).toBe('/neutral/application.ts');
    return { current, ...(prior === undefined ? {} : { previous: prior }),
      verifiedOutputs: prior === undefined ? [] : current.targets.filter(target => target.id !== missingOutput).map(target => target.id),
      assertCurrent: async () => { if (invalidatePrepared) throw new Error('INPUT_CHANGED'); },
      compile: async plan => {
        plans.push(plan);
        if (failCompile) throw new Error('COMPILATION_FAILED');
        return { commit: async () => { commits++; successful.set(selectedOutput.baselineReference, current); return selectedOutput; } };
      } };
  } }, async () => {});
  const run = () => withConfiguredApplicationAlchemyStack({ name: 'outer-build-fixture', stage: 'local', providers: providers(),
    runtime: { state: applicationAlchemyState({ root }), configuration: ConfigProvider.fromUnknown({}), dev: true },
    assertCurrent: async () => {},
  }, stack => stack.apply(Effect.gen(function* () { return yield* ArchimancyBuild('build', { entrypoint: '/neutral/application.ts' }); })));
  return { root, run, plans, previous, discoveries: () => discoveries, commits: () => commits,
    fail: () => { failCompile = true; }, invalidate: () => { invalidatePrepared = true; },
    recover: () => { failCompile = false; invalidatePrepared = false; },
    select: (value: ApplicationBuildSnapshot) => { current = value; },
    loseOutput: (id: string) => { missingOutput = id; } };
}
it.each(['individual', 'shared'])('persists callback entries under the published gateway reference (%s)', async layout => {
  const digest = 'sha256:' + 'c'.repeat(64);
  const members = layout === 'individual'
    ? [{ memberId: 'query.neutral', path: 'gateway/members/run-123456789abc.mjs', digest }]
    : Array.from({ length: 75 }, (_, index) => ({ memberId: `query.neutral-${index}`, path: 'gateway/members.mjs',
      digest, exportName: 'member_' + index.toString(16).padStart(12, '0') }));
  const selected = { ...output, artifacts: [{ nodeId: 'gateway', reference: output.artifactReference,
    digest: 'sha256:' + 'a'.repeat(64), inputFingerprint: 'sha256:' + 'b'.repeat(64),
    members }] };
  const f = await fixture(selected);
  try {
    await expect(f.run()).resolves.toEqual(selected);
    await f.run();
    expect(f.previous[1]).toEqual(selected);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
it('does not persist a legacy callback-only fingerprint in the next Build row', async () => {
  const artifact = { nodeId: 'gateway', reference: output.artifactReference, digest: 'sha256:' + 'a'.repeat(64) };
  const old = { ...output, artifacts: [{ ...artifact, callbackFingerprint: 'sha256:' + 'b'.repeat(64) }] };
  const f = await fixture(old);
  try {
    await expect(f.run()).resolves.toEqual({ ...output, artifacts: [artifact] });
    await f.run();
    expect(f.previous[1]?.artifacts).toEqual([artifact]);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
it('rediscovers through a fresh Alchemy provider and reuses verified targets from prior successful state', async () => {
  const f = await fixture();
  try {
    expect(await f.run()).toEqual(output);
    expect(await f.run()).toEqual(output);
    expect(f.discoveries()).toBe(2);
    expect(f.plans.map(plan => plan.mode)).toEqual(['cold']);
    expect(f.plans.map(plan => plan.compileTargets)).toEqual([['gateway']]);
    expect(f.commits()).toBe(1);
    expect(f.previous).toEqual([undefined, output]);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
it('does not commit a new baseline after compilation or currentness fails', async () => {
  for (const cause of ['compile', 'currentness']) {
    const f = await fixture();
    try {
      await f.run();
      if (cause === 'compile') {
        f.select({ ...snapshot, inputs: [{ id: 'query', fingerprint: 'edit', dependencies: [] }] });
        f.fail();
      } else f.invalidate();
      await expect(f.run()).rejects.toThrow(cause === 'compile' ? 'COMPILATION_FAILED' : 'INPUT_CHANGED');
      expect(f.commits()).toBe(1);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  }
});
it('persists only entrypoint props and opaque output references, never private snapshots or bodies', async () => {
  const f = await fixture();
  try {
    await f.run();
    const directory = join(f.root, 'alchemy-state', 'outer-build-fixture', 'local');
    const text = (await Promise.all((await readdir(directory)).filter(name => name.endsWith('.json')).map(name => readFile(join(directory, name), 'utf8')))).join('\n');
    expect(text).toContain(output.baselineReference);
    expect(text).not.toContain('body1');
    expect(text).not.toContain('fixture-compiler-and-options');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('passes only the affected transitive target through the standard outer resource reconcile', async () => {
  const f = await fixture();
  const two: ApplicationBuildSnapshot = { ...snapshot,
    inputs: [{ id: 'helper', fingerprint: 'helper-v1', dependencies: [] },
      { id: 'alpha', fingerprint: 'body-a', dependencies: ['helper'] },
      { id: 'beta', fingerprint: 'body-b', dependencies: [] }],
    targets: [{ id: 'gateway.alpha', fingerprint: 'contract-a', inputs: ['alpha'] },
      { id: 'gateway.beta', fingerprint: 'contract-b', inputs: ['beta'] }] };
  try {
    f.select(two); await f.run();
    f.select({ ...two, inputs: two.inputs.map(input => input.id === 'helper' ? { ...input, fingerprint: 'helper-v2' } : input) });
    await f.run();
    expect(f.plans.map(plan => plan.compileTargets)).toEqual([['gateway.alpha', 'gateway.beta'], ['gateway.alpha']]);
    expect(f.plans[1]?.reuseTargets).toEqual(['gateway.beta']);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('reconciles a changed dependency snapshot, and rebuilds when an unchanged target loses its output', async () => {
  const f = await fixture();
  try {
    await f.run();
    f.select({ ...snapshot, inputs: [...snapshot.inputs, { id: 'unused', fingerprint: 'new-source', dependencies: [] }] });
    await f.run();
    expect(f.plans[1]).toMatchObject({ mode: 'unchanged', compileTargets: [], reuseTargets: ['gateway'] });
    await f.run();
    expect(f.commits()).toBe(2);
    f.loseOutput('gateway');
    await f.run();
    expect(f.plans[2]).toMatchObject({ mode: 'incremental', compileTargets: ['gateway'], reuseTargets: [] });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
it('retains the prior successful baseline after failure and compares against it during recovery', async () => {
  const f = await fixture();
  try {
    await f.run();
    f.select({ ...snapshot, inputs: snapshot.inputs.map(input => ({ ...input, fingerprint: 'changed-body' })) });
    f.fail(); await expect(f.run()).rejects.toThrow('COMPILATION_FAILED');
    expect(f.commits()).toBe(1);
    f.recover(); await f.run();
    expect(f.previous).toEqual([undefined, output, output]);
    expect(f.plans.map(plan => plan.compileTargets)).toEqual([['gateway'], ['gateway'], ['gateway']]);
    await f.run();
    expect(f.plans).toHaveLength(3);
    expect(f.commits()).toBe(2);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('joins in-flight discovery when a sibling interrupts outer planning', async () => {
  let enter: (() => void) | undefined, finish: (() => void) | undefined;
  const started = new Promise<void>(resolve => { enter = resolve; });
  const joined = new Promise<void>(resolve => { finish = resolve; });
  let retired = false, settled = false;
  const layer = archimancyBuildProvider({ prepare: async () => {
    enter?.(); await joined; retired = true;
    return { current: snapshot, verifiedOutputs: [], assertCurrent: async () => {},
      compile: async () => { throw new Error('UNEXPECTED_COMPILE_DURING_PLAN'); } };
  } }, async () => {});
  const operation = Effect.runPromise(Effect.gen(function* () {
    const provider = yield* ArchimancyBuild.Provider;
    const diff = provider.diff;
    if (!diff) throw new Error('BUILD_DIFF_REQUIRED');
    yield* Effect.all([
      diff({ id: 'build', fqn: 'outer::build', instanceId: 'neutral',
        olds: { entrypoint: '/neutral/application.ts' }, news: { entrypoint: '/neutral/application.ts' },
        output, oldBindings: [], newBindings: [] }),
      Effect.tryPromise({ try: async () => { await started; throw new Error('SIBLING_PLAN_FAILED'); },
        catch: cause => cause instanceof Error ? cause : new Error('UNEXPECTED_SIBLING_FAILURE') }),
    ], { concurrency: 'unbounded' });
  }).pipe(Effect.provideService(Artifacts, makeScopedArtifacts(createArtifactStore(), 'outer::build')), Effect.provide(layer)))
    .finally(() => { settled = true; });
  operation.catch(() => {});
  try {
    await started;
    await new Promise<void>(resolve => { setImmediate(resolve); });
    expect(settled).toBe(false);
    finish?.();
    await expect(operation).rejects.toThrow('SIBLING_PLAN_FAILED');
    expect(retired).toBe(true);
  } finally { finish?.(); await operation.catch(() => {}); }
});
