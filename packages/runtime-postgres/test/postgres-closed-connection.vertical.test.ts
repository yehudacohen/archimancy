// A PostgreSQL server may end a session that a transaction or reservation still
// holds (idle_in_transaction_session_timeout, a failover, a network reset).
// The application's next statement on it must fail as that call's own
// retryable CONNECTION_CLOSED error: never an exception thrown outside every
// caller that kills the process, and never a statement sent over the new
// session the pool opened for other work, where it would autocommit.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const probe = fileURLToPath(new URL('./fixtures/postgres-closed-connection-probe.mjs', import.meta.url));
const driver = import.meta.resolve('postgres');

function run(scenario: 'transaction' | 'queued-transaction' | 'reservation') {
  const result = spawnSync(process.execPath, [probe, driver, scenario], { encoding: 'utf8', timeout: 20_000 });
  expect(result.stderr).not.toContain('TypeError');
  expect(result.status).toBe(0);
  return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '');
}

const closed = { ok: false, code: 'CONNECTION_CLOSED' };

describe('a PostgreSQL session that closes under a transaction or reservation', () => {
  it('fails the transaction and its next statement with CONNECTION_CLOSED and keeps the process alive', () => {
    const observed = run('transaction');
    expect(observed.transaction).toMatchObject(closed);
    expect(observed.next).toMatchObject(closed);
    expect(observed.after).toMatchObject({ ok: true });
    expect(observed.sessions).toEqual([['begin', 'select 1'], ['select 4']]);
  });

  it('never sends the ended transaction\'s statements or its commit over the reconnected session', () => {
    const observed = run('queued-transaction');
    expect(observed.transaction).toMatchObject(closed);
    expect(observed.next).toMatchObject(closed);
    expect(observed.queued).toMatchObject({ ok: true });
    expect(observed.sessions).toEqual([['begin', 'select 1'], ['select 3', 'select 4']]);
  });

  it('fails a reserved connection\'s next statement and returns the pool to service', () => {
    const observed = run('reservation');
    expect(observed.reserved).toMatchObject(closed);
    expect(observed.after).toMatchObject({ ok: true });
    expect(observed.sessions).toEqual([['select 0', 'select 1'], ['select 4']]);
  });
});
