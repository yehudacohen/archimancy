// typecast-file-boundary: Vertical test wires minimal PGlite and in-memory event-log transports into the real emitted HTTP server bundle.

import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateApplicationGraph } from '@archimancy/core';
import { build } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { localApplicationFrameworkPostgresSchema } from '../src/local-framework-schema.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const temporaryDirectories: string[] = [];

afterAll(async () => {
  await Promise.all(
    temporaryDirectories.map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const webhookSecret = 'neutral-webhook-hmac-signing-secret-0123456789';

const fixtureEntrypointSource = `
import { createHmac, timingSafeEqual } from 'node:crypto';
import { EventLog, IdentityProvider, app } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const signingSecret = ${JSON.stringify(webhookSecret)};

const application = app('neutral-webhook-digest', { namespace: 'neutral-webhook-digest' });
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter',
  application: 'neutral-webhook-digest',
  subject: 'operator',
  audience: ['neutral-webhook-digest'],
  catalogRevision: 'catalog-v1',
  authorityRevision: 'authority-v1',
}));
application.provide(EventLog, EventLog.jetStream({
  name: 'events',
  namespace: 'neutral-webhook-digest',
  provision: false,
  servers: ['nats://events.neutral-webhook-digest.svc:4222'],
}));

const webhookEvents = pgTable('webhook_events', {
  id: text('id').primaryKey(),
  principalScope: text('principal_scope').notNull(),
});
const database = application.database.postgres('main', {
  schema: { webhookEvents },
  migrations: { path: './migrations' },
});
const WebhookEvent = application.model(webhookEvents, {
  name: 'WebhookEvent',
  database,
});

const http = application.http('webhooks', { maxRequestBodyBytes: 16_384 });

function verifySignedPayload(request: { readonly body: string | Uint8Array; readonly headers: Readonly<Record<string, string | undefined>> }) {
  const rawBody = typeof request.body === 'string' ? request.body : Buffer.from(request.body).toString('utf8');
  const provided = request.headers['x-neutral-signature'] ?? '';
  const expected = createHmac('sha256', signingSecret).update(rawBody).digest('hex');
  const providedBuffer = Buffer.from(provided, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  if (providedBuffer.length !== expectedBuffer.length || !timingSafeEqual(providedBuffer, expectedBuffer)) {
    throw Object.assign(new Error('invalid signature'), { code: 'WEBHOOK_AUTHENTICATION_FAILED', status: 401 });
  }
  return JSON.parse(rawBody) as { id: string; principalScope: string };
}

export const ReceiveWebhook = http.webhook('receive', '/webhooks/events', {
  event: type({ id: 'string', principalScope: 'string' }),
  output: type({ recorded: 'true', id: 'string' }),
  trustPrincipalScope: true,
  authenticate: verifySignedPayload,
}, async ({ input }, context) => {
  const created = await WebhookEvent.create({
    id: input.id,
    principalScope: input.principalScope,
  }, {
    idempotencyKey: context.idempotencyKey,
  });
  return { recorded: true as const, id: String((created as { id?: string })?.id ?? input.id) };
});

export const FailingWebhook = http.webhook('fail', '/webhooks/fail', {
  event: type({ id: 'string', principalScope: 'string' }),
  output: type({ recorded: 'true' }),
  trustPrincipalScope: true,
  authenticate: verifySignedPayload,
}, async () => {
  throw new TypeError('sensitive-secret-value');
});

export const webhookDigestApplication = application.composition;
`;

function postgresShimSource(): string {
  return `
const stateKey = Symbol.for('archimancy.test.webhookDigestState');
function getState() {
  const state = globalThis[stateKey];
  if (!state?.db) throw new Error('Missing PGlite test state.');
  return state;
}
function formatTagged(strings, values) {
  let text = strings[0] ?? '';
  for (let index = 0; index < values.length; index++) {
    text += '$' + String(index + 1) + (strings[index + 1] ?? '');
  }
  return text;
}
function createAdapter(executor) {
  const adapter = (strings, ...values) => adapter.unsafe(formatTagged(strings, values), values);
  adapter.unsafe = async (query, parameters = []) => {
    if (query.includes('pg_advisory_xact_lock(')) return [];
    const result = await executor.query(query, [...parameters]);
    return result.rows ?? [];
  };
  adapter.json = (value) => JSON.stringify(value);
  adapter.begin = async (operation) => getState().db.transaction((tx) => operation(createAdapter(tx)));
  adapter.end = async () => undefined;
  adapter.options = {};
  return adapter;
}
export default function postgres() {
  return createAdapter(getState().db);
}
`;
}

function eventLogShimSource(): string {
  return `
import { appendFile } from 'node:fs/promises';
const stateKey = Symbol.for('archimancy.test.webhookDigestState');
export function createJetStreamEventLog() {
  return {
    async verify() {},
    async drain() {},
    async close() {},
    async publish(envelope, subject) {
      const state = globalThis[stateKey];
      if (!state?.db) throw new Error('Missing PGlite test state.');
      await appendFile(state.publishedPath, JSON.stringify({ subject, envelope }) + '\\n');
      const scope = envelope?.routing
        ? 'models.' + envelope.routing.binding + ':' + envelope.routing.targetKey + ':' + envelope.routing.idempotencyKey
        : undefined;
      if (envelope?.payload && state.db) {
        const resultScope = envelope.scope ?? scope;
        const rows = await state.db.query(
          'SELECT scope FROM archimancy_command_outbox WHERE id = $1 LIMIT 1',
          [envelope.id],
        );
        const targetScope = rows.rows?.[0]?.scope ?? resultScope;
        if (targetScope) {
          await state.db.query(
            'INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, command_id, authorization_receipt, received_at) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now()) ON CONFLICT DO NOTHING',
            [
              targetScope,
              envelope.routing?.binding ?? 'WebhookEvent-commands',
              'WebhookEvent',
              envelope.routing?.targetKey ?? String(envelope.payload.id ?? ''),
              envelope.routing?.idempotencyKey ?? envelope.id,
              envelope.id,
              JSON.stringify(envelope.authorizationReceipt ?? {}),
            ],
          ).catch(() => undefined);
          await state.db.query(
            'INSERT INTO archimancy_command_results (scope, output, error, model_revision, completed_at) VALUES ($1, $2::jsonb, NULL, $3, now()) ON CONFLICT DO NOTHING',
            [targetScope, JSON.stringify(envelope.payload), 'rev-1'],
          );
        }
      }
      return { stream: 'events', sequence: 1, duplicate: false, subject, messageId: envelope.id };
    },
  };
}
`;
}

async function allocateLoopbackPort(): Promise<number> {
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate loopback port.');
  await new Promise<void>((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

describe('compiled HTTP webhook trustedContextDigest', () => {
  it('executes the real compiled HTTP server end-to-end with bare 64-hex trustedContextDigest and safe errorName logging', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-webhook-digest-'));
    temporaryDirectories.push(directory);
    await mkdir(join(directory, 'migrations'));
    await writeFile(
      join(directory, 'migrations', '0000_webhook_events.sql'),
      'create table webhook_events (id text primary key, principal_scope text not null);\n',
    );
    const entrypoint = join(directory, 'entrypoint.ts');
    await writeFile(entrypoint, fixtureEntrypointSource);

    const discovered = await discoverApplicationGraphWithExports(
      entrypoint,
      'webhookDigestApplication',
    );
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;

    const graph = discovered.value.graph;
    expect(validateApplicationGraph(graph)).toEqual([]);

    const outDir = join(directory, 'out');
    const [artifact] = await emitGeneratedApplicationHttpServers({
      graph,
      outDir,
      entrypoint,
      executionTarget: 'local',
    });
    if (!artifact) throw new Error('Expected generated HTTP server artifact.');
    const artifactDir = dirname(artifact.sourcePath);
    const generatedHttpPath = join(artifactDir, 'http.generated.ts');
    const generatedHttpSource = await readFile(generatedHttpPath, 'utf8');

    // Bundle the real emitted http.generated.ts, substituting only the two external I/O drivers
    // (Postgres -> PGlite, JetStream -> file-recording publisher that completes command results).
    const postgresShimPath = join(directory, 'postgres-shim.mjs');
    const eventLogShimPath = join(directory, 'event-log-shim.mjs');
    const schemaPath = join(directory, 'framework-schema.sql');
    const publishedPath = join(directory, 'published.ndjson');
    const bundledServerPath = join(directory, 'http-under-test.mjs');
    const harnessPath = join(directory, 'harness.mjs');

    await writeFile(postgresShimPath, postgresShimSource());
    await writeFile(eventLogShimPath, eventLogShimSource());
    await writeFile(schemaPath, localApplicationFrameworkPostgresSchema());
    await writeFile(publishedPath, '');

    await build({
      entryPoints: [generatedHttpPath],
      outfile: bundledServerPath,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      nodePaths: [...generatedRuntimeNodePaths()],
      logLevel: 'silent',
      plugins: [{
        name: 'stub-external-io-only',
        setup(builder) {
          builder.onResolve({ filter: /^postgres$/ }, () => ({ path: postgresShimPath }));
          builder.onResolve({ filter: /^@archimancy\/runtime-nats\/event-log$/ }, () => ({ path: eventLogShimPath }));
        },
      }],
    });

    const pgliteUrl = pathToFileURL(
      fileURLToPath(import.meta.resolve('@electric-sql/pglite')),
    ).href;
    await writeFile(
      harnessPath,
      `
import { readFile } from 'node:fs/promises';
import { PGlite } from ${JSON.stringify(pgliteUrl)};
const db = new PGlite();
await db.exec(await readFile(${JSON.stringify(schemaPath)}, 'utf8'));
globalThis[Symbol.for('archimancy.test.webhookDigestState')] = {
  db,
  publishedPath: ${JSON.stringify(publishedPath)},
};
// static-import-exception: loads the freshly bundled generated HTTP server inside the child harness.
await import(${JSON.stringify(pathToFileURL(bundledServerPath).href)});
`,
    );

    const port = await allocateLoopbackPort();
    const origin = `http://127.0.0.1:${port}`;
    const secret = randomBytes(32).toString('hex');
    const databaseEnvironment = Object.fromEntries(
      [...generatedHttpSource.matchAll(/\b(ARCHIMANCY_[A-Z0-9_]*DATABASE[A-Z0-9_]*_URL)\b/gu)]
        .map(([, name]) => [name, 'postgres://unused@127.0.0.1:1/unused']),
    );

    let stdout = '';
    let stderr = '';
    const child: ChildProcess = spawn(process.execPath, [harnessPath], {
      cwd: directory,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...databaseEnvironment,
        ARCHIMANCY_HTTP_PORT: String(port),
        ARCHIMANCY_NATS_SERVERS: JSON.stringify(['nats://127.0.0.1:4222']),
        ARCHIMANCY_NATS_STREAM: 'NEUTRAL_EVENTS',
        ARCHIMANCY_NATS_SUBJECT_PREFIX: 'neutral.events',
        ARCHIMANCY_INTERNAL_OPERATION_SECRET: secret,
        ARCHIMANCY_HTTP_CONTEXT_SECRET: secret,
      },
    });
    child.stdout?.on('data', (chunk) => {
      stdout = (stdout + String(chunk)).slice(-16_000);
    });
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-16_000);
    });

    try {
      const deadline = Date.now() + 30_000;
      for (;;) {
        if (child.exitCode !== null || child.signalCode !== null) {
          throw new Error(`HTTP server exited early (${child.exitCode ?? child.signalCode}):\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
        }
        const ready = await fetch(`${origin}/readyz`).then((response) => response.ok, () => false);
        if (ready) break;
        if (Date.now() > deadline) {
          throw new Error(`HTTP server never became ready:\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      const sign = (body: string) => createHmac('sha256', webhookSecret).update(body).digest('hex');

      // 1. Real signed POST to /webhooks/events exercises:
      //    verifySignedPayload -> bare 64-hex trustedContextDigest -> operationAuthority.admitPrincipal
      //    -> operationAuthority.authorize -> commandRuntime.bind(route.operationAliases, ...)
      //    -> task-operation-runtime digest validation -> handler -> WebhookEvent.create -> HTTP 200.
      const payload = { id: 'evt-neutral-1', principalScope: 'tenant:neutral' };
      const body = JSON.stringify(payload);
      const okResponse = await fetch(`${origin}/webhooks/events`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-neutral-signature': sign(body),
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      const okText = await okResponse.text();
      expect(`${okResponse.status} ${okText}`, `STDERR:\n${stderr}`).toBe(`200 ${JSON.stringify({ recorded: true, id: payload.id })}`);

      const publishedLines = (await readFile(publishedPath, 'utf8')).trim().split('\n').filter(Boolean);
      expect(publishedLines).toHaveLength(1);
      const published = JSON.parse(publishedLines[0] ?? '{}') as {
        subject?: string;
        envelope?: {
          payload?: { id?: string; principalScope?: string };
          trustedContext?: { digest?: string };
        };
      };
      expect(published.subject).toBe('commands');
      expect(published.envelope?.payload).toEqual(payload);
      expect(published.envelope?.trustedContext?.digest).toMatch(/^[a-f0-9]{64}$/u);

      // 2. Real signed POST to /webhooks/fail triggers an unhandled TypeError inside the webhook handler.
      //    Response body stays strictly generic while server-side stderr JSON logs errorName safely.
      const failBody = JSON.stringify({ id: 'evt-neutral-fail', principalScope: 'tenant:neutral' });
      const failResponse = await fetch(`${origin}/webhooks/fail`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-neutral-signature': sign(failBody),
        },
        body: failBody,
      });
      const failText = await failResponse.text();
      expect(failResponse.status).toBe(500);
      expect(JSON.parse(failText)).toEqual({ error: 'request_failed' });
      expect(failText).not.toContain('sensitive-secret-value');

      const failureLogLine = stderr
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .find((line) => line.includes('archimancy-http-route-failure'));
      expect(failureLogLine, `Expected archimancy-http-route-failure in stderr:\n${stderr}`).toBeTruthy();
      expect(stderr).not.toContain('sensitive-secret-value');
      expect(JSON.parse(failureLogLine ?? '{}')).toEqual({
        event: 'archimancy-http-route-failure',
        server: 'server.webhooks',
        route: 'fail',
        error: 'request_failed',
        errorName: 'TypeError',
      });
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGTERM');
        await exited;
      }
    }
  }, 120_000);
});
