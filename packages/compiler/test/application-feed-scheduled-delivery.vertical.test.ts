// typecast-file-boundary: the discovered graph's nodes are narrowed by their kind discriminants before assertions.
import { readdir, readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationFeedNode, ApplicationScheduleNode } from '@archimancy/core';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/feed-scheduled-delivery/application.ts', import.meta.url).pathname;

it('binds a feed handle that a schedule handler captures to the feed worker, as an HTTP route does', async () => {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const feed = graph.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed');
  if (!feed) throw new Error('The fixture graph has no feed.');
  const schedules = graph.nodes.filter((node): node is ApplicationScheduleNode => node.kind === 'schedule' && node.handler !== undefined);
  expect(schedules.map(node => node.definition.id).sort()).toEqual(['neutral.entries-maintenance.v1', 'neutral.entries-sweep.v1']);
  // The captured handle is recorded on each schedule, directly or through a module helper.
  for (const node of schedules) expect(node.feedBindings, node.id).toEqual([{ identifier: 'Entries', feed: { nodeId: feed.id } }]);

  const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-scheduled-delivery-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint, executionTarget: 'local' });
    const control = artifacts.find(artifact => artifact.kind === 'scheduleControlWorker');
    if (!control) throw new Error('No schedule-control worker was generated.');
    // The feed has no poll cadence, so only the captured handles give the control worker the feed worker's endpoint.
    expect(control.runtimeEndpoints?.map(endpoint => endpoint.nodeId)).toContain(feed.id);
    const directory = join(root, control.name);
    const sources = await Promise.all((await readdir(directory)).filter(file => file.endsWith('.ts')).map(file => readFile(join(directory, file), 'utf8')));
    // Each handler's `Entries` is injected as a client of the feed worker, not replayed from the entrypoint.
    const injected = sources.join('\n').match(/createApplicationFeedRuntimeClient\(\{ feed: "neutral\.scheduled-entries\.v1"[^\n]*/gu) ?? [];
    expect(injected.filter(line => !line.includes('.poll()')).length).toBeGreaterThan(0);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 240_000);

it.each([
  ['refused-job', 'Application Job neutral.refused-delivery.v1'],
  ['refused-reaction', 'Application stream processor deliver-created-create'],
])('refuses at compile time a feed captured where no worker reaches the feed worker (%s)', async (fixture, label) => {
  const refused = await discoverApplicationGraphWithExports(
    new URL(`./fixtures/feed-scheduled-delivery/${fixture}.ts`, import.meta.url).pathname, 'composition', { profile: 'local' });
  expect(refused.ok).toBe(false);
  if (refused.ok) return;
  expect(refused.error.message).toContain('APPLICATION_FEED_CAPTURE_UNBOUND');
  expect(refused.error.message).toContain(label);
  expect(refused.error.message).toContain('captures feed neutral.refused-entries.v1');
}, 240_000);
