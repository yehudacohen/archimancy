// typecast-file-boundary: emitted artifacts are narrowed to the runtime artifact fields the Local access inference reads.
// Profile-selected layouts through the real compiler (production layouts P2, least-privilege placement 0al).
// The neutral fixture has four worker groups, three stream processors on two databases, a model with its own
// command processor and one public gateway serving an anonymous catalog read beside a signed-in holdings read and
// command. Profile `local` keeps the authored placement; `local-production` selects a layout.
import { applicationLocalWorkloadDatabaseConnections } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { type ApplicationRuntimeArtifact, applicationPostgresFrameworkTables, applicationPostgresModelChangeInvalidationColumns,
  applicationPostgresQueryGatewayFrameworkTables } from '@archimancy/deployment-contract';
import { type ApplicationGraph, type ApplicationImplementationPlan, explainApplicationGraph } from '@archimancy/core';
import { applicationLayoutGroups } from '@archimancy/core/layout';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { emitGeneratedApplicationWorkflows } from '../src/application-workflows/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypoint = new URL('./fixtures/production-layout/app.ts', import.meta.url).pathname;
const framework = new Set(applicationPostgresFrameworkTables);

interface Compiled {
  readonly graph: ApplicationGraph;
  readonly plan: ApplicationImplementationPlan;
  readonly workers: Awaited<ReturnType<typeof emitGeneratedApplicationWorkflows>>;
  readonly reactive: Awaited<ReturnType<typeof emitGeneratedApplicationReactive>>;
}

async function compile(profile: string, root: string): Promise<Compiled> {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph, selectedImplementationPlan: plan } = discovered.value;
  if (!plan) throw new Error(`Profile ${profile} selected no implementation plan.`);
  const workers = await emitGeneratedApplicationWorkflows({ graph, entrypoint, outDir: join(root, profile, 'workflows'), executionTarget: 'local' });
  const reactive = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: join(root, profile, 'reactive'), executionTarget: 'local' });
  return { graph, plan, workers, reactive };
}

/** The runtime artifact the Local lowering reads for one emitted workload. */
function runtimeArtifact(artifact: Compiled['reactive'][number], role: 'reactive'): ApplicationRuntimeArtifact {
  return { name: artifact.nodeId, nodeId: artifact.nodeId, role, source: 'runtime.mjs', digest: `sha256:${'0'.repeat(64)}`,
    executionNodeIds: 'executionNodeIds' in artifact && artifact.executionNodeIds ? [...artifact.executionNodeIds] : [artifact.nodeId],
    databaseConsumerNodeIds: [...artifact.databaseConsumerNodeIds ?? []],
    ...('processGroupMembers' in artifact && artifact.processGroupMembers ? { processGroupMembers: artifact.processGroupMembers } : {}) } as ApplicationRuntimeArtifact;
}

/** Application tables (framework tables excluded) the workload's login role may use, as `table:access`. */
function applicationGrants(compiled: Compiled, nodeId: string): readonly string[] {
  const artifact = compiled.reactive.find(candidate => candidate.nodeId === nodeId);
  if (!artifact) throw new Error(`No emitted artifact for ${nodeId}.`);
  const connections = applicationLocalWorkloadDatabaseConnections({ graph: compiled.graph, plan: compiled.plan, artifacts: [runtimeArtifact(artifact, 'reactive')] });
  return [...new Set(connections.flatMap(connection => connection.tables).filter(table => !framework.has(table.table))
    .map(table => `${table.table}:${table.access}`))].sort();
}

/** Framework tables the workload's login role may use, as `table:access` (and `(columns)` for a column-scoped read). */
function frameworkGrants(compiled: Compiled, nodeId: string): readonly string[] {
  const artifact = compiled.reactive.find(candidate => candidate.nodeId === nodeId);
  if (!artifact) throw new Error(`No emitted artifact for ${nodeId}.`);
  const connections = applicationLocalWorkloadDatabaseConnections({ graph: compiled.graph, plan: compiled.plan, artifacts: [runtimeArtifact(artifact, 'reactive')] });
  return [...new Set(connections.flatMap(connection => connection.tables).filter(table => framework.has(table.table))
    .map(table => `${table.table}:${table.access}${table.columns ? `(${table.columns.join(',')})` : ''}`))].sort();
}

/** The framework tables that hold model rows, command inputs and outputs, or outbox payloads. */
const rowContent = ['archimancy_command_admissions', 'archimancy_command_inbox', 'archimancy_command_outbox', 'archimancy_command_results',
  'archimancy_event_outbox', 'archimancy_model_history'];

describe('profile-selected layouts through the compiler', () => {
  let root = '';
  let fine: Compiled;
  let production: Compiled;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'archimancy-production-layout-'));
    fine = await compile('local', root);
    production = await compile('local-production', root);
  }, 600_000);
  afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

  it('merges four worker groups into two workers and gives one stream group and one command processor per database', () => {
    const kinds = (graph: ApplicationGraph, kind: string) => graph.nodes.filter(node => node.kind === kind).map(node => node.name).sort();
    expect(kinds(fine.graph, 'workflowWorker')).toEqual(['enrich', 'intake', 'publish', 'retention']);
    expect(kinds(production.graph, 'workflowWorker')).toEqual(['pipeline', 'publishing']);
    expect(kinds(fine.graph, 'processor')).toEqual(['application-commands', 'archive-commands', 'holding-commands']);
    expect(kinds(production.graph, 'processor')).toEqual(['archive-processor', 'ledger-processor']);
    // Emitted processes: one per merged worker group, one per stream group.
    expect(fine.workers.map(worker => worker.workerId).sort()).toEqual(['workflow-worker.enrich', 'workflow-worker.intake', 'workflow-worker.publish', 'workflow-worker.retention']);
    expect(production.workers.map(worker => worker.workerId).sort()).toEqual(['workflow-worker.pipeline', 'workflow-worker.publishing']);
    const streams = (compiled: Compiled) => compiled.reactive.filter(artifact => artifact.kind === 'streamProcessorWorker').map(artifact => artifact.nodeId).sort();
    expect(streams(fine)).toEqual(['streamProcessorGroup.reactions']);
    expect(streams(production)).toEqual(['streamProcessorGroup.archive-reactions', 'streamProcessorGroup.ledger-reactions']);
    // Stream group members keep their own role: two scoped connections in the ledger group, one per handler.
    const ledger = production.reactive.find(artifact => artifact.nodeId === 'streamProcessorGroup.ledger-reactions');
    if (!ledger) throw new Error('Expected the ledger stream group.');
    const connections = applicationLocalWorkloadDatabaseConnections({ graph: production.graph, plan: production.plan, artifacts: [runtimeArtifact(ledger, 'reactive')] });
    expect(new Set(connections.map(connection => connection.environmentScopeIdentity)).size).toBe(2);
  });

  it('puts anonymous reads in their own workload whose role holds only their declared reads (0al)', () => {
    // Today's single public gateway: the anonymous catalog read shares a role that writes holdings.
    expect(fine.reactive.filter(artifact => artifact.kind === 'queryGateway').map(artifact => artifact.nodeId)).toEqual(['gateway.public']);
    expect(applicationGrants(fine, 'gateway.public')).toEqual(['layout_catalog_items:read', 'layout_holdings:write']);
    // The layout's authority split: the partition's role reads exactly the catalog table and writes no application table.
    expect(production.reactive.filter(artifact => artifact.kind === 'queryGateway').map(artifact => artifact.nodeId).sort())
      .toEqual(['gateway.public', 'gateway.public-reads']);
    const reads = applicationGrants(production, 'gateway.public-reads');
    const declared = production.graph.nodes.flatMap(node => node.kind === 'query' && node.id === 'query.neutral.layout.catalog.v1'
      ? node.reads.map(read => production.graph.nodes.find(model => model.id === read.model.nodeId)) : [])
      .flatMap(model => model?.kind === 'model' && model.runtime ? [`${model.runtime.tableName}:read`] : []);
    expect(declared).toEqual(['layout_catalog_items:read']);
    expect(reads).toEqual(declared);
    expect(reads.some(grant => grant.endsWith(':write'))).toBe(false);
    // The signed-in gateway keeps holdings and no longer reads the catalog.
    expect(applicationGrants(production, 'gateway.public')).toEqual(['layout_holdings:write']);
  });

  it('gives the anonymous-read partition no framework table holding model rows, commands or outboxes (0al)', () => {
    const reads = frameworkGrants(production, 'gateway.public-reads');
    expect(reads).toEqual([...applicationPostgresQueryGatewayFrameworkTables.map(table => `${table}:write`),
      'archimancy_model_change_commit_frontier:read',
      `archimancy_model_changes:read(${applicationPostgresModelChangeInvalidationColumns.join(',')})`].sort());
    for (const table of [...rowContent, 'archimancy_public_stream_events']) {
      expect(reads.some(grant => grant.startsWith(`${table}:`))).toBe(false);
    }
    expect(applicationPostgresModelChangeInvalidationColumns).not.toContain('identity');
    expect(applicationPostgresModelChangeInvalidationColumns).not.toContain('changed_fields');
    // The gateway that keeps the holdings command, and every other workload, keeps the full framework set.
    const full = applicationPostgresFrameworkTables.map(table => `${table}:write`).sort();
    expect(frameworkGrants(production, 'gateway.public')).toEqual(full);
    const others = production.reactive.filter(candidate => candidate.kind === 'streamProcessorWorker'
      || (candidate.kind === 'queryGateway' && candidate.nodeId !== 'gateway.public-reads'));
    expect(others.length).toBe(3);
    for (const artifact of others) expect(frameworkGrants(production, artifact.nodeId), artifact.nodeId).toEqual(full);
    // No layout: the one public gateway hosts the command too, so nothing changes for it.
    expect(frameworkGrants(fine, 'gateway.public')).toEqual(full);
  });

  it('records each group and its reason in the graph, the implementation plan and explain; no layout records nothing', () => {
    expect(fine.plan.profile.layout).toBeUndefined();
    expect(applicationLayoutGroups(fine.graph)).toEqual([]);
    expect(fine.graph.nodes.some(node => node.layout !== undefined)).toBe(false);
    expect(production.plan.profile.layout?.http?.[0]?.members[0]?.queries).toEqual(['neutral.layout.catalog.v1']);
    expect(applicationLayoutGroups(production.graph).map(group => `${group.kind}/${group.group}:${group.reason ?? 'base'}`)).toEqual([
      'workers/pipeline:base', 'workers/publishing:cadence', 'commands/archive-processor:base', 'commands/ledger-processor:base',
      'streams/archive-reactions:base', 'streams/ledger-reactions:base', 'http/public-reads:authority',
    ]);
    const explained = explainApplicationGraph(production.graph).nodes.find(node => node.id === 'workflow-worker.publishing');
    expect(explained?.layout).toEqual({ kind: 'workers', group: 'publishing', members: ['publish', 'retention'], reason: 'cadence',
      note: 'publishing and retention run on their own schedule' });
  });

  it('compiles layout.workers with { remaining: true } fallback selector into the exact remaining worker groups', async () => {
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local-production-remaining' });
    if (!discovered.ok) throw new Error(discovered.error.message);
    const { graph, selectedImplementationPlan: plan } = discovered.value;
    expect(plan?.profile.layout?.workers?.[1]?.members).toEqual([{ remaining: true }]);
    const workers = graph.nodes.filter(node => node.kind === 'workflowWorker');
    expect(workers.map(node => node.name).sort()).toEqual(['pipeline', 'publishing']);
    expect(workers.find(node => node.name === 'publishing')?.layout).toEqual({
      kind: 'workers',
      group: 'publishing',
      members: ['publish', 'retention'],
      reason: 'cadence',
      note: 'remaining workers run on their own schedule',
    });
  });
});
