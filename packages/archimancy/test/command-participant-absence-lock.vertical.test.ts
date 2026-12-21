import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type ApplicationRuntimeModelContract, applicationModelMigrationSql } from '../src/application-models.js';
import { executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';
import { editApplicationNativeModelObject, getApplicationNativeModelObject, insertApplicationNativeModelObject } from '../src/native-model-execution.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

function model(name: string, tableName: string): ApplicationRuntimeModelContract {
  return { name, tableName, provider: 'postgres', database: 'test', clusterName: 'test',
    secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_DATABASE',
    constraints: [], indexes: [], retention: { mode: 'retain' } };
}
const fence = model('Fence', 'participant_fences');
const slot = model('Slot', 'participant_slots');
const slotKey = 'target:v2:["participant_slots","slot-one"]';

// Real owning kernel/method execution with private in-process SQL. This is not
// live concurrent PostgreSQL, current independent read authority or first-record qualification.
describe('model participant point absence serialization', () => {
  let engine: PGlite;
  let sql: ApplicationPostgresSql;
  let statements: Array<{ query: string; parameters: readonly unknown[] }>;
  beforeEach(async () => {
    engine = new PGlite();
    statements = [];
    await engine.exec(applicationModelMigrationSql(fence));
    await engine.exec(applicationModelMigrationSql(slot));
    await engine.query('INSERT INTO participant_fences (id, spec, revision) VALUES ($1, $2::jsonb, $3)',
      ['fence-one', JSON.stringify({ ready: true }), 'fence-revision']);
    sql = {
      async unsafe(query, parameters = []) { return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows; },
      async begin(run) {
        return engine.transaction(async provider => run({
          async unsafe(query, parameters = []) {
            statements.push({ query, parameters });
            return (await provider.query<Record<string, unknown>>(query, [...parameters])).rows;
          },
          json: value => JSON.stringify(value),
        }));
      },
      async end() {},
    };
  });
  afterEach(async () => { await engine.close(); });

  const run = (bindingId: string, handler: () => Promise<object>) => sql.begin(transaction => executePostgresModelCommand({
    bindingId, model: fence, models: [fence, slot], selfRead: true,
    command: { name: bindingId, version: 'v1' }, preserveUnchangedTarget: true, transaction,
    message: { id: bindingId, input: { slotId: 'slot-one' }, targetKey: 'fence-one', idempotencyKey: bindingId },
    handler,
  }));

  it('locks absence before reading and inserts only when the ordinary callback explicitly chooses to', async () => {
    let absenceObserved = false;
    await run('first-writer', async () => {
      const current = await getApplicationNativeModelObject(slot.name, 'slot-one', { forEdit: true });
      absenceObserved = current === undefined;
      expect(statements.some(item => item.query.startsWith('INSERT INTO "participant_slots"'))).toBe(false);
      await insertApplicationNativeModelObject(slot.name, { id: 'slot-one', count: 1 });
      return { accepted: true };
    });
    expect(absenceObserved).toBe(true);
    const primaryLock = statements.findIndex(item => item.parameters[0] === 'target:v2:["participant_fences","fence-one"]');
    const participantLock = statements.findIndex(item => item.parameters[0] === slotKey);
    const read = statements.findIndex(item => item.query.includes('FROM "participant_slots"'));
    const insert = statements.findIndex(item => item.query.startsWith('INSERT INTO "participant_slots"'));
    expect(participantLock).toBeGreaterThan(primaryLock);
    expect(read).toBeGreaterThan(participantLock);
    expect(insert).toBeGreaterThan(read);
    expect((await engine.query('SELECT spec FROM participant_slots')).rows).toEqual([{ spec: { id: 'slot-one', count: 1 } }]);
    expect((await engine.query('SELECT revision FROM participant_fences')).rows).toEqual([{ revision: 'fence-revision' }]);
  }, 30_000);

  it('shares the participant physical lock between different bindings without creating a missing row', async () => {
    for (const binding of ['writer-one', 'writer-two']) {
      const offset = statements.length;
      await run(binding, async () => ({ absent: await getApplicationNativeModelObject(slot.name, 'slot-one') === undefined }));
      expect(statements.slice(offset).some(item => item.parameters[0] === slotKey)).toBe(true);
    }
    expect((await engine.query('SELECT * FROM participant_slots')).rows).toEqual([]);
  }, 30_000);

  it('takes the same physical point lock for standalone insert, patch and delete', async () => {
    await run('point-mutations', async () => {
      await insertApplicationNativeModelObject(slot.name, { id: 'slot-one', count: 1 });
      await editApplicationNativeModelObject<{ id: string; count: number }, string, object>(slot.name, 'slot-one', async target => {
        await target.update({ count: 2 });
        await target.delete();
        return {};
      });
      return {};
    });
    const locks = statements.flatMap((item, index) => item.parameters[0] === slotKey ? [index] : []);
    expect(locks).toHaveLength(4);
    expect(statements.findIndex(item => item.query.startsWith('INSERT INTO "participant_slots"'))).toBeGreaterThan(locks[0] ?? Infinity);
    expect(statements.findIndex(item => item.query.includes('FROM "participant_slots"'))).toBeGreaterThan(locks[1] ?? Infinity);
    expect(statements.findIndex(item => item.query.startsWith('UPDATE "participant_slots"'))).toBeGreaterThan(locks[2] ?? Infinity);
    expect(statements.findIndex(item => item.query.startsWith('DELETE FROM "participant_slots"'))).toBeGreaterThan(locks[3] ?? Infinity);
    expect((await engine.query('SELECT * FROM participant_slots')).rows).toEqual([]);
  }, 30_000);

  it('rolls back participant insert and receipt together if the callback later fails', async () => {
    await expect(run('failed-admission', async () => {
      expect(await getApplicationNativeModelObject(slot.name, 'slot-one', { forEdit: true })).toBeUndefined();
      await insertApplicationNativeModelObject(slot.name, { id: 'slot-one', count: 1 });
      throw new Error('The ordinary callback did not complete.');
    })).rejects.toThrow('The ordinary callback did not complete.');
    expect((await engine.query('SELECT * FROM participant_slots')).rows).toEqual([]);
    expect((await engine.query('SELECT * FROM archimancy_command_inbox')).rows).toEqual([]);
    expect((await engine.query('SELECT * FROM archimancy_command_results')).rows).toEqual([]);
  }, 30_000);

  it('also protects missing related-row reads through the primary self-read client', async () => {
    await run('related-row-reader', async () => ({ absent: await getApplicationNativeModelObject(fence.name, 'related-missing') === undefined }));
    expect(statements.some(item => item.parameters[0] === 'target:v2:["participant_fences","related-missing"]')).toBe(true);
    expect((await engine.query('SELECT id FROM participant_fences')).rows).toEqual([{ id: 'fence-one' }]);
  }, 30_000);
});

describe('participant lifetime after an advisory lock wait', () => {
  it('rechecks lifetime before the legacy lock or model read after an unawaited participant outlives its command', async () => {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const queries: Array<{ query: string; parameters: readonly unknown[] }> = [];
    const transaction: ApplicationPostgresTransactionSql = {
      json: value => value,
      async unsafe(query, parameters = []) {
        queries.push({ query, parameters });
        if (parameters[0] === slotKey) { await waiting; return []; }
        if (query.includes('FROM "participant_fences"')) return [{ id: 'fence-one', spec: { ready: true }, revision: 'original' }];
        return [];
      },
    };
    let late: Promise<unknown> | undefined;
    let started!: () => void;
    const dispatched = new Promise<void>(resolve => { started = resolve; });
    const running = executePostgresModelCommand({
      bindingId: 'expired-participant', model: fence, models: [slot], transaction,
      command: { name: 'expired-participant', version: 'v1' }, preserveUnchangedTarget: true,
      message: { id: 'expired', input: {}, targetKey: 'fence-one', idempotencyKey: 'expired' },
      async handler() {
        late = getApplicationNativeModelObject(slot.name, 'slot-one').then(value => value, error => error);
        started(); return {};
      },
    }).then(value => value, error => error);
    await dispatched; await Promise.resolve(); release();
    expect(String(await running)).toMatch(/recording-clock|participant-expired/);
    expect(String(await late)).toContain('archimancy-command-participant-expired');
    expect(queries.some(item => item.parameters[0] === 'target:expired-participant:Slot:slot-one')).toBe(false);
    expect(queries.some(item => item.query.includes('FROM "participant_slots"'))).toBe(false);
  });
});
