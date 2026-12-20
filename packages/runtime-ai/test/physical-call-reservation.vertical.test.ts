// typecast-file-boundary: test harnesses adapt PGlite and fake TanStack adapters to verify durable physical-call reservation end-to-end.
import { PGlite } from '@electric-sql/pglite';
import {
  type ApplicationTanStackPhysicalCallFacts,
  createApplicationTanStackPhysicalCallMiddleware,
} from '@archimancy/ai-tanstack';
import { EventType, type AnyTextAdapter, type StreamChunk } from '@tanstack/ai';
import { describe, expect, it } from 'vitest';
import {
  ApplicationAIPhysicalCallConflictError,
  ApplicationAIPhysicalCallLeaseError,
  type ApplicationAIPhysicalCallBudgetSettlement,
  type ApplicationAIPhysicalCallSql,
  type ApplicationAIPhysicalCallStore,
  applicationPostgresAIPhysicalCallsSchemaSql,
  applicationPostgresAIPhysicalCallsSchemaStatements,
  createDurableAIPhysicalCallManager,
  createInMemoryApplicationAIPhysicalCallStore,
  createPostgresApplicationAIPhysicalCallStore,
} from '../src/physical-call-reservation.js';

async function createPGlitePhysicalCallHarness(): Promise<{
  readonly sql: ApplicationAIPhysicalCallSql;
  readonly statements: string[];
  readonly close: () => Promise<void>;
}> {
  const engine = new PGlite();
  const statements: string[] = [];
  const sql: ApplicationAIPhysicalCallSql = {
    unsafe: async (query, parameters = []) => {
      statements.push(query);
      return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
    },
    begin: (work) =>
      engine.transaction((tx) =>
        work({
          unsafe: async (query, parameters = []) => {
            statements.push(query);
            return (await tx.query<Record<string, unknown>>(query, [...parameters])).rows;
          },
        }),
      ),
  };
  return {
    sql,
    statements,
    close: () => engine.close(),
  };
}

function createFakeBudgetSettlement(maxBudgetMicrounits = 1_000) {
  const active = new Map<string, { readonly reserved: number; dispatched: boolean }>();
  const uncertain = new Map<string, number>();
  const settled = new Map<string, number>();
  const released = new Set<string>();
  let heartbeats = 0;

  const committed = () =>
    [...active.values()].reduce((sum, entry) => sum + entry.reserved, 0)
    + [...uncertain.values()].reduce((sum, value) => sum + value, 0)
    + [...settled.values()].reduce((sum, value) => sum + value, 0);

  const adapter: ApplicationAIPhysicalCallBudgetSettlement = {
    async reserve(input) {
      if (committed() + input.reservedMicrounits > maxBudgetMicrounits) {
        throw Object.assign(new Error('Budget ceiling exceeded'), { code: 'BUDGET_EXCEEDED' });
      }
      active.set(input.reservationId, { reserved: input.reservedMicrounits, dispatched: false });
      return {
        reservationId: input.reservationId,
        reservationRef: `budget-reservation:${input.reservationId}`,
        leaseToken: `budget-lease-${input.reservationId}`,
        reservedMicrounits: input.reservedMicrounits,
        currency: input.currency ?? 'USD',
        providerCallRef: `provider-call:${input.providerCallId}`,
      };
    },
    async heartbeat() {
      heartbeats += 1;
    },
    async bindDispatched(input) {
      const entry = active.get(input.reservationId);
      if (entry) entry.dispatched = true;
    },
    async settle(input) {
      active.delete(input.reservationId);
      uncertain.delete(input.reservationId);
      settled.set(input.reservationId, input.settledMicrounits);
      return {
        settledMicrounits: input.settledMicrounits,
        providerCostRecordRef: `provider-cost:${input.providerCallId}`,
      };
    },
    async release(input) {
      active.delete(input.reservationId);
      uncertain.delete(input.reservationId);
      released.add(input.reservationId);
    },
    async markUncertain(input) {
      const entry = active.get(input.reservationId);
      if (entry) {
        active.delete(input.reservationId);
        uncertain.set(input.reservationId, entry.reserved);
      }
      return { reconciliationRef: `reconcile:${input.providerCallId}` };
    },
  };

  return {
    adapter,
    active,
    uncertain,
    settled,
    released,
    committed,
    get heartbeats() {
      return heartbeats;
    },
  };
}

function runPhysicalCallSuite(
  label: string,
  createStore: () => Promise<{
    readonly store: ApplicationAIPhysicalCallStore;
    readonly close: () => Promise<void>;
  }>,
) {
  describe(`durable AI physical-call reservation (${label})`, () => {
    it('allocates monotonic ordinals, heartbeats leases, replays completed calls, wakes joiners, and settles budget idempotently', async () => {
      const { store, close } = await createStore();
      try {
        let nowMs = Date.parse('2026-12-01T15:00:00.000Z');
        const budget = createFakeBudgetSettlement(1_000);
        const manager = createDurableAIPhysicalCallManager({
          store,
          leaseOwner: 'worker-alpha',
          leaseDurationMs: 10_000,
          budget: budget.adapter,
          clock: () => new Date(nowMs),
        });

        const baseReq = {
          providerCallId: 'call-1',
          operationId: 'op-1',
          invocationId: 'inv-1',
          runId: 'run-1',
          phase: 'agent-loop' as const,
          conversationCheckpointHash: 'c'.repeat(64),
          logicalModel: 'model-primary',
          provider: 'provider-a',
          providerRequestHash: 'r'.repeat(64),
          reservedMicrounits: 400,
          currency: 'USD',
        };

        const opened = await manager.open(baseReq);
        expect(opened.action).toBe('dispatch');
        if (opened.action !== 'dispatch') throw new Error('expected dispatch');
        expect(opened.record.ordinal).toBe(1);
        expect(opened.record.state).toBe('reserved');
        expect(budget.committed()).toBe(400);

        // Second distinct call in the same run receives monotonic ordinal 2.
        const opened2 = await manager.open({
          ...baseReq,
          providerCallId: 'call-2',
          providerRequestHash: 'd'.repeat(64),
          reservedMicrounits: 200,
        });
        expect(opened2.action).toBe('dispatch');
        expect(opened2.record.ordinal).toBe(2);
        expect(budget.committed()).toBe(600);

        // Heartbeat renews both physical call lease and budget lease; wrong token fails.
        nowMs += 4_000;
        await expect(
          manager.heartbeat('call-1', 'wrong-lease-token'),
        ).rejects.toBeInstanceOf(ApplicationAIPhysicalCallLeaseError);
        const renewed = await manager.heartbeat('call-1', opened.record.leaseToken);
        expect(renewed.leaseExpiresAt).toBe(new Date(nowMs + 10_000).toISOString());
        expect(budget.heartbeats).toBe(1);

        // Concurrent caller opening call-1 while lease is live receives 'join' and awaits completion.
        const joined = await manager.open(baseReq);
        expect(joined.action).toBe('join');
        const waitPromise = manager.wait('call-1', { timeoutMs: 5_000 });

        await manager.markDispatched('call-1', opened.record.leaseToken, {
          providerRequestRef: 'upstream-req-1',
        });

        // assertTerminal refuses while call-1 is dispatched and call-2 is reserved.
        await expect(
          manager.assertTerminal({ operationId: 'op-1', invocationId: 'inv-1', runId: 'run-1' }),
        ).rejects.toMatchObject({ code: 'PHYSICAL_CALL_NOT_TERMINAL' });

        // Complete call-1 for 150 microunits (releasing 250 back to budget pool) and wake waiter immediately.
        const output = { kind: 'structured-output' as const, result: { answer: 'verified' } };
        const completed = await manager.complete({
          providerCallId: 'call-1',
          leaseToken: opened.record.leaseToken,
          output,
          usage: {
            inputTokens: 100,
            outputTokens: 50,
            totalTokens: 150,
            costMicrounits: 150,
            currency: 'USD',
            confidence: 'provider-reported',
          },
        });
        expect(completed.state).toBe('completed');
        expect(completed.settledMicrounits).toBe(150);
        expect(budget.committed()).toBe(350); // 150 settled + 200 active on call-2

        const waited = await waitPromise;
        expect(waited.state).toBe('completed');
        expect(waited.retainedOutput).toEqual(output);

        // Re-opening call-1 returns retained output immediately without touching budget.
        const replayed = await manager.open(baseReq);
        expect(replayed.action).toBe('return-retained');
        expect(replayed.record.retainedOutput).toEqual(output);
        expect(budget.committed()).toBe(350);

        // Conflicting request hash on call-1 refuses with PHYSICAL_CALL_REQUEST_CONFLICT.
        await expect(
          manager.open({
            ...baseReq,
            providerRequestHash: 'e'.repeat(64),
          }),
        ).rejects.toMatchObject({
          name: 'ApplicationAIPhysicalCallConflictError',
          code: 'PHYSICAL_CALL_REQUEST_CONFLICT',
        });

        // Terminate call-2 as not-issued cancelled -> releases 200 microunits and makes run terminal.
        await manager.terminate({
          providerCallId: 'call-2',
          leaseToken: opened2.record.leaseToken,
          outcome: 'cancelled',
          dispatch: 'not-issued',
          reason: 'superseded-step',
        });
        expect(budget.committed()).toBe(150);
        await expect(
          manager.assertTerminal({ operationId: 'op-1', invocationId: 'inv-1', runId: 'run-1' }),
        ).resolves.toBeUndefined();
      } finally {
        await close();
      }
    });

    it('reclaims crashed pre-dispatch leases cleanly and transitions crashed post-dispatch leases to uncertain until reconciled', async () => {
      const { store, close } = await createStore();
      try {
        let nowMs = Date.parse('2026-12-01T16:00:00.000Z');
        const budget = createFakeBudgetSettlement(1_000);
        const manager = createDurableAIPhysicalCallManager({
          store,
          leaseOwner: 'worker-crash',
          leaseDurationMs: 5_000,
          budget: budget.adapter,
          clock: () => new Date(nowMs),
        });

        const preDispatchReq = {
          providerCallId: 'call-pre-crash',
          operationId: 'op-crash',
          invocationId: 'inv-crash',
          runId: 'run-crash',
          phase: 'agent-loop' as const,
          conversationCheckpointHash: '1'.repeat(64),
          logicalModel: 'model-primary',
          provider: 'provider-a',
          providerRequestHash: '2'.repeat(64),
          reservedMicrounits: 300,
        };
        const pre = await manager.open(preDispatchReq);
        expect(pre.action).toBe('dispatch');
        if (pre.action !== 'dispatch') throw new Error('expected dispatch');

        const postDispatchReq = {
          ...preDispatchReq,
          providerCallId: 'call-post-crash',
          providerRequestHash: '3'.repeat(64),
          reservedMicrounits: 400,
        };
        const post = await manager.open(postDispatchReq);
        expect(post.action).toBe('dispatch');
        if (post.action !== 'dispatch') throw new Error('expected dispatch');
        await manager.markDispatched('call-post-crash', post.record.leaseToken);
        expect(budget.committed()).toBe(700);

        // Advance past lease expiry (simulating dead worker).
        nowMs += 6_000;

        // Opening the expired pre-dispatch call reclaims it cleanly and releases the superseded reservation!
        const reclaimedPre = await manager.open(preDispatchReq);
        expect(reclaimedPre.action).toBe('dispatch');
        expect(reclaimedPre.record.ordinal).toBe(pre.record.ordinal);
        expect(reclaimedPre.record.leaseToken).not.toBe(pre.record.leaseToken);
        expect(budget.released.size).toBe(1);
        expect(budget.committed()).toBe(700); // 300 reclaimed + 400 still held

        // Opening the expired post-dispatch call NEVER blind-retries: transitions to uncertain and escalates!
        const escalatedPost = await manager.open(postDispatchReq);
        expect(escalatedPost.action).toBe('escalate');
        expect(escalatedPost.record.state).toBe('uncertain');
        expect(budget.uncertain.size).toBe(1);
        expect(budget.committed()).toBe(700); // 400 held while uncertain!

        // assertTerminal refuses while call-post-crash is uncertain.
        await expect(
          manager.assertTerminal({ operationId: 'op-crash', invocationId: 'inv-crash', runId: 'run-crash' }),
        ).rejects.toBeInstanceOf(ApplicationAIPhysicalCallConflictError);

        // Explicit reconciliation settles call-post-crash -> completed with actual cost 220!
        const reconciled = await manager.reconcileUncertain({
          providerCallId: 'call-post-crash',
          outcome: 'completed',
          output: { kind: 'structured-output', result: { recovered: true } },
          settledMicrounits: 220,
        });
        expect(reconciled.state).toBe('completed');
        expect(reconciled.settledMicrounits).toBe(220);
        expect(budget.uncertain.size).toBe(0);
        expect(budget.committed()).toBe(520); // 300 active pre + 220 settled post

        // Now expire the reclaimed pre-dispatch call and sweep it with reclaimOrphans -> cancelled + budget released.
        nowMs += 6_000;
        const orphans = await manager.reclaimOrphans();
        expect(orphans.cancelledBeforeDispatch.map((r) => r.providerCallId)).toEqual(['call-pre-crash']);
        expect(budget.committed()).toBe(220);

        // Now run is 100% terminal!
        await expect(
          manager.assertTerminal({ operationId: 'op-crash', invocationId: 'inv-crash', runId: 'run-crash' }),
        ).resolves.toBeUndefined();
      } finally {
        await close();
      }
    });
  });
}

runPhysicalCallSuite('in-memory', async () => ({
  store: createInMemoryApplicationAIPhysicalCallStore(),
  close: async () => {},
}));

runPhysicalCallSuite('real PGlite PostgreSQL', async () => {
  const harness = await createPGlitePhysicalCallHarness();
  const store = createPostgresApplicationAIPhysicalCallStore({ sql: harness.sql });
  return {
    store,
    close: harness.close,
  };
});

describe('PostgreSQL physical-call store least-privilege preparation and TanStack middleware bridge', () => {
  it('skips DDL once archimancy_ai_physical_calls is pre-migrated and bridges directly into TanStack physical-call middleware', async () => {
    const harness = await createPGlitePhysicalCallHarness();
    try {
      // Pre-migrate the table via exported DDL helper.
      expect(applicationPostgresAIPhysicalCallsSchemaSql('public')).toContain('archimancy_ai_physical_calls');
      for (const statement of applicationPostgresAIPhysicalCallsSchemaStatements('public')) {
        await harness.sql.unsafe(statement);
      }
      const ddlCountBefore = harness.statements.length;

      const store = createPostgresApplicationAIPhysicalCallStore({ sql: harness.sql });
      await store.prepare();
      const postPrepareStatements = harness.statements.slice(ddlCountBefore);
      expect(postPrepareStatements.some((q) => /\bCREATE TABLE\b/iu.test(q))).toBe(false);

      const budget = createFakeBudgetSettlement(1_000);
      const manager = createDurableAIPhysicalCallManager({
        store,
        leaseOwner: 'worker-tanstack',
        leaseDurationMs: 10_000,
        budget: budget.adapter,
      });

      let adapterInvocations = 0;
      const fakeAdapter = {
        kind: 'text',
        name: 'synthetic-adapter',
        model: 'synthetic-model',
        async *chatStream(): AsyncIterable<StreamChunk> {
          adapterInvocations += 1;
          yield {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: 'msg-1',
            delta: 'hello',
            content: 'hello',
            timestamp: Date.now(),
          } as StreamChunk;
          yield {
            type: EventType.RUN_FINISHED,
            runId: 'run-ts-1',
            finishReason: 'stop',
            usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
            timestamp: Date.now(),
          } as StreamChunk;
        },
        async structuredOutput() {
          adapterInvocations += 1;
          return {
            data: { summary: 'durable-result' },
            rawText: '{"summary":"durable-result"}',
          };
        },
      } as unknown as AnyTextAdapter;

      const controls = manager.asTanStackControls({
        principalScope: 'workspace-ts',
        budgetScope: 'run:ts-1',
        reservedMicrounits: 250,
        currency: 'USD',
      });
      const middleware1 = createApplicationTanStackPhysicalCallMiddleware(fakeAdapter, {
        operationId: 'op-ts',
        invocationId: 'inv-ts',
        runId: 'run-ts-1',
        ...controls,
      });
      const firstResult = await middleware1.adapter.structuredOutput({
        chatOptions: {
          model: 'synthetic-model',
          messages: [{ role: 'user', content: 'summarize' }],
        },
        outputSchema: { type: 'object' },
      } as never);
      expect(firstResult.data).toEqual({ summary: 'durable-result' });
      expect(adapterInvocations).toBe(1);

      // Second identical run replays retained output directly from PostgreSQL without calling the model adapter!
      const middleware2 = createApplicationTanStackPhysicalCallMiddleware(fakeAdapter, {
        operationId: 'op-ts',
        invocationId: 'inv-ts',
        runId: 'run-ts-1',
        ...manager.asTanStackControls({
          principalScope: 'workspace-ts',
          budgetScope: 'run:ts-1',
          reservedMicrounits: 250,
          currency: 'USD',
        }),
      });
      const replayedResult = await middleware2.adapter.structuredOutput({
        chatOptions: {
          model: 'synthetic-model',
          messages: [{ role: 'user', content: 'summarize' }],
        },
        outputSchema: { type: 'object' },
      } as never);
      expect(replayedResult.data).toEqual({ summary: 'durable-result' });
      expect(adapterInvocations).toBe(1);

      const recorded = await manager.listRunCalls({
        operationId: 'op-ts',
        invocationId: 'inv-ts',
        runId: 'run-ts-1',
      });
      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.state).toBe('completed');
      expect(recorded[0]?.ordinal).toBe(1);
      await expect(
        controls.admission.assertTerminal?.({
          operationId: 'op-ts',
          invocationId: 'inv-ts',
          runId: 'run-ts-1',
        }),
      ).resolves.toBeUndefined();

      // Verify ApplicationTanStackPhysicalCallFacts compatibility explicitly.
      const sampleFacts: ApplicationTanStackPhysicalCallFacts = {
        apiVersion: 'archimancy.tanstackPhysicalCall/v1alpha1',
        providerCallId: 'call-compat-1',
        operationId: 'op-ts',
        invocationId: 'inv-ts',
        runId: 'run-ts-1',
        ordinal: 2,
        phase: 'structured-output-finalization',
        conversationCheckpointHash: 'a'.repeat(64),
        logicalModel: 'synthetic-model',
        provider: 'synthetic-adapter',
        providerRequestHash: 'b'.repeat(64),
      };
      expect(sampleFacts.apiVersion).toBe('archimancy.tanstackPhysicalCall/v1alpha1');
    } finally {
      await harness.close();
    }
  });
});
