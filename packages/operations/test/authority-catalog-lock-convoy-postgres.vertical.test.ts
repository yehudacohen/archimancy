// typecast-file-boundary: throwaway local PostgreSQL regression tests for advisory-lock convoy elimination.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationOperationCatalog, ApplicationStaticAuthorityManifest } from '@archimancy/core';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { applicationCommandBookkeepingPostgresSchemaStatements } from '../src/command-bookkeeping.js';
import {
  createApplicationOperationAuthorityRuntime,
  PostgresApplicationAuthorityRepository,
  prepareApplicationAuthorityPostgres,
} from '../src/index.js';
import type { ApplicationAuthorityPostgresSql } from '../src/postgres.js';

const hasLocalPostgres = (() => {
  try {
    execFileSync('initdb', ['--version'], { stdio: 'ignore' });
    execFileSync('pg_ctl', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Expected numeric TCP port.'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function adaptPostgres(client: ReturnType<typeof postgres>): ApplicationAuthorityPostgresSql {
  return {
    unsafe: async (query, parameters = []) =>
      client.unsafe(query, parameters as never[]) as Promise<readonly Record<string, unknown>[]>,
    begin: async <T>(work: Parameters<ApplicationAuthorityPostgresSql['begin']>[0]) =>
      client.begin(async (tx) =>
        work({
          unsafe: async (query, parameters = []) =>
            tx.unsafe(query, parameters as never[]) as Promise<readonly Record<string, unknown>[]>,
        })) as Promise<T>,
  };
}

describe.runIf(hasLocalPostgres)('authority/catalog lock-free read-only queries and cleanup isolation (real PostgreSQL)', () => {
  it('completes read-only query auth and lock-free allowed-query audit writes under exclusive writer locks, keeps denial/mutation/bounded-grant audits, and isolates detached partition cleanup', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'archimancy-auth-convoy-pg-'));
    const dataDir = join(workDir, 'data');
    const logPath = join(workDir, 'postgres.log');
    const port = await freePort();
    let appClient: ReturnType<typeof postgres> | undefined;
    let lockClient: ReturnType<typeof postgres> | undefined;
    let started = false;
    try {
      execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale'], { stdio: 'ignore' });
      execFileSync('pg_ctl', ['-D', dataDir, '-l', logPath, '-o', `-p ${port} -h 127.0.0.1 -k ''`, '-w', 'start'], { stdio: 'ignore' });
      started = true;
      const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
      appClient = postgres(url, { max: 4, prepare: false, onnotice: () => {} });
      lockClient = postgres(url, { max: 2, prepare: false, onnotice: () => {} });
      const executedWhileLocked: string[] = [];
      let trackingLockedQueries = false;
      const baseSql = adaptPostgres(appClient);
      const sql: ApplicationAuthorityPostgresSql = {
        unsafe: async (query, parameters = []) => {
          if (trackingLockedQueries) executedWhileLocked.push(query);
          return baseSql.unsafe(query, parameters);
        },
        begin: async <T>(work: Parameters<ApplicationAuthorityPostgresSql['begin']>[0]) =>
          baseSql.begin(async (tx) =>
            work({
              unsafe: async (query, parameters = []) => {
                if (trackingLockedQueries) executedWhileLocked.push(query);
                return tx.unsafe(query, parameters);
              },
            })) as Promise<T>,
      };

      await prepareApplicationAuthorityPostgres(sql);
      await appClient.unsafe(`
        CREATE TABLE IF NOT EXISTS archimancy_command_admissions (
          scope text PRIMARY KEY,
          command text NOT NULL,
          binding_id text NOT NULL,
          command_id text NOT NULL,
          authorization_receipt jsonb NOT NULL,
          admitted_at timestamptz NOT NULL DEFAULT now()
        );
      `);
      for (const stmt of applicationCommandBookkeepingPostgresSchemaStatements) {
        await appClient.unsafe(stmt);
      }

      const appName = 'neutral-convoy-app';
      const queryOpId = 'archimancy://queries/items/list' as const;
      const writeOpId = 'archimancy://models/Item/operations/create' as const;
      const catalog: ApplicationOperationCatalog = {
        apiVersion: 'archimancy.operationCatalog/v1alpha1',
        application: appName,
        revision: 'convoy-r1',
        digest: 'sha256:convoy-r1',
        state: 'proposed',
        operations: [
          {
            apiVersion: 'archimancy.operation/v1alpha1',
            id: queryOpId,
            version: 'v1',
            name: 'listItems',
            kind: 'query',
            input: { digest: 'sha256:qi', schema: {} },
            output: { digest: 'sha256:qo', schema: {} },
            errors: {},
            authority: {
              classification: 'assigned',
              defaultScope: { kind: 'all' },
              grantable: true,
              delegable: false,
              transports: ['http'],
              checks: ['execution'],
            },
            transports: [{ id: 'items.list.v1', transport: 'http' }],
            placement: { nodeId: 'query.items.list', runtime: 'server' },
          },
          {
            apiVersion: 'archimancy.operation/v1alpha1',
            id: writeOpId,
            version: 'v1',
            name: 'createItem',
            kind: 'model.create',
            input: { digest: 'sha256:wi', schema: {} },
            output: { digest: 'sha256:wo', schema: {} },
            errors: {},
            authority: {
              classification: 'assigned',
              defaultScope: { kind: 'all' },
              grantable: true,
              delegable: false,
              transports: ['http'],
              checks: ['execution'],
            },
            transports: [{ id: 'Item.create.v1', transport: 'http' }],
            placement: { nodeId: 'model.item.create', runtime: 'server' },
          },
        ],
      };

      const svcIdentity = { id: 'identity:svc-reader', kind: 'service' as const, issuer: 'https://issuer.test', subject: 'svc-reader' };
      const deniedIdentity = { id: 'identity:no-access', kind: 'human' as const, issuer: 'https://issuer.test', subject: 'no-access' };
      const issuerIdentity = { id: 'identity:admin', kind: 'service' as const, issuer: 'https://issuer.test', subject: 'admin' };
      const bootstrapIdentity = { id: 'identity:bootstrap-operator', kind: 'human' as const, issuer: 'https://issuer.test', subject: 'bootstrap-operator' };
      const bootstrapManifest: ApplicationStaticAuthorityManifest = {
        apiVersion: 'archimancy.authorityManifest/v1alpha1',
        application: appName,
        revision: 'convoy-manifest-r1',
        identities: [bootstrapIdentity, issuerIdentity],
        permissions: [
          {
            id: 'perm:items-list',
            name: 'items-list',
            operationIds: [queryOpId],
            scope: { kind: 'all' },
            grantable: true,
          },
        ],
        roles: [
          {
            id: 'role:operator',
            name: 'operator',
            permissionIds: ['perm:items-list'],
          },
        ],
        grants: [],
        roleBootstraps: [
          {
            id: 'bootstrap:operator',
            roleId: 'role:operator',
            identity: bootstrapIdentity,
            issuedBy: issuerIdentity,
            reason: 'Initial operator role assignment',
          },
        ],
        outcomes: [],
      };
      const runtime = createApplicationOperationAuthorityRuntime({ sql, application: appName, catalog });
      await runtime.prepare();
      const bootstrappedRuntime = createApplicationOperationAuthorityRuntime({
        sql,
        application: appName,
        catalog,
        authorityManifest: bootstrapManifest,
      });
      await bootstrappedRuntime.prepare();

      const authRepo = new PostgresApplicationAuthorityRepository(sql, appName);
      const createdAt = new Date().toISOString();
      await authRepo.putPermission({
        apiVersion: 'archimancy.permission/v1alpha1',
        id: 'perm:items-list',
        name: 'items-list',
        origin: 'application',
        operationIds: [queryOpId],
        scope: { kind: 'all' },
        catalogRevision: catalog.revision,
        grantable: true,
        createdAt,
      });
      await authRepo.putPermission({
        apiVersion: 'archimancy.permission/v1alpha1',
        id: 'perm:item-create',
        name: 'item-create',
        origin: 'application',
        operationIds: [writeOpId],
        scope: { kind: 'all' },
        catalogRevision: catalog.revision,
        grantable: true,
        createdAt,
      });
      await authRepo.putGrant({
        apiVersion: 'archimancy.grant/v1alpha1',
        id: 'grant:svc-query',
        origin: 'runtime',
        identity: svcIdentity,
        permissionId: 'perm:items-list',
        operationIds: [queryOpId],
        scope: { kind: 'all' },
        audiences: ['convoy-gw'],
        transports: ['http'],
        issuedBy: issuerIdentity,
        canGrant: false,
        catalogRevision: catalog.revision,
        authorityRevision: '1',
        createdAt,
      });
      await authRepo.putGrant({
        apiVersion: 'archimancy.grant/v1alpha1',
        id: 'grant:svc-write',
        origin: 'runtime',
        identity: svcIdentity,
        permissionId: 'perm:item-create',
        operationIds: [writeOpId],
        scope: { kind: 'all' },
        audiences: ['convoy-gw'],
        transports: ['http'],
        issuedBy: issuerIdentity,
        canGrant: false,
        catalogRevision: catalog.revision,
        authorityRevision: '1',
        createdAt,
      });
      await appClient.unsafe('DELETE FROM archimancy_authority_audit WHERE application = $1', [appName]);

      // Materialize the one-time bootstrap grant before holding writer locks.
      const initialBootstrapped = await bootstrappedRuntime.admitPrincipal(
        { id: 'bootstrap-operator', identity: bootstrapIdentity, audience: ['convoy-gw'] },
        'sha256:ctx-boot-init',
      );
      expect(initialBootstrapped.roles).toContain('operator');
      await appClient.unsafe('DELETE FROM archimancy_authority_audit WHERE application = $1', [appName]);

      // Hold exclusive locks on BOTH archimancy.authority:<app> and archimancy.catalog:<app>.
      let releaseLocks!: () => void;
      const locksAcquired = new Promise<void>((resolve) => {
        void (async () => {
          await lockClient!.begin(async (tx) => {
            await tx.unsafe('SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))', [`archimancy.authority:${appName}`]);
            await tx.unsafe('SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))', [`archimancy.catalog:${appName}`]);
            resolve();
            await new Promise<void>((done) => { releaseLocks = done; });
          });
        })();
      });
      await locksAcquired;

      let svcPrincipal!: Awaited<ReturnType<typeof runtime.admitPrincipal>>;
      try {
        trackingLockedQueries = true;

        // 1a. admitPrincipal for normal identities (no roleBootstraps) completes lock-free under both exclusive locks.
        const admitStart = performance.now();
        svcPrincipal = await runtime.admitPrincipal({ id: 'svc-reader', identity: svcIdentity, audience: ['convoy-gw'] }, 'sha256:ctx-1');
        const deniedPrincipal = await runtime.admitPrincipal({ id: 'no-access', identity: deniedIdentity, audience: ['convoy-gw'] }, 'sha256:ctx-2');
        expect(performance.now() - admitStart).toBeLessThan(200);

        // 1b. admitPrincipal on a runtime WITH roleBootstraps completes lock-free for BOTH
        //     a non-matching identity AND an already-bootstrapped matching identity.
        const bootNonMatchStart = performance.now();
        const nonMatchPrincipal = await bootstrappedRuntime.admitPrincipal(
          { id: 'no-access', identity: deniedIdentity, audience: ['convoy-gw'] },
          'sha256:ctx-boot-nonmatch',
        );
        expect(nonMatchPrincipal.roles ?? []).not.toContain('operator');
        expect(performance.now() - bootNonMatchStart).toBeLessThan(200);

        const bootMatchStart = performance.now();
        const matchedBootPrincipal = await bootstrappedRuntime.admitPrincipal(
          { id: 'bootstrap-operator', identity: bootstrapIdentity, audience: ['convoy-gw'] },
          'sha256:ctx-boot-match',
        );
        expect(matchedBootPrincipal.roles).toContain('operator');
        expect(performance.now() - bootMatchStart).toBeLessThan(200);

        // 1c. Hot allowed read-only query authorization completes immediately WITHOUT waiting on advisory locks
        //     and STILL records authorization.allowed via lock-free appendAudit() after the snapshot closes.
        const startedAt = performance.now();
        const allowed = await runtime.authorize({
          principal: svcPrincipal,
          operationId: queryOpId,
          target: { kind: 'all' },
          audience: 'convoy-gw',
          transport: 'http',
          inputDigest: 'sha256:in-1',
          trustedContextDigest: 'sha256:ctx-1',
        });
        const elapsedMs = performance.now() - startedAt;
        expect(allowed.allowed).toBe(true);
        expect(elapsedMs).toBeLessThan(200);

        // Confirm zero advisory lock queries were issued during admitPrincipal + allowed read-only authorize + appendAudit.
        expect(
          executedWhileLocked.some((query) => /\bpg_advisory_xact_lock\b/iu.test(query)),
        ).toBe(false);

        const afterAllowed = await appClient.unsafe(
          "SELECT document->>'kind' AS kind FROM archimancy_authority_audit WHERE application = $1 ORDER BY occurred_at, id",
          [appName],
        );
        expect(afterAllowed).toEqual([{ kind: 'authorization.allowed' }]);

        // 2. Denied read-only query authorization STILL completes without blocking on advisory locks
        //    AND writes an authorization.denied audit row.
        const denied = await runtime.authorize({
          principal: deniedPrincipal,
          operationId: queryOpId,
          target: { kind: 'all' },
          audience: 'convoy-gw',
          transport: 'http',
          inputDigest: 'sha256:in-2',
          trustedContextDigest: 'sha256:ctx-2',
        });
        expect(denied.allowed).toBe(false);
        const deniedRows = await appClient.unsafe(
          "SELECT document->>'kind' AS kind FROM archimancy_authority_audit WHERE application = $1",
          [appName],
        );
        expect(deniedRows.map((row) => String(row.kind)).sort()).toEqual(['authorization.allowed', 'authorization.denied']);

        // 3. Detached partition cleanup completes cleanly even while archimancy.catalog:<app> is exclusively locked.
        await appClient.unsafe(
          'CREATE TABLE archimancy_command_admissions_p20260101 (LIKE archimancy_command_admissions INCLUDING DEFAULTS)',
        );
        await appClient.unsafe(
          `INSERT INTO archimancy_command_admissions_p20260101 (scope, command, binding_id, command_id, authorization_receipt, admitted_at)
           VALUES ('scope-old-1', 'cmd', 'b1', 'cmd-old-1', $1::jsonb, '2026-01-01T00:00:00Z')`,
          [JSON.stringify({ application: appName, catalogRevision: 'convoy-r1' })],
        );
        await appClient.unsafe(
          `INSERT INTO archimancy_operation_catalog_references (application, revision, kind, reference_id, operation_ids)
           VALUES ($1, 'convoy-r1', 'envelope', 'cmd-old-1', '["op1"]'::jsonb)`,
          [appName],
        );

        const finalized = await appClient.unsafe(
          "SELECT archimancy_finalize_detached_bookkeeping_partition('archimancy_command_admissions', 'archimancy_command_admissions_p20260101') AS dropped",
        );
        expect(finalized[0]?.dropped).toBe(true);
        const remainingRefs = await appClient.unsafe(
          "SELECT count(*)::int AS n FROM archimancy_operation_catalog_references WHERE application = $1 AND reference_id = 'cmd-old-1'",
          [appName],
        );
        expect(remainingRefs[0]?.n).toBe(0);
      } finally {
        trackingLockedQueries = false;
        releaseLocks();
      }

      // 4. Allowed command mutation (non-read-only) STILL writes authorization.allowed audit evidence.
      const allowedWrite = await runtime.authorize({
        principal: svcPrincipal,
        operationId: writeOpId,
        target: { kind: 'all' },
        audience: 'convoy-gw',
        transport: 'http',
        inputDigest: 'sha256:in-3',
        trustedContextDigest: 'sha256:ctx-1',
      });
      expect(allowedWrite.allowed).toBe(true);
      const kinds = await appClient.unsafe(
        "SELECT document->>'kind' AS kind FROM archimancy_authority_audit WHERE application = $1",
        [appName],
      );
      expect(kinds.map((row) => String(row.kind)).sort()).toEqual(['authorization.allowed', 'authorization.allowed', 'authorization.denied']);

      // 5. Bounded-use grant on a read-only operation still records both grant.reserved and authorization.allowed.
      const boundedIdentity = { id: 'identity:bounded-reader', kind: 'service' as const, issuer: 'https://issuer.test', subject: 'bounded-reader' };
      await authRepo.putGrant({
        apiVersion: 'archimancy.grant/v1alpha1',
        id: 'grant:bounded-query',
        origin: 'runtime',
        identity: boundedIdentity,
        permissionId: 'perm:items-list',
        operationIds: [queryOpId],
        scope: { kind: 'all' },
        audiences: ['convoy-gw'],
        transports: ['http'],
        issuedBy: issuerIdentity,
        canGrant: false,
        maximumUses: 1,
        catalogRevision: catalog.revision,
        authorityRevision: '1',
        createdAt,
      });
      await appClient.unsafe('DELETE FROM archimancy_authority_audit WHERE application = $1', [appName]);
      const boundedPrincipal = await runtime.admitPrincipal(
        { id: 'bounded-reader', identity: boundedIdentity, audience: ['convoy-gw'] },
        'sha256:ctx-bounded',
      );
      // Bounded-use grant on a read-only op enters the write fallback; without commandId runtime.authorize wraps AUTHORITY_RESERVATION_REQUIRED.
      await expect(runtime.authorize({
        principal: boundedPrincipal,
        operationId: queryOpId,
        target: { kind: 'all' },
        audience: 'convoy-gw',
        transport: 'http',
        inputDigest: 'sha256:in-bounded',
        trustedContextDigest: 'sha256:ctx-bounded',
        idempotencyKey: 'idem-bounded-1',
        targetDigest: 'sha256:target-bounded',
      })).rejects.toSatisfy((error: unknown) => {
        if (!(error instanceof Error) || !error.message.includes('authority decision failed')) return false;
        const cause = error.cause as { readonly code?: unknown } | undefined;
        return cause?.code === 'AUTHORITY_RESERVATION_REQUIRED';
      });
      // With commandId it reserves and records both grant.reserved and authorization.allowed.
      const boundedQueryOpWithCommandId = await runtime.authorize({
        principal: boundedPrincipal,
        operationId: queryOpId,
        target: { kind: 'all' },
        audience: 'convoy-gw',
        transport: 'http',
        inputDigest: 'sha256:in-bounded-cmd',
        trustedContextDigest: 'sha256:ctx-bounded',
        idempotencyKey: 'idem-bounded-2',
        commandId: 'cmd-bounded-1',
        targetDigest: 'sha256:target-bounded',
      });
      expect(boundedQueryOpWithCommandId.allowed).toBe(true);
      const boundedKinds = await appClient.unsafe(
        "SELECT document->>'kind' AS kind FROM archimancy_authority_audit WHERE application = $1",
        [appName],
      );
      // Both rows share one transaction timestamp and random UUID ids, so compare as an exact sorted multiset.
      expect(boundedKinds.map((row) => String(row.kind)).sort()).toEqual(['authorization.allowed', 'grant.reserved']);
    } finally {
      await appClient?.end({ timeout: 2 });
      await lockClient?.end({ timeout: 2 });
      if (started) {
        try { execFileSync('pg_ctl', ['-D', dataDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' }); } catch {}
      }
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('reads revision and authority records in one atomic statement snapshot with zero torn reads under concurrent revocation', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'archimancy-auth-atomic-snap-'));
    const dataDir = join(workDir, 'data');
    const logPath = join(workDir, 'postgres.log');
    const port = await freePort();
    let appClient: ReturnType<typeof postgres> | undefined;
    let started = false;
    try {
      execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale'], { stdio: 'ignore' });
      execFileSync('pg_ctl', ['-D', dataDir, '-l', logPath, '-o', `-p ${port} -h 127.0.0.1 -k ''`, '-w', 'start'], { stdio: 'ignore' });
      started = true;
      const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
      appClient = postgres(url, { max: 4, prepare: false, onnotice: () => {} });

      const snapshotQueries: string[] = [];
      const baseSql = adaptPostgres(appClient);
      const sql: ApplicationAuthorityPostgresSql = {
        unsafe: async (query, parameters = []) => {
          if (query.includes('archimancy_authority_revisions') && query.includes('archimancy_authority_records')) {
            snapshotQueries.push(query);
          }
          return baseSql.unsafe(query, parameters);
        },
        begin: async <T>(work: Parameters<ApplicationAuthorityPostgresSql['begin']>[0]) =>
          baseSql.begin(async (tx) =>
            work({
              unsafe: async (query, parameters = []) => {
                if (query.includes('archimancy_authority_revisions') && query.includes('archimancy_authority_records')) {
                  snapshotQueries.push(query);
                }
                return tx.unsafe(query, parameters);
              },
            })) as Promise<T>,
      };

      await prepareApplicationAuthorityPostgres(sql);
      const appName = 'neutral-atomic-snap-app';
      const repo = new PostgresApplicationAuthorityRepository(sql, appName);
      const nowIso = '2026-01-01T00:00:00.000Z';
      await repo.putGrant({
        apiVersion: 'archimancy.grant/v1alpha1',
        id: 'grant:atomic-1',
        origin: 'runtime',
        identity: { id: 'identity:reader', kind: 'service', issuer: 'https://issuer.test', subject: 'reader' },
        permissionId: 'perm:read',
        operationIds: ['archimancy://queries/items/list'],
        scope: { kind: 'all' },
        audiences: ['gw'],
        transports: ['http'],
        issuedBy: { id: 'identity:admin', kind: 'service', issuer: 'https://issuer.test', subject: 'admin' },
        canGrant: false,
        catalogRevision: 'r1',
        authorityRevision: '1',
        createdAt: nowIso,
      });

      const initial = await repo.snapshot();
      const initialRev = BigInt(initial.revision);
      expect(initial.grants.find((g) => g.id === 'grant:atomic-1')?.revokedAt).toBeUndefined();
      const coldQueryCount = snapshotQueries.length;
      expect(coldQueryCount).toBe(1);

      // Concurrent revocation commits while snapshots are read repeatedly; every snapshot must be
      // mutually consistent between its revision and whether grant:atomic-1 carries revokedAt.
      const revokePromise = repo.putGrant({
        ...initial.grants[0]!,
        revokedAt: '2026-01-01T00:01:00.000Z',
        reason: 'concurrent revoke',
      });
      const observations = await Promise.all(
        Array.from({ length: 8 }, () => repo.snapshot()),
      );
      await revokePromise;
      const finalSnapshot = await repo.snapshot();
      expect(BigInt(finalSnapshot.revision)).toBeGreaterThan(initialRev);
      expect(finalSnapshot.grants.find((g) => g.id === 'grant:atomic-1')?.revokedAt).toBe('2026-01-01T00:01:00.000Z');

      for (const snap of [...observations, finalSnapshot]) {
        const rev = BigInt(snap.revision);
        const grant = snap.grants.find((g) => g.id === 'grant:atomic-1');
        if (rev > initialRev) {
          expect(grant?.revokedAt).toBe('2026-01-01T00:01:00.000Z');
        } else {
          expect(grant?.revokedAt).toBeUndefined();
        }
      }
      // Every snapshot read ran through the single combined CTE statement (no separate revision + record round-trip).
      expect(snapshotQueries.length).toBeGreaterThan(coldQueryCount);
    } finally {
      await appClient?.end({ timeout: 2 });
      if (started) {
        try { execFileSync('pg_ctl', ['-D', dataDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' }); } catch {}
      }
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 30_000);
});
