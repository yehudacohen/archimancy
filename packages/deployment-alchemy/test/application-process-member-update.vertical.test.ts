import { createHash } from 'node:crypto';
import { Duplex } from 'node:stream';
import * as Provider from 'alchemy/Provider';
import { Resource } from 'alchemy/Resource';
import { inMemoryState } from 'alchemy/State';
import * as ConfigProvider from 'effect/ConfigProvider';
import type * as Layer from 'effect/Layer';
import { expect, it, vi } from 'vitest';
import * as Effect from 'effect/Effect';
import { applicationRuntimeArtifactId, createApplicationRuntimeExecutionFiles, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { compileLocalRuntimeWorkloadContributions, localDevelopmentMemberProcess, rebindLocalRuntimeWorkloadArtifacts,
  selectLocalDevelopmentMemberProcesses } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { decodeApplicationLocalMemberUpdateRequest, type ApplicationLocalMemberUpdate,
  type ApplicationLocalMemberUpdateResult } from '@archimancy/runtime/member-slot';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { bindApplicationProcessMemberUpdates } from '../src/application-process-member-update.js';
import { applicationProcessMemberHandle, closeApplicationProcessRestartOwner, createApplicationProcessRestartOwner,
  prepareApplicationProcessRestartHandle } from '../src/application-process-restart-owner.js';
import { applicationLocalMemberUpdateHandles, applyApplicationLocalMemberUpdate, canDeferLocalProviderChecksForMemberUpdate, localApplicationMemberUpdateStage, type ApplicationLocalMemberUpdateHandles,
  type ApplicationLocalMemberUpdateResourceProvider } from '../src/local-member-update.js';
import { withConfiguredApplicationAlchemyStack } from '../src/application-stack-runtime.js';
import { applicationLocalServedProcesses } from '../src/local-postgres-fenced-execution.js';

const hash = (value: string): `sha256:${string}` => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const module = 'export default () => value => value;';
const digest = hash(module);

class WorkerStream extends Duplex {
  readonly requests: unknown[] = [];
  constructor(private readonly answer: 'replace' | 'wrong-pid' | 'refuse' | 'incompatible' | 'silent') { super(); }
  override _read() {}
  override _write(frame: Buffer, _encoding: BufferEncoding, done: () => void) {
    const request = decodeApplicationLocalMemberUpdateRequest(frame.toString().trimEnd());
    this.requests.push(request);
    done();
    if (!request || this.answer === 'silent') return;
    const { version, sequence, pid, expectedGeneration } = request;
    const refused = this.answer === 'refuse' || this.answer === 'incompatible';
    this.push(Buffer.from(JSON.stringify({ version, sequence, pid: pid + Number(this.answer === 'wrong-pid'),
      outcome: refused ? 'restart-required' : 'replaced', generation: expectedGeneration + Number(!refused),
      reason: this.answer === 'incompatible' ? 'restart-required (compatibility: compatibility changed)'
        : refused ? 'missing binding neutralHelper' : '' }) + '\n'));
  }
}

function compilerFixture(select = true) {
  const input = localRuntimeWorkloadFixture();
  const baseline = compileLocalRuntimeWorkloadContributions(input);
  const process = baseline.processes[0];
  if (!process) throw new Error('TEST_REQUIRES_PROCESS');
  const { nodeId, props: { configurationDigest } } = process;
  if (select) selectLocalDevelopmentMemberProcesses(baseline, [nodeId], { specifier: '@neutral/worker/member-update', export: 'memberUpdateResource' },
    { specifier: '@neutral/worker/member-slot', export: 'memberSlotProvider' });
  const entry = { path: 'members.mjs', digest: hash('member-program'), exportName: 'member_aaaaaaaaaaaa' };
  const files = createApplicationRuntimeExecutionFiles([
    { kind: 'module', path: entry.path, digest: entry.digest, bytes: 20, mode: 0o600 },
    { kind: 'entrypoint', path: 'runtime.mjs', digest, bytes: 40, mode: 0o600 },
    { kind: 'dockerfile', path: 'Dockerfile', digest, bytes: 40, mode: 0o600 },
    { kind: 'dockerignore', path: 'Dockerfile.dockerignore', digest, bytes: 40, mode: 0o600 },
  ]);
  const artifact: ApplicationRuntimeArtifact = { ...input.artifact, source: '/private/inert/second/runtime.mjs', digest,
    container: { image: 'neutral:fixed', imageName: 'neutral', tag: 'fixed', baseImage: 'node:22',
      contextPath: '/private/inert/second', dockerfilePath: '/private/inert/second/Dockerfile',
      entrypoint: '/app/runtime.mjs', command: ['node', '/app/runtime.mjs'], sourceDigest: files.digest, executionFiles: files },
  };
  const candidate = (source = module, callbackDigest = hash(source), memberIds = ['query.neutral']) => rebindLocalRuntimeWorkloadArtifacts(baseline,
    new Map([[applicationRuntimeArtifactId(artifact), artifact]]), memberIds.map(memberId => ({
      nodeId, memberId, compatibilityId: hash('neutral-envelope'), entry,
      callback: { module: source, digest: callbackDigest, bindingNames: [] },
    })));
  return { candidate, binding: { nodeId, pid: 123, configurationDigest },
    selection: localDevelopmentMemberProcess(baseline, nodeId, configurationDigest) };
}

function fixture(reply: ConstructorParameters<typeof WorkerStream>[0]) {
  const f = compilerFixture();
  if (!f.selection) throw new Error('TEST_REQUIRES_MEMBER_CHANNEL');
  const stream = new WorkerStream(reply), owner = createApplicationProcessRestartOwner(async () => {});
  const channel = bindApplicationProcessMemberUpdates(stream, f.binding.pid, f.binding.nodeId, f.selection, async () => {});
  const stop = vi.fn(async () => {});
  const release = prepareApplicationProcessRestartHandle(owner, f.binding, { memberChannel: channel, retire: stop, invalidate: stop })();
  return { ...f, owner, channel, stream, stop, release,
    async close() { await channel.close(); release(); await closeApplicationProcessRestartOwner(owner); } };
}

interface NeutralMemberUpdate extends Resource<'Fixture.LocalMemberUpdate',
  ApplicationLocalMemberUpdate, { result: ApplicationLocalMemberUpdateResult }> {}
const NeutralMemberUpdate = Resource<NeutralMemberUpdate>('Fixture.LocalMemberUpdate');

/** A neutral stack-side implementation of the selected member update resource. */
function neutralMemberUpdateResource(fail = false) {
  let seenScope: unknown;
  const resource: ApplicationLocalMemberUpdateResourceProvider = {
    provider: (handles: ApplicationLocalMemberUpdateHandles) => Provider.effect(NeutralMemberUpdate, Effect.succeed({
      reconcile: ({ news }: { readonly news: ApplicationLocalMemberUpdate }) => Effect.tryPromise({
        try: async (signal: AbortSignal) => {
          expect(JSON.stringify(news)).not.toContain(module);
          if (fail) throw new Error('neutral delivery failure');
          const handle = handles.get(news.workerId);
          if (!handle) throw new Error('TEST_REQUIRES_MEMBER_HANDLE');
          return { result: await handle.deliver(news, signal) };
        },
        catch: cause => cause,
      }),
      delete: () => Effect.void,
    })),
    declare: (id, update, { scope }) => Effect.gen(function* () {
      seenScope = scope;
      expect(yield* Effect.scope).toBe(scope);
      return (yield* NeutralMemberUpdate(id, update)).result;
    }),
  };
  return { resource, scope: () => seenScope };
}

async function inPlace(reply: ConstructorParameters<typeof WorkerStream>[0], options: {
  readonly fail?: boolean; readonly lost?: boolean; readonly pid?: number; readonly memberIds?: string[] } = {}) {
  const f = fixture(reply);
  const selected = neutralMemberUpdateResource(options.fail);
  let current = true;
  const assertCurrent = async () => { if (!current) throw new Error('neutral lease lost'); };
  try {
    return await withConfiguredApplicationAlchemyStack({
      name: 'local-member-update-fixture', stage: 'local',
      // typecast: the structurally typed selected layer is the only provider in this fixture stack.
      providers: selected.resource.provider(applicationLocalMemberUpdateHandles(f.owner)) as Layer.Layer<never>,
      runtime: { state: inMemoryState(), configuration: ConfigProvider.fromUnknown({}), dev: true },
      assertCurrent,
    }, async stack => {
      if (options.lost) current = false;
      const outputs = await applyApplicationLocalMemberUpdate({
        resource: selected.resource, owner: f.owner, current: { ...f.binding, pid: options.pid ?? f.binding.pid },
        candidate: f.candidate(undefined, undefined, options.memberIds), declareLaunched: Effect.succeed({ launched: true }), assertCurrent,
        ...(options.memberIds ? { memberIds: options.memberIds } : {}),
        // typecast: the fixture program declares only the selected resource.
        apply: program => stack.apply(program as never) as Promise<{ readonly outputs: { launched: boolean }; readonly delivered: unknown }>,
      }).catch((error: unknown) => error);
      return { outputs, requests: f.stream.requests.length, stopped: f.stop.mock.calls.length, scope: selected.scope() };
    });
  } finally { await f.close(); }
}

it('keeps the launched process when the worker installs the callback in the same apply', async () => {
  const result = await inPlace('replace');
  expect(result).toMatchObject({ outputs: { outputs: { launched: true } }, requests: 1, stopped: 0 });
  expect(result.scope).toBeDefined();
});

it('serializes two member deliveries for one running worker in the same apply', async () => {
  const result = await inPlace('replace', { memberIds: ['query.neutral', 'query.alternate'] });
  expect(result).toMatchObject({ outputs: { outputs: { launched: true } }, requests: 2, stopped: 0 });
});

it.each([
  ['the worker refuses', 'refuse', {}],
  ['the expected worker is not the running one', 'replace', { pid: 999 }],
] as const)('returns to process replacement when %s', async (_case, reply, options) => {
  const result = await inPlace(reply, options);
  expect(result.outputs).toHaveProperty('declined');
  expect(result.stopped).toBe(0);
});

it('names the worker reply kind and reason when the worker does not install', async () => {
  const result = await inPlace('refuse');
  expect(result.outputs).toEqual({ declined: 'restart-required (missing binding neutralHelper)' });
  // A reason that already names the kind is not wrapped a second time.
  expect((await inPlace('incompatible')).outputs).toEqual({ declined: 'restart-required (compatibility: compatibility changed)' });
});

it.each([
  ['a failed resource apply', { fail: true }],
  ['a lost lease', { lost: true }],
] as const)('does not hide %s behind process replacement', async (_case, options) => {
  await expect(inPlace('replace', options)).rejects.toThrow();
});

it.each([
  ['wrong-pid', 'no reply from the worker within 5 s'],
  ['refuse', 'missing binding neutralHelper'],
  ['silent', 'no reply from the worker within 5 s'],
] as const)('reports process replacement on a %s response', async (reply, detail) => {
  const f = fixture(reply);
  vi.useFakeTimers();
  try {
    const update = await f.channel.prepare(f.candidate());
    if (!update) throw new Error('TEST_REQUIRES_PREPARED_UPDATE');
    const result = f.channel.handle.deliver(update, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toEqual({ kind: 'restart-required', reason: 'process', detail });
    expect(f.stop).not.toHaveBeenCalled();
  } finally { await f.close(); vi.useRealTimers(); }
});

it('rejects copied and foreign compiler roots, revoked worker handles, and mismatched module bytes', async () => {
  const f = fixture('replace');
  try {
    await expect(f.channel.prepare(structuredClone(f.candidate()))).resolves.toBeUndefined();
    await expect(f.channel.prepare(compilerFixture().candidate())).resolves.toBeUndefined();
    expect(compilerFixture(false).selection).toBeUndefined();
    const update = await f.channel.prepare(f.candidate(module + '\n', digest));
    if (!update) throw new Error('TEST_REQUIRES_PREPARED_UPDATE');
    const handle = applicationProcessMemberHandle(f.owner, update.workerId);
    if (!handle) throw new Error('TEST_REQUIRES_MEMBER_HANDLE');
    const signal = new AbortController().signal;
    await expect(handle.deliver(update, signal)).resolves.toEqual({ kind: 'restart-required', reason: 'process', detail: 'the update request did not encode' });
    expect(f.stream.requests).toHaveLength(0);
    f.release();
    expect(applicationProcessMemberHandle(f.owner, update.workerId)).toBeUndefined();
    await expect(handle.deliver(update, signal)).resolves.toEqual({ kind: 'restart-required', reason: 'process' });
  } finally { await f.close(); }
});

// Readiness after an in-place update names the same worker (pid, health URL)
// with the configuration it now serves; a relaunched or other worker keeps its
// own launch output, so a real launch is still checked as launched.
it('reports the served configuration for a worker updated in place and leaves launches unchanged', () => {
  const worker = { nodeId: 'gateway.neutral', pid: 4242, healthUrl: 'http://127.0.0.1:25001/readyz', configurationDigest: 'launched' };
  const sibling = { nodeId: 'gateway.sibling', pid: 4343, healthUrl: 'http://127.0.0.1:25002/readyz', configurationDigest: 'sibling' };
  const served = new Map([['gateway.neutral', { launched: 'launched', served: 'candidate' }]]);
  expect(applicationLocalServedProcesses([worker, sibling], served)).toEqual([{ ...worker, configurationDigest: 'candidate' }, sibling]);
  // A worker relaunched since (another launch digest) is not relabelled.
  expect(applicationLocalServedProcesses([{ ...worker, configurationDigest: 'relaunched' }], served))
    .toEqual([{ ...worker, configurationDigest: 'relaunched' }]);
  expect(applicationLocalServedProcesses([worker], new Map())).toEqual([worker]);
});

it('defers pre-apply backing-provider checks only for pure live in-place member updates', () => {
  const input = localRuntimeWorkloadFixture();
  const baseline = compileLocalRuntimeWorkloadContributions(input);
  const process = baseline.processes[0];
  if (!process) throw new Error('TEST_REQUIRES_PROCESS');
  const initializedDatabaseIds = new Set(baseline.connections.map(connection => connection.implementationId));
  const baseArgs = {
    recovering: false,
    liveSourceUpdate: true,
    priorGenerationComplete: true,
    hasMemberUpdateResource: true,
    fencedCount: 0,
    additiveMigrationCount: 0,
    changes: [{ id: process.nodeId, action: 'update' as const }],
    eligibleWorkerIds: new Set([process.nodeId]),
    launchedWorkloads: baseline,
    candidateWorkloads: baseline,
    prospectiveLaunch: baseline,
    initializedDatabaseIds,
  };
  expect(canDeferLocalProviderChecksForMemberUpdate(baseArgs)).toBe(true);
  // Every safety guard must force pre-apply provider probes to run eagerly.
  expect(canDeferLocalProviderChecksForMemberUpdate({ ...baseArgs, recovering: true })).toBe(false);
  expect(canDeferLocalProviderChecksForMemberUpdate({ ...baseArgs, liveSourceUpdate: false })).toBe(false);
  expect(canDeferLocalProviderChecksForMemberUpdate({ ...baseArgs, priorGenerationComplete: false })).toBe(false);
  expect(canDeferLocalProviderChecksForMemberUpdate({ ...baseArgs, hasMemberUpdateResource: false })).toBe(false);
  expect(canDeferLocalProviderChecksForMemberUpdate({ ...baseArgs, fencedCount: 1 })).toBe(false);
  expect(canDeferLocalProviderChecksForMemberUpdate({ ...baseArgs, additiveMigrationCount: 1 })).toBe(false);
  expect(canDeferLocalProviderChecksForMemberUpdate({ ...baseArgs, changes: [] })).toBe(false);
  expect(canDeferLocalProviderChecksForMemberUpdate({ ...baseArgs, changes: [{ id: process.nodeId, action: 'add' as const }] })).toBe(false);
  expect(canDeferLocalProviderChecksForMemberUpdate({ ...baseArgs, changes: [{ id: process.nodeId, action: 'update' as const }, { id: 'worker.other', action: 'update' as const }] })).toBe(false);
  expect(canDeferLocalProviderChecksForMemberUpdate({ ...baseArgs, eligibleWorkerIds: new Set() })).toBe(false);
  if (baseline.connections.length > 0 && baseline.migrations.length === 0) {
    expect(canDeferLocalProviderChecksForMemberUpdate({ ...baseArgs, initializedDatabaseIds: new Set() })).toBe(false);
  }
  expect(canDeferLocalProviderChecksForMemberUpdate({
    ...baseArgs,
    prospectiveLaunch: {
      connections: baseline.connections,
      processes: baseline.processes.map(entry => entry.nodeId === process.nodeId
        ? { ...entry, props: { ...entry.props, configurationDigest: 'sha256:changed' } }
        : entry),
    },
  })).toBe(false);
  // First live edit changes the eligible in-place worker's consumer artifactDigest in
  // candidateWorkloads.connections, while prospectiveLaunch rebinds that worker back to
  // its running launch artifact. That must still defer provider checks; any connection
  // change that remains in prospectiveLaunch.connections must still force eager checks.
  const firstConnection = baseline.connections[0];
  if (firstConnection && firstConnection.consumers.length > 0) {
    const updatedConnections = baseline.connections.map((connection, index) => index !== 0 ? connection : {
      ...connection,
      consumers: connection.consumers.map((consumer, consumerIndex) => consumerIndex !== 0 ? consumer : {
        ...consumer,
        artifactDigest: 'sha256:first-edit-candidate-artifact',
      }),
    });
    expect(canDeferLocalProviderChecksForMemberUpdate({
      ...baseArgs,
      candidateWorkloads: { ...baseline, connections: updatedConnections },
      prospectiveLaunch: baseline,
    })).toBe(true);
    expect(canDeferLocalProviderChecksForMemberUpdate({
      ...baseArgs,
      candidateWorkloads: { ...baseline, connections: updatedConnections },
      prospectiveLaunch: { ...baseline, connections: updatedConnections },
    })).toBe(false);
  }
});

it('runs scoped in-place member updates in the dedicated local-member-update stage without touching resources stage', async () => {
  const f = fixture('replace');
  const selected = neutralMemberUpdateResource(false);
  const sharedState = inMemoryState();
  const assertCurrent = async () => {};
  const priorOutputs = { processes: { [f.binding.nodeId]: { pid: f.binding.pid } } };
  const plannedStages: Array<Record<string, string>> = [];
  const runScoped = async (candidate: ReturnType<typeof f.candidate>) => withConfiguredApplicationAlchemyStack({
    name: 'local-member-update-scoped-fixture',
    stage: localApplicationMemberUpdateStage,
    force: false,
    // typecast: the structurally typed selected layer is the only provider in this scoped stage.
    providers: selected.resource.provider(applicationLocalMemberUpdateHandles(f.owner)) as Layer.Layer<never>,
    runtime: { state: sharedState, configuration: ConfigProvider.fromUnknown({}), dev: true },
    assertCurrent,
  }, async stack => applyApplicationLocalMemberUpdate({
    resource: selected.resource,
    owner: f.owner,
    current: f.binding,
    candidate,
    declareLaunched: Effect.succeed(priorOutputs),
    assertCurrent,
    // typecast: the scoped fixture program declares only the selected member update resource.
    apply: program => stack.apply(program as never, {
      force: false,
      async beforeEffects(plan) {
        plannedStages.push(Object.fromEntries(Object.entries(plan.resources).map(([id, node]) => [id, node.action])));
      },
    }) as Promise<{ readonly outputs: typeof priorOutputs; readonly delivered: unknown }>,
  }));
  try {
    const first = await runScoped(f.candidate('export default () => value => value + 1;'));
    expect(first).toEqual({ outputs: priorOutputs });
    const second = await runScoped(f.candidate('export default () => value => value + 2;'));
    expect(second).toEqual({ outputs: priorOutputs });
    expect(plannedStages).toEqual([
      { [`${f.binding.nodeId}.member-update`]: 'create' },
      { [`${f.binding.nodeId}.member-update`]: 'update' },
    ]);
    expect(f.stream.requests).toHaveLength(2);
    expect(f.stop).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});
