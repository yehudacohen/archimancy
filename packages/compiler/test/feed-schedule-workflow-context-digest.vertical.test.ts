import {
  app,
  applicationAdmittedContextDigest,
  applicationGraphFor,
  applicationRequestContextValues,
  applicationScheduleInvocationAdmission,
  WorkflowEngine,
} from '@archimancy/archimancy';
import { createApplicationTaskOperationRuntime } from '@archimancy/archimancy/task-operation-runtime';
import { type ApplicationWorkloadAuthorityEnvelope, createApplicationExecutionPrincipalV1 } from '@archimancy/core';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

const testSecret = 'a-stable-secret-containing-at-least-thirty-two-characters';

describe('feed -> stream processor -> workflow trusted-context digest propagation', () => {
  it('normalizes canonical sha256:-prefixed workflow trusted-context digests and emits bare 64-hex digests for schedule-driven feed writes while failing closed on malformed digests', () => {
    const application = app('neutral-catalog-sync', { namespace: 'neutral-catalog' });
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({ name: 'catalog-workflows' }));
    application.workflow('neutral.publication.import.v1', {
      input: type({ reference: 'string' }),
      output: type({ imported: 'boolean' }),
    }, async () => ({ imported: true }));

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected neutral catalog application graph.');
    const worker = graph.nodes.find(node => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflow worker node.');

    // Emitted workflow worker normalizes HMAC-verified `sha256:<64-hex>` trusted-context
    // digests to bare 64-hex before admitting the execution principal, covering both direct
    // schedule-started workflows and in-flight retries of pre-existing stream events.
    const workerSource = generatedWorkerSource(workflowContract(graph, worker));
    expect(workerSource).toContain("rawTrustedContext.digest.slice('sha256:'.length).toLowerCase()");

    // Schedule admissions carry a `sha256:<64-hex>` digest, whereas feed/relational writes
    // emit bare 64-hex digests via applicationAdmittedContextDigest so downstream stream
    // processors, workflow tasks, and relational commit scopes stay 100% consistent.
    const scheduleAdmission = applicationScheduleInvocationAdmission({
      applicationId: 'neutral-catalog-sync',
      environmentId: 'staging',
      definitionId: 'sync-schedule',
      instanceId: 'default',
      occurrenceId: 'occ-1',
      admittedAt: '2026-12-05T10:00:00.000Z',
      maximumAgeSeconds: 300,
      trigger: 'schedule',
    });
    expect(scheduleAdmission.trustedContext.digest).toMatch(/^sha256:[a-f0-9]{64}$/u);

    const feedValues = applicationRequestContextValues(
      scheduleAdmission.principal,
      scheduleAdmission.authorityRevision,
      scheduleAdmission.trustedContext.values,
    );
    const feedDigest = applicationAdmittedContextDigest({ values: feedValues, digestSecret: testSecret });
    expect(feedDigest).toMatch(/^[a-f0-9]{64}$/u);

    const envelope: ApplicationWorkloadAuthorityEnvelope = {
      apiVersion: 'archimancy.workloadAuthority/v1alpha1',
      id: 'env-import',
      workloadIdentity: {
        id: 'identity:neutral-catalog-sync:workload:import-publication',
        kind: 'workload',
        issuer: 'archimancy://neutral-catalog-sync',
        subject: 'import-publication',
      },
      operationId: 'archimancy://models/PublicationRecord/operations/update',
      catalogRevision: 'catalog-1',
      restrictions: {
        target: { kind: 'all' },
        predicates: [],
        transport: { kind: 'transport', bindingId: 'PublicationRecord-commands', transport: 'workflow' },
        audience: { kind: 'audience', audience: 'workflow-worker.neutral-catalog-sync' },
      },
      inputSchemaDigest: 'sha256:input',
      audiences: ['workflow-worker.neutral-catalog-sync'],
      transports: ['workflow'],
      delegation: 'forbidden',
      impersonation: 'forbidden',
    };

    const admittedAt = new Date().toISOString();
    const deadline = new Date(Date.now() + 15 * 60_000).toISOString();
    const principalInput = {
      application: 'neutral-catalog-sync',
      executionKind: 'task' as const,
      executionId: 'run-1',
      attempt: 1,
      workloadIdentity: envelope.workloadIdentity,
      envelopes: [envelope],
      audience: ['workflow-worker.neutral-catalog-sync'],
      catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1',
      admittedAt,
      deadline,
      cancellationRevision: 'active:run-1',
      authenticationMethod: 'verified-workflow-delivery' as const,
    };
    const executionPrincipal = createApplicationExecutionPrincipalV1({
      ...principalInput,
      trustedContextDigest: feedDigest,
    });

    const runtime = createApplicationTaskOperationRuntime({
      commands: [{
        id: 'models.PublicationRecord.update.v1',
        bindingId: 'PublicationRecord-commands',
        model: 'PublicationRecord',
        inputSchema: {
          type: 'object',
          properties: { reference: { type: 'string' }, sourceUrl: { type: 'string' } },
          required: ['reference', 'sourceUrl'],
          additionalProperties: false,
        },
        databaseUrl: 'postgres://unused',
        key: input => String(Reflect.get(input, 'reference')),
      }],
      cursorSecret: testSecret,
      eventLogPublisher: {
        async publish() { return { stream: 'events', sequence: 1, duplicate: false, subject: 'commands', messageId: 'cmd-1' }; },
        async drain() {},
      },
      admitExecution: async () => executionPrincipal,
      authorizeExecution: async () => ({ allowed: false as const, code: 'AUTHORIZATION_NO_GRANT', message: 'stop' }),
    });

    // Valid bare 64-hex feed digest binds cleanly without throwing.
    expect(() => runtime.bind(
      {
        updateRecord: {
          commandId: 'models.PublicationRecord.update.v1',
          operationId: envelope.operationId,
          boundKeys: [],
          envelope,
        },
      },
      executionPrincipal,
      {
        invocationId: 'run-1',
        idempotencyKey: 'run-1',
        attempt: 1,
        deadline,
        cancellationRevision: 'active:run-1',
        trustedContext: { values: {}, digest: feedDigest },
        signal: new AbortController().signal,
      },
    )).not.toThrow();

    // Normalized `sha256:<64-hex>` digest from a schedule admission also binds cleanly.
    const normalizedScheduleDigest = scheduleAdmission.trustedContext.digest.slice('sha256:'.length).toLowerCase();
    const schedulePrincipal = createApplicationExecutionPrincipalV1({
      ...principalInput,
      trustedContextDigest: normalizedScheduleDigest,
    });
    expect(() => runtime.bind(
      {
        updateRecord: {
          commandId: 'models.PublicationRecord.update.v1',
          operationId: envelope.operationId,
          boundKeys: [],
          envelope,
        },
      },
      schedulePrincipal,
      {
        invocationId: 'run-1',
        idempotencyKey: 'run-1',
        attempt: 1,
        deadline,
        cancellationRevision: 'active:run-1',
        trustedContext: { values: {}, digest: normalizedScheduleDigest },
        signal: new AbortController().signal,
      },
    )).not.toThrow();

    // Malformed inherited digest still fails closed.
    expect(() => runtime.bind(
      {
        updateRecord: {
          commandId: 'models.PublicationRecord.update.v1',
          operationId: envelope.operationId,
          boundKeys: [],
          envelope,
        },
      },
      executionPrincipal,
      {
        invocationId: 'run-1',
        idempotencyKey: 'run-1',
        attempt: 1,
        trustedContext: { values: {}, digest: 'not-a-valid-digest' },
        signal: new AbortController().signal,
      },
    )).toThrow('Application task operation inherited an invalid trusted-context digest.');
  });
});
