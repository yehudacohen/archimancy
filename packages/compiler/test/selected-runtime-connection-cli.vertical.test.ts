import { spawnSync } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';

test('actual CLI build rejects missing qualified binding and accepts the explicit Starter binding', async () => {
  const entrypoint = new URL('./fixtures/selected-runtime-connection-app.ts', import.meta.url).pathname;
  for (const profile of ['developer', 'starter']) {
    const outDir = await mkdtemp(join(tmpdir(), `archimancy-selected-connection-cli-${profile}-`));
    try {
      const cli = spawnSync(process.env.BUN_EXECUTABLE ?? 'bun', [
        'run', 'archimancy', 'build', entrypoint, '--typekro', '--composition-name', 'composition',
        '--out-dir', outDir, '--profile', profile,
      ], { cwd: process.cwd(), encoding: 'utf8', timeout: 120_000 });
      expect(cli.error).toBeUndefined();
      if (profile === 'developer') {
        expect(cli.status).not.toBe(0);
        expect(cli.stderr).toContain('CONNECTION_PROVIDER_BINDING_MISSING');
        await expect(access(join(outDir, 'typekro', 'application-graph.json'))).rejects.toThrow();
      } else {
        expect(cli.status, cli.stderr).toBe(0);
        await expect(access(join(outDir, 'typekro', 'application-graph.json'))).resolves.toBeUndefined();
      }
    } finally { await rm(outDir, { recursive: true, force: true }); }
  }
}, 180_000);
