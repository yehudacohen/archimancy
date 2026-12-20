// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Inert native selection gate: actual nominal requirements, selected authority
// and workload lowering. Observers are explicit bounded test seams except the
// labelled private-file case. No discovery/compiler/application/provider runs.
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { issueSelectedApplicationImplementationExecution } from '@archimancy/deployment-compiler/implementation-contributions';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { assertLocalProtectedCredentialSource, captureLocalProtectedCredentialSource } from '@archimancy/deployment-alchemy/local-postgres';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { captureLocalNativeQuerySelectionGuard } from '../src/local-native-compiler-issuer.js';
import { assertLocalNativeGenerationSelection, commitLocalNativeGenerationRetirement, registerLocalNativeGenerationRetirement } from '../src/local-native-generation-retirement.js';
import type { LocalNativeCompilerExecutionAuthority } from '../src/local-native-operation-authority.js';

const digest = `sha256:${'a'.repeat(64)}`;
function fixture() {
  const f = localRuntimeWorkloadFixture(), workloads = compileLocalRuntimeWorkloadContributions(f);
  const selected = f.plan.bindings.map(binding => {
    const node = f.graph.nodes.find(node => node.kind === 'provider' && node.config?.assemblyBinding
      && typeof node.config.assemblyBinding === 'object' && Reflect.get(node.config.assemblyBinding, 'bindingId') === binding.id);
    const implementation = f.plan.implementations.find(value => value.id === binding.implementation);
    if (!node || !implementation) throw Error('NEUTRAL_SELECTION_REQUIRED');
    return { graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest };
  });
  const selectionAuthority = issueSelectedApplicationImplementationExecution({ graph: f.graph, profile: 'local', selectedPlan: f.plan,
    requirements: f.requirements, requirementsDigest: f.requirementsDigest, selected });
  const compiler: LocalNativeCompilerExecutionAuthority = Object.freeze({ privateArtifactRoot: '/private/inert/native-selection',
    workloads, selectedPlan: f.plan, selectionAuthority, requirements: f.requirements, requirementsDigest: f.requirementsDigest,
    contributions: [], runtimeConnections: [], artifactDirectories: [] });
  const input = { operationId: 'neutral-development', application: f.graph.metadata.name,
    entrypoint: '/private/inert/application.ts', compositionName: 'composition', profile: 'local', privateArtifactRoot: compiler.privateArtifactRoot,
    configurationEnvironment: { NEUTRAL_LABEL: 'before', NEUTRAL_OPTIONAL: undefined as string | undefined } };
  let privateChecks = 0, runtimeChecks = 0, runtimeIdentity = digest;
  let onPrivate: undefined | (() => Promise<void>), onRuntime: undefined | (() => Promise<void>);
  return { compiler, input, workloads,
    setRuntime: (value: string) => { runtimeIdentity = value; },
    setPrivate: (value: () => Promise<void>) => { onPrivate = value; }, setObservation: (value: () => Promise<void>) => { onRuntime = value; },
    counts: () => ({ privateChecks, runtimeChecks }),
    capture: () => captureLocalNativeQuerySelectionGuard(compiler, input, digest,
      async () => { runtimeChecks++; await onRuntime?.(); return runtimeIdentity; }, async () => { privateChecks++; await onPrivate?.(); }) };
}

it('re-enters the exact private source and runtime identity observers without minting Ready', async () => {
  const f = fixture(), check = f.capture(); expect(f.counts()).toEqual({ privateChecks: 0, runtimeChecks: 0 });
  await check(); await check(); expect(f.counts()).toEqual({ privateChecks: 4, runtimeChecks: 2 });
});
it('refuses changed, added, removed and undefined configuration entries before any private-source read', async () => {
  for (const change of [
    (f: ReturnType<typeof fixture>) => { f.input.configurationEnvironment.NEUTRAL_LABEL = 'after'; },
    (f: ReturnType<typeof fixture>) => { Reflect.set(f.input.configurationEnvironment, 'ADDED', 'value'); },
    (f: ReturnType<typeof fixture>) => { Reflect.deleteProperty(f.input.configurationEnvironment, 'NEUTRAL_OPTIONAL'); },
    (f: ReturnType<typeof fixture>) => { f.input.configurationEnvironment.NEUTRAL_OPTIONAL = 'configured'; },
  ]) {
    const f = fixture(), check = f.capture(); change(f);
    await expect(check()).rejects.toThrow('check=configuration'); expect(f.counts()).toEqual({ privateChecks: 0, runtimeChecks: 0 });
  }
});
it('captures coordinates and refuses an attempted profile or application move', async () => {
  const f = fixture(), check = f.capture(); f.input.profile = 'another-profile';
  await expect(check()).rejects.toThrow('check=coordinates'); expect(f.counts().privateChecks).toBe(0);
});
it('does not evaluate configuration accessors or proxy traps', async () => {
  const f = fixture(); let reads = 0;
  Object.defineProperty(f.input.configurationEnvironment, 'NEUTRAL_LABEL', { enumerable: true, get() { reads++; throw Error('NEUTRAL_GETTER_MUST_NOT_RUN'); } });
  expect(f.capture).toThrow('check=configuration'); expect(reads).toBe(0);
  const clean = fixture(), check = clean.capture();
  const trapped = new Proxy(clean.input.configurationEnvironment, { ownKeys() { reads++; throw Error('NEUTRAL_PROXY_MUST_NOT_RUN'); } });
  Reflect.set(clean.input, 'configurationEnvironment', trapped);
  await expect(check()).rejects.toThrow('check=configuration'); expect(reads).toBe(0);
});
it('rejects a cloned selected plan even alongside a genuine nominal workload', () => {
  const f = fixture(), compiler = Object.freeze({ ...f.compiler, selectedPlan: structuredClone(f.compiler.selectedPlan) });
  expect(() => captureLocalNativeQuerySelectionGuard(compiler, f.input, digest, async () => digest, async () => {})).toThrow('check=selection');
});
it('fences host changes during both private-source and runtime-source observations', async () => {
  for (const phase of ['private', 'runtime']) {
    const f = fixture(), check = f.capture();
    const change = async () => { f.input.configurationEnvironment.NEUTRAL_LABEL = 'changed-during-observation'; };
    if (phase === 'private') f.setPrivate(change); else f.setObservation(change);
    await expect(check()).rejects.toThrow('check=configuration');
    expect(f.counts()).toEqual({ privateChecks: 1, runtimeChecks: phase === 'private' ? 0 : 1 });
  }
});
it('latches a runtime-source mismatch and does not revive it after reversion', async () => {
  const f = fixture(), check = f.capture(); f.setRuntime(`sha256:${'b'.repeat(64)}`);
  const checking = check(); await expect(checking).rejects.toThrow('check=runtime-source');
  const first = await checking.catch(error => error); expect(first.message).toBe('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=runtime-source');
  f.setRuntime(digest); await expect(check()).rejects.toBe(first); expect(f.counts()).toEqual({ privateChecks: 1, runtimeChecks: 1 });
});
it('withholds raw private-source errors including a forged diagnostic prefix', async () => {
  const f = fixture(), check = f.capture();
  f.setPrivate(async () => { throw Error('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=postgres://private:token@invalid'); });
  const error = await check().catch(cause => cause);
  expect(error.message).toBe('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=private-source'); expect(error.cause).toBeUndefined();
  await expect(check()).rejects.toBe(error);
});
it('rechecks a genuine protected file without reading or logging its secret payload', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-selection-secret-')));
  try {
    const path = join(root, 'value'); await writeFile(path, 'neutral-value', { mode: 0o600 });
    const source = await captureLocalProtectedCredentialSource({ path,
      reference: { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-system', name: 'neutral-secret', key: 'token' } });
    const f = fixture(); f.setPrivate(async () => { await assertLocalProtectedCredentialSource(source); }); const check = f.capture();
    await check(); await writeFile(path, 'changed-neutral-value', { mode: 0o600 });
    await expect(check()).rejects.toThrow('check=private-source');
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('uses the existing exact-generation registry without exposing its guard through clones or fields', async () => {
  const f = fixture(), check = f.capture(); let retired = 0, reads = 0;
  registerLocalNativeGenerationRetirement(f.compiler, async () => { retired++; }, check);
  expect(await assertLocalNativeGenerationSelection(f.compiler, f.workloads)).toBe(f.workloads);
  const proxy = new Proxy(f.compiler, { get() { reads++; throw Error('NEUTRAL_TOKEN_FIELDS_MUST_NOT_RUN'); } });
  for (const unknown of [{ ...f.compiler }, proxy, undefined]) await expect(assertLocalNativeGenerationSelection(unknown, f.workloads)).rejects.toThrow('check=origin');
  expect(reads).toBe(0); expect(retired).toBe(0);
  // A later unsubmitted host edit must not revoke already-committed historical
  // retirement bookkeeping. Ready remains owned by the actual claim/CAS path.
  f.input.configurationEnvironment.NEUTRAL_LABEL = 'unsubmitted';
  const processes = f.workloads.processes.map(value => ({ nodeId: value.nodeId, pid: 1, healthUrl: value.props.healthUrl,
    configurationDigest: value.props.configurationDigest }));
  await commitLocalNativeGenerationRetirement(f.compiler, processes, async () => {}); expect(retired).toBe(1);
});
it('does not infer a selection guard for the default legacy registration', async () => {
  const f = fixture(); registerLocalNativeGenerationRetirement(f.compiler, async () => {});
  await expect(assertLocalNativeGenerationSelection(f.compiler, f.workloads)).rejects.toThrow('check=origin');
});

it('does not let an overlapping successful observer revive the first recorded loss', async () => {
  const f = fixture(), check = f.capture(); let release: () => void = () => {}, entered: () => void = () => {}, calls = 0;
  const held = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { entered = resolve; });
  f.setPrivate(async () => { if (++calls === 1) { entered(); await held; } else throw Error('NEUTRAL_PRIVATE_REFUSAL'); });
  const first = check(); void first.catch(() => {}); await reached;
  try {
    const loss = await check().catch(error => error); expect(loss.message).toBe('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=private-source');
    release(); await expect(first).rejects.toBe(loss); expect(f.counts()).toEqual({ privateChecks: 2, runtimeChecks: 0 });
  } finally { release(); await first.catch(() => {}); }
});

it('binds the registered compiler to the exact expected native root before observers', async () => {
  const f = fixture(), check = f.capture(); registerLocalNativeGenerationRetirement(f.compiler, async () => {}, check);
  let traps = 0;
  const proxy = new Proxy(f.workloads, { get() { traps++; throw Error('NEUTRAL_ROOT_MUST_NOT_BE_READ'); } });
  for (const wrong of [undefined, {}, { ...f.workloads }, structuredClone(f.workloads), proxy, fixture().workloads]) {
    await expect(assertLocalNativeGenerationSelection(f.compiler, wrong)).rejects.toThrow('check=origin');
  }
  expect(traps).toBe(0); expect(f.counts()).toEqual({ privateChecks: 0, runtimeChecks: 0 });
  await expect(assertLocalNativeGenerationSelection(f.compiler, f.workloads)).resolves.toBe(f.workloads);
  expect(f.counts()).toEqual({ privateChecks: 2, runtimeChecks: 1 });
});

it('rechecks the same protected credential source after the runtime-source await', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-selection-final-secret-')));
  try {
    const path = join(root, 'value'); await writeFile(path, 'neutral-value', { mode: 0o600 });
    const source = await captureLocalProtectedCredentialSource({ path,
      reference: { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-system', name: 'neutral-secret', key: 'token' } });
    const f = fixture(); f.setPrivate(async () => { await assertLocalProtectedCredentialSource(source); });
    f.setObservation(async () => { await writeFile(path, 'changed-neutral-value', { mode: 0o600 }); });
    const check = f.capture(), error = await check().catch(cause => cause);
    expect(error).toBeInstanceOf(Error); expect(error.message).toBe('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=private-source');
    expect(error.cause).toBeUndefined();
    await writeFile(path, 'neutral-value', { mode: 0o600 }); const before = f.counts();
    await expect(check()).rejects.toBe(error); expect(f.counts()).toEqual(before);
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('withholds a final protected-source error and does not revive it through another observer', async () => {
  const f = fixture(); let calls = 0;
  f.setPrivate(async () => { if (++calls === 2) throw Error('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=postgres://PRIVATE'); });
  const check = f.capture(), error = await check().catch(cause => cause);
  expect(error).toBeInstanceOf(Error); expect(error.message).toBe('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=private-source');
  expect(error.cause).toBeUndefined(); expect(f.counts()).toEqual({ privateChecks: 2, runtimeChecks: 1 });
  await expect(check()).rejects.toBe(error); expect(f.counts()).toEqual({ privateChecks: 2, runtimeChecks: 1 });
});
it('rechecks configuration after the final private-source await', async () => {
  const f = fixture(); let calls = 0;
  f.setPrivate(async () => { if (++calls === 2) f.input.configurationEnvironment.NEUTRAL_LABEL = 'changed-at-final-private'; });
  const check = f.capture(), error = await check().catch(cause => cause);
  expect(error).toBeInstanceOf(Error); expect(error.message).toBe('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=configuration');
  expect(f.counts()).toEqual({ privateChecks: 2, runtimeChecks: 1 });
});
