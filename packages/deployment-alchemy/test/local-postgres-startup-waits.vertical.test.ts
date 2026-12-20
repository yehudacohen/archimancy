import * as Redacted from 'effect/Redacted';
import { afterEach, expect, it, vi } from 'vitest';
import { applicationLocalPostgresRuntimeBindingCapability, observeApplicationLocalPostgresStartupWaits } from '../src/local-postgres-connection.js';
const driver = vi.hoisted(() => ({ create: vi.fn(), query: vi.fn(), begin: vi.fn(), end: vi.fn() }));
vi.mock('postgres', () => ({ default: (...args: unknown[]) => {
  driver.create(...args); return { begin: driver.begin, end: driver.end };
} }));
afterEach(() => vi.resetAllMocks());
function binding() {
  return applicationLocalPostgresRuntimeBindingCapability({ role: 'archimancy_runtime', hostname: '127.0.0.1', port: 23451,
    connection: Redacted.make('postgresql://archimancy_runtime:private-fixture@127.0.0.1:23451/archimancy') });
}
function prepare() {
  driver.begin.mockImplementation(async (_mode, work) => work({ unsafe: driver.query }));
  driver.end.mockResolvedValue(undefined);
}
it('uses only bounded fixed read-only catalog projections on the selected restricted binding', async () => {
  prepare();
  driver.query.mockResolvedValueOnce([{ pid: 123, backendStartedAtUnixMs: 1000, state: 'active', waitEventType: 'Lock',
    waitEvent: 'advisory', maximumConnections: 83, query: 'private-query', usename: 'private-name' }]);
  driver.query.mockResolvedValueOnce([{ pid: 123, lockType: 'advisory', mode: 'ExclusiveLock', granted: false,
    relation: 'private-relation', query: 'private-query' }]);
  const current = vi.fn().mockResolvedValue(undefined);
  const observation = await observeApplicationLocalPostgresStartupWaits(binding(), current);
  expect(observation).toMatchObject({ state: 'observed', maximumConnections: 83, activityTruncated: false, locksTruncated: false,
    activity: [{ pid: 123, backendStartedAtUnixMs: 1000, state: 'active', waitEventType: 'Lock', waitEvent: 'advisory' }],
    locks: [{ pid: 123, lockType: 'advisory', mode: 'ExclusiveLock', granted: false }] });
  expect(JSON.stringify(observation)).not.toContain('private-');
  expect(driver.create.mock.calls[0]?.[1]).toEqual({ max: 1, connect_timeout: 2, idle_timeout: 1, prepare: false,
    connection: { statement_timeout: 1500, default_transaction_read_only: true, search_path: 'pg_catalog' } });
  expect(driver.begin.mock.calls[0]?.[0]).toBe('read only');
  expect(driver.query).toHaveBeenCalledTimes(2);
  for (const [query] of driver.query.mock.calls) {
    expect(query).toContain('pg_catalog.current_database()'); expect(query).toContain('current_user');
    expect(query).toContain('pg_catalog.pg_stat_activity'); expect(query).toContain('pg_catalog.pg_backend_pid()');
    expect(query).toContain('LIMIT 65'); expect(query).not.toMatch(/SELECT[\s\S]*\bquery\b|GRANT|CREATE|UPDATE|DELETE/u);
  }
  expect(current).toHaveBeenCalledTimes(6); expect(driver.end).toHaveBeenCalledExactlyOnceWith({ timeout: 1 });
  expect(Object.isFrozen(observation.activity)).toBe(true);
});
it('refuses a structural/spread binding before currentness, credential access or SQL', async () => {
  const issued = binding(); let reads = 0;
  const forged = { ...issued, environmentValue() { reads += 1; throw new Error('private-accessor'); } };
  const current = vi.fn();
  expect(await observeApplicationLocalPostgresStartupWaits(forged, current)).toMatchObject({ state: 'unavailable', reason: 'binding-unissued' });
  expect(reads).toBe(0); expect(current).not.toHaveBeenCalled(); expect(driver.create).not.toHaveBeenCalled();
});
it('does not publish success after an epoch failure and never prints driver messages', async () => {
  prepare(); driver.query.mockResolvedValue([]);
  const current = vi.fn().mockResolvedValue(undefined).mockRejectedValueOnce(new Error('private-lost-epoch'));
  expect(await observeApplicationLocalPostgresStartupWaits(binding(), current)).toMatchObject({ state: 'unavailable', reason: 'currentness-or-query' });
  expect(driver.create).not.toHaveBeenCalled();
  driver.query.mockRejectedValue(Object.assign(new Error('private-password'), { query: 'private-query' }));
  const observation = await observeApplicationLocalPostgresStartupWaits(binding(), async () => {});
  expect(observation).toMatchObject({ state: 'unavailable', reason: 'currentness-or-query' });
  expect(JSON.stringify(observation)).not.toContain('private-'); expect(driver.end).toHaveBeenCalledTimes(1);
});
it('caps rows, strips unknown fields and getters, and reports unavailable cleanup', async () => {
  prepare(); let reads = 0;
  const rows = Array.from({ length: 65 }, (_value, i) => ({ pid: i + 1, backendStartedAtUnixMs: 1000,
    state: 'idle', waitEventType: null, waitEvent: null }));
  Object.defineProperty(rows[0], 'state', { get() { reads += 1; return 'private-getter'; } });
  driver.query.mockResolvedValueOnce(rows).mockResolvedValueOnce(Array.from({ length: 65 }, () => ({ pid: 1,
    lockType: 'advisory', mode: 'ExclusiveLock', granted: false })));
  const observation = await observeApplicationLocalPostgresStartupWaits(binding(), async () => {});
  expect(observation.activity).toHaveLength(64); expect(observation.locks).toHaveLength(64);
  expect(observation).toMatchObject({ activityTruncated: true, locksTruncated: true }); expect(reads).toBe(0);
  driver.query.mockResolvedValue([]); driver.end.mockRejectedValue(new Error('private-close'));
  expect(await observeApplicationLocalPostgresStartupWaits(binding(), async () => {})).toMatchObject({ state: 'unavailable', reason: 'close' });
});


it('classifies server connection exhaustion without leaking an error message or widening privileges', async () => {
  prepare(); driver.begin.mockRejectedValue(Object.assign(new Error('private-server-message'), { code: '53300' }));
  const observation = await observeApplicationLocalPostgresStartupWaits(binding(), async () => {});
  expect(observation).toMatchObject({ state: 'unavailable', reason: 'currentness-or-query', sqlState: '53300' });
  expect(JSON.stringify(observation)).not.toContain('private-'); expect(driver.end).toHaveBeenCalledExactlyOnceWith({ timeout: 1 });
});

it('correlates only sampled same-role advisory holders by numeric lock identity, without raw labels', async () => {
  prepare(); driver.query.mockResolvedValueOnce([]).mockResolvedValueOnce([
    { pid: 12, lockType: 'advisory', mode: 'ExclusiveLock', granted: true, databaseId: 7, classid: 123, objid: 456, objsubid: 1 },
    { pid: 13, lockType: 'advisory', mode: 'ExclusiveLock', granted: false, databaseId: 7, classid: 123, objid: 456, objsubid: 1 },
    { pid: 14, lockType: 'advisory', mode: 'ExclusiveLock', granted: true, databaseId: 7, classid: 123, objid: 999, objsubid: 1 },
    { pid: 15, lockType: 'advisory', mode: 'ExclusiveLock', granted: false, databaseId: 'private-label', classid: 123, objid: 456, objsubid: 1 },
  ]);
  const observed = await observeApplicationLocalPostgresStartupWaits(binding(), async () => {});
  expect(observed.locks?.[1]).toMatchObject({ pid: 13, advisoryKey: '7:123:456:1', sameKeyGrantedPids: [12] });
  expect(observed.locks?.[2]).toMatchObject({ advisoryKey: '7:123:999:1', sameKeyGrantedPids: [14] });
  expect(observed.locks?.[3]?.advisoryKey).toBeUndefined(); expect(JSON.stringify(observed)).not.toContain('private-label');
});
