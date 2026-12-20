import type { ApplicationAuthorizationReceipt } from '@archimancy/core';
import { describe, expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { executePostgresModelCommand, type PostgresModelCommandExecution } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

type Revalidator = NonNullable<PostgresModelCommandExecution<object, object, object, object>['revalidateAuthorization']>;

function fixture(revalidateAuthorization?: Revalidator, rejected = false) {
  const principal = testApplicationPrincipal('current-reader');
  const receipt: ApplicationAuthorizationReceipt = {
    apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: 'current-receipt',
    application: 'test', operationId: 'archimancy://models/Entry/operations/edit', operationVersion: 'v1',
    catalogRevision: principal.catalogRevision, authorityRevision: principal.authorityRevision,
    principal, trustedContextDigest: principal.trustedContextDigest,
    matchedPermissionIds: [], matchedGrantIds: [], inputDigest: 'original-input-digest',
    target: { kind: 'target', model: 'Entry', identity: { id: 'one' } }, scopeEvidence: [],
    audience: 'test', transport: 'http', admittedAt: '2026-10-07T00:00:00.000Z',
  };
  const model: ApplicationRuntimeModelContract = {
    name: 'Entry', tableName: 'entries', provider: 'postgres', database: 'test',
    clusterName: 'test', secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_DATABASE',
    constraints: [], indexes: [], retention: { mode: 'retain' },
  };
  const queries: string[] = [];
  const transaction: ApplicationPostgresTransactionSql = {
    json: value => value,
    async unsafe(query, parameters = []) {
      queries.push(query);
      if (query.startsWith('INSERT INTO archimancy_command_admissions')) return [{ scope: parameters[0] }];
      if (query.includes('FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope')) return [{
        original_authorization_receipt: receipt,
        input: { value: 'original' }, output: { privateResult: 'retained-secret-result' },
        error: rejected ? { name: 'denied', payload: { privateError: 'retained-secret-rejection' } } : null,
        model_revision: 'original-revision', target_key: 'one', model_deleted: false,
        model_snapshot: { id: 'one', spec: { privateValue: 'retained-secret-snapshot' }, revision: 'original-revision' },
      }];
      if (query.includes('FROM "entries"') || /^(INSERT INTO "entries"|UPDATE "entries"|DELETE FROM "entries")/.test(query)) {
        throw new Error('Retained replay must not inspect or mutate current model state.');
      }
      return [];
    },
  };
  const handler = vi.fn(async () => ({ accepted: false }));
  const execute = (input: object = { value: 'original' }) => executePostgresModelCommand({
    model, transaction, bindingId: 'Entry.edit', command: { name: 'Entry.edit', version: 'v1' },
    message: { id: 'operation', idempotencyKey: 'operation', targetKey: 'one', input,
      authorizationReceipt: receipt, context: { values: {}, digest: principal.trustedContextDigest } },
    ...(revalidateAuthorization ? { revalidateAuthorization } : {}), handler,
  });
  return { execute, receipt, transaction, queries, handler };
}

describe('protected retained command result authority', () => {
  it('crosses result-read with the current admitted receipt and owning transaction before returning original output', async () => {
    const revalidate = vi.fn<Revalidator>(async () => ({ allowed: true }));
    const f = fixture(revalidate);
    await expect(f.execute()).resolves.toMatchObject({ replayed: true, output: { privateResult: 'retained-secret-result' } });
    expect(revalidate).toHaveBeenCalledExactlyOnceWith(f.receipt, 'result-read', {
      transaction: f.transaction, trustedContextDigest: f.receipt.trustedContextDigest,
    });
    expect(f.handler).not.toHaveBeenCalled();
  });

  it.each([false, true])('denies success/rejection payloads without overwriting original results (rejected=%s)', async rejected => {
    const revalidate: Revalidator = async () => ({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED', message: 'not public' });
    const f = fixture(revalidate, rejected);
    const denied = await f.execute().then(() => null, error => error);
    expect(denied).toMatchObject({ code: 'archimancy-command-result-read-denied', authorizationCode: 'AUTHORIZATION_GRANT_REVOKED' });
    expect(denied).not.toHaveProperty('rejection');
    expect(denied).not.toHaveProperty('output');
    expect(denied).not.toHaveProperty('model');
    expect(String(denied)).not.toContain('retained-secret');
    expect(JSON.stringify(denied)).not.toContain('retained-secret');
    expect(String(denied)).not.toContain('not public');
    expect(f.handler).not.toHaveBeenCalled();
    expect(f.queries.some(query => /^(INSERT INTO archimancy_command_results|UPDATE archimancy_command_results)/.test(query))).toBe(false);
  });

  it('checks current authority before disclosing whether changed input matches a private original receipt', async () => {
    const f = fixture(async () => ({ allowed: false, code: 'AUTHORIZATION_GRANT_REVOKED', message: 'not public' }));
    await expect(f.execute({ value: 'different' })).rejects.toThrow('archimancy-command-result-read-denied');
    expect(f.handler).not.toHaveBeenCalled();
  });

  it('fails closed when a protected replay has no canonical revalidator', async () => {
    const f = fixture();
    await expect(f.execute()).rejects.toThrow('archimancy-authorization-revalidator-missing');
    expect(f.handler).not.toHaveBeenCalled();
  });

  it('preserves unavailable authority as an error, not a new rejection or resend', async () => {
    const unavailable = new Error('Current authority is unavailable.');
    const f = fixture(async () => { throw unavailable; });
    await expect(f.execute()).rejects.toBe(unavailable);
    expect(f.handler).not.toHaveBeenCalled();
    expect(f.queries.some(query => /^(INSERT INTO archimancy_command_results|UPDATE archimancy_command_results)/.test(query))).toBe(false);
  });
});
