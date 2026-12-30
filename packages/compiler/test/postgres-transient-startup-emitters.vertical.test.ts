import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const compilerSrc = join(import.meta.dirname, '..', 'src');

function readEmitterSource(relativePath: string): string {
  return readFileSync(join(compilerSrc, relativePath), 'utf8');
}

describe('compiler startup emitters retry transient PostgreSQL/PgBouncer failures', () => {
  it('wraps job store readiness and worker run reads in retryTransientPostgresStartup', () => {
    const source = readEmitterSource('application-jobs/index.ts');
    expect(source).toContain("import { retryTransientPostgresStartup } from '@archimancy/runtime-postgres/sql';");
    expect(source).toContain("await retryTransientPostgresStartup(() => store.read('__archimancy_job_store_readiness__'), { label: 'job-store-readiness' });");
    expect(source).toContain("const stored = await retryTransientPostgresStartup(() => store.read(workerRunId), { label: 'job-run-read' });");
  });

  it('wraps command processor startup observation in retryStartup without touching steady-state maintenance', () => {
    const source = readEmitterSource('application-processors/index.ts');
    expect(source).toContain("await retryStartup('PostgreSQL processor observation', () => observeCommandProcessor('running'));");
    expect(source).toContain("} else if (hasRelayFailure) {\n                await observeCommandProcessor('degraded', 'outbox-relay-failure', { ...databaseLag, relayFailures: activeRelayFailures });\n              } else {\n                await observeCommandProcessor('running');\n              }");
    expect(source).not.toContain("retryStartup('PostgreSQL processor observation', () => observeCommandProcessor('degraded'");
    const archiveStart = source.indexOf('archiveInFlight = (async () => {');
    const compactionStart = source.indexOf('modelChangesCompactionInFlight = (async () => {');
    const maintenanceStart = source.indexOf('maintenanceInFlight = (async () => {');
    expect(archiveStart).toBeGreaterThan(-1);
    expect(compactionStart).toBeGreaterThan(archiveStart);
    expect(maintenanceStart).toBeGreaterThan(compactionStart);
    expect(source.slice(archiveStart, compactionStart)).not.toContain('retryStartup(');
    expect(source.slice(compactionStart, maintenanceStart)).not.toContain('retryStartup(');
    expect(source.slice(maintenanceStart, source.indexOf('if (!heartbeatStopped)', maintenanceStart))).not.toContain('retryStartup(');
  });

  it('keeps workflow emitter byte-identical for Hatchet worker readiness and startup observation compatibility checks', () => {
    const source = readEmitterSource('application-workflows/source.ts');
    expect(source).toContain("await worker.waitUntilReady(${executionTarget === 'local' ? '30_000' : '60_000'});");
    expect(source).not.toContain("retryStartup('Hatchet worker readiness'");
    expect(source).toContain("await observeWorkflowRuntime('ready');");
  });

  it('wraps managed model bootstrap store initialization and activations in retryTransientPostgresStartup', () => {
    const source = readEmitterSource('application-managed-models/index.ts');
    expect(source).toContain("import { createApplicationPostgresSql, retryTransientPostgresStartup } from '@archimancy/runtime-postgres/sql';");
    expect(source).toContain("await retryTransientPostgresStartup(async () => {\n    await Promise.all([");
    expect(source).toContain("}, { label: 'managed-model-bootstrap' });");
  });

  it('executes emitted gateway readinessCheck transient classifier against PgBouncer 08P01, 57P01-57P03, transport codes, cycles, getters, and permanent errors', async () => {
    const source = readEmitterSource('application-reactive/index.ts');
    const line = source.split('\n').find((entry) => entry.startsWith('async function readinessCheck(boundary, check)'));
    if (!line) throw new Error('Expected readinessCheck emitter line');
    // typecast: runInNewContext returns untyped VM exports for the extracted readinessCheck function.
    const runtime = runInNewContext(`${line}\n; ({ readinessCheck })`, {
      pendingReadinessDependencies: new Map<string, number>(),
      stopping: false,
      Set,
      Object,
      Error,
    }) as { readinessCheck: <T>(boundary: string, check: () => Promise<T>) => Promise<T> };

    const transientErrors = [
      Object.assign(new Error('server login has been failing, cached error: connect failed (server_login_retry)'), { code: '08P01' }),
      Object.assign(new Error('conn failure'), { code: '08006' }),
      Object.assign(new Error('admin shutdown'), { code: '57P01' }),
      Object.assign(new Error('crash shutdown'), { code: '57P02' }),
      Object.assign(new Error('cannot connect now'), { code: '57P03' }),
      Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
      Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }),
      Object.assign(new Error('pipe'), { code: 'EPIPE' }),
      Object.assign(new Error('closed'), { code: 'CONNECTION_CLOSED' }),
      Object.assign(new Error('ended'), { code: 'CONNECTION_ENDED' }),
      Object.assign(new Error('connect timeout'), { code: 'CONNECT_TIMEOUT' }),
      new Error('cached error: connect failed (server_login_retry)'),
      new Error('server login has been failing'),
      new Error('outer', { cause: Object.assign(new Error('connect failed (server_login_retry)'), { sqlState: '08P01' }) }),
    ];

    for (const err of transientErrors) {
      let attempts = 0;
      const result = await runtime.readinessCheck('database:primary', async () => {
        attempts += 1;
        if (attempts === 1) throw err;
        return 'ok';
      });
      expect(result).toBe('ok');
      expect(attempts).toBe(2);
    }

    for (const permanent of [
      Object.assign(new Error('bind message supplies 2 parameters, but prepared statement requires 3'), { code: '08P01' }),
      Object.assign(new Error('auth failed'), { code: '28P01' }),
      Object.assign(new Error('missing db'), { code: '3D000' }),
    ]) {
      let attempts = 0;
      await expect(runtime.readinessCheck('database:primary', async () => {
        attempts += 1;
        throw permanent;
      })).rejects.toThrow('Provider database:primary not ready.');
      expect(attempts).toBe(1);
    }

    const cyclic: { code?: string; cause?: unknown } = { code: '42P01' };
    cyclic.cause = cyclic;
    let cyclicAttempts = 0;
    await expect(runtime.readinessCheck('database:primary', async () => {
      cyclicAttempts += 1;
      throw cyclic;
    })).rejects.toThrow('Provider database:primary not ready.');
    expect(cyclicAttempts).toBe(1);

    let getterReads = 0;
    const hostile = new Error('plain');
    for (const key of ['code', 'sqlState', 'message', 'cause']) {
      Object.defineProperty(hostile, key, {
        get() {
          getterReads += 1;
          return '08P01';
        },
        configurable: true,
      });
    }
    let hostileAttempts = 0;
    await expect(runtime.readinessCheck('database:primary', async () => {
      hostileAttempts += 1;
      throw hostile;
    })).rejects.toThrow('Provider database:primary not ready.');
    expect(hostileAttempts).toBe(1);
    expect(getterReads).toBe(0);
  });
});
