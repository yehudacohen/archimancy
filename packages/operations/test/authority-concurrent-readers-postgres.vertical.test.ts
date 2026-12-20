import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { ApplicationOperationCatalog } from '@archimancy/core';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityPostgresSql,
  type ApplicationAuthorityPostgresTransaction,
  createApplicationOperationAuthorityRuntime,
} from '../src/index.js';

// Commands of one application check authority in their own transactions, on several replicas at once. A command
// that holds its transaction open (waiting on its own work) must not make every other command of the application
// wait for it, while a write to authority still waits for every transaction that read it.

const run = promisify(execFile);

function postgresBinaries(): string | undefined {
  const configured = process.env.ARCHIMANCY_E2E_POSTGRES_BIN;
  for (const directory of [configured, ...(process.env.PATH?.split(':') ?? []), '/opt/homebrew/bin', '/usr/local/bin']) {
    if (directory && existsSync(join(directory, 'initdb')) && existsSync(join(directory, 'pg_ctl'))) return directory;
  }
  return undefined;
}

const binaries = postgresBinaries();
const maybeIt = binaries ? it : it.skip;

async function startPostgres(bin: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-authority-readers-pg-')));
  const data = join(root, 'pgdata');
  const pg = (name: string, args: string[]) => run(join(bin, name), args, {
    timeout: 30_000, env: { PATH: `${bin}:${dirname(bin)}`, LC_ALL: 'C' } });
  const reservation = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', () => {
      const address = reservation.address();
      reservation.close(() => typeof address === 'object' && address ? resolve(address.port) : reject(new Error('NO_PORT')));
    });
  });
  await mkdir(data, { recursive: true });
  await pg('initdb', ['-D', data, '--username=postgres', '--auth=trust', '--no-locale', '--encoding=UTF8']);
  await pg('pg_ctl', ['-D', data, '-l', join(root, 'postgres.log'), '-o', `-h 127.0.0.1 -k '' -p ${port} -c deadlock_timeout=100ms`, '-w', 'start']);
  return {
    connect: (max: number) => postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max, onnotice: () => {} }),
    async close() {
      await pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']).catch(() => {});
      await rm(root, { recursive: true, force: true }).catch(() => {});
    },
  };
}

function adapt(executor: postgres.Sql | postgres.TransactionSql): ApplicationAuthorityPostgresTransaction {
  return { async unsafe(query, parameters = []) {
    // typecast: postgres.js types parameters and rows by its own generics; the authority seam passes unknown parameters and reads plain rows.
    return [...await executor.unsafe(query, [...parameters] as never[])] as unknown as readonly Record<string, unknown>[];
  } };
}

function authoritySql(client: postgres.Sql): ApplicationAuthorityPostgresSql {
  // typecast: postgres.js begin resolves its own UnwrapPromiseArray type; the seam's begin returns the work's value.
  return { ...adapt(client), begin: work => client.begin(transaction => work(adapt(transaction))) as Promise<never> };
}

const operationId: `archimancy://${string}` = 'archimancy://models/Record/operations/update';
const catalog: ApplicationOperationCatalog = {
  apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'concurrent-readers',
  revision: 'r1', digest: `sha256:${'1'.repeat(64)}`, state: 'proposed',
  operations: [{ apiVersion: 'archimancy.operation/v1alpha1', id: operationId, version: 'v1', name: 'update', kind: 'model.update',
    input: { digest: `sha256:${'2'.repeat(64)}`, schema: {} }, output: { digest: `sha256:${'3'.repeat(64)}`, schema: {} }, errors: {},
    authority: { classification: 'assigned', grantable: true, delegable: false, checks: ['execution'], defaultScope: { kind: 'all' } },
    transports: [], placement: { nodeId: 'handler:Record.update', runtime: 'command-processor' } }],
};

/** Resolves with the value, or with `'still waiting'` when the promise has not settled within the window. */
function within<T>(promise: Promise<T>, milliseconds: number): Promise<T | 'still waiting'> {
  return Promise.race([promise, new Promise<'still waiting'>(resolve => setTimeout(() => resolve('still waiting'), milliseconds))]);
}

describe('application authority under concurrent transactions', { timeout: 60_000 }, () => {
  let server: Awaited<ReturnType<typeof startPostgres>> | undefined;
  beforeAll(async () => { if (binaries) server = await startPostgres(binaries); });
  afterAll(async () => { await server?.close(); });

  maybeIt('lets transactions of one application authorize while another holds its transaction, and makes a grant wait for them', async () => {
    if (!server) throw new Error('POSTGRES_REQUIRED');
    // Two replicas, each with its own pool.
    const [left, right] = [server.connect(4), server.connect(4)];
    try {
      const replica = (client: postgres.Sql) =>
        createApplicationOperationAuthorityRuntime({ application: catalog.application, catalog, sql: authoritySql(client) });
      const leftRuntime = replica(left), rightRuntime = replica(right);
      const active = await leftRuntime.prepare();
      await rightRuntime.prepare();
      // typecast: preserve the genuine fixture identity discriminator for the canonical grant/principal APIs.
      const identity = { id: 'identity:operator', kind: 'human' as const, issuer: 'unit-identity-provider', subject: 'operator' };
      const grant = (id: string) => ({ apiVersion: 'archimancy.grant/v1alpha1' as const, id, origin: 'application' as const, identity,
        operationIds: [operationId], scope: { kind: 'all' as const }, audiences: ['records'], transports: ['control-plane' as const],
        issuedBy: identity, catalogRevision: active.revision, createdAt: new Date().toISOString() });
      await leftRuntime.assignGrant({ ...grant('grant:first'), authorityRevision: await leftRuntime.authorityRevision() });
      const trustedContextDigest = `sha256:${'4'.repeat(64)}` as const;
      const request = async (runtime: typeof leftRuntime) => ({
        principal: await runtime.admitPrincipal({ id: 'principal:operator', identity, audience: ['records'],
          authenticationMethod: 'unit-identity-provider' }, trustedContextDigest),
        operationId, target: { kind: 'all' as const }, audience: 'records', transport: 'control-plane' as const,
        inputDigest: `sha256:${'5'.repeat(64)}` as const, trustedContextDigest });

      // The first replica authorizes, then holds its transaction open.
      let release: () => void = () => {};
      let authorized: () => void = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      const first = new Promise<void>(resolve => { authorized = resolve; });
      const leftRequest = await request(leftRuntime);
      const holding = left.begin(transaction => leftRuntime.withinTransaction(adapt(transaction), async () => {
        expect((await leftRuntime.authorize(leftRequest)).allowed).toBe(true);
        authorized();
        await held;
      }));
      await first;

      // The second replica authorizes the same operation in its own transaction meanwhile.
      const rightRequest = await request(rightRuntime);
      const concurrent = right.begin(transaction => rightRuntime.withinTransaction(adapt(transaction),
        async () => (await rightRuntime.authorize(rightRequest)).allowed));
      expect(await within(concurrent, 5_000)).toBe(true);

      // A grant changes the authority the open transaction read, so it waits for that transaction.
      const write = rightRuntime.assignGrant({ ...grant('grant:second'),
        authorityRevision: await rightRuntime.authorityRevision() });
      expect(await within(write.then(() => 'written'), 500)).toBe('still waiting');
      release();
      await holding;
      expect(await within(write.then(() => 'written'), 5_000)).toBe('written');
    } finally {
      await left.end({ timeout: 2 });
      await right.end({ timeout: 2 });
    }
  });

  maybeIt('releases a command\'s catalog reference while another command of the application holds its transaction', async () => {
    if (!server) throw new Error('POSTGRES_REQUIRED');
    const [left, right] = [server.connect(4), server.connect(4)];
    try {
      const replica = (client: postgres.Sql) =>
        createApplicationOperationAuthorityRuntime({ application: catalog.application, catalog, sql: authoritySql(client) });
      const leftRuntime = replica(left), rightRuntime = replica(right);
      const active = await leftRuntime.prepare();
      await rightRuntime.prepare();
      // One command holds its transaction open: it reads the catalog, so it holds the catalog lock shared.
      let release: () => void = () => {};
      let entered: () => void = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      const inside = new Promise<void>(resolve => { entered = resolve; });
      const holding = left.begin(transaction => leftRuntime.withinTransaction(adapt(transaction), async () => {
        entered();
        await held;
      }));
      await inside;
      // Another command finishing meanwhile releases its envelope reference. A reference row only pins a catalog
      // revision, so the release must not wait for every open command of the application.
      // typecast: releaseEnvelope reads only the receipt's catalog revision.
      const receipt = { catalogRevision: active.revision } as Parameters<typeof rightRuntime.releaseEnvelope>[0];
      const released = rightRuntime.releaseEnvelope(receipt, 'envelope:finished-command').then(() => 'released');
      expect(await within(released, 5_000)).toBe('released');
      release();
      await holding;
    } finally {
      await left.end({ timeout: 2 });
      await right.end({ timeout: 2 });
    }
  });
});
