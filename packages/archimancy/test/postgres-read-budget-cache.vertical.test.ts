// typecast-file-boundary: Neutral model contract and SQL transaction stubs for read budget caching tests.
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { applicationPostgresSqlModelReadClients } from '../src/model-postgres-read-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { runWithRelationalQueryAbortSignal } from '../src/relational-runtime.js';

function neutralModelContract(): ApplicationRuntimeModelContract {
  const schema = type({ id: 'string', name: 'string' });
  return {
    name: 'Note',
    tableName: 'notes',
    schema,
    columns: [
      { key: 'id', name: 'id', type: 'text', nullable: false, primaryKey: true },
      { key: 'name', name: 'name', type: 'text', nullable: false },
    ],
    primaryKey: ['id'],
  } as unknown as ApplicationRuntimeModelContract;
}

function makeFakeTx(options: { readonly hasTransactionTimeout: boolean }) {
  const calls: Array<{ readonly sql: string; readonly params: readonly unknown[] }> = [];
  const tx: ApplicationPostgresTransactionSql = {
    async unsafe(query, params = []) {
      calls.push({ sql: query, params });
      if (query.includes("set_config('statement_timeout'")) {
        if (query.includes('AS transaction_timeout')) {
          return [{ transaction_timeout: options.hasTransactionTimeout ? String(params[1] ?? '1000ms') : null }];
        }
        return [];
      }
      return [];
    },
    json: (value) => value,
  };
  return { tx, calls };
}

describe('applicationPostgresSqlModelReadClients budget timeout caching', () => {
  it('runs set_config once per transaction for steady budgets, re-applies when tightened, and caches pg_settings probe per client', async () => {
    const model = neutralModelContract();
    const first = makeFakeTx({ hasTransactionTimeout: true });
    const clients = applicationPostgresSqlModelReadClients(first.tx, [model]);
    const note = clients.Note;
    if (!note) throw new Error('Expected Note reader client.');

    const controller = new AbortController();
    const baseDeadline = Date.now() + 10_000;
    await runWithRelationalQueryAbortSignal(controller.signal, async () => {
      await note.get({ id: 'n1' });
      await note.get({ id: 'n2' });
      await note.get({ id: 'n3' });
    }, baseDeadline);

    const firstSetConfigCalls = first.calls.filter((entry) => entry.sql.includes("set_config('statement_timeout'"));
    expect(firstSetConfigCalls).toHaveLength(1);
    expect(firstSetConfigCalls[0]?.sql).toContain('pg_settings');

    // Tightening the budget significantly inside the same transaction re-applies set_config,
    // and skips the pg_settings probe because the client already cached hasTransactionTimeout=true.
    await runWithRelationalQueryAbortSignal(controller.signal, async () => {
      await note.get({ id: 'n4' });
    }, baseDeadline - 5_000);
    const afterTightenCalls = first.calls.filter((entry) => entry.sql.includes("set_config('statement_timeout'"));
    expect(afterTightenCalls).toHaveLength(2);
    expect(afterTightenCalls[1]?.sql).not.toContain('pg_settings');
    expect(afterTightenCalls[1]?.sql).toContain("set_config('transaction_timeout'");

    // Small tightening (< 250ms) inside the same transaction is skipped cleanly.
    await runWithRelationalQueryAbortSignal(controller.signal, async () => {
      await note.get({ id: 'n5' });
    }, baseDeadline - 5_050);
    expect(first.calls.filter((entry) => entry.sql.includes("set_config('statement_timeout'"))).toHaveLength(2);
  });

  it('re-applies both statement_timeout and transaction_timeout when a larger budget follows a tighter read on the same transaction', async () => {
    const model = neutralModelContract();
    const { tx, calls } = makeFakeTx({ hasTransactionTimeout: true });
    const note = applicationPostgresSqlModelReadClients(tx, [model]).Note;
    if (!note) throw new Error('Expected Note reader client.');

    const controller = new AbortController();
    const tightDeadline = Date.now() + 200;
    await runWithRelationalQueryAbortSignal(controller.signal, async () => {
      await note.get({ id: 'tight' });
    }, tightDeadline);

    const wideDeadline = Date.now() + 10_000;
    await runWithRelationalQueryAbortSignal(controller.signal, async () => {
      await note.get({ id: 'wide' });
    }, wideDeadline);

    const setConfigCalls = calls.filter((entry) => entry.sql.includes("set_config('statement_timeout'"));
    expect(setConfigCalls).toHaveLength(2);
    expect(setConfigCalls[0]?.sql).toContain('pg_settings');
    expect(setConfigCalls[1]?.sql).not.toContain('pg_settings');
    expect(setConfigCalls[1]?.sql).toContain("set_config('statement_timeout'");
    expect(setConfigCalls[1]?.sql).toContain("set_config('transaction_timeout'");
    const firstMs = Number.parseInt(String(setConfigCalls[0]?.params[0] ?? ''), 10);
    const secondMs = Number.parseInt(String(setConfigCalls[1]?.params[0] ?? ''), 10);
    const firstTxMs = Number.parseInt(String(setConfigCalls[0]?.params[1] ?? ''), 10);
    const secondTxMs = Number.parseInt(String(setConfigCalls[1]?.params[1] ?? ''), 10);
    expect(secondMs).toBeGreaterThan(firstMs);
    expect(secondTxMs).toBeGreaterThan(firstTxMs);
  });

  it('does not leak transaction_timeout probe results across separate SQL clients', async () => {
    const model = neutralModelContract();
    const pg16Tx = makeFakeTx({ hasTransactionTimeout: false });
    const pg17Tx = makeFakeTx({ hasTransactionTimeout: true });

    const pg16Calls: Array<{ readonly sql: string; readonly params: readonly unknown[] }> = [];
    const pg16Pool: ApplicationPostgresSql = {
      async unsafe(query, params = []) {
        pg16Calls.push({ sql: query, params });
        return [];
      },
      begin: (operation) => operation(pg16Tx.tx),
      async end() {},
    };

    const pg17Pool: ApplicationPostgresSql = {
      async unsafe() { return []; },
      begin: (operation) => operation(pg17Tx.tx),
      async end() {},
    };

    const pg16Clients = applicationPostgresSqlModelReadClients(pg16Pool, [model]);
    const pg17Clients = applicationPostgresSqlModelReadClients(pg17Pool, [model]);
    const pg16Note = pg16Clients.Note;
    const pg17Note = pg17Clients.Note;
    if (!pg16Note || !pg17Note) throw new Error('Expected Note reader clients.');

    const controller = new AbortController();
    const deadline = Date.now() + 10_000;
    await runWithRelationalQueryAbortSignal(controller.signal, async () => {
      await pg16Note.get({ id: 'a' });
      await pg17Note.get({ id: 'b' });
    }, deadline);
    expect(pg16Tx.tx.unsafe).toBeDefined();
    expect(pg16Tx.calls.filter((entry) => entry.sql.includes('pg_settings'))).toHaveLength(1);
    expect(pg17Tx.calls.filter((entry) => entry.sql.includes('pg_settings'))).toHaveLength(1);

    // Second transaction on a fresh pool probes pg_settings once; third transaction skips both pg_settings and transaction_timeout.
    const pg16Second = makeFakeTx({ hasTransactionTimeout: false });
    let activeTx = pg16Second.tx;
    const pg16Reused: ApplicationPostgresSql = {
      async unsafe() { return []; },
      begin: (operation) => operation(activeTx),
      async end() {},
    };
    const reusedNote = applicationPostgresSqlModelReadClients(pg16Reused, [model]).Note;
    if (!reusedNote) throw new Error('Expected Note reader client.');
    await runWithRelationalQueryAbortSignal(controller.signal, async () => {
      await reusedNote.get({ id: 'c' });
    }, deadline);
    expect(pg16Second.calls.filter((entry) => entry.sql.includes('pg_settings'))).toHaveLength(1);

    const pg16Third = makeFakeTx({ hasTransactionTimeout: false });
    activeTx = pg16Third.tx;
    await runWithRelationalQueryAbortSignal(controller.signal, async () => {
      await reusedNote.get({ id: 'd' });
    }, deadline);
    const thirdSetConfig = pg16Third.calls.filter((entry) => entry.sql.includes("set_config('statement_timeout'"));
    expect(thirdSetConfig).toHaveLength(1);
    expect(thirdSetConfig[0]?.sql).not.toContain('pg_settings');
    expect(thirdSetConfig[0]?.sql).not.toContain('transaction_timeout');
  });
});
