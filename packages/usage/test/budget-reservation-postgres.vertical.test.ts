// typecast-file-boundary: PGlite SQL rows are adapted to ApplicationPostgresSql for real PostgreSQL conformance testing.
import { PGlite } from '@electric-sql/pglite';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { describe, expect, it } from 'vitest';
import {
  ApplicationBudgetReservationLeaseError,
  ApplicationBudgetReservationRefusedError,
  type ApplicationBudgetReservationAuthority,
  createBudgetSettlementForAIPhysicalCalls,
  createInMemoryApplicationBudgetReservationAuthority,
} from '../src/budget-reservation.js';
import { createPostgresApplicationBudgetReservationAuthority } from '../src/budget-reservation-postgres.js';
import { applicationProviderCallRef } from '../src/provider-accounting.js';
import { createPostgresApplicationProviderCallAccounting } from '../src/provider-accounting-postgres.js';
import {
  applicationProviderCallState,
  applicationProviderCostKind,
  applicationUsageSchema,
} from '../src/schema.js';

async function createPGliteUsageHarness() {
  const engine = new PGlite();
  const migrationSql = (
    await generateMigration(
      generateDrizzleJson({}),
      generateDrizzleJson({
        ...applicationUsageSchema,
        applicationProviderCallState,
        applicationProviderCostKind,
      }),
    )
  ).join('\n');
  await engine.exec(migrationSql);
  const sql: ApplicationPostgresSql = {
    unsafe: async (query, parameters = []) =>
      (await engine.query<Record<string, unknown>>(query, [...parameters])).rows,
    begin: (work) =>
      engine.transaction((transaction) =>
        work({
          json: (value) => value,
          unsafe: async (query, parameters = []) =>
            (await transaction.query<Record<string, unknown>>(query, [...parameters])).rows,
        }),
      ),
    json: (value) => value,
    end: async () => undefined,
  };
  return {
    sql,
    close: () => engine.close(),
  };
}

function runBudgetReservationSuite(
  name: string,
  createAuthority: () => Promise<{
    readonly authority: ApplicationBudgetReservationAuthority;
    readonly close: () => Promise<void>;
  }>,
) {
  describe(`budget reservation authority (${name})`, () => {
    it('enforces budget caps, concurrency caps, idempotent replay, conflict refusal, lease heartbeats, and settlement release', async () => {
      const { authority, close } = await createAuthority();
      try {
        const policy = {
          maxBudgetMicrounits: 1_000,
          maxConcurrent: 2,
          currency: 'USD',
        } as const;

        const first = await authority.reserve({
          reservationId: 'res-1',
          principalScope: 'workspace-a',
          budgetScope: 'run:run-1',
          operationRef: 'operation:extract',
          provider: 'model-provider',
          capability: 'ai:agent-loop',
          reservedMicrounits: 600,
          currency: 'USD',
          leaseOwner: 'worker-1',
          leaseDurationMs: 10_000,
          policy,
          reservedAt: '2026-12-01T12:00:00.000Z',
        });
        expect(first.kind).toBe('reserved');
        expect(first.snapshot.activeCount).toBe(1);
        expect(first.snapshot.committedMicrounits).toBe(600);

        // Idempotent replay returns same record without double-counting budget.
        const replay = await authority.reserve({
          reservationId: 'res-1',
          principalScope: 'workspace-a',
          budgetScope: 'run:run-1',
          operationRef: 'operation:extract',
          provider: 'model-provider',
          capability: 'ai:agent-loop',
          reservedMicrounits: 600,
          currency: 'USD',
          leaseOwner: 'worker-1',
          leaseDurationMs: 10_000,
          policy,
          reservedAt: '2026-12-01T12:00:01.000Z',
        });
        expect(replay.kind).toBe('replayed');
        expect(replay.record.leaseToken).toBe(first.record.leaseToken);
        expect(replay.snapshot.committedMicrounits).toBe(600);

        // Conflicting reservationId payload refuses with RESERVATION_CONFLICT.
        await expect(
          authority.reserve({
            reservationId: 'res-1',
            principalScope: 'workspace-a',
            budgetScope: 'run:run-1',
            operationRef: 'operation:extract',
            provider: 'model-provider',
            capability: 'ai:agent-loop',
            reservedMicrounits: 700,
            currency: 'USD',
            leaseOwner: 'worker-1',
            leaseDurationMs: 10_000,
            policy,
            reservedAt: '2026-12-01T12:00:01.000Z',
          }),
        ).rejects.toMatchObject({
          name: 'ApplicationBudgetReservationRefusedError',
          code: 'RESERVATION_CONFLICT',
        });

        // Exceeding budget cap refuses with BUDGET_EXCEEDED.
        await expect(
          authority.reserve({
            reservationId: 'res-too-big',
            principalScope: 'workspace-a',
            budgetScope: 'run:run-1',
            operationRef: 'operation:extract',
            provider: 'model-provider',
            capability: 'ai:agent-loop',
            reservedMicrounits: 500,
            currency: 'USD',
            leaseOwner: 'worker-2',
            leaseDurationMs: 10_000,
            policy,
            reservedAt: '2026-12-01T12:00:02.000Z',
          }),
        ).rejects.toMatchObject({
          name: 'ApplicationBudgetReservationRefusedError',
          code: 'BUDGET_EXCEEDED',
        });

        // Second active reservation fits both budget (600 + 300 = 900 <= 1000) and concurrency (2 <= 2).
        const second = await authority.reserve({
          reservationId: 'res-2',
          principalScope: 'workspace-a',
          budgetScope: 'run:run-1',
          operationRef: 'operation:extract',
          provider: 'model-provider',
          capability: 'ai:agent-loop',
          reservedMicrounits: 300,
          currency: 'USD',
          leaseOwner: 'worker-2',
          leaseDurationMs: 10_000,
          policy,
          reservedAt: '2026-12-01T12:00:02.000Z',
        });
        expect(second.snapshot.activeCount).toBe(2);
        expect(second.snapshot.committedMicrounits).toBe(900);

        // Third simultaneous reservation refuses with CONCURRENCY_EXCEEDED even though 100 microunits remain.
        await expect(
          authority.reserve({
            reservationId: 'res-3',
            principalScope: 'workspace-a',
            budgetScope: 'run:run-1',
            operationRef: 'operation:extract',
            provider: 'model-provider',
            capability: 'ai:agent-loop',
            reservedMicrounits: 50,
            currency: 'USD',
            leaseOwner: 'worker-3',
            leaseDurationMs: 10_000,
            policy,
            reservedAt: '2026-12-01T12:00:03.000Z',
          }),
        ).rejects.toMatchObject({
          name: 'ApplicationBudgetReservationRefusedError',
          code: 'CONCURRENCY_EXCEEDED',
        });

        // Heartbeat validates leaseToken and extends leaseExpiresAt.
        await expect(
          authority.heartbeat({
            reservationId: 'res-1',
            leaseToken: 'wrong-token',
            extendMs: 10_000,
            at: '2026-12-01T12:00:04.000Z',
          }),
        ).rejects.toBeInstanceOf(ApplicationBudgetReservationLeaseError);

        const extended = await authority.heartbeat({
          reservationId: 'res-1',
          leaseToken: first.record.leaseToken,
          extendMs: 15_000,
          at: '2026-12-01T12:00:05.000Z',
        });
        expect(extended.leaseExpiresAt).toBe('2026-12-01T12:00:20.000Z');

        // Settling res-1 for 250 microunits frees 350 microunits AND frees 1 concurrency slot!
        const settled = await authority.settle({
          reservationId: 'res-1',
          settledMicrounits: 250,
          at: '2026-12-01T12:00:06.000Z',
        });
        expect(settled.state).toBe('settled');
        expect(settled.settledMicrounits).toBe(250);

        // Identical settle is idempotent; conflicting settle refuses.
        const settleReplay = await authority.settle({
          reservationId: 'res-1',
          settledMicrounits: 250,
          at: '2026-12-01T12:00:07.000Z',
        });
        expect(settleReplay.state).toBe('settled');
        await expect(
          authority.settle({
            reservationId: 'res-1',
            settledMicrounits: 275,
            at: '2026-12-01T12:00:07.000Z',
          }),
        ).rejects.toBeInstanceOf(ApplicationBudgetReservationRefusedError);

        const afterSettle = await authority.getBudgetSnapshot({
          principalScope: 'workspace-a',
          budgetScope: 'run:run-1',
          currency: 'USD',
        });
        expect(afterSettle.activeCount).toBe(1);
        expect(afterSettle.settledMicrounits).toBe(250);
        expect(afterSettle.activeReservedMicrounits).toBe(300);
        expect(afterSettle.committedMicrounits).toBe(550);
      } finally {
        await close();
      }
    });

    it('reclaims expired pre-dispatch leases as expired (freeing budget) and expired post-dispatch leases as uncertain (holding budget)', async () => {
      const { authority, close } = await createAuthority();
      try {
        const policy = {
          maxBudgetMicrounits: 1_000,
          maxConcurrent: 2,
          currency: 'USD',
        } as const;

        const preDispatch = await authority.reserve({
          reservationId: 'res-pre-crash',
          principalScope: 'workspace-b',
          budgetScope: 'run:run-crash',
          operationRef: 'operation:plan',
          provider: 'model-provider',
          capability: 'ai:agent-loop',
          reservedMicrounits: 400,
          currency: 'USD',
          leaseOwner: 'worker-dead-1',
          leaseDurationMs: 5_000,
          policy,
          reservedAt: '2026-12-01T13:00:00.000Z',
        });

        const postDispatch = await authority.reserve({
          reservationId: 'res-post-crash',
          principalScope: 'workspace-b',
          budgetScope: 'run:run-crash',
          operationRef: 'operation:plan',
          provider: 'model-provider',
          capability: 'ai:agent-loop',
          reservedMicrounits: 500,
          currency: 'USD',
          leaseOwner: 'worker-dead-2',
          leaseDurationMs: 5_000,
          policy,
          reservedAt: '2026-12-01T13:00:00.000Z',
        });
        await authority.bindProviderCall({
          reservationId: postDispatch.record.reservationId,
          leaseToken: postDispatch.record.leaseToken,
          providerCallRef: applicationProviderCallRef('call-post-crash'),
          at: '2026-12-01T13:00:01.000Z',
        });

        // After lease expiry, reclaimExpired marks pre-dispatch -> expired and post-dispatch -> uncertain.
        const reclaimed = await authority.reclaimExpired({
          principalScope: 'workspace-b',
          budgetScope: 'run:run-crash',
          beforeAt: '2026-12-01T13:00:06.000Z',
        });
        expect(reclaimed.expired.map((r) => r.reservationId)).toEqual([preDispatch.record.reservationId]);
        expect(reclaimed.uncertain.map((r) => r.reservationId)).toEqual([postDispatch.record.reservationId]);

        // Concurrency is now 0, pre-dispatch 400 is freed, but post-dispatch 500 remains held as uncertain!
        const snap = await authority.getBudgetSnapshot({
          principalScope: 'workspace-b',
          budgetScope: 'run:run-crash',
          currency: 'USD',
        });
        expect(snap.activeCount).toBe(0);
        expect(snap.uncertainCount).toBe(1);
        expect(snap.uncertainReservedMicrounits).toBe(500);
        expect(snap.committedMicrounits).toBe(500);

        // Attempting to reserve 600 fails (500 uncertain + 600 > 1000).
        await expect(
          authority.reserve({
            reservationId: 'res-over-uncertain',
            principalScope: 'workspace-b',
            budgetScope: 'run:run-crash',
            operationRef: 'operation:plan',
            provider: 'model-provider',
            capability: 'ai:agent-loop',
            reservedMicrounits: 600,
            currency: 'USD',
            leaseOwner: 'worker-live',
            leaseDurationMs: 5_000,
            policy,
            reservedAt: '2026-12-01T13:00:07.000Z',
          }),
        ).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });

        // Explicitly reconciling the uncertain reservation for 150 frees 350 microunits!
        const reconciled = await authority.settle({
          reservationId: postDispatch.record.reservationId,
          settledMicrounits: 150,
          reason: 'reconciled-from-provider-audit',
          at: '2026-12-01T13:00:08.000Z',
        });
        expect(reconciled.state).toBe('settled');

        const afterReconcile = await authority.getBudgetSnapshot({
          principalScope: 'workspace-b',
          budgetScope: 'run:run-crash',
          currency: 'USD',
        });
        expect(afterReconcile.uncertainCount).toBe(0);
        expect(afterReconcile.settledMicrounits).toBe(150);
        expect(afterReconcile.committedMicrounits).toBe(150);
      } finally {
        await close();
      }
    });
  });
}

runBudgetReservationSuite('in-memory', async () => ({
  authority: createInMemoryApplicationBudgetReservationAuthority(),
  close: async () => {},
}));

runBudgetReservationSuite('real PGlite PostgreSQL', async () => {
  const harness = await createPGliteUsageHarness();
  return {
    authority: createPostgresApplicationBudgetReservationAuthority({ sql: harness.sql }),
    close: harness.close,
  };
});

describe('accounting-coordinated AI budget settlement over real PGlite', () => {
  it('links budget reservations with ApplicationProviderCallAccounting across reserve, dispatch, uncertain, and reconcile', async () => {
    const harness = await createPGliteUsageHarness();
    try {
      const reservations = createPostgresApplicationBudgetReservationAuthority({ sql: harness.sql });
      const accounting = createPostgresApplicationProviderCallAccounting({ sql: harness.sql });
      const settlement = createBudgetSettlementForAIPhysicalCalls({
        reservations,
        accounting,
        defaultPolicy: {
          maxBudgetMicrounits: 2_000,
          maxConcurrent: 2,
          currency: 'USD',
        },
        defaultPrincipalScope: 'workspace-bridge',
      });

      const reserved = await settlement.reserve({
        reservationId: 'res-bridge-1',
        providerCallId: 'call-bridge-1',
        canonicalRequestHash: 'a'.repeat(64),
        budgetScope: 'run:bridge-1',
        operationRef: 'operation:synthesize',
        provider: 'model-provider',
        capability: 'ai:agent-loop',
        reservedMicrounits: 800,
        leaseOwner: 'worker-1',
        leaseDurationMs: 10_000,
        at: '2026-12-01T14:00:00.000Z',
      });
      expect(reserved.providerCallRef).toBe(applicationProviderCallRef('call-bridge-1'));

      await settlement.bindDispatched({
        reservationId: reserved.reservationId,
        leaseToken: reserved.leaseToken,
        providerCallId: 'call-bridge-1',
        ...(reserved.providerCallRef !== undefined ? { providerCallRef: reserved.providerCallRef } : {}),
        at: '2026-12-01T14:00:01.000Z',
      });

      const uncertain = await settlement.markUncertain({
        reservationId: reserved.reservationId,
        providerCallId: 'call-bridge-1',
        ...(reserved.providerCallRef !== undefined ? { providerCallRef: reserved.providerCallRef } : {}),
        reason: 'worker-timeout-after-dispatch',
        at: '2026-12-01T14:00:05.000Z',
      });
      expect(uncertain.reconciliationRef).toBeTruthy();

      const settled = await settlement.settle({
        reservationId: reserved.reservationId,
        providerCallId: 'call-bridge-1',
        ...(reserved.providerCallRef !== undefined ? { providerCallRef: reserved.providerCallRef } : {}),
        ...(uncertain.reconciliationRef !== undefined ? { reconciliationRef: uncertain.reconciliationRef } : {}),
        outcome: 'completed',
        settledMicrounits: 320,
        currency: 'USD',
        at: '2026-12-01T14:00:10.000Z',
      });
      expect(settled.settledMicrounits).toBe(320);
      expect(settled.providerCostRecordRef).toBeTruthy();

      const callRecord = await accounting.getCall(applicationProviderCallRef('call-bridge-1'));
      expect(callRecord?.state).toBe('completed');
      const resRecord = await reservations.getReservation('res-bridge-1');
      expect(resRecord?.state).toBe('settled');
      expect(resRecord?.settledMicrounits).toBe(320);
    } finally {
      await harness.close();
    }
  });
});
