// typecast-file-boundary: gateway fixtures emulate heterogeneous query and database results validated by the runtime.
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { ApplicationGatewayIdentity, ApplicationModelChange, ApplicationOnlineQueryRuntimeSource, ApplicationOnlineQuerySource, ApplicationQueryBinding, ApplicationQueryGateway, ApplicationRelationalContext, ApplicationTelemetryBoundary, ApplicationTelemetryRuntime } from '@archimancy/archimancy';
import { ApplicationQueryAuthorizationError, ApplicationQueryBudgetExceededError, ApplicationRequestError, app, applicationGraphFor, createApplicationQueryGateway, createApplicationQueryGatewayHttpHandler, createApplicationRelationalContext, createApplicationStreamSubscriptionGateway, createApplicationSubscriptionLimiter, formatApplicationQueryErrorForLog, installApplicationTelemetryRuntimeResolver, postgres, trustedContext } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import type { Type } from 'arktype';
import { ApplicationQueryClient, createHttpApplicationQueryTransport } from '@archimancy/client';
import { type ApplicationAuthorizationReceipt, canonicalJsonV1Value, createApplicationAdmissionContextV1, withApplicationAdmissionExecutionV1 } from '@archimancy/core';
import { ApplicationAuthenticationRejectedError } from '@archimancy/core/admission';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime/signed-envelope';
import { sql } from 'drizzle-orm';
import { PgDialect, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { describe, expect, test, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';

const arbitraryThrownValues: readonly unknown[] = [
  undefined,
  null,
  false,
  0,
  '',
  Symbol('query-failure'),
  { kind: 'plain-failure' },
  new Error('query-failure'),
  new Proxy({}, { get() { throw new Error('hostile getter'); } }),
];

function expectQueryBoundaryFailure(actual: unknown, expected: unknown): void {
  if (expected instanceof Error) {
    expect(actual).toBe(expected);
    return;
  }
  expect(actual).toBeInstanceOf(Error);
  expect((actual as Error & { readonly cause?: unknown }).cause).toBe(expected);
}

function queryFixture(OrganizationId = trustedContext('organizationId', { schema: type('string') }), run: (request: { readonly context: ApplicationRelationalContext }) => Promise<{ id: string; name: string }[]> = async () => [{ id: 'card-1', name: 'First' }], timeoutMs = 1_000) {
  const cards = pgTable('cards', {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    revision: text('revision').notNull(),
  });
  const schema = { cards };
  const catalog = app('query-gateway-fixture');
  const Database = catalog.database.postgres('catalog', { schema, access: postgres.rls({ context: OrganizationId, column: 'organizationId' }) });
  const Card = catalog.model(cards, { name: 'Card', database: Database });
  const query = catalog.query('cards.list.v1', {
    input: type({ limit: 'number.integer >= 1' }).narrow(({ limit }) => limit <= 5),
    output: type({ id: 'string', name: 'string' }).array().narrow((cards) => cards.every(({ name }) => name.length > 0)),
    database: Database,
    context: [OrganizationId],
    reads: [Card],
    budgets: { maxRows: 5, maxResultBytes: 1_000, timeoutMs },
    authorize: ({ principal }) => principal.id === 'allowed',
    run,
  });
  return { Database, OrganizationId, catalog, query };
}

function fakeContext(pages: readonly { readonly items: readonly (ApplicationModelChange & { readonly sequence: number })[]; readonly retentionFloor: number }[] = []): ApplicationRelationalContext {
  let page = 0;
  return {
    admittedContext: { values: {}, digestSecret: 'query-gateway-test-context-secret' },
    trustedContext: {},
    database() { throw new Error('not used'); },
    async run(_binding, handler) { return handler(); },
    async snapshot(_binding, handler) {
      const metadata = { sequence: 5, asOf: new Date(0).toISOString() };
      return { value: await handler(metadata), ...metadata };
    },
    async changes(_binding, afterSequence) {
      const next = pages[page++] ?? { items: [], retentionFloor: 0 };
      // The fixture's frontier ends at its page's last change.
      return { ...next, highWatermark: next.items.at(-1)?.sequence ?? afterSequence };
    },
    async transaction(_binding, handler) { return handler({ db: undefined as never, changes: { invalidate() {}, reset() {} } }); },
    async get() { return undefined; },
    async update() { throw new Error('not used'); },
  };
}

function queryReceipt(
  principalId: string,
  authorityRevision: string,
  overrides: Partial<ApplicationAuthorizationReceipt> = {},
): ApplicationAuthorizationReceipt {
  const catalogRevision = overrides.catalogRevision ?? 'catalog-1';
  const trustedContextDigest = overrides.trustedContextDigest ?? 'trusted-context-1';
  return {
    apiVersion: 'archimancy.authorizationReceipt/v1alpha1',
    application: 'test',
    id: overrides.id ?? `receipt-${authorityRevision}`,
    operationId: overrides.operationId ?? 'archimancy://query-gateway-fixture/query/cards.list.v1@v1',
    operationVersion: overrides.operationVersion ?? 'v1',
    catalogRevision,
    authorityRevision,
    principal: overrides.principal ?? {
      id: principalId,
      identity: { id: `identity-${principalId}`, kind: 'human', issuer: 'fixture', subject: principalId },
      kind: 'human',
      authenticationMethod: 'fixture',
      audience: ['query-gateway'],
      trustedContextDigest,
      catalogRevision,
      authorityRevision,
      admittedAt: '2026-07-15T12:00:00.000Z',
    },
    trustedContextDigest,
    matchedPermissionIds: overrides.matchedPermissionIds ?? ['permission-query'],
    matchedGrantIds: overrides.matchedGrantIds ?? ['grant-query'],
    inputDigest: overrides.inputDigest ?? 'input-digest-1',
    target: overrides.target ?? { kind: 'all' },
    scopeEvidence: overrides.scopeEvidence ?? [{ kind: 'all' }],
    audience: overrides.audience ?? 'query-gateway',
    transport: overrides.transport ?? 'http',
    admittedAt: overrides.admittedAt ?? '2026-07-15T12:00:00.000Z',
    ...overrides,
  };
}

describe('v0.6 authenticated query gateway', () => {
  test('refuses a same-shape parser substitution before query context or snapshot effects', async () => {
    const actual = type('string');
    const substituted = trustedContext('organizationId', {
      schema: new Proxy(actual, { apply: () => 'organization-b' }),
    });
    const { query } = queryFixture(substituted);
    let snapshotEffects = 0;
    const gateway = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding],
      authenticate: async () => ({
        principal: testApplicationPrincipal('allowed'),
        admittedContext: { values: { organizationId: 'organization-a' }, digestSecret: 'test-only-secret' },
      }),
      context: () => { snapshotEffects++; return fakeContext(); },
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });
    await expect(gateway.snapshot({}, query.id, { limit: 1 })).rejects.toThrow(/altered admitted trusted context/i);
    expect(snapshotEffects).toBe(0);
  });

  test('serves explicit read POST body through the original query and preserves denial, budgets and canonical envelopes', async () => {
    const { query } = queryFixture(); let snapshots = 0;
    const gateway = createApplicationQueryGateway<Request>({
      queries: [query as ApplicationQueryBinding],
      // Controlled identity/SQL seams; real query admission, validation and budget engine.
      authenticate: request => ({ principal: testApplicationPrincipal(request.headers.get('authorization') === 'Bearer allowed' ? 'allowed' : 'denied'),
        admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' } }),
      context: () => { const context = fakeContext(); return { ...context, async snapshot(binding, handler) { snapshots++; return context.snapshot(binding, handler); } }; },
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });
    const handle = createApplicationQueryGatewayHttpHandler(gateway, { postRoutes: [{ path: '/cards/read', query: query.id }], maxRequestBytes: 256 });
    const request = (body: string, authorized = true) => new Request('http://neutral.test/cards/read', {
      method: 'POST', body, headers: authorized ? { authorization: 'Bearer allowed' } : {},
    });
    const admitted = request('{"limit":1}'); expect(admitted.headers.has('idempotency-key')).toBe(false);
    const response = await handle(admitted); expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store'); expect(await response.json()).toEqual([{ id: 'card-1', name: 'First' }]);
    expect((await handle(request('{"limit":1}', false))).status).toBe(403);
    for (const body of ['not-json', '{"limit":"one"}', '{"limit":1,"limit":2}', '{"limit":6}']) expect((await handle(request(body))).status).toBe(400);
    expect((await handle(request('{"limit":1,"padding":"' + 'x'.repeat(257) + '"}'))).status).toBe(413);
    expect(snapshots).toBe(1);
    const wrongMethod = await handle(new Request('http://neutral.test/cards/read')); expect(wrongMethod.status).toBe(405); expect(wrongMethod.headers.get('allow')).toBe('POST');
    const canonical = await handle(new Request('http://neutral.test/queries/cards.list.v1/snapshot', { method: 'POST', body: '{"input":{"limit":1}}', headers: { authorization: 'Bearer allowed' } }));
    expect(canonical.status).toBe(200); expect(await canonical.json()).toMatchObject({ kind: 'snapshot', query: query.id, value: [{ id: 'card-1', name: 'First' }] });
    const both = createApplicationQueryGatewayHttpHandler(gateway, { getRoutes: [{ path: '/cards', query: query.id }], postRoutes: [{ path: '/cards', query: query.id }] });
    const rejected = await both(new Request('http://neutral.test/cards', { method: 'PATCH' })); expect(rejected.status).toBe(405); expect(rejected.headers.get('allow')).toBe('GET, POST');
  });

  test('serves explicit GET snapshots through original query admission over HTTP', async () => {
    const { query } = queryFixture();
    let snapshots = 0;
    const gateway = createApplicationQueryGateway<Request>({
      queries: [query as ApplicationQueryBinding],
      // Controlled identity fixture: this test qualifies transport dispatch,
      // not production session authentication or PostgreSQL row isolation.
      authenticate: request => ({
        principal: testApplicationPrincipal(request.headers.get('authorization') === 'Bearer allowed' ? 'allowed' : 'denied'),
        admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' },
      }),
      context: () => {
        const context = fakeContext();
        return { ...context, async snapshot(binding, handler) { snapshots++; return context.snapshot(binding, handler); } };
      },
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });
    const handle = createApplicationQueryGatewayHttpHandler(gateway, {
      getRoutes: [{ path: '/cards', query: query.id }], maxRequestBytes: 256,
    });
    const server = createServer(async (incoming, outgoing) => {
      const response = await handle(new Request(`http://localhost${incoming.url}`, {
        method: incoming.method ?? 'GET',
        headers: { authorization: incoming.headers.authorization ?? '' },
      }));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(await response.text());
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing loopback server address');
      const origin = `http://127.0.0.1:${address.port}`;
      const valid = '/cards?' + new URLSearchParams({ input: JSON.stringify({ limit: 1 }) });
      const allowed = await fetch(origin + valid, { headers: { authorization: 'Bearer allowed' } });
      expect(allowed.status).toBe(200);
      expect(allowed.headers.get('cache-control')).toBe('no-store');
      expect(await allowed.json()).toMatchObject({ kind: 'snapshot', query: query.id, value: [{ id: 'card-1', name: 'First' }] });
      expect((await fetch(origin + valid)).status).toBe(403);
      for (const parameters of ['input=not-json', 'input=%7B%22limit%22%3A%22one%22%7D', 'input=%7B%7D&input=%7B%7D', 'input=%7B%7D&owner=forged', '']) {
        expect((await fetch(origin + '/cards?' + parameters, { headers: { authorization: 'Bearer allowed' } })).status).toBe(400);
      }
      expect((await fetch(origin + '/cards?input=' + 'a'.repeat(257))).status).toBe(413);
      const post = await fetch(origin + '/cards', { method: 'POST' });
      expect(post.status).toBe(405);
      expect(post.headers.get('allow')).toBe('GET');
      expect((await fetch(origin + '/queries/cards.list.v1/subscribe?input={}')).status).toBe(405);
      expect(snapshots).toBe(1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  test('reads an absent GET ?input= as the empty object, validated by the query input schema', async () => {
    const OrganizationId = trustedContext('organizationId', { schema: type('string') });
    const cards = pgTable('cards', { id: uuid('id').primaryKey(), organizationId: uuid('organization_id').notNull(), name: text('name').notNull() });
    const catalog = app('query-gateway-empty-input');
    const Database = catalog.database.postgres('catalog', { schema: { cards }, access: postgres.rls({ context: OrganizationId, column: 'organizationId' }) });
    const Card = catalog.model(cards, { name: 'Card', database: Database });
    const definition = (name: string, input: Type<object>) => catalog.query(name, {
      input, output: type({ id: 'string', name: 'string' }).array(), database: Database, context: [OrganizationId], reads: [Card],
      budgets: { maxRows: 5, maxResultBytes: 1_000, timeoutMs: 1_000 }, authorize: () => true,
      run: async () => [{ id: 'card-1', name: 'First' }],
    });
    const all = definition('cards.all.v1', type({}));
    const limited = definition('cards.limited.v1', type({ limit: 'number.integer >= 1' }));
    const gateway = createApplicationQueryGateway<Request>({
      queries: [all, limited] as ApplicationQueryBinding[],
      authenticate: () => ({ principal: testApplicationPrincipal('allowed'),
        admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' } }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });
    const handle = createApplicationQueryGatewayHttpHandler(gateway, {
      getRoutes: [{ path: '/cards', query: all.id }, { path: '/cards/limited', query: limited.id }],
    });
    const plain = await handle(new Request('http://neutral.test/cards'));
    expect(plain.status).toBe(200);
    expect(await plain.json()).toMatchObject({ kind: 'snapshot', value: [{ id: 'card-1', name: 'First' }] });
    expect((await handle(new Request('http://neutral.test/cards?input=%7B%7D'))).status).toBe(200);
    const missing = await handle(new Request('http://neutral.test/cards/limited'));
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: 'invalid_request' });
    expect((await handle(new Request('http://neutral.test/cards/limited?input=%7B%22limit%22%3A1%7D'))).status).toBe(200);
    expect((await handle(new Request('http://neutral.test/cards?other=1'))).status).toBe(400);
  });

  test.each([true, false])('classifies missing authentication separately from provider outages (rejected=%s)', async rejected => {
    const { query } = queryFixture();
    const context = vi.fn(() => fakeContext());
    const gateway = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => { if (rejected) return undefined; throw Object.assign(new Error('provider unavailable'), { status: 401 }); },
      context,
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });
    const handler = createApplicationQueryGatewayHttpHandler(gateway);
    const response = await handler(new Request('https://catalog.test/queries/cards.list.v1/snapshot', {
      method: 'POST', body: JSON.stringify({ input: { limit: 5 } }),
    }));
    expect(response.status).toBe(rejected ? 401 : 500);
    expect(await response.json()).toEqual({ error: rejected ? 'authentication_failed' : 'internal_error' });
    expect(context).not.toHaveBeenCalled();
  });

  test.each([
    ['declared', () => new ApplicationRequestError(410, 'neutral.cursor_restart_required', 'private detail'), 410, 'neutral.cursor_restart_required'],
    ['declared copy from another bundle', () => Object.defineProperties(new Error('private detail'), {
      [Symbol.for('archimancy.application-request-error/v1')]: { value: true }, status: { value: 409 }, code: { value: 'neutral.conflict' },
    }), 409, 'neutral.conflict'],
    ['untyped with the same fields', () => Object.assign(new Error('private detail'), { status: 410, code: 'neutral.cursor_restart_required' }), 500, 'internal_error'],
    ['declared with a framework-owned status', () => Object.defineProperties(new Error('private detail'), {
      [Symbol.for('archimancy.application-request-error/v1')]: { value: true }, status: { value: 401 }, code: { value: 'neutral.denied' },
    }), 500, 'internal_error'],
  ] as const)('answers a %s query error with its status and code only', async (_label, thrown, status, code) => {
    const { query } = queryFixture(undefined, async () => { throw thrown(); });
    const observed = vi.fn();
    const gateway = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({ principal: testApplicationPrincipal('allowed'), admittedContext: { values: { organizationId: 'organization-a' }, digestSecret: 'test-only-secret' } }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });
    const response = await createApplicationQueryGatewayHttpHandler(gateway, { onError: observed })(new Request('https://catalog.test/queries/cards.list.v1/snapshot', {
      method: 'POST', body: JSON.stringify({ input: { limit: 5 } }),
    }));
    expect(response.status).toBe(status);
    expect(response.headers.get('x-archimancy-request-error')).toBe(status === 500 ? null : 'declared');
    expect(await response.text()).toBe(JSON.stringify({ error: code }));
    expect(observed).toHaveBeenCalledOnce();
  });

  test('formats Drizzle-wrapped PostgreSQL errors with structured pgCode/pgMessage/pgDetail/pgHint/pgWhere/causeMessage before a bounded SQL preview', () => {
    const longCteSql = `WITH eligible_catalog AS (\n  SELECT ${Array.from({ length: 120 }, (_, i) => `col_${i}`).join(', ')}\n  FROM catalog_items\n)\nSELECT * FROM eligible_catalog`;
    const pgCause = Object.assign(new Error('column "missing_col" does not exist'), {
      name: 'PostgresError',
      code: '42703',
      severity_local: 'ERROR',
      detail: 'Referenced in CTE eligible_catalog',
      hint: 'Perhaps you meant to reference the column "catalog_items.col_0".',
      where: 'SQL statement "SELECT * FROM eligible_catalog"',
      table_name: 'catalog_items',
      column_name: 'missing_col',
      routine: 'errorMissingColumn',
    });
    const drizzleError = new Error(`Failed query: ${longCteSql}\nparams: ["sensitive-token-value", 42]`, { cause: pgCause });

    const details = formatApplicationQueryErrorForLog(drizzleError);
    expect(details).toEqual({
      errorName: 'Error',
      pgCode: '42703',
      sqlstate: '42703',
      pgMessage: 'column "missing_col" does not exist',
      pgDetail: 'Referenced in CTE eligible_catalog',
      pgHint: 'Perhaps you meant to reference the column "catalog_items.col_0".',
      pgWhere: 'SQL statement "SELECT * FROM eligible_catalog"',
      pgTable: 'catalog_items',
      pgColumn: 'missing_col',
      pgRoutine: 'errorMissingColumn',
      causeName: 'PostgresError',
      causeCode: '42703',
      causeMessage: 'column "missing_col" does not exist',
      error: expect.stringMatching(/^Failed query: WITH eligible_catalog AS \(.*\.\.\.$/u),
    });
    // PG diagnostics must appear strictly BEFORE the bounded SQL preview and never leak bound params.
    const keys = Object.keys(details);
    expect(keys.indexOf('pgCode')).toBeLessThan(keys.indexOf('error'));
    expect(keys.indexOf('pgMessage')).toBeLessThan(keys.indexOf('error'));
    expect(keys.indexOf('pgDetail')).toBeLessThan(keys.indexOf('error'));
    expect(keys.indexOf('causeMessage')).toBeLessThan(keys.indexOf('error'));
    expect(details.error.length).toBeLessThanOrEqual(400);
    expect(details.error).not.toContain('sensitive-token-value');

    // Direct (unwrapped) PG errors and non-PG network causes also retain structured fields.
    expect(formatApplicationQueryErrorForLog(pgCause)).toMatchObject({
      pgCode: '42703',
      sqlstate: '42703',
      pgMessage: 'column "missing_col" does not exist',
      pgDetail: 'Referenced in CTE eligible_catalog',
    });
    const networkError = new Error('Upstream query failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' }),
    });
    expect(formatApplicationQueryErrorForLog(networkError)).toEqual({
      errorName: 'Error',
      causeName: 'Error',
      causeCode: 'ECONNREFUSED',
      causeMessage: 'connect ECONNREFUSED 127.0.0.1:5432',
      error: 'Upstream query failed',
    });
  });

  test('answers a query over its execution budget with a typed refusal naming the operation and budget', async () => {
    const { query } = queryFixture(undefined, () => new Promise((resolve) => setTimeout(() => resolve([]), 500)), 25);
    const observed = vi.fn();
    const gateway = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({ principal: testApplicationPrincipal('allowed'), admittedContext: { values: { organizationId: 'organization-a' }, digestSecret: 'test-only-secret' } }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });
    const response = await createApplicationQueryGatewayHttpHandler(gateway, { onError: observed })(new Request('https://catalog.test/queries/cards.list.v1/snapshot', {
      method: 'POST', body: JSON.stringify({ input: { limit: 5 } }),
    }));
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('1');
    expect(await response.json()).toEqual({ error: 'query_budget_exceeded', query: 'cards.list.v1', operation: 'snapshot', budget: 'timeoutMs', limitMs: 25 });
    const [error] = observed.mock.calls[0] ?? [];
    expect(error).toBeInstanceOf(ApplicationQueryBudgetExceededError);
    expect(error).toMatchObject({ code: 'ARCHIMANCY_QUERY_BUDGET_EXCEEDED', query: 'cards.list.v1', operation: 'snapshot', budget: 'timeoutMs', limitMs: 25 });
  });

  test('forwards budgets.timeoutMs to relational snapshot transactions and maps PostgreSQL 57014 and 25P04 timeouts to 503 query_budget_exceeded', async () => {
    const seenOptions: Array<{ readonly includeChangeSequence?: boolean; readonly timeoutMs?: number } | undefined> = [];
    for (const pgTimeoutError of [
      Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }),
      Object.assign(new Error('terminating connection due to transaction timeout'), { code: '25P04' }),
      new Error('Failed query: select * from cards', {
        cause: Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }),
      }),
    ]) {
      const { query } = queryFixture(undefined, async () => { throw pgTimeoutError; }, 2_000);
      const observed = vi.fn();
      const gateway = createApplicationQueryGateway({
        queries: [query as ApplicationQueryBinding<unknown, unknown>],
        authenticate: async () => ({ principal: testApplicationPrincipal('allowed'), admittedContext: { values: { organizationId: 'organization-a' }, digestSecret: 'test-only-secret' } }),
        context: () => {
          const base = fakeContext();
          return {
            ...base,
            snapshot(binding, handler, snapshotOptions) {
              seenOptions.push(snapshotOptions);
              return base.snapshot(binding, handler, snapshotOptions);
            },
          };
        },
        cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      });
      const response = await createApplicationQueryGatewayHttpHandler(gateway, { onError: observed })(new Request('https://catalog.test/queries/cards.list.v1/snapshot', {
        method: 'POST', body: JSON.stringify({ input: { limit: 5 } }),
      }));
      expect(response.status).toBe(503);
      expect(response.headers.get('retry-after')).toBe('1');
      expect(await response.json()).toEqual({
        error: 'query_budget_exceeded',
        query: 'cards.list.v1',
        operation: 'snapshot',
        budget: 'timeoutMs',
        limitMs: 2_000,
      });
      const [error] = observed.mock.calls[0] ?? [];
      expect(error).toBeInstanceOf(ApplicationQueryBudgetExceededError);
      expect(error).toMatchObject({ code: 'ARCHIMANCY_QUERY_BUDGET_EXCEEDED', query: 'cards.list.v1', operation: 'snapshot', budget: 'timeoutMs', limitMs: 2_000 });
    }
    expect(seenOptions).toEqual([{ timeoutMs: 2_000 }, { timeoutMs: 2_000 }, { timeoutMs: 2_000 }]);
  });

  test('cancels multi-statement relational snapshot queries when budgets.timeoutMs expires so no zombie statements keep running', async () => {
    const dialect = new PgDialect();
    const { Database, query } = queryFixture(undefined, async ({ context }: { readonly context: ApplicationRelationalContext }) => {
      const db = context.database(Database);
      let completed = 0;
      for (let step = 0; step < 20; step += 1) {
        await db.execute(sql.raw(`select ${step} as step_num`));
        completed += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      return [{ id: `done-${completed}`, name: 'ok' }];
    }, 35);
    let userQueryExecutions = 0;
    const tx = {
      async execute(statement: unknown) {
        const compiled = dialect.sqlToQuery(statement as never);
        if (compiled.sql.includes('archimancy_model_change_commit_frontier')) {
          return [{ sequence: 1, as_of: '2026-01-01T00:00:00.000Z' }];
        }
        if (compiled.sql.includes('as step_num')) {
          userQueryExecutions += 1;
        }
        return [];
      },
    };
    const fakeDb = {
      async transaction<T>(fn: (client: typeof tx) => Promise<T>): Promise<T> {
        return fn(tx);
      },
    };
    const gateway = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({
        principal: testApplicationPrincipal('allowed'),
        admittedContext: { values: { organizationId: 'organization-a' }, digestSecret: 'test-only-secret' },
      }),
      context: (identity) => createApplicationRelationalContext({
        databases: [{ binding: Database, db: fakeDb as never }],
        admittedContext: identity.admittedContext,
      }),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });

    const response = await createApplicationQueryGatewayHttpHandler(gateway)(new Request('https://catalog.test/queries/cards.list.v1/snapshot', {
      method: 'POST',
      body: JSON.stringify({ input: { limit: 5 } }),
    }));
    expect(response.status).toBe(503);
    const executionsAtTimeout = userQueryExecutions;
    expect(executionsAtTimeout).toBeGreaterThan(0);
    expect(executionsAtTimeout).toBeLessThan(20);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(userQueryExecutions).toBe(executionsAtTimeout);
  });

  test('refuses to construct a declared error outside the client-error range', () => {
    expect(() => new ApplicationRequestError(500, 'neutral.failure')).toThrow(TypeError);
    expect(() => new ApplicationRequestError(403, 'neutral.denied')).toThrow(TypeError);
    expect(() => new ApplicationRequestError(400, 'Not A Code')).toThrow(TypeError);
  });

  test('keeps public authentication constructors and prototypes at 500', async () => {
    const { query } = queryFixture();
    const errors = [
      new ApplicationAuthenticationRejectedError(),
      Object.create(ApplicationAuthenticationRejectedError.prototype),
      Object.setPrototypeOf(new Error('forged authentication'), ApplicationAuthenticationRejectedError.prototype),
      Object.assign(new Error('copied authentication'), { name: 'ApplicationAuthenticationRejectedError', code: 'ARCHIMANCY_AUTHENTICATION_REJECTED', status: 401 }),
      Object.assign(new Error('wrapped authentication'), { cause: new ApplicationAuthenticationRejectedError() }),
    ];
    for (const error of errors) {
      const context = vi.fn(() => fakeContext());
      const gateway = createApplicationQueryGateway({
        queries: [query as ApplicationQueryBinding<unknown, unknown>],
        authenticate: async () => { throw error; },
        context,
        cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      });
      const response = await createApplicationQueryGatewayHttpHandler(gateway)(new Request('https://catalog.test/queries/cards.list.v1/snapshot', {
        method: 'POST', body: JSON.stringify({ input: { limit: 5 } }),
      }));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'internal_error' });
      expect(context).not.toHaveBeenCalled();
    }
  });

  test('owns one semantic query span beneath transport for public snapshots', async () => {
    const { query } = queryFixture();
    const boundaries: ApplicationTelemetryBoundary[] = [];
    const runtime: ApplicationTelemetryRuntime = {
      async run(boundary, execute) {
        boundaries.push(boundary);
        return execute();
      },
      log() {},
      count() {},
      record() {},
      capture() { return undefined; },
    };
    const dispose = installApplicationTelemetryRuntimeResolver(() => runtime);
    try {
      const gateway = createApplicationQueryGateway({
        queries: [query as ApplicationQueryBinding<unknown, unknown>],
        authenticate: async () => ({
          principal: testApplicationPrincipal('allowed'),
          admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' },
        }),
        context: () => fakeContext(),
        cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      });
      const handler = createApplicationQueryGatewayHttpHandler(gateway);
      const response = await handler(new Request('https://catalog.test/queries/cards.list.v1/snapshot', {
        method: 'POST',
        body: JSON.stringify({ input: { limit: 5 } }),
      }));
      expect(response.status).toBe(200);
      expect(boundaries).toEqual([expect.objectContaining({
        kind: 'query',
        identity: 'cards.list.v1',
        definition: 'snapshot',
        relationship: 'synchronous',
      })]);
    } finally {
      dispose();
    }
  });

  test('treats the required query authorization callback as application policy', () => {
    const { catalog } = queryFixture();
    const graph = applicationGraphFor(catalog.composition);
    expect(graph?.nodes.find((node) => node.kind === 'query')).toMatchObject({
      authority: expect.objectContaining({ classification: 'application-policy' }),
      trustedContextSchemas: {
        organizationId: expect.objectContaining({ type: 'string' }),
      },
    });
  });

  test('exposes a direct function-native query invocation without losing its server binding', () => {
    const { query } = queryFixture();
    const invocation = query({ limit: 5 });
    expect(invocation.operation).toMatchObject({
      id: 'cards.list.v1',
      operation: 'query',
      transport: 'query',
    });
    expect(invocation.input).toEqual({ limit: 5 });
    expect(query.kind).toBe('applicationQuery');
    expect(query.operation).toMatchObject({
      id: 'cards.list.v1',
      operation: 'query',
      transport: 'query',
    });
    expect(typeof invocation.useQuery).toBe('function');
  });

  test('binds the app declaration directly to an authenticated Request/Response runtime', async () => {
    const { catalog, query } = queryFixture();
    let admittedIdentity: ApplicationGatewayIdentity | undefined;
    const handler = catalog.gateway('public', { queries: [query] }).httpHandler({
      authenticate: async () => ({ principal: testApplicationPrincipal('allowed', { authorityRevision: 'permissions-1' }), admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' } }),
      context: (identity) => {
        admittedIdentity = identity;
        return fakeContext();
      },
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });
    const response = await handler(new Request('https://catalog.test/queries/cards.list.v1/snapshot', {
      method: 'POST',
      headers: {
        'x-request-id': 'query-request-1',
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      },
      body: JSON.stringify({ input: { limit: 5 } }),
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ kind: 'snapshot', query: 'cards.list.v1' });
    expect(admittedIdentity?.admission).toMatchObject({
      authorityRevision: 'permissions-1',
      correlationId: 'query-request-1',
      operation: { id: 'archimancy://queries/cards.list.v1/snapshot', transport: 'http' },
      trace: { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' },
      trustedContext: { values: { organizationId: 'organization-1' } },
    });
  });

  test('runs authored query code inside the canonical admitted execution boundary', async () => {
    const { query } = queryFixture();
    let execution: Parameters<NonNullable<Parameters<typeof createApplicationQueryGateway>[0]['execute']>>[0] | undefined;
    const gateway = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({
        principal: testApplicationPrincipal('allowed'),
        admittedContext: {
          values: { organizationId: 'organization-1' },
          digestSecret: 'context-digest-secret-context-digest-secret',
        },
      }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      async execute(request, run) {
        execution = request;
        return run();
      },
    });
    await gateway.snapshot(
      new Request('https://catalog.test/queries/cards.list.v1/snapshot', {
        method: 'POST',
        headers: { 'x-request-id': 'query-managed-execution-1' },
      }),
      query.id,
      { limit: 5 },
    );
    expect(execution).toMatchObject({
      operation: 'snapshot',
      identity: {
        admission: {
          correlationId: 'query-managed-execution-1',
          operation: {
            id: 'archimancy://queries/cards.list.v1/snapshot',
            transport: 'http',
          },
        },
      },
    });
    expect(execution?.query.id).toBe('cards.list.v1');
  });

  test('bounds query cursor lifetime at the framework boundary', () => {
    const { query } = queryFixture();
    expect(() => createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({
        principal: testApplicationPrincipal('allowed'),
        admittedContext: { values: {}, digestSecret: 'context-digest-secret-context-digest-secret' },
      }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      cursorTtlSeconds: 24 * 60 * 60 + 1,
    })).toThrow(/cursor, session, or page bounds/);
  });

  test('runs signed internal queries through the existing bounded query binding', async () => {
    const { query } = queryFixture();
    const boundaries: ApplicationTelemetryBoundary[] = [];
    const dispose = installApplicationTelemetryRuntimeResolver(() => ({
      async run(boundary, execute) {
        boundaries.push(boundary);
        return execute();
      },
      log() {},
      count() {},
      record() {},
      capture() { return undefined; },
    }));
    const principal = testApplicationPrincipal('allowed', {
      authorityRevision: 'authority-1',
      catalogRevision: 'catalog-1',
      trustedContext: { organizationId: 'organization-1' },
    });
    const receipt = queryReceipt(principal.id, principal.authorityRevision, {
      principal,
      trustedContextDigest: principal.trustedContextDigest,
      transport: 'mcp',
    });
    const gateway = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => {
        throw new Error('Internal query invocation must not authenticate public credentials.');
      },
      context: (identity) => {
        expect(identity.principal).toBe(principal);
        expect(identity.admittedContext.values).toMatchObject({
          organizationId: 'organization-1',
        });
        return fakeContext();
      },
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });

    const context = withApplicationAdmissionExecutionV1(
      createApplicationAdmissionContextV1({
        admission: {
          principal,
          trustedContext: { organizationId: 'organization-1' },
        },
        operation: { id: receipt.operationId, transport: 'mcp' },
        correlationId: 'internal-query-1',
      }),
      {
        causationId: 'internal-query-1',
        deadline: '2026-07-30T12:00:30.000Z',
        authorizationReceipt: receipt,
        delivery: {
          id: 'internal-query-1',
          source: 'archimancy://internal-operation/mcpServer.public',
        },
      },
    );
    try {
      await expect(gateway.invoke({
        query: query.id,
        input: { limit: 5 },
        invocation: {
          apiVersion: 'archimancy.internalOperation/v1alpha1',
          id: 'internal-query-1',
          operationId: receipt.operationId,
          operationVersion: receipt.operationVersion,
          inputDigest: receipt.inputDigest,
          audience: receipt.audience,
          source: {
            transport: 'mcp',
            workloadId: 'mcpServer.public',
          },
          context,
          admission: {
            principal,
            trustedContext: { organizationId: 'organization-1' },
          },
          authorizationReceipt: receipt,
          issuedAt: '2026-07-30T12:00:00.000Z',
          expiresAt: '2026-07-30T12:00:30.000Z',
        },
      })).resolves.toEqual([{ id: 'card-1', name: 'First' }]);
      expect(boundaries).toEqual([expect.objectContaining({
        kind: 'query',
        identity: 'cards.list.v1',
        definition: 'invoke',
        relationship: 'synchronous',
      })]);
    } finally {
      dispose();
    }
  });

  test('fails closed unless every returned signal capability has exact-instance read authority', async () => {
    const { query } = queryFixture();
    const signal = {
      $type: 'archimancy.signal/v1' as const,
      contract: {
        id: 'review-decision.v1',
        name: 'review-decision',
        version: 'v1',
      },
      issuance: { id: 'signal-1' },
      expiresAt: '2026-08-03T12:00:00.000Z',
    };
    const capabilityQuery = {
      ...query,
      id: 'reviews.pending.v1',
      name: 'reviews.pending',
      output: type({
        id: 'string',
        signal: {
          $type: "'archimancy.signal/v1'",
          contract: {
            id: 'string',
            name: 'string',
            version: 'string',
          },
          issuance: { id: 'string' },
          expiresAt: 'string',
        },
      }).array(),
      run: async () => [{ id: 'review-1', signal }],
    } as unknown as ApplicationQueryBinding<unknown, unknown>;
    const gatewayOptions = {
      queries: [capabilityQuery],
      authenticate: async () => ({
        principal: testApplicationPrincipal('allowed', {
          authorityRevision: 'permissions-1',
        }),
        admittedContext: {
          values: { organizationId: 'organization-1' },
          digestSecret: 'context-digest-secret-context-digest-secret',
        },
      }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    } as const;

    const unguarded = createApplicationQueryGateway(gatewayOptions);
    await expect(
      unguarded.snapshot({}, capabilityQuery.id, { limit: 5 }),
    ).rejects.toMatchObject({ code: 'ARCHIMANCY_QUERY_FORBIDDEN' });

    const observed: unknown[] = [];
    const admitted = createApplicationQueryGateway({
      ...gatewayOptions,
      authorizeOutputCapability: ({ capability, identity }) => {
        observed.push({ capability, principal: identity.principal.id });
        return capability.issuance.id === 'signal-1';
      },
    });
    await expect(
      admitted.snapshot({}, capabilityQuery.id, { limit: 5 }),
    ).resolves.toMatchObject({
      value: [{ id: 'review-1', signal }],
    });
    expect(observed).toEqual([{
      capability: {
        kind: 'signalReference',
        contract: signal.contract,
        issuance: signal.issuance,
        expiresAt: signal.expiresAt,
      },
      principal: 'allowed',
    }]);
  });

  test('returns a validated bounded snapshot and resumes an intervening relevant change', async () => {
    const { query } = queryFixture();
    const observations: unknown[] = [];
    const context = fakeContext([{ items: [{ sequence: 6, model: 'Card', operation: 'invalidate', contextDigest: 'digest', recordedAt: '2026-07-15T12:00:01.000Z' }], retentionFloor: 1 }]);
    const gateway = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({ principal: testApplicationPrincipal('allowed', { authorityRevision: 'permissions-1' }), admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' } }),
      context: () => context,
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      sleep: async () => undefined,
      observeAdmission: (observation) => { observations.push(observation); },
    });
    const snapshot = await gateway.snapshot<{ readonly id: string; readonly name: string }[]>({}, query.id, { limit: 5 });
    expect(snapshot).toMatchObject({ kind: 'snapshot', query: 'cards.list.v1', value: [{ id: 'card-1', name: 'First' }], capability: 'resumableInvalidation' });
    expect(observations).toContainEqual({
      apiVersion: 'archimancy.admission-observation/v1',
      state: 'admitted',
      boundary: 'request',
      admissionVersion: 'archimancy.admission/v1',
      transport: 'http',
      compatibilityPath: 'canonical',
    });
    expect(snapshot.cursor).not.toContain('organization-1');
    const cursorBody = JSON.parse(Buffer.from(snapshot.cursor.split('.')[0] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
    const [encodedBody, encodedSignature] = snapshot.cursor.split('.');
    expect(encodedSignature).toBe(
      createHmac('sha256', 'cursor-signing-secret-cursor-signing-secret')
        .update(encodedBody ?? '')
        .digest('base64url'),
    );
    expect(cursorBody).toMatchObject({ version: 2, query: 'cards.list.v1' });
    expect(cursorBody).not.toHaveProperty('authorizationVersion');
    expect(cursorBody).not.toHaveProperty('contextDigest');
    expect(JSON.stringify(cursorBody)).not.toContain('permissions-1');
    expect(JSON.stringify(cursorBody)).not.toContain('organization-1');
    const iterator = gateway.subscribe({}, query.id, { limit: 5 }, snapshot.cursor)[Symbol.asyncIterator]();
    const event = await iterator.next();
    expect(event.value).toMatchObject({ kind: 'invalidate', id: 'cards.list.v1:6', models: ['Card'] });
  });

  test('pins canonical operation authority into opaque cursors and resets on revision change', async () => {
    const { query } = queryFixture();
    let authorityRevision = 'authority-1';
    const gateway = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({
        principal: testApplicationPrincipal('allowed', { authorityRevision }),
        admittedContext: {
          values: { organizationId: 'organization-1' },
          digestSecret: 'context-digest-secret-context-digest-secret',
        },
      }),
      authorizeOperation: async ({ boundary, identity, inputDigest, trustedContextDigest }) => queryReceipt(
        identity.principal.id,
        authorityRevision,
        { id: `receipt-${boundary}-${authorityRevision}`, inputDigest, trustedContextDigest },
      ),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      sleep: async () => undefined,
    });

    const snapshot = await gateway.snapshot({}, query.id, { limit: 5 });
    const cursorBody = JSON.parse(
      Buffer.from(snapshot.cursor.split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    expect(cursorBody).toMatchObject({
      version: 3,
      operationId: 'archimancy://query-gateway-fixture/query/cards.list.v1@v1',
      operationVersion: 'v1',
      catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1',
    });
    expect(cursorBody.applicationBinding).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cursorBody.principalBinding).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(cursorBody)).not.toContain('allowed');
    expect(JSON.stringify(cursorBody)).not.toContain('"test"');
    expect(JSON.stringify(cursorBody)).not.toContain('trusted-context-1');

    authorityRevision = 'authority-2';
    expect(
      (await gateway.subscribe({}, query.id, { limit: 5 }, snapshot.cursor)[Symbol.asyncIterator]().next()).value,
    ).toMatchObject({ kind: 'reset', reason: 'authorizationChanged' });
  });

  test('uses one query protocol for an online projection and invalidates again when its checkpoint catches up', async () => {
    const { query } = queryFixture();
    let revision = 'live:5';
    const sourceRuntime: ApplicationOnlineQueryRuntimeSource<{ readonly id: string; readonly name: string }> = {
      async page() {
        return { items: [{ id: 'card-projected', name: 'Projected' }], projection: { generation: 'live', eventWatermark: revision.split(':')[1] ?? '0', rebuilding: false, degraded: false } };
      },
      async revision() { return revision; },
      async snapshot<TResult>(operation: (source: ApplicationOnlineQuerySource<{ readonly id: string; readonly name: string }>) => Promise<TResult>) {
        return { value: await operation(sourceRuntime), revision };
      },
    };
    const projected = {
      ...query,
      sourceRuntime,
      async run(_context: ApplicationRelationalContext, _principal, _input: { readonly limit: number }, source: ApplicationOnlineQuerySource<object> = sourceRuntime) {
        // typecast: the concrete runtime reader schema is erased by the heterogeneous gateway binding list.
        return (await source.page({ partition: 'viewer-1', limit: 5 })).items as readonly { readonly id: string; readonly name: string }[];
      },
    } satisfies ApplicationQueryBinding<{ readonly limit: number }, readonly { readonly id: string; readonly name: string }[]>;
    const gateway = createApplicationQueryGateway({
      queries: [projected as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({ principal: testApplicationPrincipal('allowed', { authorityRevision: 'permissions-1' }), admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' } }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      now: () => new Date('2026-07-15T12:00:00.000Z'),
      sleep: async () => undefined,
    });
    const snapshot = await gateway.snapshot({}, query.id, { limit: 5 });
    expect(snapshot).toMatchObject({ value: [{ id: 'card-projected', name: 'Projected' }] });

    revision = 'live:6';
    const event = await gateway.subscribe({}, query.id, { limit: 5 }, snapshot.cursor)[Symbol.asyncIterator]().next();
    expect(event.value).toMatchObject({ kind: 'invalidate', id: 'cards.list.v1:5:live:6', sequence: 5, models: ['Card'] });
  });

  test('resets safely for tampered, cross-context, stale-authorization, and expired cursors', async () => {
    const { query } = queryFixture();
    let organizationId = 'organization-1';
    let authorizationVersion = 'permissions-1';
    let current = new Date('2026-07-15T12:00:00.000Z');
    const gateway = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({ principal: testApplicationPrincipal('allowed', { authorityRevision: authorizationVersion }), admittedContext: { values: { organizationId }, digestSecret: 'context-digest-secret-context-digest-secret' } }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      cursorTtlSeconds: 30,
      now: () => current,
      sleep: async () => undefined,
    });
    const snapshot = await gateway.snapshot({}, query.id, { limit: 5 });
    const legacyPayload = JSON.parse(
      Buffer.from(snapshot.cursor.split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    const v1Codec = createSignedEnvelopeCodec({
      purpose: 'archimancy.query-cursor/v1',
      keys: staticSignedEnvelopeKeyProvider({
        current: {
          id: 'query-cursor-current',
          key: signedEnvelopeUtf8Key('cursor-signing-secret-cursor-signing-secret'),
        },
      }),
      now: () => current.getTime(),
      maximumLifetimeMs: 30_000,
      validatePayload(value) { return value; },
    });
    const v1WrongQuery = await v1Codec.sign(
      canonicalJsonV1Value({ ...legacyPayload, query: 'cards.list.previous' }),
      {
        issuedAt: current.getTime(),
        expiresAt: Number(legacyPayload.expiresAt),
      },
    );
    expect((await gateway.subscribe({}, query.id, { limit: 5 }, v1WrongQuery)[Symbol.asyncIterator]().next()).value)
      .toMatchObject({ kind: 'reset', reason: 'queryVersionChanged' });
    const tampered = `${snapshot.cursor.slice(0, -2)}${snapshot.cursor.at(-2) === 'A' ? 'B' : 'A'}${snapshot.cursor.slice(-1)}`;
    expect((await gateway.subscribe({}, query.id, { limit: 5 }, tampered)[Symbol.asyncIterator]().next()).value).toMatchObject({ kind: 'reset', reason: 'cursorInvalid' });
    organizationId = 'organization-2';
    expect((await gateway.subscribe({}, query.id, { limit: 5 }, snapshot.cursor)[Symbol.asyncIterator]().next()).value).toMatchObject({ kind: 'reset', reason: 'contextChanged' });
    organizationId = 'organization-1';
    authorizationVersion = 'permissions-2';
    expect((await gateway.subscribe({}, query.id, { limit: 5 }, snapshot.cursor)[Symbol.asyncIterator]().next()).value).toMatchObject({ kind: 'reset', reason: 'authorizationChanged' });
    authorizationVersion = 'permissions-1';
    current = new Date('2026-07-15T12:01:00.000Z');
    expect((await gateway.subscribe({}, query.id, { limit: 5 }, snapshot.cursor)[Symbol.asyncIterator]().next()).value).toMatchObject({ kind: 'reset', reason: 'cursorExpired' });
  });

  test('denies before execution and enforces output row budgets', async () => {
    const { query } = queryFixture();
    const denied = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({ principal: testApplicationPrincipal('denied', { authorityRevision: 'permissions-1' }), admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' } }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });
    await expect(denied.snapshot({}, query.id, { limit: 5 })).rejects.toMatchObject({ code: 'ARCHIMANCY_QUERY_FORBIDDEN' });

    const oversized = { ...query, async run() { return Array.from({ length: 6 }, (_, index) => ({ id: `card-${index}`, name: 'Card' })); } } satisfies ApplicationQueryBinding<{ limit: number }, { id: string; name: string }[]>;
    const gateway = createApplicationQueryGateway({
      queries: [oversized as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({ principal: testApplicationPrincipal('allowed', { authorityRevision: 'permissions-1' }), admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' } }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });
    const rows = await gateway.snapshot({}, query.id, { limit: 5 }).catch((error: unknown) => error);
    expect(rows).toBeInstanceOf(ApplicationQueryBudgetExceededError);
    expect(rows).toMatchObject({ code: 'ARCHIMANCY_QUERY_BUDGET_EXCEEDED', query: query.id, operation: 'snapshot', budget: 'maxRows', limit: 5, observed: 6 });
    expect((rows as Error).message).toContain('exceeding maxRows 5');

    const wide = { ...query, budgets: { ...query.budgets, maxResultBytes: 20 }, async run() { return [{ id: 'card-1', name: 'Card with a long name' }]; } } satisfies ApplicationQueryBinding<{ limit: number }, { id: string; name: string }[]>;
    const wideGateway = createApplicationQueryGateway({
      queries: [wide as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({ principal: testApplicationPrincipal('allowed', { authorityRevision: 'permissions-1' }), admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' } }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
    });
    const bytes = await wideGateway.snapshot({}, query.id, { limit: 5 }).catch((error: unknown) => error);
    expect(bytes).toBeInstanceOf(ApplicationQueryBudgetExceededError);
    expect(bytes).toMatchObject({ budget: 'maxResultBytes', limit: 20 });
  });

  test('lowers snapshots and subscriptions to bounded HTTP/SSE responses', async () => {
    const handler = createApplicationQueryGatewayHttpHandler({
      async snapshot<TValue>(_request: Request, query: string) { return { kind: 'snapshot' as const, protocol: 'archimancy.query/v1alpha1' as const, query, inputKey: 'key', value: [] as unknown as TValue, cursor: 'cursor', capability: 'resumableInvalidation' as const, generatedAt: '2026-07-15T00:00:00.000Z' }; },
      async *subscribe(_request, query) { yield { kind: 'invalidate', protocol: 'archimancy.query/v1alpha1', id: `${query}:1`, sequence: 1, query, cursor: 'next', models: ['Card'] }; },
      async invoke() { throw new Error('not used'); },
      async invokeAnonymous() { throw new Error('not used'); },
    });
    const snapshot = await handler(new Request('https://catalog.test/queries/cards.list.v1/snapshot', { method: 'POST', body: JSON.stringify({ input: { limit: 5 } }) }));
    expect(snapshot.status).toBe(200);
    expect(await snapshot.json()).toMatchObject({ kind: 'snapshot', query: 'cards.list.v1' });
    const subscription = await handler(new Request('https://catalog.test/queries/cards.list.v1/subscribe', { method: 'POST', body: JSON.stringify({ input: { limit: 5 }, cursor: 'cursor' }) }));
    expect(subscription.headers.get('content-type')).toContain('text/event-stream');
    expect(await subscription.text()).toContain('event: invalidate');
    expect((await handler(new Request('https://catalog.test/queries/cards.list.v1/snapshot', { method: 'GET' }))).status).toBe(405);
  });

  test.each(arbitraryThrownValues)('normalizes arbitrary query stream failures at the HTTP boundary %#', async thrown => {
    const handler = createApplicationQueryGatewayHttpHandler({
      async snapshot<TValue>(_request: Request, query: string) { return { kind: 'snapshot' as const, protocol: 'archimancy.query/v1alpha1' as const, query, inputKey: 'key', value: [] as unknown as TValue, cursor: 'cursor', capability: 'resumableInvalidation' as const, generatedAt: '2026-07-15T00:00:00.000Z' }; },
      async *subscribe() { yield* []; throw thrown; },
      async invoke() { throw new Error('not used'); },
      async invokeAnonymous() { throw new Error('not used'); },
    });
    const response = await handler(new Request('https://catalog.test/queries/cards.list.v1/subscribe', {
      method: 'POST', body: JSON.stringify({ input: {}, cursor: 'cursor' }),
    }));
    const failure = await response.arrayBuffer().then(() => undefined, error => error);
    expectQueryBoundaryFailure(failure, thrown);
  });

  test('normalizes hostile synchronous query setup failures before HTTP classification', async () => {
    const hostile = new Proxy({}, { getPrototypeOf() { throw new Error('hostile prototype trap'); } });
    const handler = createApplicationQueryGatewayHttpHandler({
      async snapshot<TValue>(_request: Request, query: string) { return { kind: 'snapshot' as const, protocol: 'archimancy.query/v1alpha1' as const, query, inputKey: 'key', value: [] as unknown as TValue, cursor: 'cursor', capability: 'resumableInvalidation' as const, generatedAt: '2026-07-15T00:00:00.000Z' }; },
      subscribe() { throw hostile; },
      async invoke() { throw new Error('not used'); },
      async invokeAnonymous() { throw new Error('not used'); },
    });
    const response = await handler(new Request('https://catalog.test/queries/cards.list.v1/subscribe', {
      method: 'POST', body: JSON.stringify({ input: {}, cursor: 'cursor' }),
    }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
  });

  test('multiplexes bounded logical subscriptions over one physical SSE response', async () => {
    const handler = createApplicationQueryGatewayHttpHandler({
      async snapshot<TValue>(_request: Request, query: string) { return { kind: 'snapshot' as const, protocol: 'archimancy.query/v1alpha1' as const, query, inputKey: 'key', value: [] as unknown as TValue, cursor: 'cursor', capability: 'resumableInvalidation' as const, generatedAt: '2026-07-15T00:00:00.000Z' }; },
      async *subscribe(_request, query) { yield { kind: 'invalidate', protocol: 'archimancy.query/v1alpha1', id: `${query}:1`, sequence: 1, query, cursor: `${query}:next`, models: ['Card'] }; },
      async invoke() { throw new Error('not used'); },
      async invokeAnonymous() { throw new Error('not used'); },
    }, { maxMultiplexSubscriptions: 2 });
    const response = await handler(new Request('https://catalog.test/queries/multiplex', {
      method: 'POST',
      body: JSON.stringify({ subscriptions: [
        { id: 'first', query: 'cards.first.v1', input: { limit: 5 }, cursor: 'cursor-1' },
        { id: 'second', query: 'cards.second.v1', input: { limit: 5 }, cursor: 'cursor-2' },
      ] }),
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const body = await response.text();
    expect(body).toContain('"subscriptionId":"first"');
    expect(body).toContain('"subscriptionId":"second"');
    expect(body).toContain('"protocol":"archimancy.query-multiplex/v1alpha1"');

    const oversized = await handler(new Request('https://catalog.test/queries/multiplex', {
      method: 'POST',
      body: JSON.stringify({ subscriptions: [
        { id: 'first', query: 'cards.first.v1', input: {}, cursor: 'cursor-1' },
        { id: 'second', query: 'cards.second.v1', input: {}, cursor: 'cursor-2' },
        { id: 'third', query: 'cards.third.v1', input: {}, cursor: 'cursor-3' },
      ] }),
    }));
    expect(oversized.status).toBe(400);
  });

  test('reports known projection unavailability as an actionable retryable response without leaking provider details', async () => {
    const reported: { error: unknown; context: { readonly query?: string; readonly operation?: 'snapshot' | 'subscribe' } }[] = [];
    const handler = createApplicationQueryGatewayHttpHandler({
      async snapshot() {
        throw Object.assign(new Error('secret provider endpoint and credential details'), {
          code: 'ARCHIMANCY_ONLINE_PROJECTION_UNAVAILABLE',
        });
      },
      async *subscribe() { yield* []; },
      async invoke() { throw new Error('not used'); },
      async invokeAnonymous() { throw new Error('not used'); },
    }, {
      onError(error, context) {
        reported.push({ error, context });
      },
    });
    const response = await handler(new Request('https://catalog.test/queries/timeline.v1/snapshot', {
      method: 'POST', body: JSON.stringify({ input: {} }),
    }));
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('5');
    expect(await response.json()).toEqual({ error: 'projection_unavailable' });
    expect(reported).toHaveLength(1);
    expect(reported[0]?.context).toEqual({ query: 'timeline.v1', operation: 'snapshot' });
    expect(reported[0]?.error).toMatchObject({ code: 'ARCHIMANCY_ONLINE_PROJECTION_UNAVAILABLE' });
  });

  test('contains a rejecting HTTP error observer without changing the response contract', async () => {
    let calls = 0;
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const handler = createApplicationQueryGatewayHttpHandler({
        async snapshot() { throw new Error('provider failure'); },
        async *subscribe() { yield* []; },
        async invoke() { throw new Error('not used'); },
        async invokeAnonymous() { throw new Error('not used'); },
      }, {
        onError: () => {
          calls += 1;
          return Promise.reject(new Error('observer failure'));
        },
      });
      const response = await handler(new Request('https://catalog.test/queries/cards.v1/snapshot', {
        method: 'POST', body: JSON.stringify({ input: {} }),
      }));
      await settleQueryGateway();
      expect(response.status).toBe(500);
      expect(calls).toBe(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', listener);
    }
  });

  test('freezes HTTP error classification before delivering its observer diagnostic', async () => {
    const attacks = [
      (error: Error) => Object.setPrototypeOf(error, ApplicationQueryAuthorizationError.prototype),
      (error: Error) => Object.assign(error, { code: 'ARCHIMANCY_ONLINE_PROJECTION_UNAVAILABLE' }),
      (error: Error) => { error.message = 'Unknown application query observer-forgery'; },
      (error: Error) => { error.message = 'validation failed after observer delivery'; },
    ];
    for (const attack of attacks) {
      const handler = createApplicationQueryGatewayHttpHandler({
        async snapshot() { throw new Error('provider failure'); },
        async *subscribe() { yield* []; },
        async invoke() { throw new Error('not used'); },
        async invokeAnonymous() { throw new Error('not used'); },
      }, {
        onError(error) {
          if (!(error instanceof Error)) throw new Error('Expected a normalized query diagnostic.');
          attack(error);
        },
      });
      const response = await handler(new Request('https://catalog.test/queries/cards.v1/snapshot', {
        method: 'POST', body: JSON.stringify({ input: {} }),
      }));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'internal_error' });
    }
  });

  test('shares one per-principal concurrency budget across query and public-stream SSE', async () => {
    const { query } = queryFixture();
    const limiter = createApplicationSubscriptionLimiter({ perPrincipal: 1, total: 2 });
    let admitted: (() => void) | undefined;
    const admittedPromise = new Promise<void>((resolve) => { admitted = resolve; });
    const abort = new AbortController();
    const identity = { principal: testApplicationPrincipal('allowed', { authorityRevision: 'permissions-1' }), admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' } } as const;
    const queryGateway = createApplicationQueryGateway({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => identity,
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      subscriptionLimiter: limiter,
      pollIntervalMs: 10,
      heartbeatMs: 20,
      maxSessionMs: 1_000,
      sleep: async (_ms, signal) => new Promise<void>((resolve) => {
        if (signal?.aborted) resolve();
        else signal?.addEventListener('abort', () => resolve(), { once: true });
      }),
      audit(record) { if (record.event === 'subscription-admitted') admitted?.(); },
    });
    const snapshot = await queryGateway.snapshot({}, query.id, { limit: 1 });
    const queryIterator = queryGateway.subscribe({}, query.id, { limit: 1 }, snapshot.cursor, { signal: abort.signal })[Symbol.asyncIterator]();
    const pendingQueryEvent = queryIterator.next();
    await admittedPromise;

    const streamGateway = createApplicationStreamSubscriptionGateway({
      subscriptions: [{
        name: 'card-events',
        stream: {
          kind: 'applicationStream',
          // typecast: this test exercises the common limiter before payload validation or database behavior.
          definition: { kind: 'archimancyStream', id: 'cards.changed.v1', name: 'cards.changed', version: 'v1', payload: (() => undefined) as never },
          retention: { maxAgeSeconds: 3_600 },
          authority: 'postgres-outbox',
          replay: 'supported',
          // typecast: no stream source is opened when the shared limiter correctly denies admission.
          database: {} as never,
          partition: () => 'unused',
          authorize: async () => true,
          project: () => { throw new Error('not used by limiter fixture'); },
          subscribe: () => { throw new Error('not used by limiter fixture'); },
          onEvent: () => { throw new Error('not used by limiter fixture'); },
          onBatch: () => { throw new Error('not used by limiter fixture'); },
          process: () => { throw new Error('not used by limiter fixture'); },
        },
        authorize: async () => true,
        open: () => ({ async read() { return { items: [], nextSequence: 0, exhausted: true, retentionFloor: 0 }; } }),
      }],
      authenticate: async () => ({ principal: identity.principal, trustedContext: identity.admittedContext.values, contextDigest: 'opaque-context-digest' }),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      subscriptionLimiter: limiter,
    });
    const denied = await streamGateway.handle(new Request('https://catalog.test/streams/card-events/subscribe', { method: 'POST', body: '{}' }));
    expect(denied).toMatchObject({ status: 429 });

    abort.abort();
    await expect(pendingQueryEvent).resolves.toMatchObject({ done: true });
  });

  test('fails closed at the default per-principal subscription budget', () => {
    const limiter = createApplicationSubscriptionLimiter({ perPrincipal: 20, total: 20 });
    const principal = 'allowed';
    const acquired = Array.from({ length: 20 }, () => limiter.acquire(principal));
    expect(acquired.every(Boolean)).toBe(true);
    expect(limiter.acquire(principal)).toBe(false);
    for (const wasAcquired of acquired) {
      if (wasAcquired) limiter.release(principal);
    }
    expect(limiter.acquire(principal)).toBe(true);
    limiter.release(principal);
  });

  test('releases a query lease when the admission audit callback throws', async () => {
    const { query } = queryFixture();
    const baseLimiter = createApplicationSubscriptionLimiter({ perPrincipal: 20, total: 20 });
    let acquisitions = 0;
    let releases = 0;
    const gateway = createApplicationQueryGateway<Request>({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async () => ({
        principal: testApplicationPrincipal('allowed'),
        admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' },
      }),
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      subscriptionLimiter: {
        acquire(principal) {
          const acquired = baseLimiter.acquire(principal);
          if (acquired) acquisitions += 1;
          return acquired;
        },
        release(principal) {
          releases += 1;
          baseLimiter.release(principal);
        },
      },
      audit(record) {
        if (record.event === 'subscription-admitted') throw new Error('audit sink unavailable');
      },
    });
    const request = new Request('https://catalog.test/queries/cards.list.v1/subscribe');
    const snapshot = await gateway.snapshot(request, query.id, { limit: 1 });
    const abort = new AbortController();
    const iterator = gateway.subscribe(request, query.id, { limit: 1 }, snapshot.cursor, { signal: abort.signal })[Symbol.asyncIterator]();
    const next = iterator.next();
    await waitForQueryGateway(() => acquisitions === 1);
    abort.abort();
    await expect(next).resolves.toMatchObject({ done: true });
    expect(acquisitions).toBe(1);
    expect(releases).toBe(1);
  });

  test('cancels delayed multiplex admission before acquiring a lease for sibling query keys', async () => {
    const { query } = queryFixture();
    const identity = {
      principal: testApplicationPrincipal('allowed'),
      admittedContext: { values: { organizationId: 'organization-1' }, digestSecret: 'context-digest-secret-context-digest-secret' },
    } as const;
    const baseLimiter = createApplicationSubscriptionLimiter({ perPrincipal: 20, total: 20 });
    let acquisitions = 0;
    let releases = 0;
    const limiter = {
      acquire(principal: string) {
        const acquired = baseLimiter.acquire(principal);
        if (acquired) acquisitions += 1;
        return acquired;
      },
      release(principal: string) {
        releases += 1;
        baseLimiter.release(principal);
      },
    };
    const admissionWaiters: (() => void)[] = [];
    let delayedAdmissions = 0;
    let multiplexRequests = 0;
    let initialMultiplexRequest: Request | undefined;
    const gateway = createApplicationQueryGateway<Request>({
      queries: [query as ApplicationQueryBinding<unknown, unknown>],
      authenticate: async (request) => {
        if (request.url.endsWith('/queries/multiplex')) {
          multiplexRequests += 1;
          // Reauthorization of the original stream is not admission of a
          // replacement request; callback count alone cannot distinguish them.
          initialMultiplexRequest ??= request;
          if (request === initialMultiplexRequest) return identity;
          delayedAdmissions += 1;
          await new Promise<void>((resolve) => admissionWaiters.push(resolve));
          delayedAdmissions -= 1;
        }
        return identity;
      },
      context: () => fakeContext(),
      cursorSecret: 'cursor-signing-secret-cursor-signing-secret',
      subscriptionLimiter: limiter,
      pollIntervalMs: 10,
      heartbeatMs: 20,
      maxSessionMs: 1_000,
    });
    let iteratorReturns = 0;
    const trackedGateway = {
      ...gateway,
      subscribe(request: Request, queryId: string, input: unknown, cursor: string, options?: { readonly signal?: AbortSignal }) {
        const iterable = gateway.subscribe(request, queryId, input, cursor, options);
        return {
          async *[Symbol.asyncIterator]() {
            try {
              yield* iterable;
            } finally {
              iteratorReturns += 1;
            }
          },
        };
      },
    } satisfies ApplicationQueryGateway<Request>;
    const handler = createApplicationQueryGatewayHttpHandler(trackedGateway, { maxMultiplexSubscriptions: 2 });
    let requestAborts = 0;
    let streamCancellations = 0;
    let multiplexResponsesExposed = 0;
    const fetch = vi.fn(async (url, init) => {
      const response = await handler(new Request(url, init));
      if (!response.body || !init?.signal || !String(url).endsWith('/queries/multiplex')) return response;
      const reader = response.body.getReader();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const abort = () => {
            requestAborts += 1;
            void reader.cancel();
          };
          init.signal.addEventListener('abort', abort, { once: true });
          void (async () => {
            try {
              while (true) {
                const next = await reader.read();
                if (next.done) break;
                controller.enqueue(next.value);
              }
              controller.close();
            } catch (error) {
              controller.error(error);
            } finally {
              init.signal.removeEventListener('abort', abort);
            }
          })();
        },
        async cancel() {
          streamCancellations += 1;
          await reader.cancel();
        },
      });
      multiplexResponsesExposed += 1;
      return new Response(body, { status: response.status, headers: response.headers });
    });
    const transport = createHttpApplicationQueryTransport({
      baseUrl: 'https://catalog.test',
      fetch: fetch as unknown as typeof globalThis.fetch,
    });
    const client = new ApplicationQueryClient(transport, { reconnect: { initialMs: 5, maxMs: 5, factor: 1 } });
    const first = client.query('cards.list.v1', { limit: 1 });
    const second = client.query('cards.list.v1', { limit: 2 });
    await first.refresh();
    await second.refresh();
    const unsubscribeFirst = first.subscribe(() => undefined);
    let unsubscribeSecond: () => void = () => undefined;
    let diagnosticStage = 'first-lease';
    try {
      await waitForQueryGateway(() => acquisitions === 1, 1_000);
      // The in-process fetch adapter attaches transport abort handling only
      // after handler resolution; lease admission alone is not that boundary.
      diagnosticStage = 'first-response';
      await waitForQueryGateway(() => multiplexResponsesExposed === 1, 1_000);
      unsubscribeSecond = second.subscribe(() => undefined);
      diagnosticStage = 'delayed-admissions';
      await waitForQueryGateway(() => delayedAdmissions === 2, 1_000);
      diagnosticStage = 'second-response';
      await waitForQueryGateway(() => multiplexResponsesExposed === 2, 1_000);
      diagnosticStage = 'first-release';
      await waitForQueryGateway(() => releases === 1, 1_000);
      expect(acquisitions).toBe(1);
      unsubscribeFirst();
      unsubscribeSecond();
      await waitForQueryGateway(() => admissionWaiters.length === 2 && requestAborts === 2);
      expect(delayedAdmissions).toBe(2);
      expect(requestAborts).toBe(2);
      for (const release of admissionWaiters.splice(0)) release();
      await waitForQueryGateway(() => delayedAdmissions === 0);
      await settleQueryGateway();
      expect(streamCancellations).toBe(2);
      expect(iteratorReturns).toBe(3);
      expect(acquisitions).toBe(1);
      expect(releases).toBe(1);
      expect(first.getSnapshot()).toMatchObject({ phase: 'ready', stale: false });
      expect(second.getSnapshot()).toMatchObject({ phase: 'ready', stale: false });
    } catch (cause) {
      throw new Error(JSON.stringify({ fixture: 'multiplex-source-diagnostic', diagnosticStage,
        acquisitions, releases, multiplexResponsesExposed, delayedAdmissions, multiplexRequests,
        requestAborts, streamCancellations, iteratorReturns }), { cause });
    } finally {
      unsubscribeFirst();
      unsubscribeSecond();
      for (const release of admissionWaiters.splice(0)) release();
    }
  });
});


describe('anonymous snapshot boundary', () => {
  test('requires canonical query receipts and keeps input, output and subscription checks', async () => {
    const { query } = queryFixture();
    const principal = {
      kind: 'anonymous' as const, id: 'anonymous:public-cards',
      queryOperationId: 'archimancy://queries/cards/operations/read' as const, inputDigest: 'placeholder',
      audience: ['query-gateway'], trustedContextDigest: 'placeholder',
      catalogRevision: 'catalog-1', authorityRevision: 'authority-1',
      admittedAt: '2026-09-09T00:00:00.000Z', expiresAt: '2099-09-09T00:00:00.000Z',
    };
    let runs = 0;
    let validOutput = true;
    let allowed = true;
    const publicQuery = { ...query, trustedContext: [], authorize: async () => allowed,
      run: async () => { runs++; return validOutput ? [{ id: 'card-1', name: 'Public' }] : [{ id: 'card-1', name: '' }]; } };
    const base = {
      queries: [publicQuery], cursorSecret: 'anonymous-query-test-secret'.repeat(2),
      authenticate: async () => ({ principal, admittedContext: { values: {}, digestSecret: 'anonymous-context' } }),
      context: () => fakeContext(),
    };
    const unreceipted = createApplicationQueryGateway(base);
    await expect(unreceipted.snapshot({}, query.id, { limit: 1 })).rejects.toThrow();
    expect(runs).toBe(0);
    const gateway = createApplicationQueryGateway({ ...base,
      authorizeOperation: ({ inputDigest, trustedContextDigest }) => ({
        ...queryReceipt(principal.id, principal.authorityRevision),
        principal: { ...principal, inputDigest, trustedContextDigest },
        operationId: principal.queryOperationId, inputDigest, trustedContextDigest, expiresAt: principal.expiresAt,
        matchedPermissionIds: [], matchedGrantIds: [],
      }),
    });
    const snapshot = await gateway.snapshot({}, query.id, { limit: 1 });
    expect(snapshot).toMatchObject({
      value: [{ id: 'card-1', name: 'Public' }], subscriptionBehavior: 'unsupported',
    });
    await expect(gateway.snapshot({}, query.id, { limit: 'invalid' })).rejects.toThrow();
    expect(runs).toBe(1);
    validOutput = false;
    await expect(gateway.snapshot({}, query.id, { limit: 1 })).rejects.toThrow();
    const beforeSubscription = runs;
    await expect(gateway.subscribe({}, query.id, { limit: 1 }, 'not-an-authority-token')[Symbol.asyncIterator]().next()).rejects.toThrow();
    expect(runs).toBe(beforeSubscription);
    const handler = createApplicationQueryGatewayHttpHandler(gateway);
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => handler(new Request(url, init)));
    const client = new ApplicationQueryClient(createHttpApplicationQueryTransport({ baseUrl: 'https://catalog.test', fetch: fetch as unknown as typeof globalThis.fetch }));
    const store = client.query(query.id, { limit: 1 });
    const unsubscribe = store.subscribe(() => {});
    try {
      validOutput = true;
      await store.refresh();
      await settleQueryGateway();
      expect(store.getSnapshot()).toMatchObject({
        phase: 'ready', stale: false, value: [{ id: 'card-1', name: 'Public' }],
      });
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
        `https://catalog.test/queries/${query.id}/snapshot`,
      ]);
      const deniedStream = await handler(new Request('https://catalog.test/queries/multiplex', {
        method: 'POST', body: JSON.stringify({
          subscriptions: [{ id: 'anonymous-test', query: query.id, input: { limit: 1 }, cursor: snapshot.cursor }],
        }),
      }));
      expect(deniedStream.status).toBe(200);
      expect(await deniedStream.text()).toContain('"error":"forbidden"');
      allowed = false;
      await expect(store.refresh()).rejects.toThrow('HTTP 403');
      expect(store.getSnapshot()).toMatchObject({ phase: 'reconnecting', stale: true, error: expect.any(Error) });
    } finally { unsubscribe(); }

    const tenant = createApplicationQueryGateway({ ...base, queries: [{ ...publicQuery, trustedContext: query.trustedContext }], authorizeOperation: () => false });
    await expect(tenant.snapshot({}, query.id, { limit: 1 })).rejects.toThrow();
  });
});

describe('anonymous internal invocation', () => {
  test('admits through the gateway, records the transport, and refuses gateways without anonymous admission', async () => {
    const { query } = queryFixture();
    const principal = {
      kind: 'anonymous' as const, id: 'anonymous:public-cards',
      queryOperationId: 'archimancy://queries/cards/operations/read' as const, inputDigest: 'placeholder',
      audience: ['query-gateway'], trustedContextDigest: 'placeholder',
      catalogRevision: 'catalog-1', authorityRevision: 'authority-1',
      admittedAt: '2026-09-09T00:00:00.000Z', expiresAt: '2099-09-09T00:00:00.000Z',
    };
    const publicQuery = { ...query, trustedContext: [], authorize: async () => true,
      run: async () => [{ id: 'card-1', name: 'Public' }] };
    const transports: (string | undefined)[] = [];
    const base = {
      queries: [publicQuery], cursorSecret: 'anonymous-query-test-secret'.repeat(2),
      authenticate: async () => undefined,
      context: () => fakeContext(),
      authorizeOperation: ({ inputDigest, trustedContextDigest, transport }: {
        readonly inputDigest: string; readonly trustedContextDigest: string; readonly transport?: 'http' | 'mcp';
      }) => {
        transports.push(transport);
        return {
          ...queryReceipt(principal.id, principal.authorityRevision),
          principal: { ...principal, inputDigest, trustedContextDigest },
          operationId: principal.queryOperationId, inputDigest, trustedContextDigest, expiresAt: principal.expiresAt,
          matchedPermissionIds: [], matchedGrantIds: [],
        };
      },
    };
    const withoutAdmission = createApplicationQueryGateway(base);
    await expect(withoutAdmission.invokeAnonymous({ query: query.id, input: { limit: 1 }, transport: 'mcp' }))
      .rejects.toThrow();
    const gateway = createApplicationQueryGateway({
      ...base,
      admitAnonymous: async () => ({ principal, admittedContext: { values: {}, digestSecret: 'anonymous-context' } }),
    });
    await expect(gateway.invokeAnonymous({ query: query.id, input: { limit: 1 }, transport: 'mcp' }))
      .resolves.toEqual([{ id: 'card-1', name: 'Public' }]);
    expect(transports).toEqual(['mcp']);
    await expect(gateway.invokeAnonymous({ query: query.id, input: { limit: 'invalid' }, transport: 'mcp' }))
      .rejects.toThrow();
    const tenant = createApplicationQueryGateway({
      ...base,
      queries: [{ ...publicQuery, trustedContext: query.trustedContext }],
      admitAnonymous: async () => ({ principal, admittedContext: { values: {}, digestSecret: 'anonymous-context' } }),
    });
    await expect(tenant.invokeAnonymous({ query: query.id, input: { limit: 1 }, transport: 'mcp' })).rejects.toThrow();
  });
});

async function waitForQueryGateway(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for query gateway lifecycle state.');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

async function settleQueryGateway(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}


describe('advisory observation subscription boundary', () => {
  test.each([false, true])('only tagged bindings become reset-only (tagged=%s)', async tagged => {
    const { query } = queryFixture();
    const binding: ApplicationQueryBinding = { ...query, ...(tagged ? { subscriptionBehavior: 'unsupported' as const } : {}) };
    const acquire = vi.fn(() => true), release = vi.fn();
    const gateway = createApplicationQueryGateway({ queries: [binding],
      authenticate: async () => ({ principal: testApplicationPrincipal('allowed', { trustedContext: { organizationId: 'organization-a' } }),
        admittedContext: { values: { organizationId: 'organization-a' }, digestSecret: 'neutral-context-secret' } }),
      context: () => fakeContext(), cursorSecret: 'neutral-observation-cursor-key-123456', subscriptionLimiter: { acquire, release } });
    const snapshot = await gateway.snapshot({}, query.id, { limit: 1 });
    expect(snapshot.capability).toBe(tagged ? 'resetOnly' : 'resumableInvalidation');
    if (tagged) {
      await expect(gateway.subscribe({}, query.id, { limit: 1 }, snapshot.cursor)[Symbol.asyncIterator]().next())
        .rejects.toThrow('APPLICATION_QUERY_WORKFLOW_OBSERVATION_SUBSCRIPTION_UNSUPPORTED');
      expect(acquire).not.toHaveBeenCalled(); expect(release).not.toHaveBeenCalled();
    }
  });
});
