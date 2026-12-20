import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createDiscoveryScratchDirectory,
  pruneStaleDiscoveryScratch,
  staleScratchAgeMs,
  withDiscoveryTemporaryRoot,
} from '../src/pipeline/entrypoint-discovery-cleanup.js';
import { discoverEntrypointExports } from '../src/pipeline/entrypoint-discovery.js';

const createdRoots: string[] = [];

async function scratchRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-scratch-'));
  createdRoots.push(root);
  return root;
}

async function age(directory: string, ms: number): Promise<void> {
  const then = new Date(Date.now() - ms);
  await utimes(directory, then, then);
}

afterEach(async () => {
  for (const root of createdRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('discovery scratch lifecycle', () => {
  it('removes a discovery run\'s scratch directory when the run ends', async () => {
    const root = await scratchRoot();
    const entrypoint = join(await scratchRoot(), 'entry.ts');
    await writeFile(entrypoint, 'export const answer = 42;\n');
    const result = await withDiscoveryTemporaryRoot(root, () => discoverEntrypointExports(entrypoint));
    expect(result.ok ? 'ok' : JSON.stringify(result.error)).toBe('ok');
    expect(await readdir(root)).toEqual([]);

    const failed = await withDiscoveryTemporaryRoot(root, () => discoverEntrypointExports(join(root, 'missing.ts')));
    expect(failed.ok).toBe(false);
    expect(await readdir(root)).toEqual([]);
  }, 120_000);

  it('does not grow the project scratch directory across repeated default-root runs', async () => {
    const project = await scratchRoot();
    const entrypoint = join(project, 'entry.ts');
    await writeFile(entrypoint, 'export const answer = 42;\n');
    const previous = process.cwd();
    process.chdir(project);
    try {
      for (let run = 0; run < 3; run += 1) {
        expect((await discoverEntrypointExports(entrypoint)).ok).toBe(true);
        expect(existsSync('.archimancy-tmp') ? await readdir('.archimancy-tmp') : []).toEqual([]);
      }
    } finally { process.chdir(previous); }
  }, 120_000);

  it('prunes a stale directory whose owner is dead', async () => {
    const root = await scratchRoot();
    const stale = join(root, 'discovery-abc123');
    await mkdir(stale);
    await writeFile(join(stale, '.archimancy-owner'), JSON.stringify({ pid: 2_147_483_000, started: 'Mon Jan  1 00:00:00 2024' }));
    await age(stale, staleScratchAgeMs + 60_000);
    const recentDead = join(root, 'discovery-recent');
    await mkdir(recentDead);
    const unrelated = join(root, 'cli-build-1');
    await mkdir(unrelated);
    await age(unrelated, staleScratchAgeMs * 2);

    expect(pruneStaleDiscoveryScratch(root)).toBe(1);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(recentDead)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
  });

  it('keeps a stale-looking directory whose owner is alive, and treats a reused pid as dead', async () => {
    const root = await scratchRoot();
    const live = await createDiscoveryScratchDirectory(root, 'isolated-discovery-');
    await age(live, staleScratchAgeMs * 3);
    const reused = join(root, 'discovery-reused');
    await mkdir(reused);
    await writeFile(join(reused, '.archimancy-owner'), JSON.stringify({ pid: process.pid, started: 'Mon Jan  1 00:00:00 2001' }));
    await age(reused, staleScratchAgeMs * 3);

    expect(pruneStaleDiscoveryScratch(root)).toBe(1);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(reused)).toBe(false);
  });
});
