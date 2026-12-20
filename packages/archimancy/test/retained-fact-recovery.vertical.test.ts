import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { type ApplicationRuntimeModelContract, applicationModelMigrationSql } from '../src/application-models.js';
import { event, type } from '../src/dsl.js';
import { executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

// Real owning command kernel and generated schema, private in-process PostgreSQL
// only. This driver adapter neither implements command/outbox semantics nor
// establishes selected deployment authority, retained adoption or broker effects.
describe('retained facts at the owning PostgreSQL command boundary', () => {
  it('does not treat ordinary emission as preserved historical occurrence adoption', async () => {
    const engine = new PGlite();
    const model: ApplicationRuntimeModelContract = {
      name: 'Record', tableName: 'recovery_records', provider: 'postgres',
      database: 'fixture', clusterName: 'fixture', secretName: 'fixture',
      secretKey: 'uri', connectionEnvName: 'UNUSED_RECOVERY_FIXTURE',
      constraints: [], indexes: [], retention: { mode: 'retain' },
    };
    const Changed = event('record.changed.v1', { payload: type({ recordId: 'string', title: 'string' }) });
    const original = {
      id: 'retained-original-fact',
      contract: { name: 'record.changed', version: 'v1' },
      payload: { recordId: 'record-one', title: 'retained' },
      recordedAt: '2026-09-28T12:00:00.000Z',
      partitionKey: 'record-one',
    };
    let recoveryMethod: unknown;
    try {
      await engine.exec(applicationModelMigrationSql(model));
      await engine.transaction(async sql => {
        const transaction: ApplicationPostgresTransactionSql = {
          async unsafe(query, parameters = []) {
            return (await sql.query<Record<string, unknown>>(query, [...parameters])).rows;
          },
          json: value => JSON.stringify(value),
        };
        await executePostgresModelCommand({
          bindingId: 'Record.recover', model,
          command: { name: 'record.recover', version: 'v1' },
          transaction, outbox: [Changed],
          message: { id: 'current-recovery-operation', input: {},
            targetKey: 'record-one', idempotencyKey: 'recovery-once',
            recordedAt: '2026-09-30T12:00:00.000Z' },
          initialize: () => ({ title: 'retained' }),
          handler: (_record, _input, context) => {
            recoveryMethod = Reflect.get(context, 'recoverFact');
            expect(context.recoverySource).toBeUndefined();
            expect(() => Reflect.apply(context.recoverFact, context, [Changed, original.payload, {}])).toThrow('recovery-source-required');
            context.emit(Changed, original.payload);
            return { observed: true };
          },
        });
      });
      const rows = await engine.query<{ id: string; envelope: typeof original; published_at: string | null }>(
        'SELECT outbox.id, COALESCE(outbox.envelope, stream.envelope) AS envelope, outbox.published_at FROM archimancy_event_outbox outbox LEFT JOIN archimancy_public_stream_events stream ON stream.id = outbox.id',
      );
      expect(rows.rows).toHaveLength(1);
      expect(typeof recoveryMethod).toBe('function');
      // Original causal RED is preserved as Git blob275a373919f3630dd1c1166c62843524f784d646
      // and its exact source/log receipt. Ordinary emit must remain a NEW fact;
      // generated admitted-phase adoption has its separate positive regression.
      expect(rows.rows[0]?.id).not.toBe(original.id);
      expect(rows.rows[0]?.envelope.recordedAt).not.toBe(original.recordedAt);
      expect(rows.rows[0]?.published_at).toBeNull();
    } finally {
      await engine.close();
    }
  }, 30_000);
});
