import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { toRuntimeSchema } from '@archimancy/sdk/schema-runtime';
import { digestApplicationDeploymentValue, EffectContractSchemaVersion, type CapabilityEffectMethod, type DeploymentJsonObject } from '@archimancy/deployment-contract';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { admitApplicationAlchemyDeploymentOperation } from '../src/operational-deployment-admission.js';
import { invokeApplicationAlchemyOperationalEffect } from '../src/operational-effect-invocation.js';
import { inspectApplicationAlchemyDeploymentEvidence as inspect } from '../src/operational-deployment-evidence.js';

const binding = { transitionId: 'original', implementationId: 'database.primary', operation: 'apply',
  planDigest: `sha256:${'1'.repeat(64)}`, inputDigest: digestApplicationDeploymentValue({ value: 'request' }),
} satisfies Omit<Parameters<typeof inspect>[0], 'lease' | 'contract' | 'authorize'>;
function method(unknown: boolean): CapabilityEffectMethod<DeploymentJsonObject, DeploymentJsonObject, undefined> {
  const schema = toRuntimeSchema<DeploymentJsonObject>({ kind: 'jsonSchema', ref: { kind: 'jsonSchema' },
    schema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false },
  });
  return { effect: { apiVersion: EffectContractSchemaVersion,
    identity: { application: 'app', capability: 'ControlledProvider', method: 'apply', revision: 'v1' },
    input: schema, result: schema, guarantees: ['unfencedExternal'],
    authority: { operationId: 'deployment.apply', reauthorizeOnRetry: true },
    idempotency: { mode: 'none' }, fencing: { mode: 'none' },
    receipt: { authority: 'framework', observation: 'unsupported' },
    retry: { mode: 'never', maximumAttempts: 1 }, cancellation: { mode: 'unsupported' },
  }, async invoke() { if (unknown) throw new Error('Uncertain provider'); return { value: 'retained-result' }; } };
}

it.each([false, true])('inspects original evidence without dispatch or state creation (unknown=%s)', async unknown => {
  const root = await mkdtemp(join(tmpdir(), 'deployment-evidence-'));
  const lease = await acquireApplicationAlchemyOperationalLease(root, applicationAlchemyOperationalIdentity({ application: 'app', name: 'owned' }), { owner: 'test' });
  try {
    const selected = method(unknown);
    const options = { ...binding, lease, contract: selected.effect, authorize: async () => {} };
    expect(await inspect(options)).toEqual({ identity: undefined, revision: 0, receipt: undefined });
    expect(await lease.listRecordKeys('')).toEqual([]);
    const identity = await admitApplicationAlchemyDeploymentOperation({ ...binding, lease, effect: selected.effect.identity });
    expect(await inspect(options)).toEqual({ identity, revision: 0, receipt: undefined });
    await invokeApplicationAlchemyOperationalEffect({ lease, identity, method: selected, provider: undefined,
      input: { value: 'request' }, expectedRevision: 0, authorize: async () => {},
    });
    const keys = await lease.listRecordKeys('');
    const before = await Promise.all(keys.map(key => lease.readRecord(key)));
    const evidence = await inspect(options);
    expect(evidence.identity).toEqual(identity);
    expect(evidence.revision).toBe(2);
    expect(evidence.receipt?.status).toBe(unknown ? 'unknown' : 'succeeded');
    expect(Object.isFrozen(evidence.receipt)).toBe(true);
    await expect(inspect({ ...options, inputDigest: `sha256:${'3'.repeat(64)}` })).rejects.toThrow('admission changed');
    let checks = 0;
    await expect(inspect({ ...options, authorize: async () => { if (++checks === 2) throw new Error('revoked'); } })).rejects.toThrow('authorization was denied');
    expect(checks).toBe(2);
    expect(await lease.listRecordKeys('')).toEqual(keys);
    expect(await Promise.all(keys.map(key => lease.readRecord(key)))).toEqual(before);
  } finally { await lease.release(); await rm(root, { recursive: true, force: true }); }
});
