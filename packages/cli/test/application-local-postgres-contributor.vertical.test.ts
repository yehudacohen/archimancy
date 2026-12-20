import { compileApplicationImplementationContributions } from '@archimancy/deployment-compiler/implementation-contributions';
import { expect, it } from 'vitest';
import { createApplicationAssemblyProfileCatalog } from '../../archimancy/src/application-assembly-profiles.js';
import { config, Database, secret, TransactionalDatabase } from '../../archimancy/src/index.js';
import { type ApplicationLocalPostgresContributionBinding, applicationLocalPostgresContributor } from '../src/application-local-postgres-contributor.js';

function fixture() {
  const catalog = createApplicationAssemblyProfileCatalog('native-contribution');
  const provider = Database.postgres.local({
    context: config.env('DB_CONTEXT'), maxConnections: 240,
    physical: { port: 23451, containerName: 'owned-postgres', volumeName: 'owned-postgres-data' },
    runtimeCredential: secret.env('DB_RUNTIME_PASSWORD'),
  });
  const plan = catalog.profile('development', profile => {
    profile.provide(TransactionalDatabase, provider);
    profile.provide(TransactionalDatabase.named('shared'), provider);
  }).plan();
  const implementation = plan.implementations[0];
  if (!implementation) throw new Error('Missing implementation');
  const binding: ApplicationLocalPostgresContributionBinding = {
    implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
    resources: {
      implementationId: implementation.id, context: 'owned-context', image: `postgres@sha256:${'c'.repeat(64)}`,
      containerName: 'owned-postgres', volumeName: 'owned-postgres-data', port: 23451,
      maxConnections: 240, credentialFile: '/private/test/admin',
      runtimeBootstrap: { credentialFile: '/private/test/runtime', scriptFile: '/private/test/bootstrap' },
    },
    configuration: [{ reference: 'DB_CONTEXT', value: 'owned-context' }],
    administratorCredential: { source: 'generated' },
    runtimeCredential: { source: 'environment', reference: 'DB_RUNTIME_PASSWORD' },
  };
  return { plan, binding };
}

it('lowers the authored shared provider into one native retained volume and dependent container', () => {
  const { plan, binding } = fixture();
  const contributor = applicationLocalPostgresContributor([binding]);
  const output = compileApplicationImplementationContributions(plan, [contributor]);
  expect(output).toHaveLength(1);
  expect(output[0]?.contribution.nodes.map(node => node.lifecycle.deletion)).toEqual(['retain', 'delete']);
  expect(output[0]?.contribution.physicalClaims).toHaveLength(2);
  expect(output[0]?.contribution.edges).toHaveLength(1);
  expect(output[0]?.contribution.compositionFragments).toEqual([]);
  if (!binding.resources.runtimeBootstrap) throw new Error('Missing bootstrap');
  Reflect.set(binding.resources.runtimeBootstrap, 'credentialFile', '/private/mutated');
  expect(compileApplicationImplementationContributions(plan, [contributor])).toEqual(output);
});

it('rejects changed configuration, mismatched Secret provenance and missing bindings before native planning', () => {
  const { plan, binding } = fixture();
  for (const candidate of [
    { ...binding, configurationDigest: `sha256:${'f'.repeat(64)}` },
    { ...binding, resources: { ...binding.resources, maxConnections: 241 } },
    { ...binding, resources: { ...binding.resources, port: 23452 } },
    { ...binding, resources: { ...binding.resources, volumeName: 'foreign-data' } },
    // typecast: the negative fixture deliberately selects the generated-source union branch.
    { ...binding, runtimeCredential: { source: 'generated' as const } },
    { ...binding, configuration: [{ reference: 'DB_CONTEXT', value: 'another-context' }] },
  ]) {
    expect(() => compileApplicationImplementationContributions(plan, [applicationLocalPostgresContributor([candidate])])).toThrow(/LOCAL_POSTGRES_/);
  }
  expect(() => compileApplicationImplementationContributions(plan, [applicationLocalPostgresContributor([])])).toThrow(/BINDING_MISMATCH/);
});
