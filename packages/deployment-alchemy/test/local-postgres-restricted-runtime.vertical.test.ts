import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createApplicationLocalPostgresArtifacts } from '../src/local-postgres-artifacts.js';
import { observeApplicationLocalPostgresRestrictedRuntime } from '../src/local-postgres-connection.js';

const queryBoundary = vi.hoisted(() => ({
  async run(): Promise<void> {},
  admittedUrl: '',
}));

vi.mock('postgres', () => ({
  default(url: string) {
    queryBoundary.admittedUrl = url;
    const sql = async () => {
      await queryBoundary.run();
      return [{
        role: 'archimancy_runtime',
        database: 'archimancy',
        canLogin: true,
        superuser: false,
        bypassRls: false,
        createDb: false,
        createRole: false,
        replication: false,
        inherit: false,
        memberships: 0,
        rowSecurity: 'on',
      }];
    };
    Object.assign(sql, { end: async () => {} });
    return sql;
  },
}));

it('uses one endpoint and artifact snapshot across awaited SQL readiness', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-pg-runtime-snapshot-'));
  try {
    const originalDirectory = join(root, 'database');
    await createApplicationLocalPostgresArtifacts(originalDirectory, 'archimancy_runtime');
    const reads = { artifactDirectory: 0, hostname: 0, port: 0 };
    let artifactDirectory = originalDirectory;
    let hostname: '127.0.0.1' | 'host.docker.internal' = '127.0.0.1';
    let port = 23456;
    const input = {
      get artifactDirectory() { reads.artifactDirectory += 1; return artifactDirectory; },
      get hostname() { reads.hostname += 1; return hostname; },
      get port() { reads.port += 1; return port; },
    };
    queryBoundary.run = async () => {
      artifactDirectory = join(root, 'replacement');
      hostname = 'host.docker.internal';
      port = 34567;
    };
    const capability = await observeApplicationLocalPostgresRestrictedRuntime(input);
    const admitted = new URL(queryBoundary.admittedUrl);
    expect(capability.endpoint).toEqual({
      protocol: 'postgresql',
      hostname: '127.0.0.1',
      port: 23456,
    });
    expect(admitted.hostname).toBe('127.0.0.1');
    expect(admitted.port).toBe('23456');
    expect(new URL(capability.environmentValue()).port).toBe('23456');
    expect(reads).toEqual({ artifactDirectory: 1, hostname: 1, port: 1 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
