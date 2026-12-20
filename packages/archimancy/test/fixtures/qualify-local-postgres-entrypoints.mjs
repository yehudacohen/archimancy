import assert from 'node:assert/strict';
import { Database, TransactionalDatabase, createApplicationAssemblyProfileCatalog } from '@archimancy/archimancy';
import { compileApplicationImplementationContributions } from '@archimancy/deployment-compiler/implementation-contributions';
import { applicationLocalPostgresResourcePlan } from '@archimancy/deployment-alchemy/local-postgres';

// Package-boundary qualification only. The physical input is never executed.
const database = Database.postgres.local();
assert.equal(database.kind, 'local-postgres');
assert.equal(Database.postgres().kind, 'postgres');
const catalog = createApplicationAssemblyProfileCatalog('packaged-authoring');
const plan = catalog.profile('development', profile => {
  profile.provide(TransactionalDatabase, database);
  profile.provide(TransactionalDatabase.named('shared'), database);
}).plan();
assert.equal(plan.implementations.length, 1);
assert.equal(plan.bindings.length, 2);
const [implementation] = plan.implementations;
assert.equal(implementation.identity.provider.export, 'Database.postgres.local');
assert.equal(implementation.maturity, 'experimental');
assert.equal(implementation.deploymentFamily, undefined);
assert.deepEqual(implementation.configuration, { kind: 'local-postgres', retention: 'retain' });
const contribution = applicationLocalPostgresResourcePlan({
  implementationId: implementation.id,
  context: 'test-only-context', containerName: 'test-only-postgres', volumeName: 'test-only-data',
  image: `postgres@sha256:${'c'.repeat(64)}`, port: 23451,
  credentialFile: '/private/test-only/admin',
  runtimeBootstrap: { credentialFile: '/private/test-only/runtime', scriptFile: '/private/test-only/bootstrap' },
});
const output = compileApplicationImplementationContributions(plan, [{
  id: '@archimancy/deployment-alchemy/providers/local-postgres',
  providers: [{ package: '@archimancy/archimancy', export: 'Database.postgres.local', version: '0.1.0' }],
  contribute(node, dependencies) {
    assert.equal(node.id, implementation.id);
    assert.equal(dependencies.length, 0);
    return { ...contribution, compositionFragments: [] };
  },
}]);
assert.equal(output.length, 1);
assert.deepEqual(output[0].contribution.nodes.map(node => node.lifecycle.deletion), ['retain', 'delete']);
assert.equal(output[0].contribution.physicalClaims.length, 2);
assert.equal(output[0].contribution.edges.length, 1);
console.log(JSON.stringify({ status: 'passed', scope: 'installed authoring and pure planning entrypoints', implementations: 1, bindings: 2, resourcesPlanned: 2, resourcesStarted: 0, cliContributorQualified: false }));
