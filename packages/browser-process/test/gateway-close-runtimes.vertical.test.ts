import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const fixture = fileURLToPath(new URL('./fixtures/gateway-close.ts', import.meta.url));
// The Bun the repository pins (packageManager), or another chosen with ARCHIMANCY_TEST_BUN.
const bun = process.env.ARCHIMANCY_TEST_BUN ?? 'bun';
const available = spawnSync(bun, ['--version'], { encoding: 'utf8' }).status === 0;

describe.skipIf(!available)('browser protocol gateway teardown under Bun', () => {
  it('finishes closing after a client connected through it', () => {
    const run = spawnSync(bun, ['run', fixture], { encoding: 'utf8', timeout: 20_000 });
    expect(run.signal, run.stderr).toBeNull();
    // typecast: the fixture prints one JSON summary line; its fields are asserted below.
    const result = JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}') as { closed?: boolean; milliseconds?: number };
    expect(result.closed).toBe(true);
    expect(result.milliseconds).toBeLessThan(5_000);
  }, 30_000);
});
