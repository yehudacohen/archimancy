// An AWS EKS environment that names no workflow engine runs its workflows on the shared platform's Rivet engine,
// as the Local runtime does on its own. Naming Hatchet still selects the platform's Hatchet tenant.
import { app, applicationGraphFor, type } from '@archimancy/archimancy';
import {
  applicationDeploymentGraphForImplementationPlan,
  compileApplicationEksProductPlan,
  type ApplicationEksProductPlatformServices,
  type ApplicationEksProductSpec,
} from '@archimancy/deployment-compiler';
import { readApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import type { ApplicationWorkflowWorkerNode } from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { workflowContract } from '../../compiler/src/application-workflows/contracts.js';
import { workflowResources } from '../../compiler/src/application-workflows/resources.js';
import { bindEksProductWorkloads } from '../../compiler/src/pipeline/eks-product-workloads.js';
import type { TypeKroCompositionResource } from '../../compiler/src/pipeline/typekro-artifact-contracts.js';
import { defineAwsEksPlatform, defineAwsEksRuntime } from '../src/aws-eks.js';
import { defineEnvironments } from '../src/index.js';

function resolveFixtureOutputs(value: unknown): unknown {
  if (typeof value === 'string') {
    const match = /^output:\/\/(.+)\/([^/]+)$/u.exec(value);
    if (!match) return value;
    const [, id, output] = match;
    if (output === 'nameServers') return ['ns-1.example.net', 'ns-2.example.net'];
    if (output === 'endpoint') return 'https://cluster.example.invalid';
    if (output === 'clusterArn') return 'arn:aws:eks:us-east-1:123456789012:cluster/shared-platform-cluster';
    if (output === 'clusterName') return 'shared-platform-cluster';
    if (output === 'serviceIpv4Cidr') return '172.20.0.0/16';
    if (output === 'certificateAuthorityData') return 'Y2EtZml4dHVyZQ==';
    if (output === 'certificate') return '-----BEGIN CERTIFICATE-----\nY2EtZml4dHVyZQ==\n-----END CERTIFICATE-----\n';
    if (output === 'hostedZoneId') return `Z${id?.length ?? 0}FIXTURE`;
    if (output === 'roleArn') return `arn:aws:iam::123456789012:role/${id}`;
    if (output === 'bucketName') return `shared-platform-${id?.replaceAll('.', '-') ?? 'objects'}`;
    return `${id}:${output}`;
  }
  if (Array.isArray(value)) return value.map(resolveFixtureOutputs);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, resolveFixtureOutputs(entry)]));
  }
  return value;
}

/** A shared platform whose tenant publishes both a Rivet engine and a Hatchet tenant. */
function platformOutputs() {
  const platform = defineAwsEksPlatform({
    release: '2026.12',
    name: 'shared-platform',
    accountId: '123456789012',
    region: 'us-east-1',
    parentDomain: 'example.test',
    awsProfile: 'platform-admin',
    approvedFirstApply: false,
    natImageId: 'ami-0123456789abcdef0',
    acmeEmail: 'ops@example.test',
    tenants: [{ product: 'ledger', environments: ['staging'], databases: ['main'], rivet: true, hatchet: true }],
  });
  const document = platform.compile().resources
    .find((resource) => resource.id === 'platform.outputs-document')?.configuration.document;
  return readApplicationAwsPlatformOutputs(JSON.stringify(resolveFixtureOutputs(document)));
}

function program(saga = false) {
  // The product's staging namespace, where the platform projects its database Secrets.
  const application = app('ledger', { namespace: 'ledger-staging' });
  application.workflow(
    'ledger.settle.v1',
    { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
    async () => ({ ok: true }),
  );
  if (saga) {
    // A product program declares the database its records live in; the platform binds it per environment.
    application.database.postgres('main', { schema: { transfers: pgTable('transfers', { id: text('id').primaryKey() }) } });
    application.transaction.saga('ledger.transfer.v1', { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      async (_input, transfer) => {
        await transfer.step('hold', async () => ({ id: 'hold' }), { compensate: async () => undefined });
        return { ok: true };
      });
  }
  return application;
}

/** Binds the environment, plans the product from the spec it publishes, then binds again with the planned bindings. */
function plannedEnvironment(uses?: ApplicationEksProductPlatformServices, saga = false) {
  const outputs = platformOutputs();
  const pending = defineEnvironments(program(saga), {
    databases: ['main'],
    staging: defineAwsEksRuntime({ environment: 'staging', ...(uses ? { uses } : {}) }),
  });
  // typecast: the AWS EKS runtime publishes its product spec in the binding's untyped metadata record.
  const spec = pending.environments.staging?.metadata?.productSpec as ApplicationEksProductSpec | undefined;
  if (!spec) throw new Error('Expected the EKS product spec.');
  const { bindings } = compileApplicationEksProductPlan(outputs, spec);
  const application = program(saga);
  const environments = defineEnvironments(application, {
    databases: ['main'],
    staging: defineAwsEksRuntime({ environment: 'staging', bindings, ...(uses ? { uses } : {}) }),
  });
  const authored = applicationGraphFor(application);
  if (!authored) throw new Error('Expected the application graph.');
  const plan = application.implementationPlan('staging');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, plan);
  const engines = graph.nodes.filter((node) => node.kind === 'provider' && node.id === 'provider.workflow-engine');
  return { spec, bindings, engines, graph, authored, plan, explanation: environments.explain('staging') };
}

describe('AWS EKS runtime WorkflowEngine default', () => {
  it('plans the platform Rivet workflow engine when the environment names none', () => {
    const { spec, bindings, engines, explanation } = plannedEnvironment();

    expect(spec.uses).toEqual({ actorRuntime: 'rivet', workflowEngine: 'rivet' });
    expect(bindings.workflows).toMatchObject({ kind: 'rivet', pool: 'workflows' });
    expect(engines).toHaveLength(1);
    expect(engines[0]).toMatchObject({ implementation: 'rivet-workflows', config: { kind: 'rivet-workflows', pool: 'workflows' } });
    expect(engines[0]?.kind === 'provider' ? JSON.stringify(engines[0].config) : '').not.toContain('hatchet');
    expect(explanation.defaults).toMatchObject({ workflowEngine: 'rivet' });
    expect(explanation.providers).toContainEqual(expect.objectContaining({ token: 'WorkflowEngine', kind: 'rivet-workflows' }));
  });

  it('keeps an explicit Hatchet selection on the platform Hatchet tenant', () => {
    const { spec, bindings, engines, explanation } = plannedEnvironment({ workflowEngine: 'hatchet' });

    expect(spec.uses).toEqual({ workflowEngine: 'hatchet' });
    expect(bindings.workflows).toMatchObject({ kind: 'hatchet' });
    expect(engines).toHaveLength(1);
    expect(engines[0]).toMatchObject({ implementation: 'hatchet', config: { kind: 'hatchet', provision: false } });
    expect(explanation.overrides.uses).toEqual(['workflowEngine']);
    expect(explanation.providers).toContainEqual(expect.objectContaining({ token: 'WorkflowEngine', kind: 'hatchet-external' }));
  });

  it.each([['the platform Hatchet tenant', { workflowEngine: 'hatchet' } as const], ['the platform Rivet engine', undefined]])(
    'keeps Saga records in the product database on %s',
    (_engine, uses) => {
      const { bindings, graph, authored, plan } = plannedEnvironment(uses, true);
      const worker = graph.nodes.find((node): node is ApplicationWorkflowWorkerNode => node.kind === 'workflowWorker');
      if (!worker) throw new Error('Expected a workflow worker');
      const database = bindings.databases.find((candidate) => candidate.id === 'main');
      if (!database) throw new Error('Expected the product database binding');
      // Before: on the shared Hatchet tenant the plan was refused, because no engine database Secret could be named.
      const deployment = workflowResources(workflowContract(graph, worker), 'ledger-workflows', 'registry.example/ledger@sha256:abc', 'sha256:abc', true)
        .find((resource) => resource.kind === 'Deployment');
      expect(JSON.stringify(deployment)).toContain(JSON.stringify({ name: 'ARCHIMANCY_SAGA_DATABASE_URL',
        valueFrom: { secretKeyRef: { name: database.connectionSecret.name, key: database.connectionSecret.key, optional: false } } }));
      if (!deployment) throw new Error('Expected the workflow worker Deployment');

      // The product binding gives the worker its own database role, through the platform pooler where it has one;
      // the Saga store only runs transactions, so a transaction-pooled connection carries it.
      const saga = graph.nodes.find((node) => node.kind === 'saga');
      if (!saga) throw new Error('Expected the Saga node');
      const artifact = { nodeId: worker.id, name: 'ledger-workflows', role: 'workflow' as const, source: '/workspace/workflow.mjs',
        digest: `sha256:${'a'.repeat(64)}` as const, executionNodeIds: [worker.id, saga.id], databaseConsumerNodeIds: [saga.id] };
      // typecast: the generated Deployment is plain JSON, which the binder takes as a TypeKro composition resource.
      const resource = JSON.parse(JSON.stringify(deployment)) as TypeKroCompositionResource;
      const [bound] = bindEksProductWorkloads([resource], bindings, authored, plan, [artifact]);
      // typecast: the bound Deployment is untyped TypeKro JSON; the test reads only its container environment entries.
      const env = JSON.parse(JSON.stringify(bound)).spec.template.spec.containers
        .flatMap((container: { env?: unknown[] }) => container.env ?? []) as { name: string; value?: string; valueFrom?: { secretKeyRef?: { name: string } } }[];
      const sagaUrl = env.find((variable) => variable.name === 'ARCHIMANCY_SAGA_DATABASE_URL');
      expect(sagaUrl?.valueFrom?.secretKeyRef?.name).not.toBe(database.connectionSecret.name);
      expect(sagaUrl?.valueFrom?.secretKeyRef?.name).toMatch(new RegExp(`^${database.connectionSecret.name}`, 'u'));
      expect(database.pooling).toBe('transaction');
      expect(env.find((variable) => variable.name === 'ARCHIMANCY_POSTGRES_POOLING')?.value).toBe('transaction');
    },
  );
});
