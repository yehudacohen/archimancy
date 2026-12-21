// typecast-file-boundary: Test schemas supply actual runtime validation; unused
// schema artifact metadata is omitted from these internal method fixtures.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type CapabilityEffectMethod, type DeploymentJsonObject, EffectContractSchemaVersion } from '@archimancy/deployment-contract';
import * as Config from 'effect/Config';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';
import { DEFAULT_APPLICATION_ALCHEMY_LEASE_TTL_MS, withApplicationAlchemyOperationalLease } from '../src/deployment-lease.js';
import { admitApplicationAlchemyDeploymentTransition } from '../src/operational-deployment-admission.js';
import { type ApplicationAlchemyOperationalMethodRuntime, invokeApplicationAlchemyOperationalDeployment as invoke } from '../src/operational-deployment-method.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';

type Method = CapabilityEffectMethod<DeploymentJsonObject, DeploymentJsonObject, ApplicationAlchemyOperationalMethodRuntime<{ calls: number }>>;
function schema(): Method['effect']['input'] {
  return { validate(value) {
    const id = value && typeof value === 'object' && !Array.isArray(value) ? Reflect.get(value, 'id') : undefined;
    if (typeof id === 'string') return { ok: true, value: { id } };
    return { ok: false, error: { code: 'SCHEMA_INVALID', message: 'invalid', severity: 'error', context: {} } };
  } } as Method['effect']['input'];
}
const effect = { application: 'app', capability: 'NativeProvider', method: 'apply', revision: 'v1' };
function method(run: Method['invoke']): Method {
  return {
    effect: {
      apiVersion: EffectContractSchemaVersion, identity: effect, input: schema(), result: schema(),
      guarantees: ['unfencedExternal'], authority: { operationId: 'deployment.apply', reauthorizeOnRetry: true },
      idempotency: { mode: 'none' }, fencing: { mode: 'none' },
      receipt: { authority: 'framework', observation: 'unsupported' },
      retry: { mode: 'never', maximumAttempts: 1 }, cancellation: { mode: 'unsupported' },
    },
    invoke: run,
  };
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-operational-method-'));
  const deployment = applicationAlchemyOperationalIdentity({ application: 'app', name: 'owned' });
  return {
    root, options: {
      deployment, stateRoot: root,
      identity: { effect, scope: deployment.key, logicalId: 'original-apply', attemptId: 'first', causalExecutionId: 'original-execution' },
      input: { id: 'plan-digest-fixture' }, expectedRevision: 0,
      configuration: ConfigProvider.fromUnknown({ RESULT_ID: 'controlled' }),
      authorize: async () => {}, provider: { calls: 0 },
    },
  };
}

it('supplies operational state and explicit configuration while retaining one durable method result', async () => {
  const { root, options } = await fixture();
  const selected = method(async (_input, runtime) => {
    runtime.value.calls++;
    expect(runtime.stackKey).toBe(options.deployment.key);
    return { id: await runtime.run(Config.string('RESULT_ID')) };
  });
  try {
    const receipt = await invoke({ ...options, method: selected });
    expect(receipt).toMatchObject({ status: 'succeeded', result: { id: 'controlled' } });
    await expect(invoke({ ...options, method: selected, expectedRevision: 2 })).rejects.toThrow('not invoked');
    expect(options.provider.calls).toBe(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('holds one scoped runtime across admitted method steps and closes it before the operational lease is released', async () => {
  const { root, options } = await fixture();
  let closed = 0;
  let assertCurrent: (() => Promise<void>) | undefined;
  const selected = method(async (_input, runtime) => {
    assertCurrent = runtime.assertCurrent;
    await runtime.run(Effect.acquireRelease(Effect.void, () => Effect.promise(async () => {
      // A finalizer must execute while the method still owns its borrowed epoch.
      await runtime.assertCurrent(); closed += 1;
    })));
    expect(closed).toBe(0);
    expect(await runtime.run(Config.string('RESULT_ID'))).toBe('controlled');
    expect(closed).toBe(0);
    return { id: 'scoped-method-complete' };
  });
  try {
    expect(await invoke({ ...options, method: selected })).toMatchObject({
      status: 'succeeded', result: { id: 'scoped-method-complete' },
    });
    expect(closed).toBe(1);
    if (!assertCurrent) throw new Error('Expected captured authority checker');
    await expect(assertCurrent()).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('records unknown rather than durable success when admitted scope retirement fails', async () => {
  const { root, options } = await fixture();
  let calls = 0;
  const selected = method(async (_input, runtime) => {
    calls += 1;
    await runtime.run(Effect.acquireRelease(Effect.void,
      () => Effect.die(new Error('INERT_PRIVATE_RETIREMENT_DIAGNOSTIC'))));
    return { id: 'must-not-be-durable-success' };
  });
  try {
    const receipt = await invoke({ ...options, method: selected });
    expect(receipt.status).toBe('unknown');
    expect(JSON.stringify(receipt)).not.toContain('INERT_PRIVATE_RETIREMENT_DIAGNOSTIC');
    await expect(invoke({ ...options, method: selected, expectedRevision: 2 })).rejects.toThrow('not invoked');
    expect(calls).toBe(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('tracks an unawaited method step before authority awaits and cannot record success while it runs', async () => {
  const { root, options } = await fixture();
  let finish: (() => void) | undefined;
  const running = new Promise<void>(resolve => { finish = resolve; });
  let effects = 0, settled = false;
  const selected = method(async (_input, runtime) => {
    void runtime.run(Effect.promise(async () => { effects += 1; await running; })).catch(() => {});
    return { id: 'must-not-be-durable-success' };
  });
  try {
    const pending = invoke({ ...options, method: selected }).finally(() => { settled = true; });
    await vi.waitFor(() => expect(effects).toBe(1));
    expect(settled).toBe(false);
    if (!finish) throw new Error('Expected controlled terminal step');
    finish();
    const receipt = await pending;
    expect(receipt.status).toBe('unknown');
    await expect(invoke({ ...options, method: selected, expectedRevision: 2 })).rejects.toThrow('not invoked');
    expect(effects).toBe(1);
  } finally { finish?.(); await rm(root, { recursive: true, force: true }); }
});

it('retains an uncertain provider outcome and prevents a second apply across lease acquisition', async () => {
  const { root, options } = await fixture();
  const selected = method(async (_input, runtime) => {
    runtime.value.calls++;
    throw new Error('private-provider-diagnostic');
  });
  try {
    const receipt = await invoke({ ...options, method: selected });
    expect(receipt.status).toBe('unknown');
    expect(JSON.stringify(receipt)).not.toContain('private-provider-diagnostic');
    await expect(invoke({ ...options, method: selected, expectedRevision: 2,
      identity: { ...options.identity, attemptId: 'second' } })).rejects.toThrow('not invoked');
    expect(options.provider.calls).toBe(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects foreign scope and denied current authority before provider execution', async () => {
  const { root, options } = await fixture();
  const selected = method(async (_input, runtime) => { runtime.value.calls++; return { id: 'unexpected' }; });
  try {
    await expect(invoke({ ...options, method: selected,
      identity: { ...options.identity, scope: 'foreign' } })).rejects.toThrow('operational application and scope');
    await expect(invoke({ ...options, method: selected,
      authorize: async () => { throw new Error('private-grant'); } })).rejects.toThrow('authorization was denied');
    expect(options.provider.calls).toBe(0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('withholds result disclosure after revocation without losing the completed effect record', async () => {
  const { root, options } = await fixture();
  let revoked = false;
  const selected = method(async (_input, runtime) => { runtime.value.calls++; revoked = true; return { id: 'completed' }; });
  try {
    await expect(invoke({ ...options, method: selected, authorize: async () => {
      if (revoked) throw new Error('private-revocation');
    } })).rejects.toThrow('result disclosure was denied');
    await expect(invoke({ ...options, method: selected, expectedRevision: 2 })).rejects.toThrow('not invoked');
    expect(options.provider.calls).toBe(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('rechecks lease authority after an awaited authorization before starting runtime effects', async () => {
  const { root, options } = await fixture();
  let now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  let checks = 0;
  const selected = method(async (_input, runtime) => runtime.run(Effect.sync(() => {
    runtime.value.calls++;
    return { id: 'must-not-start' };
  })));
  try {
    await expect(invoke({ ...options, method: selected, authorize: async () => {
      checks++;
      if (checks === 4) {
        await Promise.resolve();
        now += DEFAULT_APPLICATION_ALCHEMY_LEASE_TTL_MS + 1; // Expire the acquired lease during runtime authorization.
      }
    } })).rejects.toThrow();
    expect(checks).toBe(4);
    expect(options.provider.calls).toBe(0);
  } finally {
    clock.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});

it('dispatches with the retained admission identity and refuses changed input and replay after uncertainty', async () => {
  const { root, options } = await fixture();
  const { identity: _identity, ...execution } = options;
  const recoverTransition = () => withApplicationAlchemyOperationalLease({ stateRoot: root }, options.deployment,
    lease => admitApplicationAlchemyDeploymentTransition({ lease, authorize: async () => {}, request: {
      operation: 'apply', applicationArtifactDigest: `sha256:${'1'.repeat(64)}`,
      implementationPlanDigest: `sha256:${'2'.repeat(64)}`, physicalPlanDigest: `sha256:${'3'.repeat(64)}`,
      executionRequirementsDigest: `sha256:${'5'.repeat(64)}`,
    } }));
  const transition = await recoverTransition();
  const admission = {
    transitionId: transition.transitionId, implementationId: 'native.primary', operation: 'apply',
    planDigest: `sha256:${'1'.repeat(64)}`,
  } satisfies NonNullable<Parameters<typeof invoke>[0]['admission']>;
  const observed: string[] = [];
  const selected = method(async (_input, runtime, context) => {
    runtime.value.calls++;
    observed.push(context.identity.logicalId);
    throw new Error('Controlled unknown provider outcome');
  });
  const admittedOptions = { ...execution, method: selected, admission,
    authorizeAdmission: async request => {
      expect(request.transitionId).toBe(transition.transitionId);
      expect(request.planDigest).toBe(admission.planDigest);
      expect(request.operationId).toBe('deployment.apply');
    },
  } satisfies Parameters<typeof invoke<{ calls: number }>>[0];
  try {
    const result = await invoke(admittedOptions);
    expect(result.status).toBe('unknown');
    expect(result.identity.causalExecutionId).toBe(transition.transitionId);
    expect(await recoverTransition()).toEqual(transition);
    expect(result.identity.logicalId).toBe(observed[0]);
    await expect(invoke({ ...admittedOptions, expectedRevision: 2 })).rejects.toThrow('not invoked');
    await expect(invoke({ ...admittedOptions, expectedRevision: 2, input: { id: 'changed' } })).rejects.toThrow('recover the original');
    expect(options.provider.calls).toBe(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not persist denied or invalid admissions and rechecks admission grants before dispatch', async () => {
  const { root, options } = await fixture();
  const { identity: _identity, ...execution } = options;
  const selected = method(async (_input, runtime) => { runtime.value.calls++; return { id: 'unexpected' }; });
  const admission = {
    transitionId: 'original-transition', implementationId: 'native.primary', operation: 'apply',
    planDigest: `sha256:${'1'.repeat(64)}`,
  } satisfies NonNullable<Parameters<typeof invoke>[0]['admission']>;
  const records = () => withApplicationAlchemyOperationalLease({ stateRoot: root }, options.deployment,
    lease => lease.listRecordKeys('deployment-operations/v1/'));
  try {
    await expect(invoke({ ...execution, method: selected, admission,
      authorizeAdmission: async () => { throw new Error('private-denial'); },
    })).rejects.toThrow('admission authorization was denied');
    expect(await records()).toEqual([]);
    await expect(invoke({ ...execution, method: selected, admission, input: {},
      authorizeAdmission: async () => {},
    })).rejects.toThrow('input is invalid');
    expect(await records()).toEqual([]);
    let checks = 0;
    const result = await invoke({ ...execution, method: selected, admission,
      authorizeAdmission: async () => { if (++checks === 4) throw new Error('revoked after receipt admission'); },
    });
    expect(result.status).toBe('cancelled');
    expect(options.provider.calls).toBe(0);
    expect(await records()).toHaveLength(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('captures transition, state root and authority before executing provider validation callbacks', async () => {
  const { root, options } = await fixture();
  const { identity: _identity, ...execution } = options;
  let mutate = () => {};
  let authorized = 0;
  const base = method(async (_input, runtime) => { runtime.value.calls++; return { id: 'controlled' }; });
  const selected: Method = { ...base, effect: { ...base.effect, input: {
    ...schema(), validate(value) { mutate(); return schema().validate(value); },
  } } };
  const request = {
    ...execution, method: selected,
    admission: {
      transitionId: 'original-transition', implementationId: 'native.primary', operation: 'apply',
      planDigest: `sha256:${'1'.repeat(64)}`,
    },
    authorizeAdmission: async (_request: unknown) => { authorized++; },
  } satisfies Parameters<typeof invoke<{ calls: number }>>[0];
  mutate = () => {
    request.admission.transitionId = 'replacement-transition';
    request.stateRoot = join(root, 'replacement-state');
    request.authorizeAdmission = async () => { throw new Error('Replacement authority must not run'); };
  };
  try {
    const result = await invoke(request);
    expect(result.status).toBe('succeeded');
    expect(result.identity.causalExecutionId).toBe('original-transition');
    expect(authorized).toBeGreaterThan(0);
    expect(options.provider.calls).toBe(1);
    const keys = await withApplicationAlchemyOperationalLease({ stateRoot: root }, options.deployment,
      lease => lease.listRecordKeys('deployment-operations/v1/'));
    expect(keys).toHaveLength(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
