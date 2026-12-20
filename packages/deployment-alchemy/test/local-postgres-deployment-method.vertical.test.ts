import { type DeploymentJsonObject, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { toRuntimeSchema } from '../../sdk/src/schema-runtime.js';
import { createApplicationLocalPostgresDeploymentMethod } from '../src/local-postgres-deployment-method.js';
import { applicationLocalPostgresResourcePlan } from '../src/local-postgres-resources.js';

function fixture() {
  const contribution = applicationLocalPostgresResourcePlan({
    implementationId: 'database.primary', context: 'owned-engine', containerName: 'owned-db', volumeName: 'owned-data',
    image: `postgres@sha256:${'a'.repeat(64)}`, port: 23453, credentialFile: '/private/owned/password',
  });
  const planDigest = digestApplicationDeploymentValue(contribution);
  const inputSchema = toRuntimeSchema<DeploymentJsonObject>({
    kind: 'jsonSchema', ref: { kind: 'jsonSchema' }, schema: {
      type: 'object', properties: { planDigest: { type: 'string', enum: [planDigest] } },
      required: ['planDigest'], additionalProperties: false,
    },
  });
  const resultSchema = toRuntimeSchema<DeploymentJsonObject>({
    kind: 'jsonSchema', ref: { kind: 'jsonSchema' }, schema: {
      type: 'object', properties: { planDigest: { type: 'string', enum: [planDigest] }, transaction: { type: 'string', enum: ['applied'] } },
      required: ['planDigest', 'transaction'], additionalProperties: false,
    },
  });
  return { contribution, planDigest, inputSchema, resultSchema };
}

it('binds one validated physical plan to a native method with truthful retry/fencing limits', () => {
  const options = fixture();
  const { method, planDigest } = createApplicationLocalPostgresDeploymentMethod({ application: 'app', ...options });
  expect(planDigest).toBe(options.planDigest);
  expect(method.effect.identity).toEqual({ application: 'app', capability: 'NativePostgresDeployment', method: 'apply', revision: 'v1' });
  expect(method.effect.input.validate({ planDigest }).ok).toBe(true);
  expect(method.effect.input.validate({ planDigest: `sha256:${'b'.repeat(64)}` }).ok).toBe(false);
  expect(method.effect.input.validate({ planDigest, extra: 'not-admitted' }).ok).toBe(false);
  expect(method.effect.input.emitJsonSchema()).toMatchObject({ ok: true, value: { schema: { properties: { planDigest: { enum: [planDigest] } } } } });
  expect(method.effect.result.validate({ planDigest, transaction: 'applied' }).ok).toBe(true);
  expect(method.effect.result.validate({ planDigest, transaction: 'ready' }).ok).toBe(false);
  expect(method.effect.retry).toEqual({ mode: 'never', maximumAttempts: 1 });
  expect(method.effect.fencing).toEqual({ mode: 'none' });
  expect(method.observe).toBeUndefined();
});

it('captures the schema validator before the caller can replace it', () => {
  const options = fixture();
  const { method, planDigest } = createApplicationLocalPostgresDeploymentMethod({ application: 'app', ...options });
  options.inputSchema.validate = () => ({ ok: false, error: { code: 'SCHEMA_INVALID', message: 'replaced', severity: 'error', context: {} } });
  expect(method.effect.input.validate({ planDigest }).ok).toBe(true);
  options.resultSchema.validate = () => ({ ok: false, error: { code: 'SCHEMA_INVALID', message: 'replaced', severity: 'error', context: {} } });
  expect(method.effect.result.validate({ planDigest, transaction: 'applied' }).ok).toBe(true);
});

it('rejects invalid physical contributions before a deployment method can be admitted', () => {
  const options = fixture();
  expect(() => createApplicationLocalPostgresDeploymentMethod({ application: 'app', ...options,
    contribution: { ...options.contribution, physicalClaims: [] } })).toThrow('native resource contract');
});
