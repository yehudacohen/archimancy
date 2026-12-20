import { expect, it } from 'vitest';
import { Database, TransactionalDatabase } from '../../archimancy/src/index.js';
import { createApplicationAssemblyProfileCatalog } from '../../archimancy/src/application-assembly-profiles.js';
import { toRuntimeSchema } from '@archimancy/sdk/schema-runtime';
import { EffectContractSchemaVersion, type DeploymentJsonObject } from '@archimancy/deployment-contract';
import { prepareApplicationDeploymentMethods as prepare, type ApplicationDeploymentMethodFactory } from '../src/application-deployment-methods.js';

function fixture() {
  const catalog = createApplicationAssemblyProfileCatalog('method-preparation');
  const resolved = catalog.profile('development', profile => profile.provide(TransactionalDatabase, Database.postgres.local())).plan();
  const implementation = resolved.implementations[0];
  if (!implementation?.deploymentContributor) throw new Error('Missing controlled implementation');
  const providers = [implementation.identity.provider];
  const contributors = [{ id: implementation.deploymentContributor, providers, contribute: () => ({
    nodes: [], edges: [], compositionFragments: [{ id: 'controlled', sourceNodeId: implementation.id }],
  }) }];
  const schema = toRuntimeSchema<DeploymentJsonObject>({ kind: 'jsonSchema', ref: { kind: 'jsonSchema' }, schema: {
    type: 'object', properties: { planDigest: { type: 'string' } }, required: ['planDigest'], additionalProperties: false,
  } });
  const calls: string[] = [];
  function factory(phase: 'apply' | 'readiness', contract: string): ApplicationDeploymentMethodFactory<undefined> {
    return { phase, contract, providers, create(requirement) {
      calls.push(phase);
      return { input: { planDigest: requirement.contributionDigest }, method: {
        effect: {
          apiVersion: EffectContractSchemaVersion,
          identity: { application: resolved.application, capability: 'ControlledDeployment', method: phase, revision: 'v1' },
          input: schema, result: schema, guarantees: ['unfencedExternal'],
          authority: { operationId: `deployment.${phase}`, reauthorizeOnRetry: true },
          idempotency: { mode: 'none' }, fencing: { mode: 'none' },
          receipt: { authority: 'framework', observation: 'unsupported' },
          retry: { mode: 'never', maximumAttempts: 1 }, cancellation: { mode: 'unsupported' },
        },
        async invoke() { throw new Error('Preparation must never invoke effects'); },
      } };
    } };
  }
  const factories = [factory('apply', implementation.deploymentContributor), factory('readiness', implementation.readiness)];
  return { resolved, contributors, factories, calls };
}

it('prepares apply and readiness through the existing effect contract without dispatch', () => {
  const source = fixture();
  const result = prepare(source);
  expect(source.calls).toEqual(['apply', 'readiness']);
  expect(result.bindings.map(binding => binding.requirement)).toEqual(result.requirements.artifact.requirements);
  expect(result.bindings[1]?.requirement.prerequisites).toContain(result.bindings[0]?.requirement.id);
  expect(Object.isFrozen(result.bindings[0]?.input)).toBe(true);
});

it('preflights missing readiness and mismatched provider revisions before all factories', () => {
  for (const mismatch of [false, true]) {
    const source = fixture();
    const factories = mismatch ? source.factories.map(factory => ({ ...factory,
      providers: factory.providers.map(provider => ({ ...provider, version: 'unqualified' })),
    })) : source.factories.slice(0, 1);
    expect(() => prepare({ ...source, factories })).toThrow('DEPLOYMENT_METHOD_BINDING_MISSING');
    expect(source.calls).toEqual([]);
  }
});

it('captures registrations before contributor callbacks can replace readiness factories', () => {
  const source = fixture();
  const contributor = source.contributors[0];
  if (!contributor) throw new Error('Missing fixture');
  const result = prepare({ ...source, contributors: [{ ...contributor, contribute() {
    source.factories.length = 0;
    return contributor.contribute();
  } }] });
  expect(result.bindings).toHaveLength(2);
});

it('rejects duplicate registrations and foreign-application methods', () => {
  const source = fixture();
  expect(() => prepare({ ...source, factories: [...source.factories, ...source.factories] })).toThrow('REGISTRATION_INVALID');
  expect(source.calls).toEqual([]);
  expect(() => prepare({ ...source, factories: source.factories.map(factory => ({ ...factory,
    create(requirement, contribution) {
      const created = factory.create(requirement, contribution);
      return { ...created, method: { ...created.method, effect: { ...created.method.effect,
        identity: { ...created.method.effect.identity, application: 'foreign' },
      } } };
    },
  })) })).toThrow('APPLICATION_MISMATCH');
});

it('rejects invalid and schema-mutated inputs before producing callable bindings', () => {
  for (const mutate of [false, true]) {
    const source = fixture();
    expect(() => prepare({ ...source, factories: source.factories.map(factory => ({ ...factory,
      create(requirement, contribution) {
        const created = factory.create(requirement, contribution);
        if (!mutate) return { ...created, input: {} };
        return { ...created, method: { ...created.method, effect: { ...created.method.effect,
          input: { ...created.method.effect.input, validate(value) {
            if (value && typeof value === 'object') Reflect.set(value, 'planDigest', 'changed');
            return created.method.effect.input.validate(value);
          } },
        } } };
      },
    })) })).toThrow('INPUT_INVALID');
  }
});
