import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

async function compileLocal(fixture: string) {
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-feed-interval-'));
  try {
    return (await compileTypeKroComposition({
      entrypoint: new URL(`./fixtures/feed-interval/${fixture}`, import.meta.url).pathname, compositionName: 'composition', profile: 'local',
      outDir, executionTarget: 'local', operationCatalogPolicy: 'development', runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true,
        allowedHostImports: [], sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } },
    }));
  } finally { await rm(outDir, { recursive: true, force: true }); }
}

it('refuses at compile time a feed poll interval its selected five-field cron Scheduler cannot keep', async () => {
  const refused = await compileLocal('seconds.ts');
  expect(refused.ok).toBe(false);
  if (refused.ok) return;
  expect(refused.error.code).toBe('COMPATIBILITY_FAILED');
  expect(refused.error.message).toContain('SCHEDULE_CADENCE_UNREPRESENTABLE: Schedule feed.neutral.interval-entries.v1 uses fixed interval 30s, which hatchet-scheduler cannot preserve');
  // The control: the same feed polled every minute compiles.
  const control = await compileLocal('minute.ts');
  expect(control.ok, control.ok ? undefined : control.error.message).toBe(true);
}, 300_000);
