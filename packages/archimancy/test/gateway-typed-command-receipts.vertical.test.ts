import {
  app,
  applicationGraphFor,
  createApplicationCommandGateway,
  type,
  type ApplicationMessageEnvelope,
} from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import {
  ApplicationCommandClient,
  ApplicationCommandRejectedError,
  type ApplicationCommandProgress,
  type ApplicationCommandSubmission,
  type ApplicationCommandTransport,
  createHttpApplicationCommandTransport,
} from '@archimancy/client';
import type {
  ApplicationAuthorizationReceipt,
  ApplicationCommandHandlerNode,
  ApplicationCommandNode,
  ApplicationGatewayNode,
  ApplicationModelNode,
  ApplicationPrincipal,
} from '@archimancy/core';
import { describe, expect, it, vi } from 'vitest';
import { testApplicationAdmission } from '../../../test-support/application-principal.js';
import { applicationCommandScope } from '../src/command-runtime-contract.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';

interface StoredResult {
  readonly output?: unknown;
  readonly error?: unknown;
  readonly model_revision?: string;
}

interface StoredAdmission {
  readonly command: string;
  readonly binding_id: string;
  readonly command_id: string;
  readonly authorization_receipt: unknown;
  readonly intent_key: string | null;
  readonly idempotency_key: string | null;
}

function envelopeDurableScope(envelope: ApplicationMessageEnvelope<object>, modelName: string): string {
  const routing = Reflect.get(envelope, 'routing');
  const trustedContext = Reflect.get(envelope, 'trustedContext');
  if (!routing || typeof routing !== 'object' || !trustedContext || typeof trustedContext !== 'object') {
    throw new Error('Expected routing and trustedContext on published command envelope.');
  }
  return applicationCommandScope(
    String(Reflect.get(routing, 'binding')),
    modelName,
    String(Reflect.get(routing, 'targetKey')),
    String(Reflect.get(routing, 'idempotencyKey')),
    String(Reflect.get(trustedContext, 'digest')),
  );
}

function createInMemoryCommandGatewaySql(): {
  readonly sql: ApplicationPostgresSql;
  readonly results: Map<string, StoredResult>;
  readonly admissions: Map<string, StoredAdmission>;
} {
  const results = new Map<string, StoredResult>();
  const admissions = new Map<string, StoredAdmission>();
  const unsafe: ApplicationPostgresSql['unsafe'] = async (query, parameters = []) => {
    if (query.startsWith('SELECT output, error, model_revision FROM archimancy_command_results')) {
      const scope = String(parameters[0]);
      const row = results.get(scope);
      return row ? [{ ...row }] : [];
    }
    if (query.startsWith('SELECT command, binding_id, command_id, authorization_receipt, idempotency_key')) {
      const scope = String(parameters[0]);
      const row = admissions.get(scope);
      return row ? [{ ...row }] : [];
    }
    if (query.startsWith('SELECT authorization_receipt FROM archimancy_command_admissions')) {
      const scope = String(parameters[0]);
      const row = admissions.get(scope);
      return row ? [{ authorization_receipt: row.authorization_receipt }] : [];
    }
    if (query.includes('FROM archimancy_command_admissions') && query.includes('intent_key = $2')) {
      const bindingId = String(parameters[0]);
      const intentKey = String(parameters[1]);
      for (const [scope, entry] of admissions.entries()) {
        if (entry.binding_id === bindingId && entry.intent_key === intentKey) {
          return [{ scope, authorization_receipt: entry.authorization_receipt }];
        }
      }
      return [];
    }
    if (query.startsWith('INSERT INTO archimancy_command_admissions')) {
      const scope = String(parameters[0]);
      const command = String(parameters[1]);
      const bindingId = String(parameters[2]);
      const commandId = String(parameters[3]);
      const receipt = parameters[4];
      const intentKey = typeof parameters[5] === 'string' ? parameters[5] : null;
      const reconciliationKey = typeof parameters[6] === 'string' ? parameters[6] : null;
      const existing = admissions.get(scope);
      if (!existing) {
        admissions.set(scope, {
          command,
          binding_id: bindingId,
          command_id: commandId,
          authorization_receipt: receipt,
          intent_key: intentKey,
          idempotency_key: reconciliationKey,
        });
        return [{ scope }];
      }
      if (
        existing.command === command
        && existing.binding_id === bindingId
        && existing.command_id === commandId
        && (existing.idempotency_key === null || existing.idempotency_key === reconciliationKey)
        && JSON.stringify(existing.authorization_receipt) === JSON.stringify(receipt)
      ) {
        return [{ scope }];
      }
      return [];
    }
    if (query.startsWith('UPDATE archimancy_command_admissions')) {
      const scope = String(parameters[0]);
      const existing = admissions.get(scope);
      if (existing) {
        admissions.set(scope, {
          ...existing,
          authorization_receipt: parameters[1],
          intent_key: existing.intent_key ?? (typeof parameters[2] === 'string' ? parameters[2] : null),
          idempotency_key: existing.idempotency_key ?? (typeof parameters[3] === 'string' ? parameters[3] : null),
        });
      }
      return [];
    }
    return [];
  };
  const sql: ApplicationPostgresSql = {
    unsafe,
    begin: async (operation) => operation({ unsafe, json: (value) => value }),
    async end() {},
  };
  return { sql, results, admissions };
}

const receiptOutputSchema = {
  type: 'object',
  properties: {
    orderId: { type: 'string' },
    status: { type: 'string' },
    totalCents: { type: 'integer' },
  },
  required: ['orderId', 'status', 'totalCents'],
  additionalProperties: false,
};

const orderInputSchema = {
  type: 'object',
  properties: {
    orderId: { type: 'string' },
    amountCents: { type: 'integer' },
  },
  required: ['orderId', 'amountCents'],
  additionalProperties: false,
};

function canonicalReceipt(
  request: {
    readonly principal: ApplicationPrincipal;
    readonly trustedContextDigest: string;
    readonly inputDigest: string;
    readonly targetKey: string;
  },
  sequence: number,
): ApplicationAuthorizationReceipt {
  return {
    apiVersion: 'archimancy.authorizationReceipt/v1alpha1',
    id: `authorization-${sequence}`,
    application: 'neutral-commerce',
    operationId: 'archimancy://models/Order/operations/submit',
    operationVersion: 'v1',
    catalogRevision: request.principal.catalogRevision,
    authorityRevision: request.principal.authorityRevision,
    principal: { ...request.principal, trustedContextDigest: request.trustedContextDigest },
    trustedContextDigest: request.trustedContextDigest,
    matchedPermissionIds: ['permission:order.submit'],
    matchedGrantIds: ['grant:order.submit'],
    inputDigest: request.inputDigest,
    target: { kind: 'target', model: 'Order', identity: { id: request.targetKey } },
    scopeEvidence: [],
    audience: 'neutral-commerce',
    transport: 'http',
    admittedAt: `2026-12-01T00:00:0${sequence}.000Z`,
  };
}

describe('gateway-admissible transactional commands returning typed receipts', () => {
  it('returns a schema-validated typed receipt in one HTTP round-trip on POST /commands/:command/execute', async () => {
    const store = createInMemoryCommandGatewaySql();
    const publish = vi.fn(async (envelope: ApplicationMessageEnvelope<object>) => {
      const scope = envelopeDurableScope(envelope, 'Order');
      const orderId = String(Reflect.get(envelope.payload, 'orderId'));
      const amountCents = Number(Reflect.get(envelope.payload, 'amountCents'));
      setTimeout(() => {
        store.results.set(scope, {
          output: { orderId, status: 'submitted', totalCents: amountCents },
          model_revision: 'rev-42',
        });
      }, 15);
      return { stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: envelope.id };
    });
    const gateway = createApplicationCommandGateway({
      commands: [{
        id: 'orders.submit.v1',
        application: 'neutral-commerce',
        bindingId: 'Order-orders.submit.v1',
        model: 'Order',
        operationId: 'archimancy://models/Order/operations/submit',
        operationVersion: 'v1',
        inputSchema: orderInputSchema,
        outputSchema: receiptOutputSchema,
        databaseUrl: 'postgres://unused',
        sql: store.sql,
        key: (input) => String(Reflect.get(input, 'orderId')),
        idempotencyKey: (input) => `submit:${String(Reflect.get(input, 'orderId'))}`,
      }],
      authenticate: async () => testApplicationAdmission('operator-1'),
      authorizeOperation: async (request) => ({ allowed: true, receipt: canonicalReceipt(request, 1) }),
      revalidateOperation: async () => ({ allowed: true }),
      cursorSecret: 'typed-command-receipt-secret-with-at-least-32-chars',
      eventLogPublisher: { publish, async drain() {} },
      executePollIntervalMs: 5,
    });

    const response = await gateway.handle(new Request('https://gateway.test/commands/orders.submit.v1/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        input: { orderId: 'ord-100', amountCents: 2500 },
        commandId: 'cmd-1',
        idempotencyKey: 'submit:ord-100',
        waitMs: 500,
      }),
    }));

    expect(response?.status).toBe(200);
    const body = await response?.json();
    expect(body).toMatchObject({
      protocol: 'archimancy.command/v1alpha1',
      command: 'orders.submit.v1',
      commandId: 'cmd-1',
      transport: 'acknowledged',
      durableResult: 'succeeded',
      output: { orderId: 'ord-100', status: 'submitted', totalCents: 2500 },
      modelRevision: 'rev-42',
      reconciliation: 'ready',
    });
    expect(typeof body.progressCursor).toBe('string');
    expect(publish).toHaveBeenCalledTimes(1);

    // Replaying the exact same idempotencyKey + input replays the original receipt immediately.
    const replay = await gateway.handle(new Request('https://gateway.test/commands/orders.submit.v1/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        input: { orderId: 'ord-100', amountCents: 2500 },
        commandId: 'cmd-1',
        idempotencyKey: 'submit:ord-100',
        waitMs: 500,
      }),
    }));
    expect(replay?.status).toBe(200);
    await expect(replay?.json()).resolves.toMatchObject({
      durableResult: 'succeeded',
      output: { orderId: 'ord-100', status: 'submitted', totalCents: 2500 },
    });

    // Replaying the same idempotencyKey with different input fails closed with 409 admission_conflict.
    const conflict = await gateway.handle(new Request('https://gateway.test/commands/orders.submit.v1/execute', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        input: { orderId: 'ord-100', amountCents: 9999 },
        commandId: 'cmd-2',
        idempotencyKey: 'submit:ord-100',
        waitMs: 500,
      }),
    }));
    expect(conflict?.status).toBe(409);
    await expect(conflict?.json()).resolves.toEqual({ error: 'admission_conflict' });

    await gateway.close();
  });

  it('fails closed on outputSchema violation, result-read revocation, invalid waitMs, and unauthenticated callers', async () => {
    const store = createInMemoryCommandGatewaySql();
    let allowResultRead = true;
    let durableOutput: unknown = { orderId: 'ord-bad', status: 'submitted', extraForbiddenField: true };
    let sequence = 0;

    const gateway = createApplicationCommandGateway({
      commands: [{
        id: 'orders.submit.v1',
        application: 'neutral-commerce',
        bindingId: 'Order-orders.submit.v1',
        model: 'Order',
        operationId: 'archimancy://models/Order/operations/submit',
        operationVersion: 'v1',
        inputSchema: orderInputSchema,
        outputSchema: receiptOutputSchema,
        databaseUrl: 'postgres://unused',
        sql: store.sql,
        key: (input) => String(Reflect.get(input, 'orderId')),
      }],
      authenticate: async (request) => request.headers.get('authorization') === 'Bearer valid'
        ? testApplicationAdmission('operator-1')
        : undefined,
      authorizeOperation: async (request) => {
        sequence += 1;
        return { allowed: true, receipt: canonicalReceipt(request, sequence) };
      },
      revalidateOperation: async () => allowResultRead
        ? { allowed: true }
        : { allowed: false, code: 'AUTHORIZATION_DENIED', message: 'revoked before result read' },
      cursorSecret: 'typed-command-receipt-secret-with-at-least-32-chars',
      eventLogPublisher: {
        async publish(envelope) {
          const scope = envelopeDurableScope(envelope, 'Order');
          store.results.set(scope, { output: durableOutput, model_revision: 'rev-1' });
          return { stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: envelope.id };
        },
        async drain() {},
      },
      executePollIntervalMs: 5,
    });

    // Unauthenticated -> 401 before publish or SQL.
    const unauth = await gateway.handle(new Request('https://gateway.test/commands/orders.submit.v1/execute', {
      method: 'POST',
      body: JSON.stringify({ input: { orderId: 'ord-1', amountCents: 100 }, commandId: 'cmd-u', idempotencyKey: 'k-u' }),
    }));
    expect(unauth?.status).toBe(401);

    // Invalid waitMs -> 400.
    const badWait = await gateway.handle(new Request('https://gateway.test/commands/orders.submit.v1/execute', {
      method: 'POST',
      headers: { authorization: 'Bearer valid' },
      body: JSON.stringify({ input: { orderId: 'ord-1', amountCents: 100 }, commandId: 'cmd-w', idempotencyKey: 'k-w', waitMs: -1 }),
    }));
    expect(badWait?.status).toBe(400);

    // Schema-mismatched durable receipt -> fail closed with 500 internal_error (never leaks unvalidated payload).
    const invalidOutput = await gateway.handle(new Request('https://gateway.test/commands/orders.submit.v1/execute', {
      method: 'POST',
      headers: { authorization: 'Bearer valid' },
      body: JSON.stringify({ input: { orderId: 'ord-bad', amountCents: 100 }, commandId: 'cmd-bad', idempotencyKey: 'k-bad', waitMs: 100 }),
    }));
    expect(invalidOutput?.status).toBe(500);
    await expect(invalidOutput?.json()).resolves.toEqual({ error: 'internal_error' });

    // Revoked result-read authority -> 403 forbidden (never returns committed receipt).
    durableOutput = { orderId: 'ord-revoked', status: 'submitted', totalCents: 100 };
    allowResultRead = false;
    const revoked = await gateway.handle(new Request('https://gateway.test/commands/orders.submit.v1/execute', {
      method: 'POST',
      headers: { authorization: 'Bearer valid' },
      body: JSON.stringify({ input: { orderId: 'ord-revoked', amountCents: 100 }, commandId: 'cmd-rev', idempotencyKey: 'k-rev', waitMs: 100 }),
    }));
    expect(revoked?.status).toBe(403);
    await expect(revoked?.json()).resolves.toEqual({ error: 'forbidden', code: 'AUTHORIZATION_DENIED' });

    await gateway.close();
  });

  it('returns 200 on typed rejection / sanitized failure and 202 pending with progressCursor on bounded timeout', async () => {
    const store = createInMemoryCommandGatewaySql();
    let mode: 'reject' | 'fail' | 'slow' = 'reject';
    let lastScope = '';

    const gateway = createApplicationCommandGateway({
      commands: [{
        id: 'orders.submit.v1',
        bindingId: 'Order-orders.submit.v1',
        model: 'Order',
        inputSchema: orderInputSchema,
        outputSchema: receiptOutputSchema,
        databaseUrl: 'postgres://unused',
        sql: store.sql,
        key: (input) => String(Reflect.get(input, 'orderId')),
      }],
      authenticate: async () => testApplicationAdmission('operator-1'),
      authorize: async () => true,
      cursorSecret: 'typed-command-receipt-secret-with-at-least-32-chars',
      eventLogPublisher: {
        async publish(envelope) {
          lastScope = envelopeDurableScope(envelope, 'Order');
          if (mode === 'reject') {
            store.results.set(lastScope, {
              error: { name: 'insufficientFunds', payload: { requiredCents: 5000 } },
              model_revision: 'rev-7',
            });
          } else if (mode === 'fail') {
            store.results.set(lastScope, {
              error: { name: 'internalFailure', payload: { code: 'processing_failed', attempts: 3, rawDetail: 'must-not-leak' } },
            });
          }
          return { stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: envelope.id };
        },
        async drain() {},
      },
      executePollIntervalMs: 5,
    });

    const rejected = await gateway.handle(new Request('https://gateway.test/commands/orders.submit.v1/execute', {
      method: 'POST',
      body: JSON.stringify({ input: { orderId: 'ord-r', amountCents: 5000 }, commandId: 'cmd-r', idempotencyKey: 'k-r', waitMs: 200 }),
    }));
    expect(rejected?.status).toBe(200);
    await expect(rejected?.json()).resolves.toMatchObject({
      durableResult: 'rejected',
      rejection: { name: 'insufficientFunds', payload: { requiredCents: 5000 } },
      modelRevision: 'rev-7',
    });

    mode = 'fail';
    const failed = await gateway.handle(new Request('https://gateway.test/commands/orders.submit.v1/execute', {
      method: 'POST',
      body: JSON.stringify({ input: { orderId: 'ord-f', amountCents: 5000 }, commandId: 'cmd-f', idempotencyKey: 'k-f', waitMs: 200 }),
    }));
    expect(failed?.status).toBe(200);
    const failedBody = await failed?.json();
    expect(failedBody).toMatchObject({
      durableResult: 'failed',
      failure: { code: 'processing_failed', attempts: 3 },
    });
    expect(JSON.stringify(failedBody)).not.toContain('must-not-leak');

    mode = 'slow';
    const pending = await gateway.handle(new Request('https://gateway.test/commands/orders.submit.v1/execute', {
      method: 'POST',
      body: JSON.stringify({ input: { orderId: 'ord-s', amountCents: 750 }, commandId: 'cmd-s', idempotencyKey: 'k-s', waitMs: 20 }),
    }));
    expect(pending?.status).toBe(202);
    const pendingBody = await pending?.json();
    expect(pendingBody).toMatchObject({ durableResult: 'pending' });

    // Once the durable worker finishes, /progress with the returned cursor yields the validated receipt.
    store.results.set(lastScope, {
      output: { orderId: 'ord-s', status: 'submitted', totalCents: 750 },
      model_revision: 'rev-9',
    });
    const completed = await gateway.handle(new Request('https://gateway.test/commands/orders.submit.v1/progress', {
      method: 'POST',
      body: JSON.stringify({ cursor: pendingBody.progressCursor }),
    }));
    expect(completed?.status).toBe(200);
    await expect(completed?.json()).resolves.toMatchObject({
      durableResult: 'succeeded',
      output: { orderId: 'ord-s', status: 'submitted', totalCents: 750 },
      modelRevision: 'rev-9',
    });

    await gateway.close();
  });

  it('wires @archimancy/client ApplicationCommandClient.execute through HTTP /execute in one round-trip with automatic 202 fallback', async () => {
    const store = createInMemoryCommandGatewaySql();
    let completeDelayMs = 5;
    let rejectNext = false;
    const requestedUrls: string[] = [];

    const gateway = createApplicationCommandGateway({
      commands: [{
        id: 'orders.submit.v1',
        bindingId: 'Order-orders.submit.v1',
        model: 'Order',
        inputSchema: orderInputSchema,
        outputSchema: receiptOutputSchema,
        databaseUrl: 'postgres://unused',
        sql: store.sql,
        key: (input) => String(Reflect.get(input, 'orderId')),
      }],
      authenticate: async () => testApplicationAdmission('operator-1'),
      authorize: async () => true,
      cursorSecret: 'typed-command-receipt-secret-with-at-least-32-chars',
      eventLogPublisher: {
        async publish(envelope) {
          const scope = envelopeDurableScope(envelope, 'Order');
          const orderId = String(Reflect.get(envelope.payload, 'orderId'));
          const amountCents = Number(Reflect.get(envelope.payload, 'amountCents'));
          setTimeout(() => {
            if (rejectNext) {
              store.results.set(scope, {
                error: { name: 'quotaExceeded', payload: { limit: 10 } },
              });
            } else {
              store.results.set(scope, {
                output: { orderId, status: 'submitted', totalCents: amountCents },
                model_revision: 'rev-100',
              });
            }
          }, completeDelayMs);
          return { stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: envelope.id };
        },
        async drain() {},
      },
      defaultExecuteWaitMs: 60,
      executePollIntervalMs: 5,
    });

    const gatewayFetch: typeof fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        requestedUrls.push(url);
        const response = await gateway.handle(new Request(url, init));
        if (!response) throw new Error(`Unhandled gateway route: ${url}`);
        return response;
      },
      { preconnect: globalThis.fetch.preconnect },
    );

    const transport = createHttpApplicationCommandTransport({
      baseUrl: 'https://gateway.test',
      fetch: gatewayFetch,
    });
    const client = new ApplicationCommandClient(transport, { poll: { initialMs: 10, maxMs: 20 } });

    // Fast path: 1 round-trip to /execute, 0 calls to /progress.
    const receipt = await client.execute<
      { readonly orderId: string; readonly amountCents: number },
      { readonly orderId: string; readonly status: string; readonly totalCents: number }
    >('orders.submit.v1', { orderId: 'ord-fast', amountCents: 1200 }, { idempotencyKey: 'fast-1' });
    expect(receipt).toEqual({ orderId: 'ord-fast', status: 'submitted', totalCents: 1200 });
    expect(requestedUrls).toEqual(['https://gateway.test/commands/orders.submit.v1/execute']);

    // Slow path: /execute returns 202 pending, client falls back to /progress transparently.
    requestedUrls.length = 0;
    completeDelayMs = 95;
    const slowReceipt = await client.execute<
      { readonly orderId: string; readonly amountCents: number },
      { readonly orderId: string; readonly status: string; readonly totalCents: number }
    >('orders.submit.v1', { orderId: 'ord-slow', amountCents: 3400 }, { idempotencyKey: 'slow-1' });
    expect(slowReceipt).toEqual({ orderId: 'ord-slow', status: 'submitted', totalCents: 3400 });
    expect(requestedUrls[0]).toBe('https://gateway.test/commands/orders.submit.v1/execute');
    expect(requestedUrls.some((url) => url.endsWith('/progress'))).toBe(true);

    // Typed domain rejection in one round-trip.
    requestedUrls.length = 0;
    completeDelayMs = 5;
    rejectNext = true;
    await expect(
      client.execute('orders.submit.v1', { orderId: 'ord-rej', amountCents: 9999 }, { idempotencyKey: 'rej-1' }),
    ).rejects.toBeInstanceOf(ApplicationCommandRejectedError);
    expect(requestedUrls).toEqual(['https://gateway.test/commands/orders.submit.v1/execute']);

    // Legacy transport without execute() still works via submit() + progress().
    const legacySubmit = vi.fn(
      async (command: string, _input: unknown, options: { readonly commandId: string }): Promise<ApplicationCommandSubmission> => ({
        protocol: 'archimancy.command/v1alpha1',
        command,
        commandId: options.commandId,
        correlationId: options.commandId,
        transport: 'acknowledged',
        durableResult: 'pending',
        progressCursor: 'legacy-cursor',
        workflow: 'notStarted',
        reconciliation: 'notObserved',
      }),
    );
    const legacyProgress = vi.fn(async (command: string): Promise<ApplicationCommandProgress> => ({
      protocol: 'archimancy.command/v1alpha1',
      command,
      commandId: 'legacy-1',
      correlationId: 'legacy-1',
      transport: 'acknowledged',
      durableResult: 'succeeded',
      output: { ok: true },
      workflow: 'notStarted',
      reconciliation: 'ready',
    }));
    const legacyTransport: ApplicationCommandTransport = {
      submit: legacySubmit,
      progress: legacyProgress,
    };
    const legacyClient = new ApplicationCommandClient(legacyTransport, { id: () => 'legacy-1', poll: { initialMs: 10, maxMs: 10 } });
    await expect(legacyClient.execute('orders.submit.v1', { orderId: 'ord-leg', amountCents: 1 })).resolves.toEqual({ ok: true });
    expect(legacySubmit).toHaveBeenCalledTimes(1);
    expect(legacyProgress).toHaveBeenCalledTimes(1);

    await gateway.close();
  });

  it('authors gateway-admissible app.command(...) and Model.operation(...) with typed receipts, authority propagation, and identity idempotency', () => {
    const ordersTable = model('neutral_orders', {
      id: field.text('id').primaryKey(),
      status: field.text('status').notNull(),
      totalCents: field.integer('total_cents').notNull(),
      generation: field.integer('generation').notNull().default(0),
    }, { name: 'Order' });
    const adjustmentsTable = model('neutral_order_adjustments', {
      id: field.uuid('id').primaryKey(),
      request: field.jsonb('request').notNull(),
      requestDigest: field.text('request_digest').notNull().default(''),
      generation: field.integer('generation').notNull().default(0),
      outcome: field.text('outcome').notNull().default('rejected'),
      rejectionCode: field.text('rejection_code').notNull().default(''),
      operatedByPrincipalId: field.text('operated_by_principal_id').notNull().default(''),
      operatedAt: field.timestamp('operated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    }, { name: 'OrderAdjustment' });

    const application = app('neutral-typed-receipts');
    const database = application.database.postgres('orders', { schema: { ordersTable, adjustmentsTable } });
    const Order = application.model(ordersTable, { name: 'Order', database });
    const OrderAdjustment = application.model(adjustmentsTable, { name: 'OrderAdjustment', database });

    const submitOrder = application.command(
      'orders.submit.v1',
      {
        model: Order,
        input: type({ orderId: 'string > 0', amountCents: 'number.integer > 0', '+': 'reject' }),
        output: type({ orderId: 'string', status: '"submitted"', totalCents: 'number.integer', '+': 'reject' }),
        errors: {
          alreadySubmitted: type({ orderId: 'string', '+': 'reject' }),
        },
        key: (input) => input.orderId,
        idempotencyKey: (input) => `submit:${input.orderId}`,
      },
      async (target, input, context) => {
        if (target.value?.status === 'submitted') {
          return context.reject('alreadySubmitted', { orderId: input.orderId });
        }
        target.patch({ spec: { status: 'submitted', totalCents: input.amountCents } });
        return { orderId: input.orderId, status: 'submitted', totalCents: input.amountCents };
      },
    );

    const adjustOrder = Order.operation(
      'adjust',
      {
        input: type({ request: { orderId: 'string > 0', deltaCents: 'number.integer' }, '+': 'reject' }),
        record: OrderAdjustment,
      },
      async ({ request }, context) => {
        const current = await context.target(request.orderId);
        current.update({ totalCents: (current.value?.totalCents ?? 0) + request.deltaCents });
        return { outcome: 'adjusted' };
      },
    );

    const operator = application.role('operator');
    operator.can(submitOrder);
    operator.can(adjustOrder);

    application.gateway('public', {
      commands: [submitOrder, adjustOrder],
      authorizeCommand: () => true,
    });

    const graph = applicationGraphFor(application.composition);
    expect(graph).toBeDefined();
    if (!graph) return;

    const submitCommandNode = graph.nodes.find(
      (node): node is ApplicationCommandNode => node.kind === 'command' && node.name === 'orders.submit.v1',
    );
    expect(submitCommandNode).toBeDefined();
    expect(submitCommandNode?.contract.output.jsonSchema).toMatchObject({
      type: 'object',
      required: expect.arrayContaining(['orderId', 'status', 'totalCents']),
    });
    expect(submitCommandNode?.contract.errors.map((entry) => entry.name)).toEqual(['alreadySubmitted']);

    const submitHandler = graph.nodes.find(
      (node): node is ApplicationCommandHandlerNode => node.kind === 'commandHandler' && node.command.nodeId === submitCommandNode?.id,
    );
    expect(submitHandler?.idempotencyKey?.source).toContain('submit:');

    const orderModelNode = graph.nodes.find(
      (node): node is ApplicationModelNode => node.kind === 'model' && node.name === 'Order',
    );
    const submitModelOp = orderModelNode?.common?.operations?.find((entry) => entry.publicId === 'orders.submit.v1');
    expect(submitModelOp?.operation).toBe('custom');
    expect(submitModelOp?.authority?.classification).toBe('assigned');

    // Model.operation binds idempotencyKey to the record's identity column so gateway retries are idempotent by operation ID.
    const adjustHandler = graph.nodes.find(
      (node): node is ApplicationCommandHandlerNode =>
        node.kind === 'commandHandler' && node.name === 'OrderAdjustment-models.OrderAdjustment.create.v1',
    );
    expect(adjustHandler?.idempotencyKey?.source).toContain('input["id"]');

    const gatewayNode = graph.nodes.find(
      (node): node is ApplicationGatewayNode => node.kind === 'gateway' && node.name === 'public',
    );
    expect(gatewayNode?.commands.map((entry) => entry.handler.nodeId)).toEqual(
      expect.arrayContaining([submitHandler?.id, adjustHandler?.id]),
    );
  });
});
