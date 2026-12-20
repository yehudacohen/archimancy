import { chmod, lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';

it('refuses a Local feed poll interval the selected Scheduler cannot keep before emitting anything', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-native-schedule-interval-')));
  try {
    await chmod(root, 0o700);
    const privateArtifactRoot = join(root, 'artifacts');
    await mkdir(privateArtifactRoot, { mode: 0o700 });
    const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'neutral-feed-interval',
      entrypoint: resolve('packages/compiler/test/fixtures/feed-interval/seconds.ts'), compositionName: 'composition', profile: 'local',
      privateArtifactRoot, releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {},
      genericSupervisorRecordPaths: [join(root, 'legacy.json')], environment: 'fresh' });
    await expect(issuer.issue('development')).rejects.toMatchObject({ code: 'SCHEDULE_CADENCE_UNREPRESENTABLE',
      schedule: 'feed.neutral.interval-entries.v1', implementation: 'hatchet-scheduler' });
    await expect(lstat(join(privateArtifactRoot, 'runtime'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 300_000);
