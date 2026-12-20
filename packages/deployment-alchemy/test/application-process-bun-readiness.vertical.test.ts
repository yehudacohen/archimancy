import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const execute = promisify(execFile);
it('retries the actual Bun fetch refusal until a real Bun child binds, preserving fences and deadline', async () => {
  const fixture = fileURLToPath(new URL('./fixtures/qualify-bun-readiness.ts', import.meta.url));
  const result = await execute(process.env.BUN_EXECUTABLE ?? 'bun', ['--no-env-file', fixture],
    { timeout: 15_000, maxBuffer: 16 * 1024 });
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toEqual({ runtime: 'bun', observedCode: 'ConnectionRefused', refusedProbes: 2,
    readyAfterBind: true, expiredDeadlineReady: false, exactFenceFailure: true, childClosed: true });
}, 20_000);
