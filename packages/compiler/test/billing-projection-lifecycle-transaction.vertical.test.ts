// typecast-file-boundary: compiler E2E regression test spawns the compiled stream processor bundle against a throwaway local PostgreSQL instance.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ApplicationModelNode } from '@archimancy/core';
import { createApplicationPostgresSql } from '../../archimancy/src/postgres-runtime-loader.js';
import { describe, expect, it } from 'vitest';
import { frameworkMigrationSql } from '../src/application-migrations/script.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';

function hasLocalPostgresBinaries(): boolean {
  return spawnSync('initdb', ['--version']).status === 0 && spawnSync('postgres', ['--version']).status === 0;
}

const live = hasLocalPostgresBinaries() ? describe : describe.skip;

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

async function startThrowawayPostgres(): Promise<{ readonly url: string; readonly stop: () => Promise<void> }> {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-billing-proj-pg-'));
  const data = join(directory, 'data');
  const init = spawnSync('initdb', ['-D', data, '-U', 'owner', '--auth=trust', '--no-sync', '-E', 'UTF8'], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  });
  if (init.status !== 0) {
    await rm(directory, { recursive: true, force: true });
    throw new Error(`initdb failed: ${init.stderr}`);
  }
  const port = await freePort();
  const child = spawn('postgres', [
    '-D', data,
    '-c', 'unix_socket_directories=',
    '-h', '127.0.0.1',
    '-p', String(port),
    '-c', 'fsync=off',
    '-c', 'max_connections=50',
  ], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, LC_ALL: 'C' },
  });
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
  const url = `postgres://owner@127.0.0.1:${port}/postgres`;
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill('SIGTERM');
      await rm(directory, { recursive: true, force: true });
      throw new Error(`postgres did not become ready: ${stderr}`);
    }
    const probe = await createApplicationPostgresSql(url, { max: 1 });
    try {
      await probe.unsafe('SELECT 1');
      await probe.end();
      break;
    } catch {
      await probe.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  return {
    url,
    async stop() {
      child.kill('SIGINT');
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) resolve();
        else child.once('exit', () => resolve());
      });
      await rm(directory, { recursive: true, force: true });
    },
  };
}

live('compiled Billing projection stream processor lifecycle transaction', () => {
  it('commits BillingCustomer.create, Subscription.create, and Subscription.edit inside the compiled stream processor without escaping its transaction', async () => {
    const entrypoint = join(process.cwd(), 'packages/compiler/test/fixtures/billing-exact-lifecycle.ts');
    const discovered = await discoverApplicationGraph(entrypoint, 'billingExactApplication');
    if (!discovered.ok) throw new Error(discovered.error.message);
    const graph = discovered.value;

    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-billing-proj-out-'));
    const pg = await startThrowawayPostgres();
    const sql = await createApplicationPostgresSql(pg.url, { max: 4 });
    let workerProcess: ReturnType<typeof spawn> | undefined;
    let workerStdout = '';
    let workerStderr = '';
    try {
      const artifacts = await emitGeneratedApplicationReactive({ graph, outDir, entrypoint, executionTarget: 'local' });
      const worker = artifacts.find((item) => item.kind === 'streamProcessorWorker');
      if (!worker || !('processGroupMembers' in worker)) {
        throw new Error('Expected compiled billing stream processor worker.');
      }
      const member = worker.processGroupMembers?.find((entry) => entry.nodeId === 'streamProcessor.project-payment-subscription-create');
      if (!member) throw new Error('Expected project-payment-subscription-create member.');
      const runtimePath = join(dirname(worker.sourcePath), 'members', 'project-payment-subscription-create', 'runtime.mjs');

      // Install the exact billing model tables needed by project-payment-subscription-create, then framework tables/triggers.
      const neededTables = new Set([
        'archimancy_billing_customers',
        'archimancy_subscriptions',
        'archimancy_billing_subscription_effects',
        'archimancy_billing_migration_checkpoints',
        'archimancy_billing_observation_authorizations',
        'archimancy_payment_events',
      ]);
      const models = graph.nodes.filter(
        (node): node is ApplicationModelNode => node.kind === 'model' && node.runtime !== undefined && neededTables.has(node.runtime.tableName),
      );
      await sql.unsafe(`
        CREATE TABLE archimancy_payment_events (
          id text PRIMARY KEY,
          provider text NOT NULL,
          provider_event_id text NOT NULL,
          principal_scope text NOT NULL,
          provider_subscription_id text NOT NULL,
          type text NOT NULL,
          occurred_at timestamptz NOT NULL,
          payload jsonb NOT NULL,
          received_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE UNIQUE INDEX archimancy_payment_events_provider_uidx ON archimancy_payment_events (provider, provider_event_id);
        CREATE TABLE archimancy_billing_customers (
          id text PRIMARY KEY,
          principal_scope text NOT NULL,
          provider text NOT NULL,
          provider_customer_id text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE UNIQUE INDEX archimancy_billing_customers_scope_uidx ON archimancy_billing_customers (principal_scope, provider);
        CREATE UNIQUE INDEX archimancy_billing_customers_provider_uidx ON archimancy_billing_customers (provider, provider_customer_id);
        CREATE TABLE archimancy_subscriptions (
          id text PRIMARY KEY,
          principal_scope text NOT NULL,
          plan_id text NOT NULL,
          provider text NOT NULL,
          provider_customer_id text NOT NULL,
          provider_subscription_id text NOT NULL,
          status text NOT NULL,
          catalog_version_id text,
          cancel_at_period_end boolean NOT NULL DEFAULT false,
          scheduled_catalog_version_id text,
          scheduled_change_at timestamptz,
          period_start timestamptz NOT NULL,
          period_end timestamptz NOT NULL,
          provider_occurred_at timestamptz NOT NULL,
          generation text NOT NULL DEFAULT '1',
          migration_version text,
          effect_claim_id text,
          effect_claim_state text,
          effect_claim_owner text,
          effect_claim_epoch bigint NOT NULL DEFAULT 0,
          effect_claim_lease_expires_at timestamptz,
          revision text NOT NULL DEFAULT '1',
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE UNIQUE INDEX archimancy_subscriptions_scope_uidx ON archimancy_subscriptions (principal_scope);
        CREATE UNIQUE INDEX archimancy_subscriptions_provider_uidx ON archimancy_subscriptions (provider, provider_subscription_id);
        CREATE TABLE archimancy_billing_subscription_effects (
          id text PRIMARY KEY,
          intent_id text UNIQUE,
          expected_revision text,
          identity_version text NOT NULL DEFAULT 'intent-v1',
          subscription_id text NOT NULL,
          principal_scope text NOT NULL,
          provider text NOT NULL,
          provider_subscription_id text NOT NULL,
          generation text NOT NULL,
          operation text NOT NULL,
          payload_digest text NOT NULL,
          payload jsonb,
          migration_version text,
          claim_owner text,
          claim_epoch bigint NOT NULL DEFAULT 0,
          claim_lease_expires_at timestamptz,
          state text NOT NULL DEFAULT 'pending',
          dispatch_state text NOT NULL DEFAULT 'reserved',
          dispatch_started_at timestamptz,
          provider_outcome_at timestamptz,
          provider_reference text,
          effective_at timestamptz,
          error text,
          resolution text,
          resolved_at timestamptz,
          resolved_authority_id text,
          revision text NOT NULL DEFAULT '1'
        );
        CREATE TABLE archimancy_billing_migration_checkpoints (
          id text PRIMARY KEY,
          required_version text NOT NULL,
          phase text NOT NULL,
          subscription_cursor text,
          effect_cursor text,
          completed_at timestamptz,
          revision text NOT NULL DEFAULT '1'
        );
        CREATE TABLE archimancy_billing_observation_authorizations (
          id text PRIMARY KEY,
          principal_id text NOT NULL,
          principal_scope text NOT NULL,
          scope text NOT NULL,
          authorization_version text NOT NULL,
          signature text NOT NULL,
          expires_at timestamptz NOT NULL,
          effect_id text NOT NULL,
          subscription_id text NOT NULL,
          provider text NOT NULL,
          provider_subscription_id text NOT NULL,
          generation text NOT NULL,
          active boolean NOT NULL DEFAULT true,
          revision text NOT NULL DEFAULT '1'
        );
      `);
      await sql.unsafe(frameworkMigrationSql(models));

      const baseNowMs = Date.now();
      const periodStart = new Date(baseNowMs - 15 * 24 * 60 * 60 * 1000).toISOString();
      const periodEnd = new Date(baseNowMs + 15 * 24 * 60 * 60 * 1000).toISOString();

      const appendPaymentEvent = async (input: {
        readonly id: string;
        readonly type: 'customer.subscription.created' | 'customer.subscription.updated';
        readonly subscriptionId: string;
        readonly customerId: string;
        readonly principalScope: string;
        readonly plan: string;
        readonly status: 'active' | 'pastDue' | 'cancelled';
        readonly occurredAt: string;
      }) => {
        const value = {
          id: input.id,
          provider: 'stripe',
          rawType: input.type,
          subscriptionId: input.subscriptionId,
          customerId: input.customerId,
          principalScope: input.principalScope,
          plan: input.plan,
          status: input.status,
          cancelAtPeriodEnd: false,
          periodStart,
          periodEnd,
          occurredAt: input.occurredAt,
        };
        const payload = {
          operation: 'create',
          identity: `stripe:${input.id}`,
          value: {
            id: `stripe:${input.id}`,
            provider: 'stripe',
            providerEventId: input.id,
            principalScope: input.principalScope,
            providerSubscriptionId: input.subscriptionId,
            type: input.type,
            occurredAt: input.occurredAt,
            receivedAt: input.occurredAt,
            payload: value,
          },
        };
        const contextDigestHex = createHash('sha256').update(input.principalScope).digest('hex');
        const contextDigest = `sha256:${contextDigestHex}`;
        const envelope = {
          id: `evt-${input.id}`,
          contract: { name: 'models.PaymentEvent.created', version: 'v1' },
          partitionKey: input.principalScope,
          contextDigest,
          trustedContext: { values: { principalScope: input.principalScope }, digest: contextDigestHex },
          recordedAt: input.occurredAt,
        };
        await sql.unsafe(
          `INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at)
           VALUES ($1, 'models.PaymentEvent.created', 'v1', $2, $3::jsonb, $4::jsonb, $5, $6::timestamptz)`,
          [`evt-${input.id}`, input.principalScope, JSON.stringify(envelope), JSON.stringify(payload), contextDigest, input.occurredAt],
        );
      };

      const waitForCheckpoint = async (targetSequence: number) => {
        const deadline = Date.now() + 20_000;
        for (;;) {
          const dead = await sql.unsafe('SELECT event_id, error FROM archimancy_stream_processor_dead_letters');
          if (dead.length > 0) {
            throw new Error(`Stream processor dead-lettered event(s): ${JSON.stringify(dead)}\nstderr:\n${workerStderr}`);
          }
          const rows = await sql.unsafe(
            `SELECT sequence::text AS sequence FROM archimancy_stream_processor_checkpoints WHERE processor = 'project-payment-subscription-create'`,
          );
          const current = Number(rows[0]?.sequence ?? 0);
          if (current >= targetSequence) return;
          if (Date.now() > deadline) {
            throw new Error(
              `Timed out waiting for checkpoint ${targetSequence} (at ${current}).\nstdout:\n${workerStdout}\nstderr:\n${workerStderr}`,
            );
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      };

      const healthPort = await freePort();
      workerProcess = spawn(process.execPath, [runtimePath], {
        env: {
          ...process.env,
          ARCHIMANCY_DATABASE_APPLICATION_URL: pg.url,
          ARCHIMANCY_HEALTH_PORT: String(healthPort),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      workerProcess.stdout?.on('data', (chunk: Buffer) => { workerStdout += chunk.toString('utf8'); });
      workerProcess.stderr?.on('data', (chunk: Buffer) => { workerStderr += chunk.toString('utf8'); });

      // 1) Initial subscription.created on empty BillingCustomer & Subscription tables.
      await appendPaymentEvent({
        id: 'pay-evt-1',
        type: 'customer.subscription.created',
        subscriptionId: 'sub_1',
        customerId: 'cus_1',
        principalScope: 'tenant-a',
        plan: 'starter',
        status: 'active',
        occurredAt: new Date(baseNowMs - 10 * 60 * 1000).toISOString(),
      });
      await waitForCheckpoint(1);

      expect(workerStderr).not.toContain('escaped its compiler-inferred lifecycle transaction');
      expect(await sql.unsafe('SELECT id, principal_scope, provider, provider_customer_id FROM archimancy_billing_customers ORDER BY id')).toEqual([
        { id: 'cus_1', principal_scope: 'tenant-a', provider: 'stripe', provider_customer_id: 'cus_1' },
      ]);
      expect(await sql.unsafe('SELECT id, principal_scope, plan_id, status FROM archimancy_subscriptions ORDER BY id')).toEqual([
        { id: 'sub_1', principal_scope: 'tenant-a', plan_id: 'starter', status: 'active' },
      ]);

      // 2) Subsequent subscription.updated on existing row exercises replaceSubscriptionFromProvider (Subscription.edit joining outer tx).
      await appendPaymentEvent({
        id: 'pay-evt-2',
        type: 'customer.subscription.updated',
        subscriptionId: 'sub_1',
        customerId: 'cus_1',
        principalScope: 'tenant-a',
        plan: 'dedicated',
        status: 'active',
        occurredAt: new Date(baseNowMs - 5 * 60 * 1000).toISOString(),
      });
      await waitForCheckpoint(2);

      expect(workerStderr).not.toContain('escaped its compiler-inferred lifecycle transaction');
      expect(await sql.unsafe('SELECT id FROM archimancy_billing_customers ORDER BY id')).toEqual([{ id: 'cus_1' }]);
      expect(await sql.unsafe('SELECT id, plan_id, status FROM archimancy_subscriptions ORDER BY id')).toEqual([
        { id: 'sub_1', plan_id: 'dedicated', status: 'active' },
      ]);

      // 3) subscription.updated for a missing customer/subscription (simulating missed initial created event) creates both cleanly.
      await appendPaymentEvent({
        id: 'pay-evt-3',
        type: 'customer.subscription.updated',
        subscriptionId: 'sub_2',
        customerId: 'cus_2',
        principalScope: 'tenant-b',
        plan: 'dedicated',
        status: 'pastDue',
        occurredAt: new Date(baseNowMs - 1 * 60 * 1000).toISOString(),
      });
      await waitForCheckpoint(3);

      expect(workerStderr).not.toContain('escaped its compiler-inferred lifecycle transaction');
      expect(await sql.unsafe('SELECT id, principal_scope FROM archimancy_billing_customers ORDER BY id')).toEqual([
        { id: 'cus_1', principal_scope: 'tenant-a' },
        { id: 'cus_2', principal_scope: 'tenant-b' },
      ]);
      expect(await sql.unsafe('SELECT id, principal_scope, plan_id, status FROM archimancy_subscriptions ORDER BY id')).toEqual([
        { id: 'sub_1', principal_scope: 'tenant-a', plan_id: 'dedicated', status: 'active' },
        { id: 'sub_2', principal_scope: 'tenant-b', plan_id: 'dedicated', status: 'past_due' },
      ]);
    } finally {
      if (workerProcess && workerProcess.exitCode === null) {
        workerProcess.kill('SIGTERM');
        await new Promise<void>((resolve) => {
          workerProcess?.once('exit', () => resolve());
          setTimeout(resolve, 5_000);
        });
      }
      await sql.end({ timeout: 2 }).catch(() => undefined);
      await pg.stop();
      await rm(outDir, { recursive: true, force: true });
    }
  }, 120_000);
});
