// typecast-file-boundary: test doubles model untyped PostgreSQL and protocol boundaries exercised by runtime validation.
import { createHmac } from 'node:crypto';
import { type ApplicationTelemetryRuntime, createApplicationCommandGateway, installApplicationTelemetryRuntimeResolver } from '@archimancy/archimancy';
import { ApplicationTaskOperationAuthorityError as PackedApplicationTaskOperationAuthorityError, ApplicationTaskOperationFailedError as PackedApplicationTaskOperationFailedError } from '@archimancy/archimancy/task-operation-runtime';
import { ApplicationRequestError, applicationRequestErrorResponse, canonicalJsonV1Value, createApplicationAdmissionContextV1, createApplicationTelemetryEnvelopeV1, withApplicationAdmissionExecutionV1 } from '@archimancy/core';
import { ApplicationAuthenticationRejectedError } from '@archimancy/core/admission';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime/signed-envelope';
import { describe, expect, it, vi } from 'vitest';
import { testApplicationAdmission, testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationCommandPrincipal, applicationCommandTrustedContext } from '../src/command-principal.js';
import { applicationCommandScope } from '../src/command-runtime-contract.js';
import { applicationRelationalChangeScopes } from '../src/relational-runtime.js';
import { ApplicationTaskOperationAuthorityError, ApplicationTaskOperationFailedError } from '../src/task-operation-runtime.js';

function transactionalSql(unsafe: (statement: string, parameters: readonly unknown[]) => Promise<readonly Record<string, unknown>[]>) {
  return {
    unsafe,
    begin: async <T>(operation: (transaction: {
      unsafe: typeof unsafe;
      json(value: unknown): unknown;
    }) => Promise<T>) => operation({ unsafe, json: (value) => value }),
    async end() {},
  };
}

describe('authenticated command gateway', () => {
  it('classifies credential denial through submit/progress before any durable write', async () => {
    const publish = vi.fn(async () => ({
      stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: 'command-1',
    }));
    const unsafe = vi.fn(async () => []);
    const authorize = vi.fn(async () => true);
    const gateway = createApplicationCommandGateway({
      commands: [{
        id: 'cards.rename.v1',
        bindingId: 'Card-cards.rename.v1',
        model: 'Card',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        databaseUrl: 'postgres://unused',
        sql: transactionalSql(unsafe) as never,
        key: () => 'card-1',
      }],
      authenticate: async () => undefined,
      authorize,
      cursorSecret: 'credential-denial-secret-with-at-least-32-characters',
      eventLogPublisher: { publish, async drain() {} },
    });
    for (const operation of ['submit', 'progress', 'reconcile'] as const) {
      const response = await gateway.handle(new Request(
        `https://catalog.test/commands/cards.rename.v1/${operation}`,
        {
          method: 'POST',
          body: JSON.stringify(operation === 'submit'
            ? { input: {}, commandId: 'command-1', idempotencyKey: 'once' }
            : operation === 'progress'
              ? { cursor: 'not-read-before-authentication' }
              : { commandId: 'command-1', idempotencyKey: 'once' }),
        },
      ));
      expect(response?.status).toBe(401);
      await expect(response?.json()).resolves.toEqual({ error: 'authentication_failed' });
    }
    expect(authorize).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(unsafe).not.toHaveBeenCalled();
    await gateway.close();
  });

  it.each([
    ['missing', undefined, 401],
    ['malformed', Object.assign(new Error('foreign bundle'), { code: 'ARCHIMANCY_AUTHENTICATION_REQUIRED' }), 500],
    ['expired', undefined, 401],
    ['forged wrapper', Object.assign(new Error('forged provider denial'), { cause: { code: 'ARCHIMANCY_AUTHENTICATION_REJECTED' } }), 500],
    ['copied exact authentication identity', Object.assign(new Error('copied provider denial'), { name: 'ApplicationAuthenticationRejectedError', code: 'ARCHIMANCY_AUTHENTICATION_REJECTED', status: 401 }), 500],
    ['forged authorization code', Object.assign(new Error('attacker supplied error'), { code: 'AUTHORIZATION_ATTACKER_CONTROLLED' }), 500],
    ['forged access code', Object.assign(new Error('attacker supplied error'), { code: 'ARCHIMANCY_ATTACKER_ACCESS_DENIED' }), 500],
  ] as const)('maps %s credentials by trusted provenance', async (_case, authenticationError, expectedStatus) => {
    const publish = vi.fn(async () => ({ stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: 'command-1' }));
    const unsafe = vi.fn(async () => []);
    const gateway = createApplicationCommandGateway({
      commands: [{ id: 'cards.rename.v1', bindingId: 'Card-cards.rename.v1', model: 'Card', inputSchema: { type: 'object' }, databaseUrl: 'postgres://unused', sql: transactionalSql(unsafe) as never, key: () => 'card-1' }],
      authenticate: async () => { if (authenticationError) throw authenticationError; return undefined; },
      authorize: async () => true,
      cursorSecret: 'credential-denial-secret-with-at-least-32-characters',
      eventLogPublisher: { publish, async drain() {} },
    });
    const response = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/submit', {
      method: 'POST',
      body: JSON.stringify({ input: {}, commandId: 'command-1', idempotencyKey: 'once' }),
    }));
    expect(response?.status).toBe(expectedStatus);
    await expect(response?.json()).resolves.toEqual(expectedStatus === 401
      ? { error: 'authentication_failed' }
      : { error: 'internal_error' });
    expect(publish).not.toHaveBeenCalled();
    expect(unsafe).not.toHaveBeenCalled();
    await gateway.close();
  });

  it.each([
    ['declared', () => new ApplicationRequestError(409, 'neutral.conflict', 'private detail'), 409, 'neutral.conflict'],
    ['untyped with the same fields', () => Object.assign(new Error('private detail'), { status: 409, code: 'neutral.conflict' }), 500, 'internal_error'],
  ] as const)('answers a %s command error with its status and code only', async (_case, thrown, status, code) => {
    const publish = vi.fn(async () => ({ stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: 'command-1' }));
    const gateway = createApplicationCommandGateway({
      commands: [{ id: 'cards.rename.v1', bindingId: 'Card-cards.rename.v1', model: 'Card', inputSchema: { type: 'object' }, databaseUrl: 'postgres://unused', key: () => 'card-1' }],
      authenticate: async () => { throw thrown(); },
      authorize: async () => true,
      cursorSecret: 'credential-denial-secret-with-at-least-32-characters',
      eventLogPublisher: { publish, async drain() {} },
    });
    const response = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/submit', {
      method: 'POST',
      body: JSON.stringify({ input: {}, commandId: 'command-1', idempotencyKey: 'once' }),
    }));
    expect(response?.status).toBe(status);
    await expect(response?.text()).resolves.toBe(JSON.stringify({ error: code }));
    expect(publish).not.toHaveBeenCalled();
    await gateway.close();
  });

  it('keeps arbitrary provider status and internal failures at 500', async () => {
    const publish = vi.fn(async () => ({ stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: 'command-1' }));
    const gateway = createApplicationCommandGateway({
      commands: [{ id: 'cards.rename.v1', bindingId: 'Card-cards.rename.v1', model: 'Card', inputSchema: { type: 'object' }, databaseUrl: 'postgres://unused', key: () => 'card-1' }],
      authenticate: async () => { throw Object.assign(new Error('provider unavailable'), { status: 401 }); },
      authorize: async () => true,
      cursorSecret: 'credential-denial-secret-with-at-least-32-characters',
      eventLogPublisher: { publish, async drain() {} },
    });
    const response = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/submit', {
      method: 'POST',
      body: JSON.stringify({ input: {}, commandId: 'command-1', idempotencyKey: 'once' }),
    }));
    expect(response?.status).toBe(500);
    await expect(response?.json()).resolves.toEqual({ error: 'internal_error' });
    expect(publish).not.toHaveBeenCalled();
    await gateway.close();
  });

  it('bounds malformed cause graphs without classifying them as denials', async () => {
    const cyclic = Object.assign(new Error('provider graph is malformed'), { code: 'PROVIDER_FAILURE' });
    Object.defineProperty(cyclic, 'cause', { configurable: true, value: cyclic });
    const gateway = createApplicationCommandGateway({
      commands: [{ id: 'cards.rename.v1', bindingId: 'Card-cards.rename.v1', model: 'Card', inputSchema: { type: 'object' }, databaseUrl: 'postgres://unused', key: () => 'card-1' }],
      authenticate: async () => { throw cyclic; },
      authorize: async () => true,
      cursorSecret: 'credential-denial-secret-with-at-least-32-characters',
      eventLogPublisher: { publish: async () => ({ stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: 'command-1' }), async drain() {} },
    });
    const response = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/submit', {
      method: 'POST', body: JSON.stringify({ input: {}, commandId: 'command-1', idempotencyKey: 'once' }),
    }));
    expect(response?.status).toBe(500);
    await expect(response?.json()).resolves.toEqual({ error: 'internal_error' });
    await gateway.close();
  });

  it('sanitizes provider proxy failures at the command boundary', async () => {
    const providerError = new Proxy(new Error('provider proxy failure'), {
      get(target, property, receiver) {
        if (property === 'cause') throw new Error('cause getter failed');
        return Reflect.get(target, property, receiver);
      },
    });
    const publish = vi.fn(async () => ({ stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: 'command-1' }));
    const gateway = createApplicationCommandGateway({
      commands: [{ id: 'cards.rename.v1', bindingId: 'Card-cards.rename.v1', model: 'Card', inputSchema: { type: 'object' }, databaseUrl: 'postgres://unused', key: () => 'card-1' }],
      authenticate: async () => { throw providerError; },
      authorize: async () => true,
      cursorSecret: 'credential-denial-secret-with-at-least-32-characters',
      eventLogPublisher: { publish, async drain() {} },
    });
    const response = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/submit', {
      method: 'POST', body: JSON.stringify({ input: {}, commandId: 'command-1', idempotencyKey: 'once' }),
    }));
    expect(response?.status).toBe(500);
    await expect(response?.json()).resolves.toEqual({ error: 'internal_error' });
    expect(publish).not.toHaveBeenCalled();
    await gateway.close();
  });

  it('rejects public authentication and operation prototypes as untrusted', async () => {
    const forgedAuth = Object.create(ApplicationAuthenticationRejectedError.prototype);
    const forgedAuthSet = Object.setPrototypeOf(new Error('forged authentication'), ApplicationAuthenticationRejectedError.prototype);
    const forgedAuthority = Object.assign(Object.create(ApplicationTaskOperationAuthorityError.prototype), { code: 'AUTHORIZATION_ATTACKER' });
    const forgedFailure = Object.assign(Object.create(ApplicationTaskOperationFailedError.prototype), { failure: 'authorization_denied' });
    const directAuth = new ApplicationAuthenticationRejectedError();
    const directAuthority = new ApplicationTaskOperationAuthorityError('AUTHORIZATION_ATTACKER', 'operation', 'attacker');
    const directFailure = new ApplicationTaskOperationFailedError('command', 'authorization_denied');
    const packedDirectAuthority = new PackedApplicationTaskOperationAuthorityError('AUTHORIZATION_ATTACKER', 'operation', 'attacker');
    const packedDirectFailure = new PackedApplicationTaskOperationFailedError('command', 'authorization_denied');
    for (const authenticationError of [forgedAuth, forgedAuthSet, forgedAuthority, forgedFailure, directAuth, directAuthority, directFailure, packedDirectAuthority, packedDirectFailure]) {
      const publish = vi.fn(async () => ({ stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: 'command-1' }));
      const gateway = createApplicationCommandGateway({
        commands: [{ id: 'cards.rename.v1', bindingId: 'Card-cards.rename.v1', model: 'Card', inputSchema: { type: 'object' }, databaseUrl: 'postgres://unused', key: () => 'card-1' }],
        authenticate: async () => { throw authenticationError; },
        authorize: async () => true,
        cursorSecret: 'credential-denial-secret-with-at-least-32-characters',
        eventLogPublisher: { publish, async drain() {} },
      });
      const response = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/submit', {
        method: 'POST', body: JSON.stringify({ input: {}, commandId: 'command-1', idempotencyKey: 'once' }),
      }));
      expect(response?.status).toBe(500);
      await expect(response?.json()).resolves.toEqual({ error: 'internal_error' });
      expect(publish).not.toHaveBeenCalled();
      await gateway.close();
    }
  });

  it('returns forbidden for an admitted principal without a command grant before writing', async () => {
    const publish = vi.fn(async () => ({ stream: 'commands', sequence: 1, duplicate: false, subject: 'command', messageId: 'command-1' }));
    const unsafe = vi.fn(async () => []);
    const gateway = createApplicationCommandGateway({
      commands: [{ id: 'cards.rename.v1', bindingId: 'Card-cards.rename.v1', model: 'Card', inputSchema: { type: 'object' }, databaseUrl: 'postgres://unused', sql: transactionalSql(unsafe) as never, key: () => 'card-1' }],
      authenticate: async () => testApplicationAdmission('principal-1'),
      authorize: async () => false,
      cursorSecret: 'credential-denial-secret-with-at-least-32-characters',
      eventLogPublisher: { publish, async drain() {} },
    });
    const response = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/submit', {
      method: 'POST',
      body: JSON.stringify({ input: {}, commandId: 'command-1', idempotencyKey: 'once' }),
    }));
    expect(response?.status).toBe(403);
    await expect(response?.json()).resolves.toEqual({ error: 'forbidden' });
    expect(publish).not.toHaveBeenCalled();
    expect(unsafe).not.toHaveBeenCalled();
    await gateway.close();
  });

  it('includes admitted context in durable idempotency scope', () => {
    const first = applicationCommandScope('binding', 'Card', 'card-1', 'once', 'a'.repeat(64));
    const second = applicationCommandScope('binding', 'Card', 'card-1', 'once', 'b'.repeat(64));
    expect(first).not.toBe(second);
    expect(first).toMatch(/^sha256:/);
  });

  it('bounds command cursor lifetime at the framework boundary', () => {
    expect(() => createApplicationCommandGateway({
      commands: [],
      authenticate: async () => testApplicationAdmission('user-1'),
      authorize: async () => true,
      cursorSecret: 'a-secure-test-secret-with-at-least-32-characters',
      cursorTtlSeconds: 24 * 60 * 60 + 1,
      eventLogPublisher: { async publish() { throw new Error('unused'); }, async drain() {} },
    })).toThrow(/between 30 seconds and 24 hours/);
  });

  it('reauthorizes the same command identity after restart without weakening its durable intent', async () => {
    let durableAdmission: Record<string, unknown> | undefined;
    let authorizationEvaluation = 0;
    const publish = vi.fn(async (envelope: { readonly id: string }) => ({
      stream: 'commands',
      sequence: 1,
      duplicate: publish.mock.calls.length > 1,
      subject: 'commands',
      messageId: envelope.id,
    }));
    const unsafe = vi.fn(async (statement: string, parameters: readonly unknown[]) => {
      if (statement.includes('pg_advisory_xact_lock')
        || statement.includes('SELECT 1 AS conflict')
        || statement.includes('SELECT scope,')) return [];
      if (statement.includes('INSERT INTO archimancy_command_admissions')) {
        if (durableAdmission) return [];
        durableAdmission = {
          scope: parameters[0],
          command: parameters[1],
          binding_id: parameters[2],
          command_id: parameters[3],
          authorization_receipt: parameters[4],
          intent_key: parameters[5],
          idempotency_key: parameters[6],
        };
        return [{ scope: parameters[0] }];
      }
      if (statement.includes('SELECT command, binding_id, command_id, authorization_receipt')) {
        return durableAdmission ? [durableAdmission] : [];
      }
      if (statement.includes('UPDATE archimancy_command_admissions SET authorization_receipt')) {
        if (durableAdmission) {
          durableAdmission.authorization_receipt = parameters[1];
          durableAdmission.intent_key = parameters[2];
          durableAdmission.idempotency_key = parameters[3];
        }
        return [];
      }
      if (statement.includes('SELECT authorization_receipt')) {
        return durableAdmission ? [{ authorization_receipt: durableAdmission.authorization_receipt }] : [];
      }
      if (statement.includes('archimancy_command_results')) {
        return [{ output: { id: 'card-1', title: 'retained' }, error: null, model_revision: 'revision-retained' }];
      }
      throw new Error(`Unexpected SQL in restart replay fixture: ${statement}`);
    });
    const makeGateway = (principalAdmittedAt: string, authorityRevision = 'authority-1') => {
      const admission = testApplicationAdmission('principal-1', {
        authorityRevision,
        catalogRevision: 'catalog-1',
        trustedContext: { tenant: 'tenant-1' },
      });
      const principal = { ...admission.principal, admittedAt: principalAdmittedAt };
      return createApplicationCommandGateway({
        commands: [{
          id: 'cards.rename.v1',
          application: 'test',
          bindingId: 'Card-cards.rename.v1',
          model: 'Card',
          operationId: 'archimancy://models/Card/operations/rename',
          operationVersion: 'v1',
          inputSchema: {
            type: 'object',
            properties: { cardId: { type: 'string' }, title: { type: 'string' } },
            required: ['cardId', 'title'],
          },
          databaseUrl: 'postgres://unused',
          sql: transactionalSql(unsafe) as never,
          key: input => String(Reflect.get(input, 'cardId')),
        }],
        authenticate: async () => ({ principal, trustedContext: admission.trustedContext }),
        authorizeOperation: async request => {
          authorizationEvaluation++;
          return {
            allowed: true as const,
            receipt: {
              apiVersion: 'archimancy.authorizationReceipt/v1alpha1' as const,
              id: `authorization-${authorizationEvaluation}`,
              application: 'test',
              operationId: 'archimancy://models/Card/operations/rename' as const,
              operationVersion: 'v1',
              catalogRevision: request.principal.catalogRevision,
              authorityRevision: request.principal.authorityRevision,
              principal: { ...request.principal, trustedContextDigest: request.trustedContextDigest },
              trustedContextDigest: request.trustedContextDigest,
              matchedPermissionIds: ['permission:card.rename'],
              matchedGrantIds: ['grant:card.rename'],
              inputDigest: request.inputDigest,
              target: { kind: 'target' as const, model: 'Card', identity: { id: request.targetKey } },
              scopeEvidence: [],
              audience: 'test',
              transport: 'http' as const,
              admittedAt: `2026-09-08T00:00:0${authorizationEvaluation}.000Z`,
            },
          };
        },
        revalidateOperation: async () => ({ allowed: true }),
        cursorSecret: 'restart-replay-secret-with-at-least-32-characters',
        eventLogPublisher: { publish, async drain() {} },
      });
    };
    const request = () => new Request('https://catalog.test/commands/cards.rename.v1/submit', {
      method: 'POST',
      body: JSON.stringify({
        input: { cardId: 'card-1', title: 'retained' },
        commandId: 'command-retained',
        idempotencyKey: 'rename-once',
      }),
    });
    const submitAndRead = async (gateway: ReturnType<typeof makeGateway>) => {
      const submitted = await gateway.handle(request());
      expect(submitted?.status).toBe(202);
      const submission = await submitted?.json() as { readonly progressCursor: string };
      const progress = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/progress', {
        method: 'POST',
        body: JSON.stringify({ cursor: submission.progressCursor }),
      }));
      expect(progress?.status).toBe(200);
      await expect(progress?.json()).resolves.toMatchObject({
        commandId: 'command-retained',
        durableResult: 'succeeded',
        output: { id: 'card-1', title: 'retained' },
        modelRevision: 'revision-retained',
      });
    };

    const beforeRestart = makeGateway('2026-09-08T00:00:00.000Z');
    await submitAndRead(beforeRestart);
    await beforeRestart.close();
    const afterRestart = makeGateway('2026-09-08T00:01:00.000Z');
    await submitAndRead(afterRestart);
    await afterRestart.close();

    const changedAuthority = makeGateway('2026-09-08T00:02:00.000Z', 'authority-2');
    const conflict = await changedAuthority.handle(request());
    expect(conflict?.status).toBe(409);
    await expect(conflict?.json()).resolves.toEqual({ error: 'admission_conflict' });
    await changedAuthority.close();

    expect(authorizationEvaluation).toBe(3);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(durableAdmission).toMatchObject({
      command_id: 'command-retained',
      authorization_receipt: expect.objectContaining({
        id: 'authorization-2',
        admittedAt: '2026-09-08T00:00:02.000Z',
        principal: expect.objectContaining({ admittedAt: '2026-09-08T00:01:00.000Z' }),
      }),
    });
  });

  it('captures the active bounded telemetry carrier into the durable command envelope', async () => {
    const producer = createApplicationTelemetryEnvelopeV1({
      traceparent: '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01',
      identity: {
        application: 'catalog',
        environment: 'test',
        target: 'local',
        operation: 'http.command.cards.rename.v1',
        execution: 'http:command-telemetry',
        attempt: 1,
      },
    });
    const metrics: Array<{ readonly name: string; readonly attributes?: Readonly<Record<string, string | number | boolean>> }> = [];
    const runtime: ApplicationTelemetryRuntime = {
      async run(_boundary, execute) { return execute(); },
      log() {},
      count(name, _value, attributes) { metrics.push({ name, ...(attributes ? { attributes } : {}) }); },
      record() {},
      capture() { return producer; },
    };
    const dispose = installApplicationTelemetryRuntimeResolver(() => runtime);
    const publish = vi.fn(async () => ({
      stream: 'events',
      sequence: 1,
      duplicate: false,
      subject: 'command',
      messageId: 'command-telemetry',
    }));
    const gateway = createApplicationCommandGateway({
      commands: [{
        id: 'cards.rename.v1',
        bindingId: 'Card-cards.rename.v1',
        model: 'Card',
        inputSchema: {
          type: 'object',
          properties: { cardId: { type: 'string' } },
          required: ['cardId'],
        },
        databaseUrl: 'postgres://unused',
        key: (input) => String(Reflect.get(input, 'cardId')),
      }],
      authenticate: async () => testApplicationAdmission('user-1'),
      authorize: async () => true,
      cursorSecret: 'a-secure-test-secret-with-at-least-32-characters',
      eventLogPublisher: { publish, async drain() {} },
    });
    try {
      const response = await gateway.handle(new Request(
        'https://catalog.test/commands/cards.rename.v1/submit',
        {
          method: 'POST',
          body: JSON.stringify({
            input: { cardId: 'card-1' },
            commandId: 'command-telemetry',
            idempotencyKey: 'rename-once',
          }),
        },
      ));
      expect(response?.status).toBe(202);
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({ telemetry: producer }),
        'commands',
      );
      expect(metrics).toContainEqual({
        name: 'archimancy.runtime.integrity.envelope',
        attributes: {
          'archimancy.runtime.integrity.purpose': 'archimancy.command-cursor/v1',
          'archimancy.runtime.integrity.format': 'legacy',
          'archimancy.runtime.integrity.operation': 'sign',
          'archimancy.runtime.integrity.result': 'accepted',
        },
      });
    } finally {
      await gateway.close();
      dispose();
    }
  });

  it('executes signed MCP placement invocations through the durable command processor', async () => {
    const publish = vi.fn(async () => ({
      stream: 'events',
      sequence: 1,
      duplicate: false,
      subject: 'command',
      messageId: 'internal',
    }));
    let result: { readonly output: unknown; readonly error: unknown } = { output: { changed: true }, error: null };
    const unsafe = vi.fn(async (statement: string, parameters: readonly unknown[]) => {
      if (statement.includes('INSERT INTO archimancy_command_admissions')) {
        return [{ scope: parameters[0] }];
      }
      if (statement.includes('SELECT command, binding_id, command_id, authorization_receipt')) return [];
      if (statement.includes('archimancy_command_results')) {
        return [result];
      }
      if (statement.includes('AS context_digest')) return [];
      if (statement.includes('pg_advisory_xact_lock') || statement.includes('intent_key = $1')) return [];
      throw new Error(`Unexpected SQL in internal command fixture: ${statement}`);
    });
    const principal = testApplicationPrincipal('agent-1', {
      authorityRevision: 'authority-1',
      catalogRevision: 'catalog-1',
      trustedContext: { organizationId: 'organization-1' },
    });
    const receipt = {
      apiVersion: 'archimancy.authorizationReceipt/v1alpha1' as const,
      application: 'chirp',
      id: 'receipt-internal-1',
      operationId: 'archimancy://models/Card/operations/rename' as const,
      operationVersion: 'v1',
      catalogRevision: principal.catalogRevision,
      authorityRevision: principal.authorityRevision,
      principal,
      trustedContextDigest: principal.trustedContextDigest,
      matchedPermissionIds: ['permission:card.rename'],
      matchedGrantIds: [],
      inputDigest: 'sha256:5d6004c889ff35626448876a306db680acceceae6ef1f887c2b121c4fea99034',
      target: { kind: 'all' as const },
      scopeEvidence: [],
      audience: 'https://chirp.example.test/mcp',
      transport: 'mcp' as const,
      admittedAt: '2026-07-30T12:00:00.000Z',
    };
    const gateway = createApplicationCommandGateway({
      commands: [{
        id: 'cards.rename.v1',
        application: 'chirp',
        bindingId: 'Card-cards.rename.v1',
        model: 'Card',
        operationId: receipt.operationId,
        operationVersion: 'v1',
        inputSchema: {
          type: 'object',
          properties: { cardId: { type: 'string' } },
          required: ['cardId'],
          additionalProperties: false,
        },
        databaseUrl: 'postgres://unused',
        sql: transactionalSql(unsafe) as never,
        key: (input) => String(Reflect.get(input, 'cardId')),
      }],
      authenticate: async () => {
        throw new Error('Internal invocation must not call public authentication.');
      },
      authorizeOperation: async () => {
        throw new Error('Internal invocation must use the signed receipt.');
      },
      revalidateOperation: async () => ({ allowed: true }),
      cursorSecret: 'a-secure-test-secret-with-at-least-32-characters',
      eventLogPublisher: { publish, async drain() {} },
      now: () => new Date('2026-07-30T12:00:00.000Z'),
    });
    const input = { cardId: 'card-1' };
    const context = withApplicationAdmissionExecutionV1(
      createApplicationAdmissionContextV1({
        admission: {
          principal,
          trustedContext: { organizationId: 'organization-1' },
        },
        operation: { id: receipt.operationId, transport: 'mcp' },
        correlationId: 'internal-1',
      }),
      {
        causationId: 'internal-1',
        deadline: '2026-07-30T12:00:30.000Z',
        authorizationReceipt: receipt,
        delivery: {
          id: 'internal-1',
          source: 'archimancy://internal-operation/mcpServer.public',
        },
      },
    );
    const invocation = {
      apiVersion: 'archimancy.internalOperation/v1alpha1' as const,
      id: 'internal-1',
      operationId: receipt.operationId,
      operationVersion: 'v1',
      inputDigest: receipt.inputDigest,
      audience: receipt.audience,
      source: {
        transport: 'mcp' as const,
        workloadId: 'mcpServer.public',
      },
      context,
      admission: {
        principal,
        trustedContext: { organizationId: 'organization-1' },
      },
      authorizationReceipt: receipt,
      idempotencyKey: 'rename-once',
      issuedAt: '2026-07-30T12:00:00.000Z',
      expiresAt: '2026-07-30T12:00:30.000Z',
    };

    await expect(gateway.invoke({
      operationId: receipt.operationId,
      input,
      invocation,
    })).resolves.toEqual({ changed: true });
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      id: expect.stringMatching(/^internal-[a-f0-9]{64}$/),
      correlationId: expect.stringMatching(/^internal-[a-f0-9]{64}$/),
      authorizationReceipt: receipt,
      routing: expect.objectContaining({
        binding: 'Card-cards.rename.v1',
        idempotencyKey: 'rename-once',
      }),
    }), 'commands');
    expect(unsafe).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO archimancy_command_admissions'),
      expect.arrayContaining([
        expect.stringMatching(/^sha256:/),
        'cards.rename.v1',
        'Card-cards.rename.v1',
        expect.stringMatching(/^internal-[a-f0-9]{64}$/),
      ]),
    );

    // A durable rejection that carries a declared client error is answered as that error: its status, code and
    // notice, never the stored message.
    result = { output: null, error: { name: 'policyRejected', payload: {
      message: 'sample.refused: internal detail', status: 422, code: 'sample.refused', notice: 'The sample was refused.',
    } } };
    const declared = await gateway.invoke({ operationId: receipt.operationId, input, invocation }).catch(error => error);
    expect(applicationRequestErrorResponse(declared)).toEqual({ status: 422, code: 'sample.refused', notice: 'The sample was refused.' });
    // A rejection without one stays an internal error.
    result = { output: null, error: { name: 'policyRejected', payload: { message: 'internal detail' } } };
    const undeclared = await gateway.invoke({ operationId: receipt.operationId, input, invocation }).catch(error => error);
    expect(applicationRequestErrorResponse(undeclared)).toBeUndefined();
    expect(String(undeclared)).toContain('was rejected with policyRejected');
    await gateway.close();
  });

  it('reports redacted internal failures while preserving the public error boundary', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const gateway = createApplicationCommandGateway({
      commands: [{ id: 'cards.rename.v1', bindingId: 'Card-cards.rename.v1', model: 'Card', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, databaseUrl: 'postgres://unused', key: (input) => String(Reflect.get(input, 'id')) }],
      authenticate: async () => testApplicationAdmission('principal-1', { authorityRevision: 'policy-v1', trustedContext: { tenant: 'tenant-1' } }),
      authorize: async () => true,
      cursorSecret: '01234567890123456789012345678901',
      eventLogPublisher: {
        publish: async () => { throw new Error('upstream details'); },
        drain: async () => undefined,
      },
    });
    try {
      const response = await gateway.handle(new Request('http://gateway/commands/cards.rename.v1/submit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ input: { id: 'card-1' }, commandId: 'command-1', idempotencyKey: 'idempotency-1' }),
      }));
      expect(response?.status).toBe(500);
      await expect(response?.json()).resolves.toEqual({ error: 'internal_error' });
      expect(error).toHaveBeenCalledWith(JSON.stringify({
        event: 'archimancy-command-gateway-error',
        command: 'cards.rename.v1',
        operation: 'submit',
        error: { name: 'Error', message: 'upstream details' },
      }));
    } finally {
      error.mockRestore();
      await gateway.close();
    }
  });

  it('separates transport acknowledgement from durable result and scopes opaque progress to admission', async () => {
    const contextSecret = 'an-application-wide-context-secret-with-32-characters';
    const observations: unknown[] = [];
    const publish = vi.fn(async () => ({ stream: 'ARCHIMANCY_EVENTS', sequence: 1, duplicate: false, subject: 'archimancy.commands.cards.rename.v1.card-1', messageId: 'command-1' }));
    const unsafe = vi.fn(async () => [{ output: { changed: true }, error: null, model_revision: 'revision-2' }]);
    const gateway = createApplicationCommandGateway({
      commands: [{ id: 'cards.rename.v1', bindingId: 'Card-cards.rename.v1', model: 'Card', inputSchema: { type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] }, databaseUrl: 'postgres://unused', sql: transactionalSql(unsafe) as never, key: (input, context) => {
        expect(context).toMatchObject({ principal: { id: 'user-1' }, authorizationVersion: 'membership-2', trustedContext: { organizationId: 'organization-1' } });
        return Reflect.get(input, 'cardId');
      } }],
      authenticate: async () => testApplicationAdmission('user-1', { authorityRevision: 'membership-2', trustedContext: { organizationId: 'organization-1' } }),
      authorize: async ({ principal }) => principal.id === 'user-1',
      cursorSecret: 'a-secure-test-secret-with-at-least-32-characters',
      contextSecret,
      eventLogPublisher: { publish, async drain() {} },
      now: () => new Date('2026-07-15T00:00:00.000Z'),
      observeAdmission: (observation) => { observations.push(observation); },
    });
    const submissionResponse = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/submit', { method: 'POST', body: JSON.stringify({ input: { cardId: 'card-1' }, commandId: 'command-1', idempotencyKey: 'rename-once' }) }));
    expect(submissionResponse?.status).toBe(202);
    const submission = await submissionResponse?.json() as { readonly progressCursor: string; readonly durableResult: string };
    expect(submission.durableResult).toBe('pending');
    expect(observations).toContainEqual({
      apiVersion: 'archimancy.admission-observation/v1',
      state: 'admitted',
      boundary: 'request',
      admissionVersion: 'archimancy.admission/v1',
      transport: 'http',
      compatibilityPath: 'canonical',
    });
    expect(submission.progressCursor).not.toContain('organization-1');
    const cursorBody = JSON.parse(Buffer.from(submission.progressCursor.split('.')[0] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
    const [encodedBody, encodedSignature] = submission.progressCursor.split('.');
    expect(encodedSignature).toBe(
      createHmac('sha256', 'a-secure-test-secret-with-at-least-32-characters')
        .update(encodedBody ?? '')
        .digest('base64url'),
    );
    expect(cursorBody).toMatchObject({ version: 2, command: 'cards.rename.v1', durableScope: expect.stringMatching(/^sha256:/) });
    expect(cursorBody).not.toHaveProperty('principalId');
    expect(cursorBody).not.toHaveProperty('authorizationVersion');
    expect(cursorBody).not.toHaveProperty('contextDigest');
    expect(cursorBody).not.toHaveProperty('targetKey');
    expect(JSON.stringify(cursorBody)).not.toContain('user-1');
    expect(JSON.stringify(cursorBody)).not.toContain('membership-2');
    expect(JSON.stringify(cursorBody)).not.toContain('organization-1');
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      id: 'command-1',
      routing: { binding: 'Card-cards.rename.v1', targetKey: 'card-1', idempotencyKey: 'rename-once' },
      trustedContext: expect.objectContaining({
        values: expect.objectContaining({ organizationId: 'organization-1' }),
        digest: expect.stringMatching(/^[a-f0-9]{64}$/),
        changeScopes: expect.objectContaining({
          global: expect.stringMatching(/^[a-f0-9]{64}$/),
          'context:organizationId': expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
      }),
    }), 'commands');
    const published = (publish.mock.calls as unknown as readonly (readonly [unknown])[])[0]?.[0] as unknown as {
      readonly trustedContext?: {
        readonly values: Readonly<Record<string, never>>;
        readonly changeScopes?: Readonly<Record<string, string>>;
      };
    };
    expect(applicationCommandPrincipal(published.trustedContext)).toEqual(
      testApplicationPrincipal('user-1', {
        authorityRevision: 'membership-2',
        trustedContext: { organizationId: 'organization-1' },
      }),
    );
    expect(applicationCommandTrustedContext(published.trustedContext)).toEqual({ organizationId: 'organization-1' });
    expect(JSON.stringify(published.trustedContext?.changeScopes)).not.toContain('organization-1');
    expect(JSON.stringify(published.trustedContext?.changeScopes)).not.toContain('user-1');
    expect(published.trustedContext?.changeScopes?.global).toBe(
      applicationRelationalChangeScopes({
        values: {},
        digestSecret: contextSecret,
      }).global,
    );

    const progressResponse = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/progress', { method: 'POST', body: JSON.stringify({ cursor: submission.progressCursor }) }));
    await expect(progressResponse?.json()).resolves.toMatchObject({ durableResult: 'succeeded', output: { changed: true }, modelRevision: 'revision-2', reconciliation: 'ready' });
    const issuedAt = Date.parse('2026-07-15T00:00:00.000Z');
    const v1Codec = createSignedEnvelopeCodec({
      purpose: 'archimancy.command-cursor/v1',
      keys: staticSignedEnvelopeKeyProvider({
        current: {
          id: 'command-cursor-current',
          key: signedEnvelopeUtf8Key('a-secure-test-secret-with-at-least-32-characters'),
        },
      }),
      now: () => issuedAt,
      maximumLifetimeMs: 15 * 60_000,
      validatePayload(value) { return value; },
    });
    const v1Cursor = await v1Codec.sign(canonicalJsonV1Value(cursorBody), {
      issuedAt,
      expiresAt: Number(cursorBody.expiresAt),
    });
    const v1Progress = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/progress', { method: 'POST', body: JSON.stringify({ cursor: v1Cursor }) }));
    await expect(v1Progress?.json()).resolves.toMatchObject({ durableResult: 'succeeded', output: { changed: true } });
    expect(unsafe).toHaveBeenCalledWith(expect.stringContaining('archimancy_command_results'), [expect.stringMatching(/^sha256:/)]);
    await gateway.close();
  });

  it('ends progress polling with a redacted terminal processing failure instead of a domain rejection', async () => {
    const unsafe = vi.fn(async () => [{
      output: null,
      error: { name: 'internalFailure', payload: { code: 'processing_failed', attempts: 5, detail: 'must-not-leak' } },
      model_revision: 'terminal-revision',
    }]);
    const gateway = createApplicationCommandGateway({
      commands: [{ id: 'cards.rename.v1', bindingId: 'Card-cards.rename.v1', model: 'Card', inputSchema: { type: 'object' }, databaseUrl: 'postgres://unused', sql: transactionalSql(unsafe) as never, key: () => 'card-1' }],
      authenticate: async () => testApplicationAdmission('user-1', { authorityRevision: 'membership-1' }),
      authorize: async () => true,
      cursorSecret: 'a-secure-test-secret-with-at-least-32-characters',
      eventLogPublisher: { async publish() { return { stream: 'events', sequence: 1, duplicate: false, subject: 'command', messageId: 'terminal-1' }; }, async drain() {} },
    });
    const submitted = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/submit', { method: 'POST', body: JSON.stringify({ input: {}, commandId: 'terminal-1', idempotencyKey: 'terminal-1' }) }));
    const cursor = Reflect.get(await submitted?.json(), 'progressCursor');
    const response = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/progress', { method: 'POST', body: JSON.stringify({ cursor }) }));
    const body = await response?.json();
    expect(body).toEqual(expect.objectContaining({
      durableResult: 'failed',
      failure: { code: 'processing_failed', attempts: 5 },
      reconciliation: 'failed',
      modelRevision: 'terminal-revision',
    }));
    expect(JSON.stringify(body)).not.toContain('must-not-leak');
    await gateway.close();
  });

  it('persists canonical operation authorization and reconciles a lost acknowledgement without republishing', async () => {
    const publish = vi.fn(async () => ({
      stream: 'events',
      sequence: 1,
      duplicate: false,
      subject: 'command',
      messageId: 'command-authorized',
    }));
    const principalContract = {
      id: 'principal:user-1',
      identity: { id: 'identity:user-1', kind: 'human' as const, issuer: 'test', subject: 'user-1' },
      kind: 'human' as const,
      authenticationMethod: 'test',
      audience: ['chirp'],
      trustedContextDigest: 'replaced-by-admission',
      catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1',
      admittedAt: '2026-07-29T00:00:00.000Z',
    };
    let durableReceipt: unknown;
    let durableScope: string | undefined;
    let durableIdempotencyKey: string | undefined;
    const unsafe = vi.fn(async (statement: string, parameters: readonly unknown[]) => {
      if (statement.includes('INSERT INTO archimancy_command_admissions')) {
        durableScope = String(parameters[0]);
        durableIdempotencyKey = String(parameters[6]);
        durableReceipt = typeof parameters[4] === 'string'
          ? JSON.parse(parameters[4])
          : parameters[4];
        return [{ scope: parameters[0] }];
      }
      if (statement.includes('SELECT command, binding_id, command_id, authorization_receipt')) {
        return durableScope === parameters[0]
          ? [{ command: 'cards.rename.v1', binding_id: 'Card-cards.rename.v1', command_id: 'command-authorized', authorization_receipt: durableReceipt, idempotency_key: durableIdempotencyKey }]
          : [];
      }
      if (statement.includes('UPDATE archimancy_command_admissions SET authorization_receipt')) return [];
      if (statement.includes('SELECT scope FROM archimancy_command_admissions')) {
        return parameters[2] === 'command-authorized' && parameters[3] === durableIdempotencyKey && durableScope
          ? [{ scope: durableScope }]
          : [];
      }
      if (statement.includes('SELECT authorization_receipt')) {
        // Compatibility fixture for the brief v0.7 development encoding that
        // stored the receipt as a JSON string scalar.
        return [{ authorization_receipt: JSON.stringify(durableReceipt) }];
      }
      if (statement.includes('archimancy_command_results')) {
        return [{ output: { changed: true }, error: null, model_revision: 'revision-2' }];
      }
      if (statement.includes('AS context_digest')) return [];
      if (statement.includes('pg_advisory_xact_lock') || statement.includes('intent_key = $1')) return [];
      throw new Error(`Unexpected SQL in command gateway fixture: ${statement}`);
    });
    let resultReadAllowed = true;
    let currentAuthorityRevision = 'authority-1';
    let currentTrustedContext: Readonly<Record<string, string>> = {
      organizationId: 'organization-1',
    };
    const authorizeOperation = vi.fn(async (request: Parameters<NonNullable<Parameters<typeof createApplicationCommandGateway>[0]['authorizeOperation']>>[0]) => ({
      allowed: true as const,
      receipt: {
        apiVersion: 'archimancy.authorizationReceipt/v1alpha1' as const,
        application: 'test',
        id: 'receipt-1',
        operationId: 'archimancy://models/Card/operations/rename' as const,
        operationVersion: 'v1',
        catalogRevision: request.principal.catalogRevision,
        authorityRevision: request.principal.authorityRevision,
        principal: { ...request.principal, trustedContextDigest: request.trustedContextDigest },
        trustedContextDigest: request.trustedContextDigest,
        matchedPermissionIds: ['permission:card.rename'],
        matchedGrantIds: ['grant:card.rename'],
        inputDigest: request.inputDigest,
        target: { kind: 'target' as const, model: 'Card', identity: { id: request.targetKey } },
        scopeEvidence: [],
        audience: 'chirp',
        transport: 'http' as const,
        admittedAt: '2026-07-29T00:00:00.000Z',
      },
    }));
    const revalidateOperation = vi.fn(async () => resultReadAllowed
      ? { allowed: true as const }
      : { allowed: false as const, code: 'AUTHORITY_REVOKED', message: 'revoked' });
    const gateway = createApplicationCommandGateway({
      commands: [{
        id: 'cards.rename.v1',
        bindingId: 'Card-cards.rename.v1',
        model: 'Card',
        operationId: 'archimancy://models/Card/operations/rename',
        operationVersion: 'v1',
        inputSchema: { type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] },
        databaseUrl: 'postgres://unused',
        sql: transactionalSql(unsafe) as never,
        key: (input) => String(Reflect.get(input, 'cardId')),
        idempotencyKey: () => 'server-derived-rename-once',
      }],
      authenticate: async () => ({
        principal: {
          ...principalContract,
          // The identity provider and operation authority intentionally expose
          // different revisions. Identity-scoped capability verification must
          // receive this admission revision.
          authorityRevision: 'identity-admission-7',
        },
        trustedContext: currentTrustedContext,
      }),
      admitPrincipal: async () => ({
        ...principalContract,
        authorityRevision: currentAuthorityRevision,
      }),
      authorizeOperation,
      revalidateOperation,
      cursorSecret: 'a-secure-test-secret-with-at-least-32-characters',
      eventLogPublisher: { publish, async drain() {} },
    });

    const response = await gateway.handle(new Request('https://catalog.test/commands/cards.rename.v1/submit', {
      method: 'POST',
      headers: {
        'x-request-id': 'command-request-1',
        traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      },
      body: JSON.stringify({
        input: { cardId: 'card-1' },
        commandId: 'command-authorized',
        idempotencyKey: 'rename-once',
      }),
    }));

    expect(response?.status).toBe(202);
    expect(authorizeOperation).toHaveBeenCalledWith(expect.objectContaining({
      admission: expect.objectContaining({
        correlationId: 'command-authorized',
        operation: { id: 'archimancy://models/Card/operations/rename', transport: 'http' },
        trace: { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' },
      }),
      authorizationVersion: 'identity-admission-7',
      principal: expect.objectContaining({ authorityRevision: 'authority-1' }),
    }));
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      routing: expect.objectContaining({ idempotencyKey: 'server-derived-rename-once' }),
      authorizationReceipt: expect.objectContaining({
        id: 'receipt-1',
        operationId: 'archimancy://models/Card/operations/rename',
        trustedContextDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    }), 'commands');
    const submission = await response?.json() as { readonly progressCursor: string };
    const cursorBody = JSON.parse(
      Buffer.from(submission.progressCursor.split('.')[0] ?? '', 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    expect(cursorBody).toMatchObject({
      version: 3,
      operationId: 'archimancy://models/Card/operations/rename',
      operationVersion: 'v1',
      catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1',
      receiptBinding: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    expect(JSON.stringify(cursorBody)).not.toContain('principal:user-1');
    expect(JSON.stringify(cursorBody)).not.toContain('receipt-1');

    // Treat the 202 response above as lost. Point reconciliation uses only the
    // retained command identity and idempotency key and never republishes.
    const reconciled = await gateway.handle(new Request(
      'https://catalog.test/commands/cards.rename.v1/reconcile',
      {
        method: 'POST',
        body: JSON.stringify({
          commandId: 'command-authorized',
          idempotencyKey: 'rename-once',
        }),
      },
    ));
    expect(reconciled?.status).toBe(200);
    await expect(reconciled?.json()).resolves.toMatchObject({
      commandId: 'command-authorized',
      durableResult: 'succeeded',
      output: { changed: true },
      modelRevision: 'revision-2',
      reconciliation: 'ready',
      progressCursor: expect.any(String),
    });
    expect(publish).toHaveBeenCalledTimes(1);

    // Authorization itself may append an audit event, advancing the authority
    // revision before the first poll. The receipt remains bound to the issuing
    // revision and must be revalidated rather than rejected as a malformed
    // cursor.
    currentAuthorityRevision = 'authority-2';
    currentTrustedContext = {};
    const progress = await gateway.handle(new Request(
      'https://catalog.test/commands/cards.rename.v1/progress',
      { method: 'POST', body: JSON.stringify({ cursor: submission.progressCursor }) },
    ));
    expect(progress?.status).toBe(200);
    await expect(progress?.json()).resolves.toMatchObject({
      durableResult: 'succeeded',
      output: { changed: true },
    });
    expect(revalidateOperation).toHaveBeenCalledWith(expect.objectContaining({
      boundary: 'result-read',
      receipt: expect.objectContaining({ id: 'receipt-1' }),
      trustedContextDigest: Reflect.get(
        durableReceipt as object,
        'trustedContextDigest',
      ),
      principal: expect.objectContaining({
        id: 'principal:user-1',
        authorityRevision: 'authority-2',
      }),
    }));

    resultReadAllowed = false;
    const deniedProgress = await gateway.handle(new Request(
      'https://catalog.test/commands/cards.rename.v1/progress',
      { method: 'POST', body: JSON.stringify({ cursor: submission.progressCursor }) },
    ));
    expect(deniedProgress?.status).toBe(403);
    await expect(deniedProgress?.json()).resolves.toEqual({
      error: 'forbidden',
      code: 'AUTHORITY_REVOKED',
    });
    await gateway.close();
  });

  it('supports decoupling EventLog verification from database readiness via ready({ includeEventLog: false })', async () => {
    const unsafe = vi.fn(async () => [{ archimancy_ready: 1 }]);
    const verify = vi.fn(async () => { throw new Error('connect ECONNREFUSED'); });
    const gateway = createApplicationCommandGateway({
      commands: [{ id: 'cards.rename.v1', bindingId: 'Card-cards.rename.v1', model: 'Card', inputSchema: { type: 'object' }, databaseUrl: 'postgres://unused', sql: transactionalSql(unsafe) as never, key: () => 'card-1' }],
      authenticate: async () => testApplicationAdmission('user-1', { authorityRevision: 'membership-1' }),
      authorize: async () => true,
      cursorSecret: 'a-secure-test-secret-with-at-least-32-characters',
      eventLogPublisher: {
        verify,
        async publish() { return { stream: 'events', sequence: 1, duplicate: false, subject: 'command', messageId: 'ready-1' }; },
        async drain() {},
      },
    });

    // Default ready() still verifies the EventLog publisher.
    await expect(gateway.ready()).rejects.toThrow('connect ECONNREFUSED');
    expect(verify).toHaveBeenCalledTimes(1);

    // ready({ includeEventLog: false }) skips EventLog verification while still probing command databases.
    await expect(gateway.ready({ includeEventLog: false })).resolves.toBeUndefined();
    expect(verify).toHaveBeenCalledTimes(1);
    expect(unsafe).toHaveBeenCalledWith('SELECT 1 AS archimancy_ready');

    await gateway.close();
  });
});
