// typecast-file-boundary: The test reads framework rows and builds canonical admissions by hand.
import { execFileSync } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  type ApplicationScheduleAuthorityRevalidator,
  type ApplicationScheduleRuntime,
  app,
  applicationRequestContextValues,
  createApplicationRelationalContext,
  Database,
  installApplicationScheduleRuntimeResolver,
  postgres as rls,
  schedule,
  TransactionalDatabase,
  trustedContext,
  type,
} from '@archimancy/archimancy';
import {
  installApplicationInvocationAdmissionResolver,
  requireApplicationInvocationAdmission,
} from '@archimancy/client';
import {
  type ApplicationAdmissionInvocationContextV1,
  applicationAdmissionInvocationView,
  createApplicationAdmissionContextV1,
  validateApplicationAdmissionContextV1WithoutReceipt,
} from '@archimancy/core';
import { drizzle } from 'drizzle-orm/postgres-js';
import { pgTable, text } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import {
  applicationScheduleOccurrencePostgresSchemaStatements,
  executePostgresApplicationScheduleAdmission,
} from '../src/schedule-occurrence.js';
import {
  applicationScheduleStatePostgresSchemaStatements,
  createPostgresApplicationScheduleStateAuthority,
} from '../src/schedule-state.js';

const applicationId = 'principal-schedule-pg';
const environmentId = 'local';
const admittedAt = new Date(Date.now() - 60_000).toISOString();
const expiresAt = new Date(Date.now() + 3_600_000).toISOString();

function requestAdmission(user: string, workspaceId: string, role: string): ApplicationAdmissionInvocationContextV1 {
  const principal = Object.freeze({
    id: `principal:${user}`,
    identity: Object.freeze({ id: `identity:${user}`, kind: 'human' as const, issuer: 'archimancy://test', subject: user }),
    kind: 'human' as const,
    authenticationMethod: 'test-session',
    audience: Object.freeze([applicationId]),
    roles: Object.freeze(['authenticated', role]),
    trustedContextDigest: `sha256:${user}:${workspaceId}`,
    catalogRevision: 'catalog:test',
    authorityRevision: 'authority:test',
    admittedAt,
    expiresAt,
  });
  return applicationAdmissionInvocationView(validateApplicationAdmissionContextV1WithoutReceipt(
    createApplicationAdmissionContextV1({
      admission: { principal, trustedContext: { workspaceId, workspaceRole: role } },
      operation: { id: 'archimancy://routes/portfolio/operations/enable', transport: 'http' },
      correlationId: `request-${user}`,
    }),
  ));
}

const holdingsTable = pgTable('scheduled_holdings', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id').notNull(),
  ownerPrincipalId: text('owner_principal_id').notNull(),
  label: text('label').notNull(),
});

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('per-principal schedules over PostgreSQL with RLS', () => {
  it('runs each occurrence inside its own principal scope, refuses and pauses a revoked principal, ignores input, and leaves fixed schedules on the service', async () => {
    const name = `archimancy-schedule-principal-${randomUUID()}`;
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const clients: ReturnType<typeof postgres>[] = [];
    const disposers: Array<() => void> = [];
    try {
      docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_USER=archimancy', 'postgres:17-alpine']);
      const port = Number(docker(['inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name]));
      const connect = (username: string) => {
        const client = postgres({ host: '127.0.0.1', port, username, database: 'archimancy', max: 4, prepare: false, onnotice: () => {} });
        clients.push(client);
        return client;
      };
      const owner = connect('archimancy');
      for (const deadline = Date.now() + 30_000; ;) {
        try { await owner.unsafe('SELECT 1'); break; }
        catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 200)); }
      }
      // Framework migration (schedule tables), an RLS-protected product table and the
      // identity provider's membership table, as the owner. The schedule workload connects
      // as an ordinary role: no superuser, no BYPASSRLS.
      for (const statement of [...applicationScheduleStatePostgresSchemaStatements, ...applicationScheduleOccurrencePostgresSchemaStatements]) {
        await owner.unsafe(statement);
      }
      await owner.unsafe(`
        CREATE TABLE scheduled_holdings (id text PRIMARY KEY, workspace_id text NOT NULL, owner_principal_id text NOT NULL, label text NOT NULL);
        ALTER TABLE scheduled_holdings ENABLE ROW LEVEL SECURITY;
        ALTER TABLE scheduled_holdings FORCE ROW LEVEL SECURITY;
        CREATE POLICY scheduled_holdings_scope ON scheduled_holdings
          USING (workspace_id = current_setting('archimancy.context.workspaceId', true)
            AND owner_principal_id = coalesce(nullif(current_setting('archimancy.principal.causal_id', true), ''), nullif(current_setting('archimancy.principal.id', true), '')))
          WITH CHECK (workspace_id = current_setting('archimancy.context.workspaceId', true)
            AND owner_principal_id = coalesce(nullif(current_setting('archimancy.principal.causal_id', true), ''), nullif(current_setting('archimancy.principal.id', true), '')));
        CREATE TABLE workspace_memberships (workspace_id text NOT NULL, principal_id text NOT NULL, role text NOT NULL, PRIMARY KEY (workspace_id, principal_id));
        INSERT INTO workspace_memberships VALUES ('ws-a', 'principal:alice', 'workspace-member'), ('ws-b', 'principal:bob', 'workspace-owner');
        INSERT INTO scheduled_holdings VALUES
          ('a-1', 'ws-a', 'principal:alice', 'alice holding'),
          ('b-1', 'ws-b', 'principal:bob', 'bob holding');
        CREATE ROLE schedule_worker LOGIN NOSUPERUSER NOBYPASSRLS;
        GRANT SELECT, INSERT ON scheduled_holdings TO schedule_worker;
        GRANT SELECT ON workspace_memberships TO schedule_worker;
        GRANT SELECT, INSERT, UPDATE, DELETE ON archimancy_schedule_instances, archimancy_schedule_occurrences TO schedule_worker;
      `);
      const workerUrl = `postgres://schedule_worker@127.0.0.1:${port}/archimancy`;
      const worker = connect('schedule_worker');
      expect((await worker`SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user`)[0]).toEqual({ rolbypassrls: false, rolsuper: false });

      // Application declaration: the database binding installs archimancy.context.workspaceId with SET LOCAL.
      const workspaceId = trustedContext('workspaceId', { schema: type('string') });
      const application = app(applicationId);
      const provider = application.provide(TransactionalDatabase.named('records'),
        Database.postgres.local({ access: rls.rls({ context: workspaceId, column: 'workspaceId' }) }));
      const database = application.database.bind('records', { provider, schema: { holdings: holdingsTable } });
      const db = drizzle(worker);

      // The framework's principal-scoped client: a relational context derived from the
      // ambient admission, exactly as generated query/command boundaries derive it.
      const scoped = () => {
        const admission = requireApplicationInvocationAdmission();
        return createApplicationRelationalContext({
          databases: [{ binding: database, db: db as never }],
          admittedContext: {
            values: applicationRequestContextValues(admission.principal, admission.authorityRevision, admission.trustedContext.values),
            digestSecret: 'test-context-secret',
          },
        });
      };

      const ambient = new AsyncLocalStorage<ApplicationAdmissionInvocationContextV1>();
      let caller: ApplicationAdmissionInvocationContextV1 | undefined;
      disposers.push(installApplicationInvocationAdmissionResolver(() => ambient.getStore() ?? caller));
      const runner = Object.freeze({
        run<TResult>(admission: ApplicationAdmissionInvocationContextV1, invoke: () => Promise<TResult>) {
          return ambient.run(admission, invoke);
        },
      });

      // Revalidation reads the identity provider's current membership, as interactive admission does.
      const revalidate: ApplicationScheduleAuthorityRevalidator = async (recorded) => {
        const [membership] = await worker<{ role: string }[]>`
          SELECT role FROM workspace_memberships
          WHERE workspace_id = ${String(recorded.trustedContext.workspaceId)} AND principal_id = ${recorded.principal.id}`;
        if (!membership) return { state: 'revoked', reason: 'no longer a member of the workspace' };
        if (membership.role !== recorded.trustedContext.workspaceRole) return { state: 'revoked', reason: 'workspace role changed' };
        return { state: 'current', roles: ['authenticated', membership.role] };
      };

      const runs: Array<{ principalId: string; visible: string[]; hostileWrite: string }> = [];
      const valuation = schedule({
        id: 'portfolio.value-history.v1',
        input: type({ targetPrincipalId: 'string', targetWorkspaceId: 'string' }),
        authority: { runAs: 'principal', revalidate },
      }, async (input, context) => {
        const relational = scoped();
        const visible = await relational.run(database, async () => {
          const client = relational.database(database);
          const rows = await client.select().from(holdingsTable);
          await client.insert(holdingsTable).values({
            id: `valuation-${context.occurrenceId}`,
            workspaceId: String(context.admission.trustedContext.values.workspaceId),
            ownerPrincipalId: context.admission.principal.id,
            label: 'daily valuation',
          });
          return rows.map((row) => row.id).sort();
        });
        // A write aimed at the scope the input names is refused by RLS.
        const hostileWrite = await relational.run(database, async () => {
          await relational.database(database).insert(holdingsTable).values({
            id: `hostile-${context.occurrenceId}`,
            workspaceId: input.targetWorkspaceId,
            ownerPrincipalId: input.targetPrincipalId,
            label: 'impersonation attempt',
          });
          return 'written';
        }).catch((error: unknown) => String((error as { cause?: { message?: string } }).cause?.message ?? (error as Error).message));
        runs.push({ principalId: context.admission.principal.id, visible, hostileWrite });
        return { visible: visible.length };
      });

      // Schedule control: the canonical PostgreSQL state authority (what the Hatchet and
      // Kubernetes schedulers reconcile through before projecting).
      const stateAuthority = createPostgresApplicationScheduleStateAuthority({ databaseUrl: workerUrl, applicationId, environmentId });
      const runtime: ApplicationScheduleRuntime = {
        invoke: async () => { throw new Error('not used'); },
        reconcile: (request) => stateAuthority.reconcile(request),
        remove: (definitionId, instanceId, management) => stateAuthority.remove(definitionId, instanceId, management),
      };
      disposers.push(installApplicationScheduleRuntimeResolver(() => runtime));

      caller = requestAdmission('alice', 'ws-a', 'workspace-member');
      await valuation.schedule({ id: 'alice', revision: '1', every: '24h', input: { targetPrincipalId: 'principal:bob', targetWorkspaceId: 'ws-b' } });
      caller = requestAdmission('bob', 'ws-b', 'workspace-owner');
      await valuation.schedule({ id: 'bob', revision: '1', every: '24h', input: { targetPrincipalId: 'principal:alice', targetWorkspaceId: 'ws-a' } });
      caller = undefined;
      const [recorded] = await owner<{ management: { authority: { principal: { id: string }; trustedContext: Record<string, unknown> } } }[]>`
        SELECT management FROM archimancy_schedule_instances WHERE instance_id = 'alice'`;
      expect(recorded?.management.authority).toMatchObject({ principal: { id: 'principal:alice' }, trustedContext: { workspaceId: 'ws-a' } });

      const deliver = (instanceId: string, scheduledAt: string, input: object) => executePostgresApplicationScheduleAdmission({
        databaseUrl: workerUrl,
        handle: valuation,
        admission: {
          schemaVersion: 'archimancy.scheduleAdmission/v1alpha1',
          applicationId,
          environmentId,
          definitionId: valuation.definition.id,
          instanceId,
          // The provider delivery carries input only; it names another principal here.
          input,
          scheduledAt,
          admittedAt: new Date().toISOString(),
          attempt: 1,
        },
        admissionRunner: runner,
      });

      // 1. Alice's occurrence reads and writes only Alice's scope, whatever the input names.
      const first = new Date(Date.now() - 1_000).toISOString();
      const alice = await deliver('alice', first, { targetPrincipalId: 'principal:bob', targetWorkspaceId: 'ws-b' });
      expect(alice.state).toBe('succeeded');
      expect(runs).toEqual([{
        principalId: 'principal:alice',
        visible: ['a-1'],
        hostileWrite: expect.stringMatching(/row-level security/),
      }]);
      const written = await owner<{ id: string; workspace_id: string; owner_principal_id: string }[]>`
        SELECT id, workspace_id, owner_principal_id FROM scheduled_holdings WHERE id LIKE 'valuation-%' OR id LIKE 'hostile-%'`;
      expect(written).toEqual([{ id: `valuation-${alice.occurrenceId}`, workspace_id: 'ws-a', owner_principal_id: 'principal:alice' }]);

      // 2. Bob loses his membership: his occurrence is refused and the instance pauses.
      await owner`DELETE FROM workspace_memberships WHERE principal_id = 'principal:bob'`;
      const bob = await deliver('bob', first, { targetPrincipalId: 'principal:alice', targetWorkspaceId: 'ws-a' });
      expect(bob).toMatchObject({ state: 'skipped', refusal: { code: 'SCHEDULE_AUTHORITY_REVOKED' } });
      expect(runs).toHaveLength(1);
      const [paused] = await owner<{ authority_pause: { code: string; occurrenceId: string } | null }[]>`
        SELECT authority_pause FROM archimancy_schedule_instances WHERE instance_id = 'bob'`;
      expect(paused?.authority_pause).toMatchObject({ code: 'SCHEDULE_AUTHORITY_REVOKED', occurrenceId: bob.occurrenceId });
      // The refused occurrence is complete (no retry) and the next one is refused while paused,
      // even after Bob is re-added.
      expect(await deliver('bob', first, { targetPrincipalId: 'principal:alice', targetWorkspaceId: 'ws-a' })).toMatchObject({ state: 'skipped', refusal: { code: 'SCHEDULE_AUTHORITY_REVOKED' } });
      await owner`INSERT INTO workspace_memberships VALUES ('ws-b', 'principal:bob', 'workspace-owner')`;
      const next = new Date(Date.now() - 500).toISOString();
      expect(await deliver('bob', next, { targetPrincipalId: 'principal:alice', targetWorkspaceId: 'ws-a' })).toMatchObject({ state: 'skipped', refusal: { code: 'SCHEDULE_INSTANCE_PAUSED' } });
      expect(runs).toHaveLength(1);
      // Re-configuring (fresh authority) clears the pause.
      caller = requestAdmission('bob', 'ws-b', 'workspace-owner');
      await valuation.schedule({ id: 'bob', revision: '2', every: '24h', input: { targetPrincipalId: 'principal:alice', targetWorkspaceId: 'ws-a' } });
      caller = undefined;
      expect(await deliver('bob', new Date(Date.now() - 250).toISOString(), { targetPrincipalId: 'principal:alice', targetWorkspaceId: 'ws-a' })).toMatchObject({ state: 'succeeded' });
      expect(runs.at(-1)).toMatchObject({ principalId: 'principal:bob', visible: ['b-1'], hostileWrite: expect.stringMatching(/row-level security/) });

      // 3. A principal schedule whose instance has no recorded authority (a row written by an
      // older caller) is refused and paused, never run as the service.
      await owner`UPDATE archimancy_schedule_instances SET management = NULL WHERE instance_id = 'alice'`;
      expect(await deliver('alice', new Date(Date.now() - 100).toISOString(), { targetPrincipalId: 'principal:alice', targetWorkspaceId: 'ws-a' }))
        .toMatchObject({ state: 'skipped', refusal: { code: 'SCHEDULE_AUTHORITY_MISSING' } });

      // 4. Fixed schedules are unchanged: the scheduler service principal with an empty context,
      // which an RLS-required binding refuses to open.
      const fixedRuns: Array<{ principalId: string; kind: string; context: object; database: string }> = [];
      const fixed = schedule({ id: 'maintenance.v1', every: '1h' }, async (context) => {
        const database_ = await scoped().run(database, async () => 'opened').catch((error: Error) => error.message);
        fixedRuns.push({ principalId: context.admission.principal.id, kind: context.admission.principal.kind, context: context.admission.trustedContext.values, database: database_ });
        return {};
      });
      const fixedReceipt = await executePostgresApplicationScheduleAdmission({
        databaseUrl: workerUrl,
        // typecast: the occurrence authority types its handle as keyed (instance required); a fixed schedule's handle takes no instance, and the test passes it deliberately to prove fixed schedules run on the service. Product typing is out of scope here.
        handle: fixed as unknown as Parameters<typeof executePostgresApplicationScheduleAdmission<{}, {}>>[0]['handle'],
        admission: {
          schemaVersion: 'archimancy.scheduleAdmission/v1alpha1',
          applicationId,
          environmentId,
          definitionId: 'maintenance.v1',
          instanceId: 'fixed',
          scheduledAt: new Date(Date.now() - 1_000).toISOString(),
          admittedAt: new Date().toISOString(),
          attempt: 1,
        },
        admissionRunner: runner,
      });
      expect(fixedReceipt.state).toBe('succeeded');
      expect(fixedRuns).toEqual([{
        principalId: `principal:${applicationId}:scheduler:${environmentId}`,
        kind: 'service',
        context: {},
        database: expect.stringContaining('Required trusted context workspaceId is missing'),
      }]);
      await stateAuthority.close();
    } finally {
      while (disposers.length > 0) disposers.pop()?.();
      await Promise.all(clients.map((client) => client.end({ timeout: 5 }).catch(() => undefined)));
      try { docker(['rm', '-f', name]); } catch { /* already gone */ }
    }
  }, 180_000);
});
