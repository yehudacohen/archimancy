import { expect, it } from 'vitest';
import { app, applicationGraphFor, Database, EventLog, TransactionalDatabase } from '../../archimancy/src/index.js';
import type { ApplicationGraph, ApplicationImplementationPlan } from '@archimancy/core';
import { applicationDeploymentGraphForImplementationPlan } from '../src/implementation-plan-graph.js';

const image = `registry.example/postgres@sha256:${'c'.repeat(64)}`;

function local(maxConnections: number, port: number) {
  return Database.postgres.local({ image, maxConnections,
    physical: { port, containerName: `neutral-${port}`, volumeName: `neutral-${port}-data` } });
}

function selectedDatabase(authored: ApplicationGraph | undefined, plan: ApplicationImplementationPlan) {
  if (!authored) throw new Error('Missing graph');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, plan);
  const node = graph.nodes.find(candidate => candidate.kind === 'provider' && candidate.interface === 'TransactionalDatabase'
    && JSON.stringify(candidate.config?.qualification ?? null).includes('"name":"main"'));
  return node?.kind === 'provider' ? node.config : undefined;
}

// The program names the capability it needs; the selected environment supplies its implementation. A program's
// own implementation only serves profiles that leave the capability unbound.
it('selects the profile binding over the program binding for the same capability', () => {
  const application = app('neutral-precedence', { namespace: 'neutral-system' });
  application.profile('supplied', profile => {
    profile.provide(TransactionalDatabase.named('main'), local(500, 24501));
  });
  application.profile('unbound', profile => {
    profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-events', namespace: 'neutral-system' }));
  });
  const provider = application.provide(TransactionalDatabase.named('main'), local(77, 24577));
  application.database.bind('main', { provider, schema: {} });

  expect(selectedDatabase(applicationGraphFor(application.composition), application.implementationPlan('supplied'))).toMatchObject({
    assemblyBinding: { profile: 'supplied' },
    transactionalDatabase: { maxConnections: 500, physical: { port: 24501 } },
  });
  const unbound = selectedDatabase(applicationGraphFor(application.composition), application.implementationPlan('unbound'));
  expect(unbound).not.toHaveProperty('assemblyBinding');
  expect(JSON.stringify(unbound)).toContain('24577');
});
