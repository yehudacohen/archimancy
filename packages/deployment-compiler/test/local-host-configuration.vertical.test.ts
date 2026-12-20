import type { ApplicationImplementationPlan } from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { expect, test } from 'vitest';
import { app, Database, EventLog, TransactionalDatabase } from '../../archimancy/src/index.js';
import {
  applicationLocalHostDockerContextKey,
  applicationLocalHostFixedCapacityEventLogsKey,
  completeApplicationLocalHostConfiguration,
} from '../src/local-host-configuration.js';

const image = `registry.invalid/postgres@sha256:${'d'.repeat(64)}`;

/** One environment's plan, with the Docker context and event log size either named or left to the host. */
function plan(named: { readonly context?: string; readonly storageSize?: '1Gi' }): ApplicationImplementationPlan {
  const application = app('neutral-host-config', { namespace: 'neutral-system' });
  application.profile('local', profile => {
    profile.provide(TransactionalDatabase.named('main'), Database.postgres.local({ ...named.context ? { context: named.context } : {},
      image, physical: { port: 24461, containerName: 'neutral-host-config-db', volumeName: 'neutral-host-config-data' } }));
    profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-host-config-events', namespace: 'neutral-system',
      ...named.storageSize ? { storageSize: named.storageSize } : {} }));
  });
  return application.implementationPlan('local');
}

function eventLogOf(selected: ApplicationImplementationPlan): string {
  const events = selected.implementations.find(node => node.identity.provider.export === 'EventLog.jetStream');
  if (!events) throw new Error('Missing event log');
  return events.id;
}

test('selects, for a retained environment created under orbstack and a 1Gi event log, the plan it was created with', () => {
  const created = plan({ context: 'orbstack', storageSize: '1Gi' });
  const completed = completeApplicationLocalHostConfiguration(plan({}), {
    [applicationLocalHostDockerContextKey]: 'orbstack',
    [applicationLocalHostFixedCapacityEventLogsKey]: JSON.stringify([eventLogOf(created)]),
  });
  expect(digestApplicationDeploymentValue(completed)).toBe(digestApplicationDeploymentValue(created));
  expect(completed).toEqual(created);
});

test('names the host context in a new environment plan and keeps its event log on a plain volume', () => {
  const completed = completeApplicationLocalHostConfiguration(plan({}), { [applicationLocalHostDockerContextKey]: 'neutral-host' });
  expect(digestApplicationDeploymentValue(completed)).toBe(digestApplicationDeploymentValue(plan({ context: 'neutral-host' })));
});

test('leaves what the program names, and every plan selected without the Local host, unchanged', () => {
  const named = plan({ context: 'neutral-named' });
  expect(completeApplicationLocalHostConfiguration(named, { [applicationLocalHostDockerContextKey]: 'neutral-host' })).toBe(named);
  const unnamed = plan({});
  expect(completeApplicationLocalHostConfiguration(unnamed, undefined)).toBe(unnamed);
  expect(completeApplicationLocalHostConfiguration(unnamed, {})).toBe(unnamed);
});
