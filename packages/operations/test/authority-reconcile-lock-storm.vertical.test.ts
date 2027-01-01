import type {
  ApplicationOperationCatalog,
  ApplicationStaticAuthorityManifest,
} from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityError,
  type ApplicationAuthorityRepository,
  ApplicationAuthorityService,
  type ApplicationAuthoritySnapshot,
  createApplicationOperationAuthorityRuntime,
  InMemoryApplicationAuthorityRepository,
  PostgresApplicationAuthorityRepository,
  prepareApplicationAuthorityPostgres,
  prepareApplicationOperationalObservationPostgres,
} from '../src/index.js';
import type {
  ApplicationAuthorityPostgresSql,
  ApplicationAuthorityPostgresTransaction,
} from '../src/postgres.js';

function buildLargeManifest(
  application: string,
  grantCount: number,
  options: { readonly overrideGrantIndex?: number; readonly overrideReason?: string } = {},
): {
  readonly catalog: ApplicationOperationCatalog;
  readonly manifest: ApplicationStaticAuthorityManifest;
} {
  const issuerIdentity = {
    id: 'identity:system',
    kind: 'service' as const,
    issuer: 'neutral-authority',
    subject: 'system',
  };
  const workerIdentity = {
    id: 'identity:worker',
    kind: 'service' as const,
    issuer: 'neutral-authority',
    subject: 'worker',
  };
  const verifierIdentity = {
    id: 'identity:verifier',
    kind: 'service' as const,
    issuer: 'neutral-authority',
    subject: 'verifier',
  };

  const operations = Array.from({ length: grantCount }, (_, index) => {
    const id = `archimancy://models/Item${index}/operations/execute` as const;
    return {
      apiVersion: 'archimancy.operation/v1alpha1' as const,
      id,
      version: 'v1',
      name: `execute${index}`,
      kind: 'model.create' as const,
      input: { digest: `sha256:${'a'.repeat(64)}`, schema: {} },
      output: { digest: `sha256:${'b'.repeat(64)}`, schema: {} },
      errors: {},
      authority: {
        classification: 'assigned' as const,
        grantable: true,
        delegable: false,
        checks: ['execution' as const],
        defaultScope: { kind: 'all' as const },
      },
      transports: [],
      placement: { nodeId: `handler:Item${index}.execute`, runtime: 'command-processor' as const },
    };
  });

  const permissions = operations.map((operation, index) => ({
    id: `permission:item-${index}`,
    name: `item-${index}`,
    operationIds: [operation.id],
    scope: { kind: 'all' as const },
    audiences: [application],
    transports: ['control-plane' as const],
    grantable: true,
  }));

  const roles = Array.from({ length: 10 }, (_, roleIndex) => ({
    id: `role:group-${roleIndex}`,
    name: `group-${roleIndex}`,
    permissionIds: permissions
      .filter((_, permissionIndex) => permissionIndex % 10 === roleIndex)
      .map((permission) => permission.id),
  }));

  const outcomes = Array.from({ length: 5 }, (_, outcomeIndex) => ({
    apiVersion: 'archimancy.outcome/v1alpha1' as const,
    id: `outcome:check-${outcomeIndex}`,
    name: `check-${outcomeIndex}`,
    subjectModel: `Item${outcomeIndex}`,
    verifier: verifierIdentity,
    observationOperationId: `archimancy://queries/verify${outcomeIndex}` as const,
    predicate: { kind: 'all' as const },
    timeoutSeconds: 60,
    failure: 'revoke' as const,
  }));

  const grants = permissions.map((permission, index) => {
    const outcome = index < outcomes.length ? outcomes[index] : undefined;
    return {
      id: `grant:item-${index}`,
      identity: workerIdentity,
      permissionId: permission.id,
      operationIds: permission.operationIds,
      scope: { kind: 'all' as const },
      audiences: [application],
      transports: ['control-plane' as const],
      issuedBy: issuerIdentity,
      ...(outcome ? { outcomeId: outcome.id } : {}),
      ...(options.overrideGrantIndex === index && options.overrideReason
        ? { reason: options.overrideReason }
        : {}),
    };
  });

  const catalog: ApplicationOperationCatalog = {
    apiVersion: 'archimancy.operationCatalog/v1alpha1',
    application,
    revision: 'catalog-r1',
    digest: `sha256:${'1'.repeat(64)}`,
    state: 'proposed',
    operations,
  };

  const manifest: ApplicationStaticAuthorityManifest = {
    apiVersion: 'archimancy.authorityManifest/v1alpha1',
    application,
    revision: 'manifest-r1',
    identities: [issuerIdentity, workerIdentity, verifierIdentity],
    permissions,
    roles,
    grants,
    outcomes,
  };

  return { catalog, manifest };
}

function createCountingRepository(base: ApplicationAuthorityRepository) {
  const counts = {
    snapshot: 0,
    transaction: 0,
    putPermission: 0,
    putRole: 0,
    putGrant: 0,
    putOutcome: 0,
  };
  const reset = () => {
    counts.snapshot = 0;
    counts.transaction = 0;
    counts.putPermission = 0;
    counts.putRole = 0;
    counts.putGrant = 0;
    counts.putOutcome = 0;
  };
  const repository: ApplicationAuthorityRepository = {
    async snapshot() {
      counts.snapshot += 1;
      return base.snapshot();
    },
    async putPermission(record) {
      counts.putPermission += 1;
      return base.putPermission(record);
    },
    async putRole(record) {
      counts.putRole += 1;
      return base.putRole(record);
    },
    async putGrant(record) {
      counts.putGrant += 1;
      return base.putGrant(record);
    },
    putDelegation: (record) => base.putDelegation(record),
    putRequest: (record) => base.putRequest(record),
    putApproval: (record) => base.putApproval(record),
    async putOutcome(record) {
      counts.putOutcome += 1;
      return base.putOutcome(record);
    },
    putReservation: (record) => base.putReservation(record),
    putTombstone: (record) => base.putTombstone(record),
    ...(base.putCatalogReference ? { putCatalogReference: base.putCatalogReference.bind(base) } : {}),
    ...(base.removeCatalogReference ? { removeCatalogReference: base.removeCatalogReference.bind(base) } : {}),
    appendAudit: (event) => base.appendAudit(event),
    async transaction(work) {
      counts.transaction += 1;
      return base.transaction(work);
    },
  };
  return { repository, counts, reset };
}

describe('authority reconciliation O(1) snapshots and non-blocking observation', () => {
  it('reconciles 250 grants with O(1) snapshots, zero writes/locks on idempotent re-reconcile, and preserves security checks', async () => {
    const base = new InMemoryApplicationAuthorityRepository();
    const counted = createCountingRepository(base);
    const fixedNow = new Date('2026-12-02T12:00:00.000Z');
    const authority = new ApplicationAuthorityService(counted.repository, { now: () => fixedNow });
    const { catalog, manifest } = buildLargeManifest('neutral-scale-app', 250);

    // 1. Cold reconcile of 250 grants + 250 permissions + 10 roles + 5 outcomes must use O(1) snapshots.
    const first = await authority.reconcileStaticAuthorityManifest(manifest, catalog.revision, []);
    expect(counted.counts.snapshot).toBeLessThanOrEqual(3);
    expect(counted.counts.transaction).toBe(1);
    expect(counted.counts.putPermission).toBe(250);
    expect(counted.counts.putRole).toBe(10);
    expect(counted.counts.putGrant).toBe(250);
    expect(counted.counts.putOutcome).toBe(5);
    expect(first.grants).toHaveLength(250);
    expect(first.permissions).toHaveLength(250);
    expect(first.roles).toHaveLength(10);
    expect(first.outcomes).toHaveLength(5);

    // 2. Idempotent re-reconcile must do 1 read-only snapshot, 0 transactions, 0 writes, and 0 new revisions.
    counted.reset();
    const second = await authority.reconcileStaticAuthorityManifest(manifest, catalog.revision, []);
    expect(counted.counts.snapshot).toBe(1);
    expect(counted.counts.transaction).toBe(0);
    expect(counted.counts.putPermission).toBe(0);
    expect(counted.counts.putRole).toBe(0);
    expect(counted.counts.putGrant).toBe(0);
    expect(counted.counts.putOutcome).toBe(0);
    expect(second.revision).toBe(first.revision);

    // 3. Incremental 1-grant diff writes only that 1 grant while keeping snapshots O(1).
    counted.reset();
    const updated = buildLargeManifest('neutral-scale-app', 250, {
      overrideGrantIndex: 137,
      overrideReason: 'single-grant-update',
    });
    const third = await authority.reconcileStaticAuthorityManifest(updated.manifest, catalog.revision, []);
    expect(counted.counts.snapshot).toBeLessThanOrEqual(3);
    expect(counted.counts.transaction).toBe(1);
    expect(counted.counts.putGrant).toBe(1);
    expect(counted.counts.putPermission).toBe(0);
    expect(counted.counts.putRole).toBe(0);
    expect(counted.counts.putOutcome).toBe(0);
    expect(third.grants.find((grant) => grant.id === 'grant:item-137')?.reason).toBe('single-grant-update');

    // 4. Security invariants still fail closed (runtime shadowing & unavailable permission rejected).
    const issuerIdentity = manifest.identities[0];
    const workerIdentity = manifest.identities[1];
    const firstOperation = catalog.operations[0];
    const firstGrant = updated.manifest.grants[0];
    if (!issuerIdentity || !workerIdentity || !firstOperation || !firstGrant) {
      throw new Error('Expected manifest fixture entries.');
    }
    await base.putGrant({
      apiVersion: 'archimancy.grant/v1alpha1',
      id: 'grant:runtime-owned',
      origin: 'runtime',
      identity: workerIdentity,
      permissionId: 'permission:item-0',
      operationIds: [firstOperation.id],
      scope: { kind: 'all' },
      issuedBy: issuerIdentity,
      catalogRevision: catalog.revision,
      authorityRevision: third.revision,
      createdAt: fixedNow.toISOString(),
    });
    await expect(authority.reconcileStaticAuthorityManifest({
      ...updated.manifest,
      grants: [
        ...updated.manifest.grants,
        {
          ...firstGrant,
          id: 'grant:runtime-owned',
        },
      ],
    }, catalog.revision, [])).rejects.toMatchObject({
      name: 'ApplicationAuthorityError',
      code: 'AUTHORITY_ORIGIN_CONFLICT',
    } satisfies Partial<ApplicationAuthorityError>);

    await expect(authority.reconcileStaticAuthorityManifest({
      ...updated.manifest,
      grants: [
        ...updated.manifest.grants,
        {
          ...firstGrant,
          id: 'grant:missing-permission',
          permissionId: 'permission:does-not-exist',
        },
      ],
    }, catalog.revision, [])).rejects.toMatchObject({
      name: 'ApplicationAuthorityError',
      code: 'AUTHORITY_PERMISSION_UNAVAILABLE',
    } satisfies Partial<ApplicationAuthorityError>);
  });

  it('uses one single writer with try-lock polling across 35 concurrent pods and zero transactions on warm rollouts', async () => {
    const application = 'neutral-cold-authority';
    const { catalog, manifest } = buildLargeManifest(application, 250);
    let locked = false;
    let activeWriters = 0;
    let maximumWriters = 0;
    let revision = 0;
    let recordWrites = 0;
    let lockedSnapshots = 0;
    let beginCalls = 0;
    let committedRecords = new Map<string, { readonly kind: string; readonly id: string; readonly document: unknown }>();
    const fixedNow = new Date('2026-12-02T12:00:00.000Z');

    const createClient = () => {
      let inTransaction = false;
      const sql: ApplicationAuthorityPostgresSql = {
        async unsafe(query) {
          expect(inTransaction).toBe(false);
          if (query.includes('FROM archimancy_authority_revisions') && query.includes('LEFT JOIN archimancy_authority_records')) {
            const entries = [...committedRecords.values()];
            if (entries.length === 0) return [{ revision, position: null, unwritten: true, kind: null, id: null, document: null, change_position: null }];
            return entries.map((entry) => ({
              revision,
              position: null,
              unwritten: true,
              kind: entry.kind,
              id: entry.id,
              document: entry.document,
              change_position: null,
            }));
          }
          if (query.includes('FROM archimancy_authority_revisions')) {
            return [{ revision }];
          }
          if (query.includes('FROM archimancy_authority_records')) {
            return [...committedRecords.values()].map((entry) => ({
              kind: entry.kind,
              id: entry.id,
              document: entry.document,
            }));
          }
          throw new Error(`UNEXPECTED_POOL_QUERY: ${query}`);
        },
        async begin(work) {
          beginCalls += 1;
          inTransaction = true;
          let owns = false;
          let stagedRevision = revision;
          const stagedRecords = new Map(committedRecords);
          const tx: ApplicationAuthorityPostgresTransaction = {
            async unsafe(query, parameters = []) {
              if (query.includes('pg_try_advisory_xact_lock')) {
                expect(parameters).toEqual([`archimancy.authority.prepare:${application}`]);
                if (locked) return [{ acquired: false }];
                owns = true;
                locked = true;
                activeWriters += 1;
                maximumWriters = Math.max(maximumWriters, activeWriters);
                return [{ acquired: true }];
              }
              if (query.includes('pg_advisory_xact_lock')) {
                if (!owns) throw new Error('FOLLOWER_MUST_NOT_QUEUE_BLOCKING_LOCK');
                expect(parameters).toEqual([`archimancy.authority:${application}`]);
                return [];
              }
              if (query.includes("set_config('lock_timeout', '0', true)")) {
                expect(owns).toBe(true);
                return [{ lock_timeout: '0' }];
              }
              expect(owns).toBe(true);
              if (query.startsWith('INSERT INTO archimancy_authority_revisions')) return [];
              if (query.startsWith('UPDATE archimancy_authority_revisions')) {
                stagedRevision += 1;
                return [];
              }
              if (query.includes('FROM archimancy_authority_revisions') && query.includes('LEFT JOIN archimancy_authority_records')) {
                lockedSnapshots += 1;
                const entries = [...stagedRecords.values()];
                if (entries.length === 0) return [{ revision: stagedRevision, position: null, unwritten: false, kind: null, id: null, document: null, change_position: null }];
                return entries.map((entry) => ({
                  revision: stagedRevision,
                  position: null,
                  unwritten: false,
                  kind: entry.kind,
                  id: entry.id,
                  document: entry.document,
                  change_position: null,
                }));
              }
              if (query.includes('FROM archimancy_authority_revisions')) {
                return [{ revision: stagedRevision }];
              }
              if (query.startsWith('INSERT INTO archimancy_authority_records')) {
                const kind = String(parameters[1]);
                const id = String(parameters[2]);
                const document = JSON.parse(String(parameters[3]));
                stagedRecords.set(`${kind}\0${id}`, { kind, id, document });
                recordWrites += 1;
                return [{ written: true, authority_changed: true }];
              }
              if (query.includes('FROM archimancy_authority_records')) {
                lockedSnapshots += 1;
                return [...stagedRecords.values()].map((entry) => ({
                  kind: entry.kind,
                  id: entry.id,
                  document: entry.document,
                }));
              }
              if (
                query.startsWith('INSERT INTO archimancy_operation_catalog_references')
                || query.startsWith('DELETE FROM archimancy_operation_catalog_references')
              ) {
                return [];
              }
              throw new Error(`UNEXPECTED_TX_QUERY: ${query}`);
            },
          };
          try {
            const result = await work(tx);
            if (owns) {
              revision = stagedRevision;
              committedRecords = stagedRecords;
            }
            return result;
          } finally {
            inTransaction = false;
            if (owns) {
              locked = false;
              activeWriters -= 1;
            }
          }
        },
      };
      return new ApplicationAuthorityService(
        new PostgresApplicationAuthorityRepository(sql, application),
        { now: () => fixedNow },
      );
    };

    // Wave 1: 35 concurrent pods cold-booting a 250-grant manifest.
    const coldPods = Array.from({ length: 35 }, createClient);
    const coldResults = await Promise.all(
      coldPods.map((service) => service.reconcileStaticAuthorityManifest(manifest, catalog.revision, [])),
    );
    expect(maximumWriters).toBe(1);
    expect(locked).toBe(false);
    expect(lockedSnapshots).toBeLessThanOrEqual(2);
    expect(recordWrites).toBe(250 + 250 + 10 + 5);
    for (const snapshot of coldResults) {
      expect(snapshot.grants).toHaveLength(250);
    }

    // Wave 2: 35 concurrent pods restarting with the exact same manifest must take 0 transactions and 0 writes.
    const revisionBeforeWarm = revision;
    beginCalls = 0;
    recordWrites = 0;
    lockedSnapshots = 0;
    const warmPods = Array.from({ length: 35 }, createClient);
    const warmResults: readonly ApplicationAuthoritySnapshot[] = await Promise.all(
      warmPods.map((service) => service.reconcileStaticAuthorityManifest(manifest, catalog.revision, [])),
    );
    expect(beginCalls).toBe(0);
    expect(recordWrites).toBe(0);
    expect(lockedSnapshots).toBe(0);
    expect(revision).toBe(revisionBeforeWarm);
    for (const snapshot of warmResults) {
      expect(snapshot.revision).toBe(String(revisionBeforeWarm));
    }
  });

  it('allows observe() to complete immediately without blocking behind an in-flight prepare() lock', async () => {
    const database = new PGlite();
    let releasePrepare!: () => void;
    let enteredPrepare!: () => void;
    const prepareGate = new Promise<void>((resolve) => { releasePrepare = resolve; });
    const prepareEntered = new Promise<void>((resolve) => { enteredPrepare = resolve; });
    let blockedOnce = false;

    const rawSql: ApplicationAuthorityPostgresSql = {
      async unsafe(query, parameters = []) {
        return (await database.query<Record<string, unknown>>(query, [...parameters])).rows;
      },
      async begin(work) {
        return database.transaction(async (connection) =>
          work({
            async unsafe(query, parameters = []) {
              return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows;
            },
          }));
      },
    };

    try {
      await prepareApplicationAuthorityPostgres(rawSql);
      await prepareApplicationOperationalObservationPostgres(rawSql);

      const gatedSql: ApplicationAuthorityPostgresSql = {
        async unsafe(query, parameters = []) {
          if (
            !blockedOnce
            && query.includes('FROM archimancy_authority_records')
            && !query.includes('LIMIT 0')
          ) {
            blockedOnce = true;
            enteredPrepare();
            await prepareGate;
          }
          return rawSql.unsafe(query, parameters);
        },
        begin: (work) => rawSql.begin(work),
      };

      const { catalog, manifest } = buildLargeManifest('neutral-nonblocking-observe', 5);
      const runtime = createApplicationOperationAuthorityRuntime({
        application: catalog.application,
        catalog,
        authorityManifest: manifest,
        sql: gatedSql,
        schemaMode: 'verify',
      });

      const preparation = runtime.prepare();
      await prepareEntered;
      expect(runtime.preparationPhase).toBe('static-authority');

      // Readiness/capability observation must complete immediately even while prepare() is stalled in static-authority.
      await runtime.observe({
        id: 'gateway:edge',
        domain: 'gateway',
        subject: 'edge',
        authority: 'provider',
        state: 'ready',
        source: 'neutral-readyz-probe',
        evidence: { probe: 'readyz' },
        observedAt: '2026-12-02T12:00:00.000Z',
      });
      expect(runtime.preparationPhase).toBe('static-authority');

      const rows = (await database.query<Record<string, unknown>>(
        `SELECT id, state, source FROM archimancy_operational_observations WHERE application = $1 AND id = $2`,
        [catalog.application, 'gateway:edge'],
      )).rows;
      expect(rows).toEqual([
        { id: 'gateway:edge', state: 'ready', source: 'neutral-readyz-probe' },
      ]);

      releasePrepare();
      await expect(preparation).resolves.toMatchObject({ state: 'active' });
      expect(runtime.preparationPhase).toBe('ready');
    } finally {
      releasePrepare?.();
      await database.close();
    }
  }, 30_000);

  it('queues the single elected preparation writer on FIFO pg_advisory_xact_lock with lock_timeout, resets lock_timeout after acquisition, and maps 55P03 to timeout', async () => {
    const executed: Array<{ readonly query: string; readonly parameters: readonly unknown[] }> = [];
    const sql: ApplicationAuthorityPostgresSql = {
      async unsafe() {
        return [];
      },
      async begin(work) {
        return work({
          async unsafe(query, parameters = []) {
            executed.push({ query, parameters });
            if (query.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
            return [];
          },
        });
      },
    };
    const repository = new PostgresApplicationAuthorityRepository(sql, 'neutral-fifo');
    const result = await repository.preparationTransaction(async () => undefined, async () => 'done', 5_000);
    expect(result).toBe('done');
    expect(executed[0]?.query).toContain('pg_try_advisory_xact_lock');
    expect(executed[0]?.query).toContain("set_config('lock_timeout', '");
    expect(executed[0]?.parameters).toEqual(['archimancy.authority.prepare:neutral-fifo']);
    expect(executed[1]?.query).toBe('SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))');
    expect(executed[1]?.parameters).toEqual(['archimancy.authority:neutral-fifo']);
    expect(executed[2]?.query).toBe("SELECT pg_catalog.set_config('lock_timeout', '0', true) AS lock_timeout");

    // 55P03 (lock_not_available) on FIFO pg_advisory_xact_lock maps cleanly to APPLICATION_AUTHORITY_PREPARATION_TIMEOUT.
    const lockTimeoutSql: ApplicationAuthorityPostgresSql = {
      async unsafe() {
        return [];
      },
      async begin(work) {
        return work({
          async unsafe(query) {
            if (query.includes('pg_try_advisory_xact_lock')) return [{ acquired: true }];
            if (query.includes('pg_advisory_xact_lock')) {
              throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
            }
            return [];
          },
        });
      },
    };
    const timedOutRepo = new PostgresApplicationAuthorityRepository(lockTimeoutSql, 'neutral-fifo-timeout');
    await expect(
      timedOutRepo.preparationTransaction(async () => undefined, async () => 'never', 5_000),
    ).rejects.toThrow('APPLICATION_AUTHORITY_PREPARATION_TIMEOUT');
  });
});
