import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityPostgresTransaction,
  applicationRuntimeSecretPostgresSchemaStatements,
  applicationRuntimeSecretRequestSchemaStatements,
  completeApplicationRuntimeSecretRequest,
  createApplicationRuntimeSecretRequestKey,
  installApplicationRuntimeSecretRequestKeys,
  pendingApplicationRuntimeSecretRequests,
  processApplicationRuntimeSecretRequests,
  readApplicationRuntimeSecretRequest,
  requestApplicationRuntimeSecretKeyAction,
  revokeApplicationRuntimeSecretWithCustodian,
  startApplicationRuntimeSecretCustodian,
} from '../src/index.js';

const application = 'neutral-app';
const keys = {
  a: { writer: createApplicationRuntimeSecretRequestKey(), custodian: createApplicationRuntimeSecretRequestKey() },
  b: { writer: createApplicationRuntimeSecretRequestKey(), custodian: createApplicationRuntimeSecretRequestKey() },
};

let database: PGlite;
const sql: ApplicationAuthorityPostgresTransaction = {
  async unsafe(query, parameters = []) {
    return (await database.query<Record<string, unknown>>(query, [...parameters])).rows;
  },
};

function request(secret: string, requestId = `request-${secret}`) {
  return { application, requestId, secret, kind: 'destroy' as const, keyIds: ['rsk_one'], execution: 'run-1', workload: 'workflow-worker:neutral' };
}

beforeEach(async () => {
  database = new PGlite({ extensions: { pgcrypto } });
  await database.exec('CREATE ROLE neutral_owner NOLOGIN; CREATE ROLE neutral_runtime NOLOGIN;');
  for (const statement of applicationRuntimeSecretRequestSchemaStatements({ ownerRole: 'neutral_owner', runtimeRole: 'neutral_runtime' })) {
    await database.exec(statement);
  }
  await installApplicationRuntimeSecretRequestKeys(sql, { application, secret: 'secret-a', writerKey: keys.a.writer, custodianKey: keys.a.custodian });
  await installApplicationRuntimeSecretRequestKeys(sql, { application, secret: 'secret-b', writerKey: keys.b.writer, custodianKey: keys.b.custodian });
  // Everything below runs as the shared application role.
  await database.exec('SET ROLE neutral_runtime');
});

describe('runtime secret custodian requests', () => {
  it('gives the runtime role no direct writes to requests and no read of the keys', async () => {
    await expect(sql.unsafe("INSERT INTO archimancy_runtime_secret_requests (request_id, application, secret, kind, key_ids, execution, workload) VALUES ('x', 'a', 's', 'destroy', '', 'e', 'w')"))
      .rejects.toThrow(/permission denied/u);
    await requestApplicationRuntimeSecretKeyAction(sql, request('secret-a'), keys.a.writer);
    await expect(sql.unsafe("UPDATE archimancy_runtime_secret_requests SET state = 'done'")).rejects.toThrow(/permission denied/u);
    await expect(sql.unsafe('DELETE FROM archimancy_runtime_secret_requests')).rejects.toThrow(/permission denied/u);
    await expect(sql.unsafe('SELECT * FROM archimancy_runtime_secret_request_keys')).rejects.toThrow(/permission denied/u);
  });

  it('refuses a writer of one secret requesting a destroy of another', async () => {
    await expect(requestApplicationRuntimeSecretKeyAction(sql, request('secret-b'), keys.a.writer))
      .rejects.toThrow(/RUNTIME_SECRET_REQUEST_UNAUTHORIZED/u);
    await expect(requestApplicationRuntimeSecretKeyAction(sql, request('secret-a'), keys.a.writer)).resolves.toBe('pending');
    expect((await pendingApplicationRuntimeSecretRequests(sql, application, ['secret-b']))).toEqual([]);
  });

  it('records the requester, is idempotent by request id and refuses a conflicting reuse', async () => {
    await requestApplicationRuntimeSecretKeyAction(sql, request('secret-a'), keys.a.writer);
    await expect(requestApplicationRuntimeSecretKeyAction(sql, request('secret-a'), keys.a.writer)).resolves.toBe('pending');
    await expect(requestApplicationRuntimeSecretKeyAction(sql, { ...request('secret-a'), keyIds: ['rsk_other'] }, keys.a.writer))
      .rejects.toThrow(/RUNTIME_SECRET_REQUEST_CONFLICT/u);
    await expect(readApplicationRuntimeSecretRequest(sql, 'request-secret-a')).resolves.toMatchObject({
      secret: 'secret-a', kind: 'destroy', keyIds: ['rsk_one'], execution: 'run-1', workload: 'workflow-worker:neutral', state: 'pending',
    });
  });

  it('accepts a completion only from the custodian and never re-runs a completed request', async () => {
    await requestApplicationRuntimeSecretKeyAction(sql, request('secret-a'), keys.a.writer);
    const completion = { requestId: 'request-secret-a', state: 'done' as const, result: { keyDestroyed: true } };
    await expect(completeApplicationRuntimeSecretRequest(sql, completion, keys.b.custodian)).rejects.toThrow(/UNAUTHORIZED/u);
    await expect(completeApplicationRuntimeSecretRequest(sql, completion, keys.a.writer)).rejects.toThrow(/UNAUTHORIZED/u);
    await expect(completeApplicationRuntimeSecretRequest(sql, completion, keys.a.custodian)).resolves.toBe(true);
    await expect(completeApplicationRuntimeSecretRequest(sql, { ...completion, state: 'failed', result: { keyDestroyed: false } }, keys.a.custodian))
      .resolves.toBe(false);
    await expect(readApplicationRuntimeSecretRequest(sql, 'request-secret-a')).resolves.toMatchObject({ state: 'done', result: { keyDestroyed: true } });
    await expect(requestApplicationRuntimeSecretKeyAction(sql, request('secret-a'), keys.a.writer)).resolves.toBe('done');
  });
});

describe('custodian revoke flow', () => {
  it('revokes through the custodian and reports keyDestroyed only after it confirms', async () => {
    await database.exec('RESET ROLE');
    for (const statement of applicationRuntimeSecretPostgresSchemaStatements) await database.exec(statement);
    await database.exec('GRANT ALL ON archimancy_runtime_secret_generations, archimancy_runtime_secret_keys, archimancy_runtime_secret_audit TO neutral_runtime; SET ROLE neutral_runtime');
    await database.query("INSERT INTO archimancy_runtime_secret_keys (application, secret, key_id, public_key, state) VALUES ($1, 'secret-a', 'rsk_one', 'public', 'active')", [application]);
    await database.query("INSERT INTO archimancy_runtime_secret_generations (application, secret, generation, key_id, sealed) VALUES ($1, 'secret-a', 1, 'rsk_one', '{}')", [application]);
    const destroyed: string[][] = [];
    const errors: string[] = [];
    const custodian = startApplicationRuntimeSecretCustodian({ sql, application, pollMs: 20, onError: code => errors.push(code),
      secrets: [{ name: 'secret-a', custodianKey: keys.a.custodian, writers: ['workflow-worker:neutral'] }],
      destroy: async (_secret, keyIds) => { destroyed.push([...keyIds]); return true; },
      rotate: async () => ({ keyId: 'unused' }) });
    try {
      const receipt = await revokeApplicationRuntimeSecretWithCustodian({ sql: postgresSql(), application, secret: 'secret-a',
        requestId: 'revoke-1', execution: 'run-1', workload: 'workflow-worker:neutral', writerKey: keys.a.writer, pollMs: 10, timeoutMs: 5000 });
      expect(receipt).toMatchObject({ secret: 'secret-a', generations: [1], keyDestroyed: true });
      expect(destroyed).toEqual([['rsk_one']]);
      expect((await sql.unsafe('SELECT count(*)::int AS count FROM archimancy_runtime_secret_generations'))[0]?.count).toBe(0);
      expect(await sql.unsafe('SELECT action, actor, details FROM archimancy_runtime_secret_audit')).toEqual([{ action: 'revoked',
        actor: 'workflow-worker:neutral', details: { generations: [1], keyDestroyed: true, requestId: 'revoke-1' } }]);
      expect(errors).toEqual([]);
    } finally { await custodian.stop(); }
  });

  it('refuses to act for a requester that is not a declared writer', async () => {
    await requestApplicationRuntimeSecretKeyAction(sql, { ...request('secret-a'), workload: 'other-workload' }, keys.a.writer);
    const destroyed: string[][] = [];
    await processApplicationRuntimeSecretRequests({ sql, application,
      secrets: [{ name: 'secret-a', custodianKey: keys.a.custodian, writers: ['workflow-worker:neutral'] }],
      destroy: async (_secret, keyIds) => { destroyed.push([...keyIds]); return true; }, rotate: async () => ({ keyId: 'unused' }) });
    expect(destroyed).toEqual([]);
    await expect(readApplicationRuntimeSecretRequest(sql, 'request-secret-a')).resolves.toMatchObject({ state: 'failed', result: { reason: 'requester-not-a-writer' } });
  });
});

function postgresSql() {
  return { ...sql, async begin<T>(work: (transaction: ApplicationAuthorityPostgresTransaction) => Promise<T>): Promise<T> {
    return database.transaction(async connection => work({ async unsafe(query, parameters = []) {
      return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows; } }));
  } };
}
