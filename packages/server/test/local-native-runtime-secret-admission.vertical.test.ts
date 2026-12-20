// typecast-file-boundary: test fixtures build a partial operation store and narrow observed results that the assertions then check.
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { createApiLocalNativeCompilerIssuer, createApiLocalNativeOperationAuthority } from '../src/local-native-compiler-issuer.js';

const entrypoint = resolve('packages/server/test/fixtures/local-native-runtime-secret-app.ts');

test('admits a migrated application whose runtime secret is read by a provider runtime', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-runtime-secret-admission-')));
  const options: Parameters<typeof createApiLocalNativeCompilerIssuer>[0] = { operationId: 'development', application: 'runtime-secret-native-api',
    entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root, releasedSnapshotRoot: join(root, 'released-v071-snapshot'),
    configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'generic-supervisor-state.json')] };
  try {
    const issued = await createApiLocalNativeCompilerIssuer(options).issue('development');
    // The secret's writers reach its database through their own named connection, beside the reader's private slot.
    expect(issued?.executionMaterialization?.runtimeConnections.map(connection => connection.consumerKind).sort())
      .toEqual(expect.arrayContaining(['provider', 'runtimeSecret']));
    let committed: unknown;
    const store = { async read() { return committed as never; }, async compareAndSet(_id: string, _expected: unknown, next: unknown) { committed = next; return true; } };
    await expect(createApiLocalNativeOperationAuthority(store as never, options).admit('development')).resolves.toMatchObject({ revision: 1 });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 300_000);
