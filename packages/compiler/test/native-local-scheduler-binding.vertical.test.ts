import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { applicationInProcessImplementationDependencies } from '@archimancy/deployment-compiler/implementation-contributions';
import { expect, it } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

it('keeps the authored Scheduler.local binding when deriving exported workflow start schedules', async () => {
  const entrypoint = new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph, selectedImplementationPlan: plan } = discovered.value;
  if (!plan) throw new Error('Missing actual selected plan');
  const scheduler = graph.nodes.find(node => node.id === 'provider.scheduler');
  const implementation = plan.implementations.find(value => value.identity.provider.export === 'Scheduler.local');
  if (scheduler?.kind !== 'provider' || !implementation) throw new Error('Missing authored selected Scheduler.local');
  expect(scheduler.implementation).toBe('local-scheduler');
  expect(scheduler.config?.assemblyBinding).toMatchObject({ implementationId: implementation.id,
    configurationDigest: implementation.identity.configurationDigest, profile: 'local' });
  expect(applicationInProcessImplementationDependencies(implementation, plan.dependencies)).toEqual([]);
  expect(graph.nodes.some(node => node.kind === 'schedule' && node.target?.kind === 'durableStart'
    && node.scheduler.nodeId === scheduler.id)).toBe(true);

  // A missing typed input stays a missing selected binding. Re-discover genuine
  // public source instead of attaching authority to altered or reconstructed JSON.
  const source = await readFile(entrypoint, 'utf8');
  const omitted = source.replace('application.provide(Scheduler, localScheduler);', '')
    .replace('  profile.provide(Scheduler, localScheduler);', '');
  expect(omitted).not.toBe(source);
  const directory = await mkdtemp(join(dirname(entrypoint), '.native-scheduler-absence-'));
  try {
    const absentEntrypoint = join(directory, 'application.ts');
    await writeFile(absentEntrypoint, omitted);
    const absent = await discoverApplicationGraphWithExports(absentEntrypoint, 'composition', { profile: 'local' });
    if (!absent.ok) throw new Error(absent.error.message);
    const placeholder = absent.value.graph.nodes.find(node => node.id === 'provider.scheduler');
    if (placeholder?.kind !== 'provider') throw new Error('Missing derived unbound Scheduler placeholder');
    expect(placeholder.implementation).toBe('target-selected');
    expect(placeholder.config?.assemblyBinding).toBeUndefined();
    expect(absent.value.selectedImplementationPlan?.implementations.some(value => value.identity.provider.export === 'Scheduler.local')).toBe(false);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60_000);
