import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as ConfigProvider from 'effect/ConfigProvider';
import { createApplicationPostgresRoleObservationMethod, type ApplicationPostgresRoleObservationRuntime } from '@archimancy/runtime-postgres/sql';
import { toRuntimeSchema } from '@archimancy/sdk/schema-runtime';
import type { JsonObject } from '@archimancy/core';
import { invokeApplicationAlchemyOperationalDeployment as invoke } from '../src/operational-deployment-method.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { withApplicationAlchemyOperationalLease } from '../src/deployment-lease.js';
import { admitApplicationAlchemyDeploymentTransition } from '../src/operational-deployment-admission.js';

const planDigest = `sha256:${'1'.repeat(64)}`;
const objectSchema = (properties: JsonObject, required: string[]) => toRuntimeSchema<JsonObject>({
  kind: 'jsonSchema', ref: { kind: 'jsonSchema' }, schema: { type: 'object', properties, required, additionalProperties: false },
});
function method() {
  return createApplicationPostgresRoleObservationMethod({ application: 'app', planDigest, database: 'owned', role: 'runtime',
    inputSchema: objectSchema({ planDigest: { type: 'string', enum: [planDigest] } }, ['planDigest']),
    resultSchema: objectSchema({ planDigest: { type: 'string', enum: [planDigest] },
      database: { type: 'string', enum: ['owned'] }, role: { type: 'string', enum: ['runtime'] },
      restrictedRole: { const: true }, observedAt: { type: 'string', format: 'date-time' },
    }, ['planDigest', 'database', 'role', 'restrictedRole', 'observedAt']),
  });
}

it('admits readiness separately, checks authority and records exact role observation without redispatch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'postgres-role-method-'));
  const deployment = applicationAlchemyOperationalIdentity({ application: 'app', name: 'owned' });
  let calls = 0;
  try {
    const transition = await withApplicationAlchemyOperationalLease({ stateRoot: root }, deployment, lease =>
      admitApplicationAlchemyDeploymentTransition({ lease, authorize: async () => {}, request: {
        operation: 'apply', applicationArtifactDigest: planDigest, implementationPlanDigest: planDigest,
        physicalPlanDigest: planDigest, executionRequirementsDigest: planDigest,
      } }));
    const options = { deployment, stateRoot: root, method: method(), input: { planDigest },
      provider: { async unsafe() { calls++; return [{ database: 'owned', role: 'runtime', session_role: 'runtime',
        row_security: 'on', rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false,
        rolreplication: false, rolinherit: false, rolcanlogin: true, has_membership: false }]; } },
      expectedRevision: 0, configuration: ConfigProvider.fromUnknown({}),
      admission: { transitionId: transition.transitionId, implementationId: 'database.primary', operation: 'readiness', planDigest },
      authorizeAdmission: async () => {}, authorize: async ({ operationId }: { operationId: string }) => {
        expect(operationId).toBe('deployment.readiness');
      },
    } satisfies Parameters<typeof invoke<ApplicationPostgresRoleObservationRuntime['value']>>[0];
    await expect(invoke({ ...options, authorizeAdmission: async () => { throw new Error('denied'); } })).rejects.toThrow('denied');
    expect(calls).toBe(0);
    const receipt = await invoke(options);
    expect(receipt).toMatchObject({ status: 'succeeded', result: { planDigest, database: 'owned', role: 'runtime', restrictedRole: true } });
    expect(calls).toBe(1);
    await expect(invoke({ ...options, expectedRevision: 2 })).rejects.toThrow('not invoked');
    expect(calls).toBe(1);
    await expect(invoke({ ...options, input: { planDigest: `sha256:${'2'.repeat(64)}` } })).rejects.toThrow('invalid');
    expect(calls).toBe(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('retains plan input and conservative observation guarantees', () => {
  const observed = method();
  expect(observed.effect.input.validate({ planDigest }).ok).toBe(true);
  expect(observed.effect.input.validate({ planDigest, extra: true }).ok).toBe(false);
  expect(observed.effect.retry).toEqual({ mode: 'never', maximumAttempts: 1 });
  expect(observed.effect.receipt.observation).toBe('unsupported');
  expect(observed.effect.cancellation.mode).toBe('unsupported');
});
