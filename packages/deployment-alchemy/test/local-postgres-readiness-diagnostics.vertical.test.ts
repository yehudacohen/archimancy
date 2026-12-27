import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createApplicationLocalPostgresArtifacts } from '../src/local-postgres-artifacts.js';
import { assertApplicationLocalPostgresWorkloadRole, observeApplicationLocalPostgresRestrictedRuntime } from '../src/local-postgres-connection.js';
const driver = vi.hoisted(() => ({ query: vi.fn(), end: vi.fn() }));
vi.mock('postgres', () => ({ default: () => Object.assign(driver.query, { end: driver.end }) }));
const roots: string[] = [];
afterEach(async () => { vi.resetAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const good = { role: 'archimancy_runtime', database: 'archimancy', canLogin: true, superuser: false,
  bypassRls: false, createDb: false, createRole: false, replication: false, inherit: false, memberships: 0, rowSecurity: 'on' };
async function observe() {
  const root = await mkdtemp(join(tmpdir(), 'native-pg-safe-diagnostic-')); roots.push(root);
  const artifactDirectory = join(root, 'database'); await createApplicationLocalPostgresArtifacts(artifactDirectory, 'archimancy_runtime');
  return observeApplicationLocalPostgresRestrictedRuntime({ artifactDirectory, hostname: '127.0.0.1', port: 23451 });
}
async function rejected(): Promise<Error> {
  try { await observe(); } catch (cause) { if (cause instanceof Error) return cause; throw new Error('Expected Error'); }
  throw new Error('Unexpected readiness');
}
it('retains actual query SQLSTATE without driver messages, URLs, query or cause', async () => {
  driver.query.mockRejectedValue(Object.assign(new Error('private-fixture-driver-value'), {
    code: '28P01', query: 'private-fixture-query', detail: 'private-fixture-detail', connection: 'postgresql://private-fixture' }));
  driver.end.mockResolvedValue(undefined);
  const error = await rejected();
  expect(error.message).toBe('LOCAL_POSTGRES_RESTRICTED_SQL_READINESS_INVALID');
  expect(error).toMatchObject({ phase: 'query', sqlState: '28P01', code: '28P01' });
  expect(error.cause).toBeUndefined(); expect(JSON.stringify(error)).not.toContain('private-fixture');
  expect(driver.end).toHaveBeenCalledExactlyOnceWith({ timeout: 2 });
});
it.each(['role', 'database', 'canLogin', 'superuser', 'bypassRls', 'createDb', 'createRole', 'replication', 'inherit', 'memberships', 'rowSecurity'])('reports only failed policy check %s and admits no capability', async check => {
  driver.query.mockResolvedValue([{ ...good, [check]: 'private-policy-value' }]); driver.end.mockResolvedValue(undefined);
  const error = await rejected(); expect(error).toMatchObject({ phase: 'role-policy', check });
  expect(Reflect.get(error, 'sqlState')).toBeUndefined(); expect(JSON.stringify(error)).not.toContain('private-policy-value');
});
it.each([{ rows: [] }, { rows: [good, good] }])('requires exactly one role row', async ({ rows }) => {
  driver.query.mockResolvedValue(rows); driver.end.mockResolvedValue(undefined);
  expect(await rejected()).toMatchObject({ phase: 'row-count', check: 'exactly-one-role-row' });
});
it('separates close failure and preserves primary query failure when cleanup also fails', async () => {
  driver.query.mockResolvedValue([good]); driver.end.mockRejectedValue(Object.assign(new Error('private-close'), { code: '57P01' }));
  expect(await rejected()).toMatchObject({ phase: 'close', sqlState: '57P01', cleanupFailed: true });
  driver.query.mockRejectedValue(Object.assign(new Error('private-query'), { code: '28P01' }));
  const error = await rejected(); expect(error).toMatchObject({ phase: 'query', sqlState: '28P01', cleanupFailed: true });
  expect(JSON.stringify(error)).not.toContain('private-');
});
it.each(['28P01\n', 'private-state', '', 'abcde', 'EINVAL', 'ZZ001'])('omits malformed SQLSTATE %j', async code => {
  driver.query.mockRejectedValue(Object.assign(new Error('private-query'), { code })); driver.end.mockResolvedValue(undefined);
  const error = await rejected(); expect(error).toMatchObject({ phase: 'query' });
  expect(Reflect.get(error, 'sqlState')).toBeUndefined(); expect(Reflect.get(error, 'code')).toBeUndefined();
});
it('does not invoke an SQLSTATE accessor and retains successful readiness behavior', async () => {
  let reads = 0; const hostile = Object.defineProperty(new Error('private-query'), 'code', { get() { reads += 1; return '28P01'; } });
  driver.query.mockRejectedValue(hostile); driver.end.mockResolvedValue(undefined); const error = await rejected();
  expect(reads).toBe(0); expect(Reflect.get(error, 'code')).toBeUndefined();
  driver.query.mockResolvedValue([good]); const binding = await observe(); expect(binding.role).toBe('archimancy_runtime');
  expect(binding.database).toBe('archimancy'); expect(JSON.stringify(binding)).not.toContain('postgresql://');
});

it.each(['57P03', '57P01', '08006', 'ECONNREFUSED', 'EPIPE'])('retries a starting server (%s) with a fresh connection, then admits it', async code => {
  for (let attempt = 0; attempt < 3; attempt++) driver.query.mockRejectedValueOnce(Object.assign(new Error('private-starting'), { code }));
  driver.query.mockResolvedValue([good]); driver.end.mockResolvedValue(undefined);
  expect((await observe()).role).toBe('archimancy_runtime');
  // Each attempt opened and retired its own connection.
  expect(driver.query).toHaveBeenCalledTimes(4); expect(driver.end).toHaveBeenCalledTimes(4);
});
it.each([
  'connect failed (server_login_retry)',
  'server conn crashed?',
  'pgbouncer cannot connect to server',
])('retries transient PgBouncer 08P01 message %j but fails fast on permanent 08P01 protocol violations', async (message) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    driver.query.mockRejectedValueOnce(Object.assign(new Error(message), { code: '08P01' }));
  }
  driver.query.mockResolvedValue([good]); driver.end.mockResolvedValue(undefined);
  expect((await observe()).role).toBe('archimancy_runtime');
  expect(driver.query).toHaveBeenCalledTimes(4);

  driver.query.mockReset();
  driver.query.mockRejectedValue(Object.assign(new Error('bind message supplies 2 parameters, but prepared statement requires 3'), { code: '08P01' }));
  expect(await rejected()).toMatchObject({ phase: 'query', sqlState: '08P01' });
  expect(driver.query).toHaveBeenCalledTimes(1);
});
it('retries a starting server for a workload role, but never a refused role or policy answer', async () => {
  const workload = { ...good, role: 'archimancy_w_neutral' };
  driver.end.mockResolvedValue(undefined);
  driver.query.mockRejectedValueOnce(Object.assign(new Error('private-starting'), { code: '57P03' }))
    .mockResolvedValueOnce([workload]).mockResolvedValueOnce([{ count: 0 }]);
  await expect(assertApplicationLocalPostgresWorkloadRole('postgres://neutral@127.0.0.1:1/archimancy', 'archimancy_w_neutral')).resolves.toBeUndefined();
  driver.query.mockReset(); driver.query.mockRejectedValue(Object.assign(new Error('private-refused'), { code: '28P01' }));
  expect(await rejected()).toMatchObject({ phase: 'query', sqlState: '28P01' });
  expect(driver.query).toHaveBeenCalledTimes(1);
  driver.query.mockReset(); driver.query.mockResolvedValue([{ ...good, superuser: true }]);
  expect(await rejected()).toMatchObject({ phase: 'role-policy', check: 'superuser' });
  expect(driver.query).toHaveBeenCalledTimes(1);
});

it('permits only the declared restricted bookkeeping owner role membership on a command-processor workload role', async () => {
  const workload = { ...good, role: 'archimancy_w_processor' };
  driver.end.mockResolvedValue(undefined);
  driver.query.mockResolvedValueOnce([workload]).mockResolvedValueOnce([{ count: 0 }]);
  await expect(assertApplicationLocalPostgresWorkloadRole(
    'postgres://neutral@127.0.0.1:1/archimancy',
    'archimancy_w_processor',
    undefined,
    { allowedBookkeepingOwnerRole: 'archimancy_bk_0123456789abcdef0123' },
  )).resolves.toBeUndefined();
  const [strings, ...params] = driver.query.mock.calls[0] ?? [];
  expect(Array.isArray(strings) ? strings.join(' ') : '').toContain('JOIN pg_roles g ON g.oid = m.roleid');
  expect(params).toContain('archimancy_bk_0123456789abcdef0123');
});

it('permits only the matching restricted bookkeeping owner role on a namespaced Local runtime role', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-pg-safe-diagnostic-')); roots.push(root);
  const artifactDirectory = join(root, 'database');
  const namespacedRole = 'archimancy_r_0123456789abcdef0123';
  await createApplicationLocalPostgresArtifacts(artifactDirectory, namespacedRole);
  driver.end.mockResolvedValue(undefined);
  driver.query.mockResolvedValueOnce([{ ...good, role: namespacedRole }]);
  const binding = await observeApplicationLocalPostgresRestrictedRuntime({ artifactDirectory, hostname: '127.0.0.1', port: 23451 });
  expect(binding.role).toBe(namespacedRole);
  const [strings, ...params] = driver.query.mock.calls[0] ?? [];
  expect(Array.isArray(strings) ? strings.join(' ') : '').toContain('JOIN pg_roles g ON g.oid = m.roleid');
  expect(params).toContain('archimancy_bk_0123456789abcdef0123');
});
