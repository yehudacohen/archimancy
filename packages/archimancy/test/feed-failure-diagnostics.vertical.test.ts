// typecast-file-boundary: test fixtures construct untyped source payloads and parse logged JSON lines.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { createApplicationAdmissionContextV1 } from '@archimancy/core';
import { type } from 'arktype';
import postgres from 'postgres';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { feed } from '../src/application-feed-declaration.js';
import { applicationFeedInternalAdmission, createApplicationFeedWorker } from '../src/feed-runtime.js';
import { localApplicationFrameworkPostgresSchema } from '../../compiler/src/local-framework-schema.js';

const run = promisify(execFile);

function resolvePostgresBinaries(): string | undefined {
  const configured = process.env.ARCHIMANCY_E2E_POSTGRES_BIN;
  if (configured && existsSync(join(configured, 'initdb')) && existsSync(join(configured, 'pg_ctl'))) {
    return configured;
  }
  const candidates = [
    ...(process.env.PATH?.split(':') ?? []),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  for (const directory of candidates) {
    if (!directory) continue;
    if (existsSync(join(directory, 'initdb')) && existsSync(join(directory, 'pg_ctl'))) {
      return directory;
    }
  }
  return undefined;
}

const postgresBinaries = resolvePostgresBinaries();

async function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (!address || typeof address === 'string') reject(new Error('Missing ephemeral port'));
        else resolve(address.port);
      });
    });
  });
}

async function startDisposablePostgres(binaries: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-feed-diag-pg-')));
  const data = join(root, 'data');
  const logFile = join(root, 'postgres.log');
  const pg = (name: string, args: string[]) => run(join(binaries, name), args, {
    timeout: 30_000,
    env: { PATH: `${binaries}:${dirname(binaries)}`, LC_ALL: 'C' },
  });
  await mkdir(data, { recursive: true });
  const port = await reservePort();
  await pg('initdb', ['-D', data, '--username=postgres', '--auth=trust', '--encoding=UTF8', '--no-locale']);
  await pg('pg_ctl', [
    '-D',
    data,
    '-l',
    logFile,
    '-o',
    `-h 127.0.0.1 -k '' -p ${port} -c max_connections=32`,
    '-w',
    'start',
  ]);
  const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  const connect = () => postgres(url, { max: 2, prepare: false, onnotice: () => {} });
  const admin = connect();
  // The framework's own migration creates the feed tables, so the fixture follows every feed schema change.
  await admin.unsafe(localApplicationFrameworkPostgresSchema());
  await admin.end({ timeout: 2 });
  return {
    url,
    connect,
    async stop() {
      await pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']).catch(() => {});
      await rm(root, { recursive: true, force: true }).catch(() => {});
    },
  };
}

const internalSecret = 'neutral-feed-internal-secret-at-least-32-bytes';

async function pollRequest(feedId: string): Promise<Request> {
  const admission = createApplicationAdmissionContextV1({
    admission: {
      principal: {
        id: 'principal:service:neutral-poller',
        kind: 'service',
        identity: { id: 'neutral-poller', kind: 'service', issuer: 'neutral', subject: 'poller' },
        authenticationMethod: 'neutral',
        audience: [`archimancy://feeds/${feedId}/poll`],
        trustedContextDigest: 'sha256:neutral',
        catalogRevision: 'catalog-v1',
        authorityRevision: 'authority-v1',
        admittedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
      trustedContext: {},
    },
    operation: { id: `archimancy://feeds/${feedId}/poll`, transport: 'schedule' },
    correlationId: 'neutral-diag-poll',
  });
  const signed = await applicationFeedInternalAdmission(internalSecret).sign(admission);
  return new Request('http://feed.internal/v1/feed', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${internalSecret}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      apiVersion: 'archimancy.feedRequest/v1alpha1',
      feed: feedId,
      action: 'poll',
      admission: signed,
    }),
  });
}

describe('feed worker failure diagnostics and secret redaction', () => {
  let server: Awaited<ReturnType<typeof startDisposablePostgres>> | undefined;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await server?.stop();
  });

  const maybeIt = postgresBinaries ? it : it.skip;

  maybeIt('logs sanitized structured diagnostics and persists bounded last_failure across fetch, schema validation, and handler failures', async () => {
    if (!postgresBinaries) return;
    if (!server) server = await startDisposablePostgres(postgresBinaries);
    const admin = server.connect();
    const errorLogs: Record<string, unknown>[] = [];
    vi.spyOn(console, 'error').mockImplementation((first: unknown) => {
      if (typeof first === 'string') {
        try {
          const parsed: unknown = JSON.parse(first);
          if (parsed && typeof parsed === 'object') {
            errorLogs.push(parsed as Record<string, unknown>);
          }
        } catch {
          // Ignore non-JSON console lines.
        }
      }
    });

    // 1. Upstream HTTP 502 error in poll.fetch with sensitive query params, headers, and cause.
    const upstreamFeedId = 'neutral.upstream-fail.v1';
    const upstreamFeed = feed(upstreamFeedId, {
      item: type({ id: 'string', value: 'number' }),
      key: (item) => item.id,
      poll: {
        async fetch() {
          const rootCause = Object.assign(
            new Error('socket hang up on https://user:pw-secret@upstream.example.test/v1/items?api_key=live-key-999&token=tok_xyz'),
            { code: 'ECONNRESET' },
          );
          const failure = Object.assign(
            new Error(
              'GET https://upstream.example.test/v1/items?api_key=live-key-999 failed with Authorization: Bearer eyJ.secret.jwt; Cookie: sid=topsecret-cookie',
              { cause: rootCause },
            ),
            { name: 'UpstreamFetchError', code: 'UPSTREAM_BAD_GATEWAY', status: 502 },
          );
          throw failure;
        },
      },
      resync: { async page() { return { items: [], done: true }; } },
      async handle() {},
    });
    const upstreamWorker = createApplicationFeedWorker({
      definition: upstreamFeed.definition,
      databaseUrl: server.url,
      internalSecret,
    });
    try {
      const response = await upstreamWorker.handle(await pollRequest(upstreamFeedId));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ ok: false, error: 'UPSTREAM_BAD_GATEWAY' });

      const logged = errorLogs.find((entry) => entry.feed === upstreamFeedId);
      expect(logged).toMatchObject({
        event: 'archimancy.feed.requestFailed',
        feed: upstreamFeedId,
        action: 'poll',
        reason: 'feed-failed',
        phase: 'fetch',
        errorName: 'UpstreamFetchError',
        errorCode: 'UPSTREAM_BAD_GATEWAY',
        upstreamStatus: 502,
        causeName: 'Error',
        causeCode: 'ECONNRESET',
      });
      const serializedLog = JSON.stringify(logged);
      expect(serializedLog).toContain('https://upstream.example.test/v1/items?[redacted]');
      expect(serializedLog).toContain('https://[redacted]@upstream.example.test/v1/items?[redacted]');
      expect(serializedLog).not.toContain('live-key-999');
      expect(serializedLog).not.toContain('tok_xyz');
      expect(serializedLog).not.toContain('eyJ.secret.jwt');
      expect(serializedLog).not.toContain('topsecret-cookie');
      expect(serializedLog).not.toContain('pw-secret');

      const [controlRow] = await admin.unsafe(
        'SELECT last_failure FROM archimancy_feed_controls WHERE feed = $1',
        [upstreamFeedId],
      );
      const lastFailure = String(controlRow?.last_failure ?? '');
      expect(lastFailure).toContain('feed-failed');
      expect(lastFailure).toContain('phase=fetch');
      expect(lastFailure).toContain('status=502');
      expect(lastFailure).toContain('code=UPSTREAM_BAD_GATEWAY');
      expect(lastFailure).not.toContain('live-key-999');
      expect(lastFailure).not.toContain('eyJ.secret.jwt');
      expect(lastFailure).not.toContain('topsecret-cookie');
      expect(lastFailure.length).toBeLessThanOrEqual(500);
    } finally {
      await upstreamWorker.close();
    }

    // 2. Schema validation error during validate phase (must never leak item payload data).
    const schemaFeedId = 'neutral.schema-fail.v1';
    const schemaFeed = feed(schemaFeedId, {
      item: type({ id: 'string', value: 'number' }),
      key: (item) => item.id,
      poll: {
        async fetch() {
          return { items: [{ id: 'sensitive-item-payload', value: 'not-a-number' as unknown as number }] };
        },
      },
      resync: { async page() { return { items: [], done: true }; } },
      async handle() {},
    });
    const schemaWorker = createApplicationFeedWorker({
      definition: schemaFeed.definition,
      databaseUrl: server.url,
      internalSecret,
    });
    try {
      const response = await schemaWorker.handle(await pollRequest(schemaFeedId));
      expect(response.status).toBe(502);
      const logged = errorLogs.find((entry) => entry.feed === schemaFeedId);
      expect(logged).toMatchObject({
        event: 'archimancy.feed.requestFailed',
        feed: schemaFeedId,
        action: 'poll',
        reason: 'invalid-delivery',
        phase: 'validate',
        errorCode: 'APPLICATION_FEED_SHAPE_REFUSED',
        rule: 'item matches the feed item schema',
      });
      expect(JSON.stringify(logged)).not.toContain('sensitive-item-payload');
    } finally {
      await schemaWorker.close();
    }

    // 3. Handler database error during handle phase.
    const handlerFeedId = 'neutral.handler-db-fail.v1';
    const handlerFeed = feed(handlerFeedId, {
      item: type({ id: 'string', value: 'number' }),
      key: (item) => item.id,
      poll: {
        async fetch() {
          return { items: [{ id: 'item-1', value: 42 }], cursor: 'c1' };
        },
      },
      resync: { async page() { return { items: [], done: true }; } },
      async handle() {
        throw Object.assign(new Error('duplicate key value violates unique constraint "neutral_items_pkey"'), {
          name: 'PostgresError',
          code: '23505',
        });
      },
    });
    const handlerWorker = createApplicationFeedWorker({
      definition: handlerFeed.definition,
      databaseUrl: server.url,
      internalSecret,
    });
    try {
      const response = await handlerWorker.handle(await pollRequest(handlerFeedId));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ ok: false, error: '23505' });
      const logged = errorLogs.find((entry) => entry.feed === handlerFeedId);
      expect(logged).toMatchObject({
        event: 'archimancy.feed.requestFailed',
        feed: handlerFeedId,
        action: 'poll',
        reason: 'feed-failed',
        phase: 'handle',
        errorName: 'PostgresError',
        errorCode: '23505',
      });
      expect(String(logged?.errorMessage)).toContain('duplicate key value violates unique constraint');
      const [controlRow] = await admin.unsafe(
        'SELECT last_failure FROM archimancy_feed_controls WHERE feed = $1',
        [handlerFeedId],
      );
      expect(String(controlRow?.last_failure ?? '')).toContain('phase=handle');
      expect(String(controlRow?.last_failure ?? '')).toContain('code=23505');
    } finally {
      await handlerWorker.close();
      await admin.end({ timeout: 2 }).catch(() => {});
    }
  });
});
