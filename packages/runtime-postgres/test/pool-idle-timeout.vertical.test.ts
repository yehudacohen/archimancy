import {
  applicationPostgresIdleTimeoutSeconds,
  applicationPostgresMaxLifetimeEnvironment,
  applicationPostgresMaxLifetimeSeconds,
  applicationPostgresPoolOptions,
  applicationPostgresProcessMaxLifetimeSeconds,
  applicationPostgresProcessPoolMax,
  applicationPostgresProcessReadOnly,
  applicationPostgresReadOnlyEnvironment,
  applicationPostgresWorkloadPoolCeiling,
} from '@archimancy/archimancy/postgres-runtime-contract';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createPostgresDecisionInvocationStore } from '../src/decision-invocation-store.js';
import { createPostgresApplicationJobStore } from '../src/job-store.js';
import {
  createApplicationPostgresMixedGatewayCommandSql,
  createApplicationPostgresMixedGatewayQueryRuntime,
  createApplicationPostgresQueryRuntime,
} from '../src/query-runtime.js';
import { createPostgresApplicationSagaStore } from '../src/saga-store.js';
import {
  createApplicationPostgresDrizzle,
  createApplicationPostgresSql,
  createApplicationProviderPrivatePostgresRuntime,
  leaseApplicationPostgresClient,
} from '../src/sql.js';

// Capture the pools the driver opens and ends; no server is contacted.
const opened = vi.hoisted((): { url: string; options: Record<string, unknown>; ended: boolean; serializers: Record<number, unknown> }[] => []);
vi.mock('postgres', () => {
  const pool = (url: string, options: Record<string, unknown>) => {
    const serializers: Record<number, unknown> = {};
    const record = { url, options, ended: false, serializers };
    opened.push(record);
    const sql = Object.assign(async () => [], {
      unsafe: async () => [], begin: async () => undefined, json: (value: unknown) => value,
      end: async () => { record.ended = true; },
      options: { parsers: {}, serializers: record.serializers },
    });
    return sql;
  };
  // The owned postgres.js patch marks a driver whose queries may carry their own codecs.
  return { default: Object.assign(pool, { archimancyQueryCodecs: true }) };
});

afterEach(() => { opened.length = 0; vi.unstubAllEnvs(); });

const url = 'postgres://user:pass@pool.invalid:5432/app';

describe('runtime PostgreSQL pools', () => {
  test('close idle connections after 30 s and recycle each after 30 min (or configured ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS)', async () => {
    expect(applicationPostgresIdleTimeoutSeconds).toBe(30);
    expect(applicationPostgresMaxLifetimeSeconds).toBe(1800);
    expect(applicationPostgresMaxLifetimeEnvironment).toBe('ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS');
    expect(applicationPostgresReadOnlyEnvironment).toBe('ARCHIMANCY_POSTGRES_READ_ONLY');
    expect(applicationPostgresProcessReadOnly({})).toBe(false);
    expect(applicationPostgresProcessReadOnly({ ARCHIMANCY_POSTGRES_READ_ONLY: '' })).toBe(false);
    expect(applicationPostgresProcessReadOnly({ ARCHIMANCY_POSTGRES_READ_ONLY: 'false' })).toBe(false);
    expect(applicationPostgresProcessReadOnly({ ARCHIMANCY_POSTGRES_READ_ONLY: 'true' })).toBe(true);
    for (const invalid of ['yes', '1', 'TRUE']) {
      expect(() => applicationPostgresProcessReadOnly({ ARCHIMANCY_POSTGRES_READ_ONLY: invalid }))
        .toThrow('ARCHIMANCY_POSTGRES_READ_ONLY_INVALID');
    }
    expect(applicationPostgresPoolOptions({ max: 1 })).toEqual({ max: 1, idle_timeout: 30, max_lifetime: 1800 });
    expect(applicationPostgresPoolOptions({ max: 1, idle_timeout: 2 })).toEqual({ max: 1, idle_timeout: 2, max_lifetime: 1800 });
    expect(applicationPostgresPoolOptions({ max: 1, max_lifetime: 45 })).toEqual({ max: 1, idle_timeout: 30, max_lifetime: 45 });
    expect(applicationPostgresProcessMaxLifetimeSeconds({})).toBe(1800);
    expect(applicationPostgresProcessMaxLifetimeSeconds({ ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS: '' })).toBe(1800);
    expect(applicationPostgresProcessMaxLifetimeSeconds({ ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS: '90' })).toBe(90);
    for (const invalid of ['0', '-5', '1.5', 'abc', ' 90']) {
      expect(() => applicationPostgresProcessMaxLifetimeSeconds({ ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS: invalid }))
        .toThrow('ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS_INVALID');
    }
    vi.stubEnv('ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS', '90');
    expect(applicationPostgresPoolOptions({ max: 1 })).toEqual({ max: 1, idle_timeout: 30, max_lifetime: 90 });
    const shortLived = createApplicationPostgresSql(url);
    expect(opened[0]?.options.max_lifetime).toBe(90);
    await shortLived.end();
  });

  test('every runtime subsystem of a process leases one pool per database instead of opening its own', async () => {
    const sql = createApplicationPostgresSql(url, { max: 5 });
    const command = createApplicationPostgresMixedGatewayCommandSql(url, { max: 6 });
    const jobs = createPostgresApplicationJobStore({ databaseUrl: url, applicationId: 'app', deploymentId: 'deployment' });
    const sagas = createPostgresApplicationSagaStore({ databaseUrl: url, applicationId: 'app', deploymentId: 'deployment' });
    const decisions = createPostgresDecisionInvocationStore({ databaseUrl: url, applicationId: 'app', deploymentId: 'deployment' });
    const provider = createApplicationProviderPrivatePostgresRuntime(url, 'app');
    const last = leaseApplicationPostgresClient(url);
    const ending = [() => sql.end(), () => command.end(), () => jobs.close(), () => sagas.close(), () => decisions.close(), () => provider.end()];
    expect(opened).toHaveLength(1);
    expect(opened[0]?.options).toMatchObject({ max: 8, idle_timeout: 30, max_lifetime: 1800, prepare: false });
    // A pool ends with its last lease, not with the first subsystem that stops.
    for (const end of ending) await end();
    expect(opened[0]?.ended).toBe(false);
    await last.end();
    expect(opened[0]?.ended).toBe(true);
    // An ended lease refuses new work instead of reaching the shared pool.
    await expect(sql.unsafe('select 1')).rejects.toMatchObject({ code: 'CONNECTION_ENDED' });
  });

  test('a Drizzle client shares the raw SQL users\' pool, with its codecs on its own view', async () => {
    const raw = createApplicationPostgresSql(url);
    const relational = createApplicationPostgresDrizzle(url);
    const query = createApplicationPostgresMixedGatewayQueryRuntime(url, {});
    const closed = createApplicationPostgresQueryRuntime(url, {});
    // The URL's one pool, and the closed query runtime's pool with its exact connection fields.
    expect(opened).toHaveLength(2);
    expect(opened.every(pool => pool.serializers[3802] === undefined)).toBe(true);
    expect(relational.database.$client.options.serializers[3802]).toBeTypeOf('function');
    expect(opened[1]?.options).toMatchObject({ host: ['pool.invalid'], port: [5432], user: 'user', database: 'app' });
    await Promise.all([raw.end(), relational.client.end(), query.client.end(), closed.client.end()]);
    expect(opened.every(pool => pool.ended)).toBe(true);
  });

  test('the pool size is the process ceiling its deployment declares', () => {
    vi.stubEnv('ARCHIMANCY_POSTGRES_POOL_MAX', '5');
    createApplicationPostgresSql(url);
    expect(opened[0]?.options.max).toBe(5);
    expect(applicationPostgresProcessPoolMax({})).toBe(8);
    expect(() => applicationPostgresProcessPoolMax({ ARCHIMANCY_POSTGRES_POOL_MAX: '1' })).toThrow('ARCHIMANCY_POSTGRES_POOL_MAX_INVALID');
    expect(() => applicationPostgresProcessPoolMax({ ARCHIMANCY_POSTGRES_POOL_MAX: '4.5' })).toThrow('ARCHIMANCY_POSTGRES_POOL_MAX_INVALID');
  });

  test('a workload ceiling is its slots plus a small reserve, within bounds', () => {
    expect(applicationPostgresWorkloadPoolCeiling({ taskSlots: 4, durableSlots: 2 })).toBe(8);
    expect(applicationPostgresWorkloadPoolCeiling({ taskSlots: 16, durableSlots: 16 })).toBe(16);
    expect(applicationPostgresWorkloadPoolCeiling({ concurrency: 1 })).toBe(3);
    expect(applicationPostgresWorkloadPoolCeiling({})).toBe(8);
    expect(applicationPostgresWorkloadPoolCeiling({ taskSlots: 16, connections: 40 })).toBe(40);
    expect(applicationPostgresWorkloadPoolCeiling({ connections: 1 })).toBe(2);
    expect(() => applicationPostgresWorkloadPoolCeiling({ taskSlots: 0 })).toThrow('ARCHIMANCY_POSTGRES_POOL_CEILING_INVALID');
  });

  test('generated projection and stream workers pass a shared sql pool to stream retention instead of churning one-shot databaseUrl pools', async () => {
    const reactiveSource = await readFile(
      fileURLToPath(new URL('../../compiler/src/application-reactive/index.ts', import.meta.url)),
      'utf8',
    );
    expect(reactiveSource).not.toMatch(/enforcePostgresApplicationStreamRetention\(\{\s*stream,\s*databaseUrl\b/u);
    expect(reactiveSource).toMatch(/enforcePostgresApplicationStreamRetention\(\{\s*stream,\s*sql:\s*projectionStreamSql\b/u);
    expect(reactiveSource).toMatch(/enforcePostgresApplicationStreamRetention\(\{\s*stream,\s*sql:\s*processorAuthoritySql\b/u);
  });

  test('runtime and generated workloads lease the shared pool instead of opening their own sized pools', async () => {
    const roots = ['archimancy', 'compiler', 'runtime-postgres', 'runtime-aws'].map(name => fileURLToPath(new URL(`../../${name}/src/`, import.meta.url)));
    // A literal idle window, or a pool the driver opens with its own size, bypasses the process's shared pool. A
    // single-connection client is a dedicated session (LISTEN), which must not share the pool.
    const offenders: string[] = [];
    for (const root of roots) {
      for (const entry of await readdir(root, { recursive: true })) {
        if (!entry.endsWith('.ts')) continue;
        const source = await readFile(join(root, entry), 'utf8');
        if (/idle_timeout:\s*\d/u.test(source) || /[^\w.]postgres\([^)]*\{\s*max:\s*(?:[02-9a-zA-Z(]|1\d)/u.test(source)) offenders.push(join(root, entry));
      }
    }
    expect(offenders).toEqual([]);
  });
});
