// A generated worker process holds one PostgreSQL pool per database, leased from the runtime's shared pool, never a driver pool of its own.
import { describe, expect, test } from 'vitest';
import { satelliteHubWorkerSource } from '../src/application-satellites/hub-worker.js';

describe('generated satellite hub worker', () => {
  test('leases the process\'s shared PostgreSQL pool instead of opening its own', () => {
    const source = satelliteHubWorkerSource('/work/hub.ts', '/work/out');
    expect(source).toContain("import { leaseApplicationPostgresClient } from '@archimancy/runtime-postgres/sql';");
    expect(source).toContain('leaseApplicationPostgresClient(databaseUrl)');
    expect(source).not.toMatch(/postgres\(databaseUrl/u);
    expect(source).not.toContain("import('postgres')");
  });
});
