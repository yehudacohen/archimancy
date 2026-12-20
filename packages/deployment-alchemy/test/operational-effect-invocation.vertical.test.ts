// typecast-file-boundary: Test schemas implement real validation; unused schema-emission metadata is omitted.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JsonValue, RuntimeSchema } from '@archimancy/core';
import { type CapabilityEffectMethod, type DeploymentJsonObject, defineCapabilityMethod, EffectContractSchemaVersion } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { invokeApplicationAlchemyOperationalEffect as invoke, OperationalEffectOutcomeUnrecordedError } from '../src/operational-effect-invocation.js';
import { observeApplicationAlchemyOperationalEffect as observe } from '../src/operational-effect-observation.js';
import { readApplicationAlchemyOperationalEffectReceipts as read } from '../src/operational-effect-receipts.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';

const identity = { effect: { application: 'app', capability: 'Provider', method: 'create', revision: 'v1' }, scope: 'primary', logicalId: 'create-1', attemptId: 'attempt-1', causalExecutionId: 'deployment-1' };
function isObject(value: JsonValue): value is DeploymentJsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function schema(field: string): RuntimeSchema<DeploymentJsonObject> {
  return { validate(value: JsonValue): ReturnType<RuntimeSchema<DeploymentJsonObject>['validate']> {
    if (isObject(value) && typeof value[field] === 'string') return { ok: true, value };
    return { ok: false, error: { code: 'SCHEMA_INVALID', message: 'invalid', severity: 'error', context: {} } };
  } } as RuntimeSchema<DeploymentJsonObject>;
}
type Method = CapabilityEffectMethod<DeploymentJsonObject, DeploymentJsonObject, { calls: number }>;
function method(invoke: Method['invoke']): Method {
  return {
    effect: {
      apiVersion: EffectContractSchemaVersion, identity: identity.effect,
      input: schema('request'), result: schema('id'), guarantees: ['receipted'],
      authority: { operationId: 'provider.create', reauthorizeOnRetry: true },
      idempotency: { mode: 'none' }, fencing: { mode: 'none' },
      receipt: { authority: 'provider', observation: 'byLogicalIdentity' },
      retry: { mode: 'afterProvenAbsent', maximumAttempts: 2 }, cancellation: { mode: 'unsupported' },
    },
    invoke,
    observe: async () => ({ status: 'unknown', evidence: { source: 'provider', observedAt: new Date().toISOString() } }),
  };
}
async function fixture(now?: () => number) {
  const root = await mkdtemp(join(tmpdir(), 'operational-invoke-'));
  const deployment = applicationAlchemyOperationalIdentity({ application: 'app', name: 'development' });
  const lease = await acquireApplicationAlchemyOperationalLease(root, deployment, { owner: 'first', ...(now ? { now, ttlMs: 1000 } : {}) });
  return { root, deployment, lease };
}

it('requires observer and cancellation methods matching provider guarantees', () => {
  const definition = method(async () => ({ id: 'provider-1' }));
  expect(() => defineCapabilityMethod({ effect: definition.effect, invoke: definition.invoke })).toThrow('provider observer');
  expect(() => defineCapabilityMethod({ ...definition, effect: { ...definition.effect, cancellation: { mode: 'proven' } } })).toThrow('cancellation');
  expect(() => defineCapabilityMethod({ ...definition, cancel: async () => {} })).toThrow('cancellation');
});

it('rejects invalid inputs and denied authority without admitting or calling the provider', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  const definition = method(async (_value, client) => { client.calls++; return { id: 'unexpected' }; });
  try {
    await expect(invoke({ lease, method: definition, provider, identity, input: { request: 123 }, expectedRevision: 0, authorize: async () => {} })).rejects.toThrow('input is invalid');
    await expect(invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize: async () => { throw new Error('private-grant'); } })).rejects.toThrow('authorization was denied');
    expect(provider.calls).toBe(0);
    expect(await read(lease, identity)).toEqual({ revision: 0, receipts: [] });
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('commits a successful attempt once and never redispatches its recorded result', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  const definition = method(async (value, client, context) => {
    expect(value.request).toBe('create');
    expect(context.identity.logicalId).toBe(identity.logicalId);
    expect(context.frameworkEpoch).toBe(lease.epoch);
    client.calls++; return { id: 'provider-1' };
  });
  const authorize = async (request: { operationId: string }) => { expect(request.operationId).toBe('provider.create'); };
  try {
    const receipt = await invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize });
    expect(receipt.status).toBe('succeeded');
    expect((await read(lease, identity)).receipts.map(receipt => receipt.status)).toEqual(['admitted', 'succeeded']);
    await expect(invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 2, authorize })).rejects.toThrow('not invoked');
    expect(provider.calls).toBe(1);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('captures provider, lease and revision before awaited authorization can replace caller options', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  const replacement = { calls: 0 };
  const request = { lease, provider, identity, input: { request: 'create' }, expectedRevision: 0,
    method: method(async (_value, client) => { client.calls++; return { id: 'original' }; }),
    authorize: async () => {},
  };
  request.authorize = async () => {
    request.provider = replacement;
    request.expectedRevision = 99;
    request.lease = { ...lease, assertCurrent: async () => { throw new Error('replacement lease'); } };
  };
  try {
    expect((await invoke(request)).status).toBe('succeeded');
    expect(provider.calls).toBe(1);
    expect(replacement.calls).toBe(0);
    expect((await read(lease, identity)).revision).toBe(2);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('retains the original authority callback when caller options are replaced after its first check', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  let checks = 0;
  const request = { lease, provider, identity, input: { request: 'create' }, expectedRevision: 0,
    method: method(async (_value, client) => { client.calls++; return { id: 'unexpected' }; }),
    authorize: async () => {},
  };
  request.authorize = async () => {
    request.authorize = async () => {};
    if (++checks === 2) throw new Error('revoked');
  };
  try {
    expect((await invoke(request)).status).toBe('cancelled');
    expect(provider.calls).toBe(0);
    expect(checks).toBe(2);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('records unknown after a thrown or invalid provider result without retaining private diagnostics', async () => {
  for (const invalidResult of [false, true]) {
    const { root, lease } = await fixture();
    const provider = { calls: 0 };
    try {
      const definition = method(async (_value, client) => {
        client.calls++;
        if (invalidResult) return { malformed: true };
        throw new Error('private-provider-credential');
      });
      const receipt = await invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize: async () => {} });
      expect(receipt.status).toBe('unknown');
      expect(JSON.stringify((await read(lease, identity)).receipts)).not.toContain('private-provider-credential');
      await expect(invoke({ lease, method: definition, provider, identity: { ...identity, attemptId: 'attempt-2' }, input: { request: 'create' }, expectedRevision: 2, authorize: async () => {} })).rejects.toThrow('not invoked');
      expect(provider.calls).toBe(1);
    } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
  }
});

it.each(['input validation', 'authorization'])('does not accept an invalid provider result after validator replacement during %s', async phase => {
  const { root, lease } = await fixture();
  const definition = method(async () => ({ malformed: true }));
  const replace = () => { definition.effect.result.validate = () => ({ ok: true, value: { id: 'fabricated' } }); };
  if (phase === 'input validation') {
    const original = definition.effect.input.validate.bind(definition.effect.input);
    definition.effect.input.validate = value => { replace(); return original(value); };
  }
  try {
    const receipt = await invoke({ lease, method: definition, provider: { calls: 0 }, identity,
      input: { request: 'create' }, expectedRevision: 0, authorize: async () => {
        if (phase === 'authorization') replace();
      },
    });
    expect(receipt.status).toBe('unknown');
    expect(JSON.stringify((await read(lease, identity)).receipts)).not.toContain('fabricated');
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('cancels before dispatch when authority is withdrawn after admission', async () => {
  const { root, lease } = await fixture();
  let checks = 0;
  const provider = { calls: 0 };
  try {
    const receipt = await invoke({ lease, method: method(async (_value, client) => { client.calls++; return { id: 'unexpected' }; }), provider, identity, input: { request: 'create' }, expectedRevision: 0,
      authorize: async () => { if (++checks === 2) throw new Error('revoked-private-grant'); } });
    expect(receipt.status).toBe('cancelled');
    expect(provider.calls).toBe(0);
    expect((await read(lease, identity)).receipts.map(receipt => receipt.status)).toEqual(['admitted', 'cancelled']);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('cannot commit success after losing its epoch and does not redispatch on recovery', async () => {
  let now = 1000;
  const fixtureState = await fixture(() => now);
  let lease = fixtureState.lease;
  const provider = { calls: 0 };
  const definition = method(async (_value, client) => { client.calls++; now = 2000; return { id: 'provider-1' }; });
  try {
    await expect(invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize: async () => {} })).rejects.toBeInstanceOf(OperationalEffectOutcomeUnrecordedError);
    await lease.release();
    lease = await acquireApplicationAlchemyOperationalLease(fixtureState.root, fixtureState.deployment, { owner: 'second', now: () => now, ttlMs: 1000 });
    expect((await read(lease, identity)).receipts.map(receipt => receipt.status)).toEqual(['admitted']);
    await expect(invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 1, authorize: async () => {} })).rejects.toThrow('not invoked');
    expect(provider.calls).toBe(1);
  } finally { await lease.release(); await rm(fixtureState.root, { recursive: true, force: true }); }
});

it('recovers an interrupted admission from provider evidence after lease reopening', async () => {
  let now = 1000;
  const state = await fixture(() => now);
  let lease = state.lease;
  const provider = { calls: 0 };
  const definition = { ...method(async (_value, client) => { client.calls++; now = 2000; return { id: 'provider-1' }; }),
    observe: async () => ({ status: 'succeeded' as const, result: { id: 'provider-1' }, evidence: { source: 'provider', observedAt: new Date().toISOString() } }) };
  const authorize = async () => {};
  try {
    await expect(invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize })).rejects.toBeInstanceOf(OperationalEffectOutcomeUnrecordedError);
    await lease.release();
    lease = await acquireApplicationAlchemyOperationalLease(state.root, state.deployment, { owner: 'second', now: () => now, ttlMs: 1000 });
    expect((await observe({ lease, method: definition, provider, identity, expectedRevision: 1, authorize })).status).toBe('succeeded');
    expect((await read(lease, identity)).receipts.map(receipt => receipt.status)).toEqual(['admitted', 'unknown', 'succeeded']);
    expect(provider.calls).toBe(1);
  } finally { await lease.release(); await rm(state.root, { recursive: true, force: true }); }
});

it('does not look up by a missing provider receipt or disclose after authority is revoked', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  const definition = method(async (_value, client) => { client.calls++; throw new Error('transport'); });
  let probes = 0;
  let revoked = false;
  const observer: NonNullable<Method['observe']> = async () => {
    probes++; revoked = true;
    return { status: 'succeeded', result: { id: 'provider-1' }, evidence: { source: 'provider', observedAt: new Date().toISOString() } };
  };
  try {
    await invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize: async () => {} });
    expect((await observe({ lease, method: { ...definition, effect: { ...definition.effect, receipt: { authority: 'provider', observation: 'byProviderReceipt' } }, observe: observer }, provider, identity, expectedRevision: 2, authorize: async () => {} })).status).toBe('unknown');
    expect(probes).toBe(0);
    await expect(observe({ lease, method: { ...definition, observe: observer }, provider, identity, expectedRevision: 2,
      authorize: async () => { if (revoked) throw new Error('revoked'); } })).rejects.toThrow('not authorized');
    expect(probes).toBe(1);
    expect((await read(lease, identity)).revision).toBe(2);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('resolves a lost provider response by observation with retained evidence and no duplicate effect', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  const evidence = { source: 'provider', observedAt: new Date().toISOString(), reference: 'receipt-1' };
  const definition = { ...method(async (_value, client) => { client.calls++; throw new Error('response lost'); }),
    observe: async () => ({ status: 'succeeded' as const, result: { id: 'provider-1' }, evidence }) };
  const authorize = async () => {};
  try {
    await invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize });
    const receipt = await observe({ lease, method: definition, provider, identity, expectedRevision: 2, authorize });
    expect(receipt).toMatchObject({ status: 'succeeded', result: { id: 'provider-1' }, evidence });
    expect((await read(lease, identity)).receipts.map(receipt => receipt.status)).toEqual(['admitted', 'unknown', 'succeeded']);
    expect(provider.calls).toBe(1);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('admits a bounded retry only after the provider observes absence', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  const definition = { ...method(async (_value, client) => { client.calls++; if (client.calls === 1) throw new Error('transport'); return { id: 'provider-2' }; }),
    observe: async () => ({ status: 'absent' as const, evidence: { source: 'provider', observedAt: new Date().toISOString() } }) };
  const authorize = async () => {};
  try {
    await invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize });
    expect((await observe({ lease, method: definition, provider, identity, expectedRevision: 2, authorize })).status).toBe('absent');
    const receipt = await invoke({ lease, method: definition, provider, identity: { ...identity, attemptId: 'attempt-2' }, input: { request: 'create' }, expectedRevision: 3, authorize });
    expect(receipt.status).toBe('succeeded');
    expect((await read(lease, identity, { contract: definition.effect })).receipts.map(receipt => receipt.status)).toEqual(['admitted', 'unknown', 'absent', 'admitted', 'succeeded']);
    expect(provider.calls).toBe(2);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('keeps unknown when observation is malformed, private, unavailable or unauthorized', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  const definition = method(async (_value, client) => { client.calls++; throw new Error('transport'); });
  const authorize = async () => {};
  try {
    await invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize });
    const observers: NonNullable<Method['observe']>[] = [
      async () => { throw new Error('private-outage'); },
      async () => ({ status: 'succeeded', result: { malformed: true }, evidence: { source: 'provider', observedAt: new Date().toISOString() } }),
      async () => ({ status: 'succeeded', result: { id: 'provider-1', password: 'private-value' }, evidence: { source: 'provider', observedAt: new Date().toISOString() } }),
      async () => ({ status: 'absent', evidence: { source: '', observedAt: 'invalid' } }),
    ];
    for (const observer of observers) {
      expect((await observe({ lease, method: { ...definition, observe: observer }, provider, identity, expectedRevision: 2, authorize })).status).toBe('unknown');
    }
    await expect(observe({ lease, method: definition, provider, identity, expectedRevision: 2, authorize: async () => { throw new Error('private-grant'); } })).rejects.toThrow('not authorized');
    const stored = await read(lease, identity);
    expect(stored.revision).toBe(2);
    expect(JSON.stringify(stored)).not.toContain('private-');
    expect(provider.calls).toBe(1);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('reauthorizes terminal receipt disclosure after an awaited state read', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  const definition = method(async () => ({ id: 'private-result' }));
  let revoked = false;
  try {
    await invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize: async () => {} });
    await expect(observe({ lease: { ...lease, async readRecord(key) {
      const result = await lease.readRecord(key);
      revoked = true;
      return result;
    } }, method: definition, provider, identity, expectedRevision: 2,
    authorize: async () => { if (revoked) throw new Error('private-revocation'); },
    })).rejects.toThrow('not authorized');
    expect((await read(lease, identity)).receipts.at(-1)?.status).toBe('succeeded');
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('retains a committed observation but withholds disclosure after revocation during persistence', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  const definition: Method = { ...method(async () => { throw new Error('unknown'); }), observe: async () => ({
    status: 'succeeded', result: { id: 'private-result' }, evidence: { source: 'provider', observedAt: new Date().toISOString() },
  }) };
  let revoked = false;
  try {
    await invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize: async () => {} });
    await expect(observe({ lease: { ...lease, async commitRecord(input) {
      const revision = await lease.commitRecord(input);
      revoked = true;
      return revision;
    } }, method: definition, provider, identity, expectedRevision: 2,
    authorize: async () => { if (revoked) throw new Error('private-revocation'); },
    })).rejects.toThrow('not authorized');
    expect((await read(lease, identity)).receipts.map(receipt => receipt.status)).toEqual(['admitted', 'unknown', 'succeeded']);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('captures observer authority and provider before awaited authorization', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  const definition: Method = { ...method(async () => { throw new Error('unknown'); }), observe: async (_identity, _receipt, selected) => {
    expect(selected).toBe(provider);
    return { status: 'unknown', evidence: { source: 'provider', observedAt: new Date().toISOString() } };
  } };
  let checks = 0;
  const options = { lease, method: definition, provider, identity, expectedRevision: 2,
    authorize: async () => {
      checks++;
      await Promise.resolve();
      options.authorize = async () => { throw new Error('Replacement authority must not run'); };
      options.provider = { calls: 999 };
      options.expectedRevision = 999;
    },
  };
  try {
    await invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize: async () => {} });
    expect((await observe(options)).status).toBe('unknown');
    expect(checks).toBe(3);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});

it('reads recorded terminal outcomes without claiming observation for an unsupported provider', async () => {
  const { root, lease } = await fixture();
  const provider = { calls: 0 };
  const { observe: _observe, ...base } = method(async (_input, client) => { client.calls++; return { id: 'recorded' }; });
  const definition: Method = { ...base, effect: { ...base.effect,
    guarantees: ['unfencedExternal'], receipt: { authority: 'framework', observation: 'unsupported' },
    retry: { mode: 'never', maximumAttempts: 1 },
  } };
  const authorize = async () => {};
  try {
    const original = await invoke({ lease, method: definition, provider, identity, input: { request: 'create' }, expectedRevision: 0, authorize });
    expect(await observe({ lease, method: definition, provider, identity, expectedRevision: 2, authorize })).toEqual(original);
    expect(provider.calls).toBe(1);
    const unknownIdentity = { ...identity, logicalId: 'unresolved' };
    await invoke({ lease, method: { ...definition, invoke: async () => { throw new Error('unknown'); } }, provider,
      identity: unknownIdentity, input: { request: 'create' }, expectedRevision: 0, authorize });
    await expect(observe({ lease, method: definition, provider, identity: unknownIdentity, expectedRevision: 2, authorize }))
      .rejects.toThrow('observation is unsupported');
    expect((await read(lease, unknownIdentity)).receipts.map(receipt => receipt.status)).toEqual(['admitted', 'unknown']);
    expect(provider.calls).toBe(1);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});
