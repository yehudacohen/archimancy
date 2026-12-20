import { timingSafeEqual } from 'node:crypto';
import {
  type ApplicationWorkflowInvocationMetadata,
  type ApplicationWorkflowRuntime,
  applicationWorkflowCausalPrincipalMetadata,
  applicationWorkflowDeliveryProofMetadata,
  authenticateApplicationWorkflowInvocation,
  createMemoryWorkflowScheduleStore,
  rehydrateDurableWorkflowSchedules,
  withDurableWorkflowScheduleRegistry,
} from '@archimancy/archimancy/workflow-runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createRivetWorkflowRuntime,
  startRivetWorkflowWorker,
} from '../src/workflow-runtime.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

const internalOperationSecret = 'neutral-dynamic-schedule-journey-secret-at-least-32-chars';
const applicationName = 'neutral-dynamic-journey';

function verifyRivetDeliveryProof(options: {
  readonly contract: string;
  readonly input: object;
  readonly metadata: {
    readonly idempotencyKey?: string;
    readonly trustedContext?: ApplicationWorkflowInvocationMetadata['trustedContext'];
    readonly causalPrincipal?: unknown;
    readonly deliveryProof?: string;
  };
}): void {
  expect(typeof options.metadata.deliveryProof).toBe('string');
  const receivedProof = options.metadata.deliveryProof ?? '';
  const reconstructed: ApplicationWorkflowInvocationMetadata = {
    ...(options.metadata.idempotencyKey ? { idempotencyKey: options.metadata.idempotencyKey } : {}),
    ...(options.metadata.trustedContext ? { trustedContext: options.metadata.trustedContext } : {}),
    ...(options.metadata.causalPrincipal
      ? {
          [applicationWorkflowCausalPrincipalMetadata]:
            // typecast: workflow runtime stores serialized causal principal JSON across Rivet actor boundary.
            options.metadata.causalPrincipal as NonNullable<
              ApplicationWorkflowInvocationMetadata[typeof applicationWorkflowCausalPrincipalMetadata]
            >,
        }
      : {}),
  };
  const expected = authenticateApplicationWorkflowInvocation({
    application: applicationName,
    contract: options.contract,
    input: options.input,
    metadata: reconstructed,
    secret: internalOperationSecret,
  });
  const expectedProof = expected[applicationWorkflowDeliveryProofMetadata] ?? '';
  expect(receivedProof.length).toBe(expectedProof.length);
  expect(timingSafeEqual(Buffer.from(receivedProof, 'utf8'), Buffer.from(expectedProof, 'utf8'))).toBe(true);
}

describe('Rivet dynamic workflow schedule multi-hop journey and rehydration', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'workflows' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('reconciles from a stream processor, rehydrates into a fresh Rivet engine, fires on cron tick across split pools, verifies delivery proofs, and commits state', async () => {
    const durableScheduleStore = createMemoryWorkflowScheduleStore(applicationName);

    // 1. Simulate a Model.on.update stream processor reconciling a dynamic workflow schedule
    //    against a prior workflow engine (e.g. before switching workflowEngine to Rivet).
    const priorEngine: ApplicationWorkflowRuntime = {
      async run() { throw new Error('unused'); },
      async start() { throw new Error('unused'); },
      async attach() { throw new Error('unused'); },
      async schedule() { throw new Error('unused'); },
      async signal() { throw new Error('unused'); },
      async reconcileSchedule(contract, schedule) {
        return {
          id: schedule.id,
          revision: schedule.revision,
          ...(schedule.fencingRevision !== undefined ? { fencingRevision: schedule.fencingRevision } : {}),
          state: schedule.enabled ? 'created' : 'removed',
          providerId: `legacy-engine-uuid:${contract}:${schedule.id}`,
        };
      },
    };
    const streamProcessorWorkflowRuntime = withDurableWorkflowScheduleRegistry(priorEngine, {
      applicationId: applicationName,
      store: durableScheduleStore,
    });

    const causalPrincipal = {
      id: 'principal:stream-operator-1',
      identity: {
        id: 'identity:stream-operator-1',
        kind: 'human' as const,
        issuer: `archimancy://${applicationName}`,
        subject: 'stream-operator-1',
      },
      grantIds: ['grant:schedule-reconcile'],
    };
    const trustedContext = {
      values: { principalScope: 'scope-neutral-1' },
      digest: 'c'.repeat(64),
    } as const;
    const scheduledInput = {
      entityId: 'entity-101',
      generation: 1,
    } as const;
    const processorSignedMetadata = authenticateApplicationWorkflowInvocation({
      application: applicationName,
      contract: 'alpha.scheduled.v1',
      input: scheduledInput,
      secret: internalOperationSecret,
      metadata: {
        idempotencyKey: 'stream-evt-101:alpha.scheduled.v1:reconcile',
        causationId: 'stream-evt-101',
        correlationId: 'entity-101',
        trustedContext,
        [applicationWorkflowCausalPrincipalMetadata]: causalPrincipal,
      },
    });

    const longScheduleId = `neutral-entity-schedule-${'a'.repeat(60)}-101`;
    const priorReconcile = await streamProcessorWorkflowRuntime.reconcileSchedule(
      'alpha.scheduled.v1',
      {
        id: longScheduleId,
        expression: '* * * * *',
        revision: 'rev-1',
        fencingRevision: 1,
        enabled: true,
        input: scheduledInput,
      },
      processorSignedMetadata,
    );
    expect(priorReconcile.state).toBe('created');
    expect(priorReconcile.providerId).toContain('legacy-engine-uuid:');

    // 2. Switch to a brand-new Rivet engine (zero pre-existing Rivet schedules) with two split pools.
    const contractPools: Readonly<Record<string, string>> = {
      'alpha.scheduled.v1': 'workflows-alpha',
      'beta.commit.v1': 'workflows-beta',
    };

    const committedRecords: Array<{
      readonly entityId: string;
      readonly generation: number;
      readonly causalPrincipalId: string;
      readonly trustedContextDigest: string;
      readonly parentPool: string;
      readonly childPool: string;
    }> = [];

    const workerAlpha = await startRivetWorkflowWorker({
      ...engine.connection,
      pool: 'workflows-alpha',
      hostId: 'journey-worker-alpha',
      contractPools,
      workflows: {
        'alpha.scheduled.v1': async (ctx) => {
          expect(ctx.runId).toMatch(/^sched_[a-f0-9]{32}$/u);
          expect(ctx.runId.length).toBeLessThanOrEqual(64);
          verifyRivetDeliveryProof({
            contract: 'alpha.scheduled.v1',
            input: ctx.input,
            metadata: ctx.metadata,
          });
          expect(ctx.metadata.causalPrincipal).toEqual(causalPrincipal);
          expect(ctx.metadata.trustedContext).toEqual(trustedContext);

          const entityId = String(Reflect.get(ctx.input, 'entityId'));
          const generation = Number(Reflect.get(ctx.input, 'generation'));
          const childInput = {
            entityId,
            generation,
            parentPool: 'workflows-alpha',
          };
          const childMetadata = authenticateApplicationWorkflowInvocation({
            application: applicationName,
            contract: 'beta.commit.v1',
            input: childInput,
            secret: internalOperationSecret,
            metadata: {
              idempotencyKey: `${ctx.runId}:beta.commit.v1`,
              causationId: ctx.runId,
              trustedContext,
              [applicationWorkflowCausalPrincipalMetadata]: causalPrincipal,
            },
          });
          return ctx.child<typeof childInput, { readonly committed: boolean; readonly childPool: string }>(
            'beta.commit.v1',
            childInput,
            { key: `commit-${entityId}`, metadata: childMetadata },
          );
        },
      },
    });

    const workerBeta = await startRivetWorkflowWorker({
      ...engine.connection,
      pool: 'workflows-beta',
      hostId: 'journey-worker-beta',
      contractPools,
      workflows: {
        'beta.commit.v1': async (ctx) => {
          expect(ctx.runId).toMatch(/^child_[a-f0-9]{32}$/u);
          expect(ctx.runId.length).toBeLessThanOrEqual(64);
          expect(`${ctx.runId}:model-edit:commit`.length).toBeLessThanOrEqual(256);
          verifyRivetDeliveryProof({
            contract: 'beta.commit.v1',
            input: ctx.input,
            metadata: ctx.metadata,
          });
          expect(ctx.metadata.causalPrincipal).toEqual(causalPrincipal);
          expect(ctx.metadata.trustedContext).toEqual(trustedContext);

          return ctx.step('commit-record', () => {
            const entityId = String(Reflect.get(ctx.input, 'entityId'));
            const generation = Number(Reflect.get(ctx.input, 'generation'));
            const parentPool = String(Reflect.get(ctx.input, 'parentPool'));
            const principalObj = ctx.metadata.causalPrincipal as { readonly id: string }; // typecast: verified above against causalPrincipal.
            committedRecords.push({
              entityId,
              generation,
              causalPrincipalId: principalObj.id,
              trustedContextDigest: ctx.metadata.trustedContext?.digest ?? '',
              parentPool,
              childPool: 'workflows-beta',
            });
            return { committed: true, childPool: 'workflows-beta' };
          });
        },
      },
    });

    const rivetRegistryClient = withDurableWorkflowScheduleRegistry(
      createRivetWorkflowRuntime({
        ...engine.connection,
        pool: 'workflows-alpha',
        contractPools,
      }),
      {
        applicationId: applicationName,
        store: durableScheduleStore,
      },
    );

    try {
      // 3. Worker startup rehydration automatically restores the persisted schedule into Rivet.
      const rehydrated = await rehydrateDurableWorkflowSchedules({
        runtime: workerAlpha.runtime,
        store: durableScheduleStore,
        contracts: ['alpha.scheduled.v1'],
      });
      expect(rehydrated).toEqual({ total: 1, rehydrated: 1, unchanged: 0, stale: 0 });

      // Idempotent second startup pass leaves the active Rivet schedule unchanged.
      const secondPass = await rehydrateDurableWorkflowSchedules({
        runtime: workerAlpha.runtime,
        store: durableScheduleStore,
        contracts: ['alpha.scheduled.v1'],
      });
      expect(secondPass).toEqual({ total: 1, rehydrated: 0, unchanged: 1, stale: 0 });

      // 4. Wait for the real Rivet applicationWorkflowSchedule actor alarm to fire on the next UTC minute boundary.
      const deadline = Date.now() + 75_000;
      while (committedRecords.length < 1 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }

      expect(committedRecords.length).toBeGreaterThanOrEqual(1);
      expect(committedRecords[0]).toEqual({
        entityId: 'entity-101',
        generation: 1,
        causalPrincipalId: 'principal:stream-operator-1',
        trustedContextDigest: 'c'.repeat(64),
        parentPool: 'workflows-alpha',
        childPool: 'workflows-beta',
      });

      // 5. Disabling the schedule removes it from both Rivet and the durable registry.
      const removed = await rivetRegistryClient.reconcileSchedule('alpha.scheduled.v1', {
        id: longScheduleId,
        expression: '* * * * *',
        revision: 'rev-2',
        fencingRevision: 2,
        enabled: false,
        input: scheduledInput,
      });
      expect(removed.state).toBe('removed');
      expect(await durableScheduleStore.listActiveForContracts(['alpha.scheduled.v1'])).toEqual([]);
    } finally {
      await rivetRegistryClient.close();
      await workerBeta.stop();
      await workerAlpha.stop();
    }
  }, 95_000);
});
