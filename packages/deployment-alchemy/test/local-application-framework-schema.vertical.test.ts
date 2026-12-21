import { beforeEach, expect, it, vi } from 'vitest';
import * as Redacted from 'effect/Redacted';
import { localApplicationFrameworkPostgresSchema } from '@archimancy/compiler/local-framework-schema';
import { applicationLocalPostgresRuntimeBindingCapability } from '../src/local-postgres-connection.js';
import { prepareLocalApplicationFrameworkSchema } from '../src/local-application-framework-schema.js';

const state = vi.hoisted(() => {
  const value: { queries: string[]; ended: number; statementFailure: unknown; retirementFailure: unknown;
      pendingLock?: { entered(): void; reject?: (cause: unknown) => void; close: Promise<void> } } =
    { queries: [], ended: 0, statementFailure: undefined, retirementFailure: undefined };
  return value;
});
vi.mock('postgres', () => ({ default: () => ({
  unsafe: async (query: string) => { state.queries.push(query); return []; },
  begin: async (work: (transaction: unknown) => Promise<void>) => {
    const transaction = Object.assign(async (strings: TemplateStringsArray) => {
      state.queries.push(strings.join(''));
    }, { unsafe: async (query: string) => {
      state.queries.push(query);
      if (state.pendingLock && query.includes('hashtextextended')) {
        return new Promise((_, reject) => { if (state.pendingLock) { state.pendingLock.reject = reject; state.pendingLock.entered(); } });
      }
      if (query === 'SELECT pg_catalog.current_schema() AS schema') return [{ schema: 'public' }];
      if (query.includes('CREATE TABLE') && state.statementFailure !== undefined) throw state.statementFailure;
      return [];
    } });
    await work(transaction);
  },
  end: async (options: { timeout: number }) => {
    state.ended++;
    if (state.pendingLock && options.timeout === 0) {
      state.pendingLock.reject?.(new Error('neutral driver connection ended'));
      await state.pendingLock.close;
    }
    if (state.retirementFailure !== undefined) throw state.retirementFailure;
  },
}) }));

beforeEach(() => { state.queries = []; state.ended = 0;
  state.statementFailure = undefined; state.retirementFailure = undefined; delete state.pendingLock; });
const binding = () => applicationLocalPostgresRuntimeBindingCapability({ role: 'archimancy_runtime',
  hostname: '127.0.0.1', port: 25439,
  connection: Redacted.make('postgresql://archimancy_runtime:inert-fixture@127.0.0.1:25439/archimancy'),
});

it('checks the existing claim around initialization and retires the restricted connection', async () => {
  const assertCurrent = vi.fn(async () => {});
  await prepareLocalApplicationFrameworkSchema(binding(), assertCurrent);
  expect(state.queries[0]).toContain("pg_catalog.set_config('lock_timeout'");
  expect(state.queries[1]).toBe('SELECT pg_catalog.current_schema() AS schema');
  expect(state.queries[2]).toContain('hashtextextended');
  expect(state.queries[3]).toContain("statement_timeout = '15s'");
  expect(state.queries.slice(0, 5).filter(query => query.includes('lock_timeout'))).toHaveLength(1);
  expect(state.queries[3]).not.toContain('lock_timeout');
  expect(state.queries[4]).toContain("hashtext('archimancy.framework-schema/v1')");
  expect(state.queries[5]).toBe(localApplicationFrameworkPostgresSchema());
  expect(assertCurrent).toHaveBeenCalledTimes(19);
  expect(state.ended).toBe(1);
});

it('does no SQL work after claim rejection', async () => {
  const failure = new Error('inert lost claim');
  await expect(prepareLocalApplicationFrameworkSchema(binding(), async () => { throw failure; }))
    .rejects.toBe(failure);
  expect(state.queries).toEqual([]);
  expect(state.ended).toBe(0);
});

it('preserves both initialization and connection-retirement failures', async () => {
  state.statementFailure = new Error('inert schema failure');
  state.retirementFailure = new Error('inert retirement failure');
  try {
    await prepareLocalApplicationFrameworkSchema(binding(), async () => {});
    throw new Error('Expected initialization failure');
  } catch (cause) {
    expect(cause).toBeInstanceOf(AggregateError);
    if (!(cause instanceof AggregateError)) throw cause;
    expect(cause.errors).toEqual([state.statementFailure, state.retirementFailure]);
  }
  expect(state.ended).toBe(1);
});

it('rejects a lost claim before the first shared-schema control query', async () => {
  const failure = new Error('neutral claim lost while awaiting schema lock');
  let calls = 0;
  await expect(prepareLocalApplicationFrameworkSchema(binding(), async () => {
    if (++calls === 2) throw failure;
  })).rejects.toBe(failure);
  expect(state.queries.some(query => query.includes('CREATE TABLE'))).toBe(false);
  expect(state.queries).toHaveLength(0);
  expect(state.ended).toBe(1);
});

it('refuses DDL and retires the connection if the claim is lost during the common lock', async () => {
  const failure = new Error('neutral claim lost during schema control query');
  await expect(prepareLocalApplicationFrameworkSchema(binding(), async () => {
    if (state.queries.some(query => query.includes('hashtextextended'))) throw failure;
  })).rejects.toBe(failure);
  expect(state.queries.some(query => query.includes('CREATE TABLE'))).toBe(false);
  expect(state.queries).toHaveLength(3);
  expect(state.ended).toBe(1);
});


it('loss interrupts the owned pool while waiting for a bootstrap lock and joins retirement before rejecting', async () => {
  let entered = () => {}, closed = () => {};
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const close = new Promise<void>(resolve => { closed = resolve; });
  state.pendingLock = { entered, close };
  const loss = new AbortController(), cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
  let settled = false;
  const result = prepareLocalApplicationFrameworkSchema(binding(), async () => {}, loss.signal);
  const outcome = result.catch(error => { settled = true; return error; });
  try {
    await waiting; loss.abort(cause);
    await vi.waitFor(() => expect(state.ended).toBe(1));
    expect(settled).toBe(false);
    expect(state.queries.some(query => query.includes('CREATE TABLE'))).toBe(false);
    closed(); expect(await outcome).toBe(cause);
    expect(state.ended).toBe(1);
  } finally { state.pendingLock?.reject?.(new Error('neutral fixture cleanup')); closed(); await outcome; }
});

it('already-lost bootstrap authority refuses before SQL work or a pool retirement', async () => {
  const loss = new AbortController(), cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST'); loss.abort(cause);
  await expect(prepareLocalApplicationFrameworkSchema(binding(), async () => {}, loss.signal)).rejects.toBe(cause);
  expect(state.queries).toEqual([]); expect(state.ended).toBe(0);
});
