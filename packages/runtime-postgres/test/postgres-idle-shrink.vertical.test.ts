// A pool that a burst grew must shrink back to what steady traffic uses. The
// driver hands out the most recently used idle connection, so under light
// traffic one connection stays warm and the others reach idle_timeout and close.
// Handing out the longest-idle connection first instead keeps every connection
// in rotation, so none ever idles out and a process holds its burst forever.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const probe = fileURLToPath(new URL('./fixtures/postgres-idle-shrink-probe.mjs', import.meta.url));
const driver = import.meta.resolve('postgres');

describe('a PostgreSQL pool after a burst', () => {
  it('closes the connections steady light traffic does not use', () => {
    const result = spawnSync(process.execPath, [probe, driver], { encoding: 'utf8', timeout: 20_000 });
    expect(result.status).toBe(0);
    const observed = JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '');
    expect(observed).toEqual({ opened: 3, open: 1 });
  });
});
