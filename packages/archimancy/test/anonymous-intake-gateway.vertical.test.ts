// typecast-file-boundary: test doubles model the untyped PostgreSQL boundary and a hand-built operation catalog.
// Anonymous intake commands (0aj) at the command gateway: same-origin transport, bounded body, client key,
// per-pseudonym rate limit, canonical anonymous receipts, and no address or pseudonym in anything persisted.
import { createApplicationCommandGateway } from '@archimancy/archimancy';
import { type ApplicationOperationCatalog, type ApplicationOperationDescriptor, isApplicationAnonymousIntakePrincipal } from '@archimancy/core';
import { ApplicationAuthorityService, InMemoryApplicationAuthorityRepository } from '@archimancy/operations';
import { describe, expect, it } from 'vitest';
import { applicationClientAddressHeaderName, createApplicationAnonymousIntakeLimiter } from '../src/anonymous-intake-admission.js';
import { sameDurableCommandAuthorizationEvidence } from '../src/command-authorization-admission.js';

const operationId = 'archimancy://models/Intake/operations/create';
const operation = {
  apiVersion: 'archimancy.operation/v1alpha1', id: operationId, version: 'v1', name: 'create', kind: 'model.create',
  input: {}, output: {}, errors: {},
  authority: { classification: 'public', anonymousAccess: true, grantable: false, delegable: false,
    checks: ['admission', 'enqueue', 'execution', 'pre-commit', 'result-read'], defaultScope: { kind: 'all' } },
  transports: [{ id: 'intake.create.v1', transport: 'event', server: 'application-command-gateway' }],
  placement: { nodeId: 'commandHandler.intake', runtime: 'command-processor' },
} as unknown as ApplicationOperationDescriptor;
const catalog = { apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'neutral-intake', revision: 'catalog-1',
  digest: 'digest-1', state: 'active', operations: [operation] } as ApplicationOperationCatalog;
const address = '203.0.113.7';
const key = 'k7Hq2mVx9sTnLp4RwZ8cYe';

function fixture(limits = { perPseudonym: 2, windowMs: 60_000, maximumPseudonyms: 3, saltRotationMs: 86_400_000 }, activeCatalog = catalog) {
  const statements: { readonly statement: string; readonly parameters: readonly unknown[] }[] = [];
  const unsafe = async (statement: string, parameters: readonly unknown[] = []) => {
    statements.push({ statement, parameters });
    return statement.includes('INSERT INTO archimancy_command_admissions') ? [{ scope: parameters[0] }] : [];
  };
  const sql = { unsafe, begin: async <T>(work: (transaction: { unsafe: typeof unsafe; json(value: unknown): unknown }) => Promise<T>) =>
    work({ unsafe, json: value => JSON.stringify(value) }), async end() {} };
  const envelopes: Record<string, unknown>[] = [];
  const authority = new ApplicationAuthorityService(new InMemoryApplicationAuthorityRepository());
  const gateway = createApplicationCommandGateway({
    commands: [{ id: 'intake.create.v1', application: 'neutral-intake', bindingId: 'Intake-intake.create.v1', model: 'Intake', operationId,
      operationVersion: 'v1', databaseUrl: 'postgres://unused', sql: sql as never, anonymous: true,
      inputSchema: { type: 'object', properties: { id: { type: 'string' }, note: { type: 'string' } }, required: ['id'], additionalProperties: false },
      key: input => String(Reflect.get(input, 'id')) }],
    authenticate: async () => undefined,
    authorizeOperation: async ({ principal, command, input: _input, commandId, targetKey, targetDigest, trustedContextDigest, inputDigest }) => {
      if (!isApplicationAnonymousIntakePrincipal(principal)) return { allowed: false, code: 'AUTHORIZATION_NO_GRANT', message: 'signed-in path not under test' };
      const receipt = await authority.authorizeAnonymousIntake({ application: 'neutral-intake', catalog: activeCatalog, operation, principal,
        target: { kind: 'target', model: command.model, identity: { key: targetKey } }, audience: 'gateway.public', transport: 'http',
        inputDigest, trustedContextDigest, commandId, targetDigest });
      return receipt ? { allowed: true, receipt } : { allowed: false, code: 'AUTHORIZATION_NO_GRANT', message: 'refused' };
    },
    revalidateOperation: async () => ({ allowed: true }),
    releaseOperation: async () => undefined,
    anonymous: {
      credentialAbsent: request => !request.headers.has('authorization'),
      admit: ({ trustedContextDigest }) => authority.admitAnonymousIntake({ catalog: activeCatalog, operationId, audience: 'gateway.public', trustedContextDigest }),
      limiter: createApplicationAnonymousIntakeLimiter(limits),
    },
    cursorSecret: 'anonymous-intake-cursor-secret-with-32-characters',
    eventLogPublisher: { async publish(envelope) { envelopes.push(envelope as unknown as Record<string, unknown>); return { stream: 'commands', sequence: envelopes.length, duplicate: false, subject: 'command', messageId: String(envelopes.length) }; }, async drain() {} },
  });
  const request = (options: { readonly from?: string | null; readonly id?: string; readonly commandId?: string; readonly headers?: Record<string, string>;
    readonly operation?: string; readonly body?: string; readonly note?: string } = {}) => {
    const id = options.id ?? key;
    const headers: Record<string, string> = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors',
      'sec-fetch-dest': 'empty', origin: 'https://intake.test', ...(options.from === null ? {} : { [applicationClientAddressHeaderName]: options.from ?? address }),
      ...options.headers };
    return gateway.handle(new Request(`https://intake.test/commands/intake.create.v1/${options.operation ?? 'submit'}`, { method: 'POST', headers,
      body: options.body ?? JSON.stringify({ input: { id, ...(options.note ? { note: options.note } : {}) }, commandId: options.commandId ?? id, idempotencyKey: id }) }));
  };
  return { gateway, request, envelopes, statements, authority };
}

describe('anonymous intake gateway', () => {
  it('admits a same-origin submission with a canonical anonymous receipt and never persists the client address', async () => {
    const { request, envelopes, statements } = fixture();
    const response = await request();
    expect(response?.status, await response?.clone().text()).toBe(202);
    expect(envelopes).toHaveLength(1);
    const receipt = envelopes[0]?.authorizationReceipt as Record<string, unknown> & { principal: Record<string, unknown> };
    expect(receipt.principal).toMatchObject({ kind: 'anonymous', id: `anonymous:${operationId}`, intakeOperationId: operationId });
    expect(isApplicationAnonymousIntakePrincipal(receipt.principal)).toBe(true);
    expect(receipt).toMatchObject({ operationId, matchedGrantIds: [], matchedPermissionIds: [], transport: 'http' });
    const persisted = JSON.stringify([envelopes, statements]);
    expect(persisted).not.toContain(address);
    expect(persisted).not.toContain(applicationClientAddressHeaderName);
  });

  it('replays the same key and input with the same durable evidence, and conflicts on different input', async () => {
    const { request, envelopes } = fixture();
    expect((await request())?.status).toBe(202);
    expect((await request())?.status).toBe(202);
    const [first, second] = envelopes as { routing: unknown; authorizationReceipt: unknown }[];
    expect(second?.routing).toEqual(first?.routing);
    expect(sameDurableCommandAuthorizationEvidence(first?.authorizationReceipt, second?.authorizationReceipt)).toBe(true);
    expect((await request({ note: 'changed', from: '203.0.113.8' }))?.status).toBe(202);
    expect(sameDurableCommandAuthorizationEvidence(first?.authorizationReceipt, envelopes[2]?.authorizationReceipt)).toBe(false);
  });

  it('limits submissions per pseudonym and refuses new callers when the table is full', async () => {
    const { request, envelopes } = fixture();
    const statuses = async (from: string, count: number) => {
      const result: (number | undefined)[] = [];
      for (let index = 0; index < count; index += 1) result.push((await request({ from, id: `${key}${from.replaceAll('.', '')}${index}` }))?.status);
      return result;
    };
    expect(await statuses('198.51.100.1', 3)).toEqual([202, 202, 429]);
    // Another address has its own budget.
    expect(await statuses('198.51.100.2', 1)).toEqual([202]);
    expect(await statuses('198.51.100.3', 1)).toEqual([202]);
    const full = await request({ from: '198.51.100.4', id: `${key}full` });
    expect(full?.status).toBe(429);
    expect(full?.headers.get('retry-after')).toBe('60');
    expect(envelopes).toHaveLength(4);
  });

  it.each([
    ['no Fetch Metadata', { headers: { 'sec-fetch-site': '' } }, 403, 'anonymous_transport'],
    ['a cross-site request', { headers: { 'sec-fetch-site': 'cross-site' } }, 403, 'anonymous_transport'],
    ['a navigation', { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }, 403, 'anonymous_transport'],
    ['an opaque origin', { headers: { origin: 'null' } }, 403, 'anonymous_transport'],
    ['a form body', { headers: { 'content-type': 'text/plain' } }, 415, 'anonymous_content_type'],
    ['no client address', { from: null }, 403, 'anonymous_client_unidentified'],
    ['a short key', { id: 'short' }, 400, 'anonymous_key_invalid'],
    ['a command id other than the key', { commandId: `${key}other` }, 400, 'anonymous_key_invalid'],
    ['a rejected credential', { headers: { authorization: 'Bearer expired' } }, 401, 'authentication_failed'],
    ['a reconcile', { operation: 'reconcile', body: JSON.stringify({ commandId: key, idempotencyKey: key }) }, 401, 'authentication_failed'],
    ['a body over 8 KiB', { body: JSON.stringify({ input: { id: key, note: 'x'.repeat(9_000) }, commandId: key, idempotencyKey: key }) }, 413, 'request_too_large'],
  ] as const)('refuses %s before any durable write', async (_case, options, status, error) => {
    const { request, envelopes, statements } = fixture();
    const response = await request(options);
    expect(response?.status).toBe(status);
    expect(await response?.json()).toEqual({ error });
    expect(envelopes).toEqual([]);
    expect(statements).toEqual([]);
  });

  it('refuses a receipt once the operation is no longer an anonymous intake, and never admits through grants', async () => {
    const { anonymousAccess: _withdrawn, ...authenticatedOnly } = operation.authority;
    const withdrawn: ApplicationOperationCatalog = { ...catalog, operations: [{ ...operation, authority: authenticatedOnly }] };
    const { request, authority } = fixture(undefined, withdrawn);
    expect((await request())?.status).toBe(500);
    const principal = await authority.admitAnonymousIntake({ catalog, operationId, audience: 'gateway.public', trustedContextDigest: 'empty' });
    const receipt = await authority.authorizeAnonymousIntake({ application: 'neutral-intake', catalog, operation, principal,
      target: { kind: 'all' }, audience: 'gateway.public', transport: 'http', inputDigest: 'input', trustedContextDigest: 'empty' });
    if (!receipt) throw new Error('Expected an anonymous intake receipt.');
    await expect(authority.revalidateReceipt(receipt, catalog, 'execution', 'empty')).resolves.toMatchObject({ allowed: true });
    await expect(authority.revalidateReceipt(receipt, { ...withdrawn, revision: catalog.revision }, 'execution', 'empty'))
      .resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_OPERATION_MISMATCH' });
    await expect(authority.authorize({ application: 'neutral-intake', catalog, operation, principal, target: { kind: 'all' },
      audience: 'gateway.public', transport: 'http', inputDigest: 'input', trustedContextDigest: 'empty' }))
      .resolves.toMatchObject({ allowed: false, code: 'AUTHORIZATION_NO_GRANT' });
    await expect(authority.authorizeAnonymousIntake({ application: 'neutral-intake', catalog, operation, principal,
      target: { kind: 'all' }, audience: 'gateway.public', transport: 'mcp', inputDigest: 'input', trustedContextDigest: 'empty' })).resolves.toBe(false);
  });
});
