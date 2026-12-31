import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, Database, JobRuntime, TransactionalDatabase, WorkflowEngine } from '@archimancy/archimancy';
import type { ApplicationWorkflowWorkerNode } from '@archimancy/core';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationJobs } from '../../compiler/src/application-jobs/index.js';
import { createApplicationRequiredNativeEnvironment } from '../../compiler/src/application-required-native-environment.js';
import { workflowContract } from '../../compiler/src/application-workflows/contracts.js';
import { workflowResources } from '../../compiler/src/application-workflows/resources.js';
import { generatedWorkerSource } from '../../compiler/src/application-workflows/source.js';
import { applicationImplementationRuntimeConnections } from '../../deployment-compiler/src/implementation-runtime-connections.js';
import { applicationDeploymentGraphForImplementationPlan } from '../../deployment-compiler/src/implementation-plan-graph.js';
import { applicationLocalWorkloadDatabaseConnections } from '../../deployment-compiler/src/local-workload-database-access.js';
import { defineEnvironments } from '../src/index.js';
import { defineLocalRuntime } from '../src/local.js';

const tickets = pgTable('tickets', { id: text('id').primaryKey(), subject: text('subject').notNull() });

/** The selected physical graph `archimancy dev` plans from, for the `local` environment. */
function localGraph(application: {
  readonly composition: Parameters<typeof applicationGraphFor>[0];
  implementationPlan(profile: string): Parameters<typeof applicationDeploymentGraphForImplementationPlan>[1];
}) {
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Expected the authored application graph');
  return applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('local'));
}

describe('building blocks on the Local runtime', () => {
  it('emits durable Jobs against the one database Local binds under both its default and its name', async () => {
    const application = app('neutral-jobs', { namespace: 'neutral-jobs' });
    const provider = application.provide(TransactionalDatabase, Database.postgres());
    application.provide(JobRuntime, JobRuntime.local({ persistence: 'application-database' }));
    application.database.bind('support', { provider, schema: { tickets } });
    application.job('tickets.count.v1', {
      input: type({ subject: 'string' }), output: type({ words: 'number' }),
    }, {}, async function countWords(input) { return { words: input.subject.split(' ').length }; });
    defineEnvironments(application, { databases: ['support'], local: defineLocalRuntime() });

    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-local-building-blocks-'));
    try {
      const artifacts = await emitGeneratedApplicationJobs({
        graph: localGraph(application), outDir, entrypoint: import.meta.filename, executionTarget: 'local',
      });
      expect(artifacts.map(artifact => artifact.jobIds)).toEqual([['job.tickets.count.v1']]);
      const [controller] = artifacts;
      if (!controller?.localReadiness) throw new Error('The Local job controller declares no readiness');
      // Local issues the controller its connection to the application database before it starts.
      expect(controller.requiredNativeEnvironment?.environmentNames).toEqual(['ARCHIMANCY_JOB_DATABASE_URL']);
      const authored = applicationGraphFor(application.composition);
      if (!authored) throw new Error('Expected the authored application graph');
      const connections = applicationLocalWorkloadDatabaseConnections({
        graph: authored, plan: application.implementationPlan('local'),
        artifacts: [{ name: controller.name, nodeId: controller.providerId, role: 'job', source: controller.sourcePath,
          digest: `sha256:${controller.digest.replace(/^sha256:/u, '')}`, readiness: controller.localReadiness, executionNodeIds: [],
          databaseConsumerNodeIds: [...controller.databaseConsumerNodeIds ?? []] }],
      });
      expect(connections.map(connection => connection.connectionEnvName)).toEqual(['ARCHIMANCY_JOB_DATABASE_URL']);
      expect(connections[0]?.deferredStores).toEqual([]);
      expect(connections[0]?.tables).toContainEqual({ schema: 'public', table: 'archimancy_job_runs', access: 'write' });
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});

describe('starter-form database', () => {
  it('emits durable Jobs when the application declares only a named database', async () => {
    const application = app('neutral-named-jobs', { namespace: 'neutral-named-jobs' });
    application.database.postgres('main', { schema: { tickets } });
    application.job('tickets.count.v1', {
      input: type({ subject: 'string' }), output: type({ words: 'number' }),
    }, {}, async function countWords(input) { return { words: input.subject.split(' ').length }; });
    defineEnvironments(application, { databases: ['main'], local: defineLocalRuntime() });
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-local-named-jobs-'));
    try {
      const artifacts = await emitGeneratedApplicationJobs({
        graph: localGraph(application), outDir, entrypoint: import.meta.filename, executionTarget: 'local',
      });
      expect(artifacts.map(artifact => artifact.jobIds)).toEqual([['job.tickets.count.v1']]);
      const authored = applicationGraphFor(application.composition);
      if (!authored) throw new Error('Expected the authored application graph');
      expect(applicationImplementationRuntimeConnections(authored, application.implementationPlan('local')))
        .toContainEqual(expect.objectContaining({ consumerNodeId: 'job.tickets.count.v1', connectionEnvName: 'ARCHIMANCY_JOB_DATABASE_URL' }));
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});

describe('job lifecycle events', () => {
  it('lets an application subscribe to a job outcome', () => {
    const application = app('neutral-job-events', { namespace: 'neutral-job-events' });
    const provider = application.provide(TransactionalDatabase, Database.postgres());
    application.provide(JobRuntime, JobRuntime.local({ persistence: 'application-database' }));
    application.database.bind('support', { provider, schema: { tickets } });
    const Count = application.job('tickets.count.v1', {
      input: type({ subject: 'string' }), output: type({ words: 'number' }),
    }, {}, async function countWords(input) { return { words: input.subject.split(' ').length }; });
    application.events.of(Count.events.succeeded).onEvent(async function recordCount() {});
    defineEnvironments(application, { databases: ['support'], local: defineLocalRuntime() });
    const graph = localGraph(application);
    expect(graph.nodes.some(node => node.kind === 'streamProcessor' || node.kind === 'processor')).toBe(true);
  });
});

/** A Saga with one compensated step, on an application that binds its database. */
function sagaApplication(name: string) {
  const application = app(name, { namespace: name });
  const provider = application.provide(TransactionalDatabase, Database.postgres({ name: `${name}-db` }));
  application.database.bind('support', { provider, schema: { tickets } });
  application.transaction.saga('tickets.credit.v1', { input: type({ ticketId: 'string' }), output: type({ done: 'boolean' }) },
    { deadline: '5m', recoveryDeadline: '1h' },
    async (_input, saga) => {
      await saga.step('hold', async () => ({ id: 'hold' }), { compensate: async () => undefined });
      return { done: true };
    });
  return application;
}

function workerOf(graph: ReturnType<typeof localGraph>): ApplicationWorkflowWorkerNode {
  const worker = graph.nodes.find((node): node is ApplicationWorkflowWorkerNode => node.kind === 'workflowWorker');
  if (!worker) throw new Error('Expected a workflow worker');
  return worker;
}

describe('Sagas', () => {
  it('connects a Saga to the application database under archimancy dev', () => {
    const application = sagaApplication('neutral-local-saga');
    defineEnvironments(application, { databases: ['support'], local: defineLocalRuntime() });
    const graph = localGraph(application);
    const contract = workflowContract(graph, workerOf(graph), undefined, [], [], undefined, 'local');
    expect(contract.databaseConsumerNodeIds).toContain('saga.tickets.credit.v1');
    const readers = createApplicationRequiredNativeEnvironment();
    generatedWorkerSource(contract, 'local', readers);
    expect(readers.manifest().environmentNames).toContain('ARCHIMANCY_SAGA_DATABASE_URL');
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected the authored application graph');
    expect(applicationImplementationRuntimeConnections(authored, application.implementationPlan('local')))
      .toContainEqual(expect.objectContaining({ consumerNodeId: 'saga.tickets.credit.v1', connectionEnvName: 'ARCHIMANCY_SAGA_DATABASE_URL' }));
  });

  it('keeps Saga records in the application database Secret on the Rivet engine', () => {
    const application = sagaApplication('neutral-rivet-saga');
    application.provide(WorkflowEngine, WorkflowEngine.rivet({ namespace: 'neutral-rivet-saga', pool: 'workflows' }));
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected the authored application graph');
    const deployment = workflowResources(workflowContract(graph, workerOf(graph)), 'neutral-rivet-saga-workflows', 'registry.example/saga@sha256:abc', 'sha256:abc', true)
      .find(resource => resource.kind === 'Deployment');
    expect(JSON.stringify(deployment)).toContain(JSON.stringify({ name: 'ARCHIMANCY_SAGA_DATABASE_URL',
      valueFrom: { secretKeyRef: { name: 'neutral-rivet-saga-db-app', key: 'uri', optional: false } } }));
  });

  it('refuses a Local profile that binds no database for a Saga', () => {
    const application = app('neutral-unbound-saga', { namespace: 'neutral-unbound-saga' });
    application.provide(TransactionalDatabase, Database.postgres());
    application.transaction.saga('tickets.credit.v1', { input: type({ ticketId: 'string' }), output: type({ done: 'boolean' }) },
      async () => ({ done: true }));
    application.profile('local', profile => profile.provide(JobRuntime, JobRuntime.local()));
    // Before: the Saga was skipped and its worker failed at start on a missing variable.
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected the authored application graph');
    expect(() => applicationImplementationRuntimeConnections(authored, application.implementationPlan('local')))
      .toThrow(/CONNECTION_PROVIDER_BINDING_MISSING: saga saga\.tickets\.credit\.v1 uses TransactionalDatabase provider\.transactional-database, which profile local does not bind/u);
  });
});

describe('Local defaults', () => {
  it('runs durable Jobs without the application choosing a JobRuntime', async () => {
    const application = app('neutral-default-jobs', { namespace: 'neutral-default-jobs' });
    const provider = application.provide(TransactionalDatabase, Database.postgres());
    application.database.bind('support', { provider, schema: { tickets } });
    application.job('tickets.count.v1', {
      input: type({ subject: 'string' }), output: type({ words: 'number' }),
    }, {}, async function countWords(input) { return { words: input.subject.split(' ').length }; });
    const environments = defineEnvironments(application, { databases: ['support'], local: defineLocalRuntime() });
    expect(environments.explain('local').providers).toContainEqual(expect.objectContaining({ token: 'JobRuntime', kind: 'JobRuntime.local' }));
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-local-default-jobs-'));
    try {
      const artifacts = await emitGeneratedApplicationJobs({
        graph: localGraph(application), outDir, entrypoint: import.meta.filename, executionTarget: 'local',
      });
      expect(artifacts.map(artifact => artifact.jobIds)).toEqual([['job.tickets.count.v1']]);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });
});
