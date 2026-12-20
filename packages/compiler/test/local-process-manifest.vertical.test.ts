// Local process manifest construction from a compiled graph (production layouts L6), on the neutral production-layout
// fixture: profile `local` keeps the authored placement, `local-production` selects a layout. The manifest describes
// each process (kind, group, member units, workload) before anything starts and joins the live pids at Ready.
import { applicationLocalProcessManifest, applicationLocalProcessManifestEntries, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import type { ApplicationGraph } from '@archimancy/core';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/production-layout/app.ts', import.meta.url).pathname;

type ProcessInput = { readonly nodeId: string; readonly artifact: Pick<ApplicationRuntimeArtifact, 'nodeId' | 'name' | 'role' | 'processGroupMembers'> };

async function compile(profile: string, root: string): Promise<{ readonly graph: ApplicationGraph; readonly processes: readonly ProcessInput[] }> {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const reactive = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: join(root, profile, 'reactive'), executionTarget: 'local' });
  const emitted: ProcessInput[] = reactive.map(artifact => ({ nodeId: `runtime:${artifact.nodeId}`, artifact: { nodeId: artifact.nodeId, name: artifact.name,
    role: artifact.kind === 'queryGateway' ? 'http' : 'reactive',
    ...('processGroupMembers' in artifact && artifact.processGroupMembers ? { processGroupMembers: artifact.processGroupMembers } : {}) } }));
  // Workers and command processors are single graph nodes; their process artifact is named after the node.
  const nodes: ProcessInput[] = graph.nodes.filter(node => node.kind === 'workflowWorker' || node.kind === 'processor')
    .map(node => ({ nodeId: `runtime:${node.id}`, artifact: { nodeId: node.id, name: node.name, role: node.kind === 'processor' ? 'processor' : 'workflow' } }));
  return { graph, processes: [...emitted, ...nodes] };
}

describe('local process manifest from a compiled graph', () => {
  let root = '';
  let fine: Awaited<ReturnType<typeof compile>>;
  let production: Awaited<ReturnType<typeof compile>>;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'archimancy-process-manifest-'));
    fine = await compile('local', root);
    production = await compile('local-production', root);
  }, 600_000);
  afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

  const summary = (compiled: typeof fine) => applicationLocalProcessManifestEntries(compiled.graph, compiled.processes)
    .map(entry => `${entry.kind}/${entry.group}[${entry.units.join(',')}]${entry.layout ? ` ${entry.layout.kind}:${entry.layout.reason ?? 'base'}` : ''}`);

  it('without a layout lists each authored unit as its own group and records no layout', () => {
    const entries = applicationLocalProcessManifestEntries(fine.graph, fine.processes);
    expect(entries.some(entry => entry.layout !== undefined)).toBe(false);
    const counts = (kind: string) => entries.filter(entry => entry.kind === kind).length;
    expect(counts('worker')).toBe(4);
    expect(counts('command-processor')).toBe(3);
    expect(counts('stream-processor')).toBe(3);
    expect(counts('http')).toBe(1);
    expect(entries.filter(entry => entry.kind === 'worker').map(entry => entry.group)).toEqual(['enrich', 'intake', 'publish', 'retention']);
    expect(entries.every(entry => entry.units.length >= 1 && entry.workload.name.length > 0)).toBe(true);
  });

  it('with a layout lists each merged group with its member units, kind and reason', () => {
    const entries = applicationLocalProcessManifestEntries(production.graph, production.processes);
    const counts = (kind: string) => entries.filter(entry => entry.kind === kind).length;
    expect(counts('worker')).toBe(2);
    expect(counts('command-processor')).toBe(2);
    expect(counts('stream-processor')).toBe(2);
    expect(counts('http')).toBe(2);
    expect(summary(production)).toEqual(expect.arrayContaining([
      'worker/pipeline[intake,enrich] workers:base',
      'worker/publishing[publish,retention] workers:cadence',
      'http/public-reads[public] http:authority',
    ]));
    const publishing = entries.find(entry => entry.group === 'publishing');
    expect(publishing?.layout).toEqual({ kind: 'workers', reason: 'cadence', note: 'publishing and retention run on their own schedule' });
    // A stream group lists its handlers as units.
    const ledger = entries.find(entry => entry.kind === 'stream-processor' && entry.group === 'ledger-reactions');
    expect(ledger?.units.length).toBe(2);
    // Fewer processes than the fine-grained placement, from the same source.
    expect(entries.length).toBeLessThan(applicationLocalProcessManifestEntries(fine.graph, fine.processes).length);
  });

  it('joins live pids, refuses a process set that differs, and holds no environment, secret or path', () => {
    const entries = applicationLocalProcessManifestEntries(production.graph, production.processes);
    const live = entries.map((entry, index) => ({ nodeId: entry.nodeId, pid: 1000 + index }));
    const manifest = applicationLocalProcessManifest({ application: 'neutral-production-layout', profile: 'local-production', sequence: 1, entries, live });
    expect(manifest.layout).toBe(true);
    expect(manifest.processes.map(process => process.nodeId)).toEqual([...entries.map(entry => entry.nodeId)].sort());
    expect(new Set(manifest.processes.map(process => process.pid)).size).toBe(entries.length);
    expect(() => applicationLocalProcessManifest({ application: 'a', profile: 'p', sequence: 1, entries, live: live.slice(1) })).toThrow('LOCAL_PROCESS_MANIFEST_PROCESSES_MISMATCH');
    expect(() => applicationLocalProcessManifest({ application: 'a', profile: 'p', sequence: 1, entries,
      live: live.map((value, index) => index === 0 ? { nodeId: 'runtime:other', pid: value.pid } : value) })).toThrow('LOCAL_PROCESS_MANIFEST_PROCESSES_MISMATCH');
    const text = JSON.stringify(manifest);
    expect(text).not.toMatch(/\/(?:Users|private|tmp|var)\//u);
    for (const process of manifest.processes) expect(Object.keys(process).every(key => ['group', 'kind', 'layout', 'nodeId', 'pid', 'units', 'workload'].includes(key))).toBe(true);
    expect(applicationLocalProcessManifest({ application: 'a', profile: 'p', sequence: 1, entries: summaryEntries(fine), live: summaryEntries(fine).map((entry, index) => ({ nodeId: entry.nodeId, pid: 5 + index })) }).layout).toBe(false);
  });
});

function summaryEntries(compiled: { readonly graph: ApplicationGraph; readonly processes: readonly ProcessInput[] }) {
  return applicationLocalProcessManifestEntries(compiled.graph, compiled.processes);
}
