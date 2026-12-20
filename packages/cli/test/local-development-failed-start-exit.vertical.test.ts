import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { localFailureReason } from '../src/local-development-command.js';

/**
 * Runs `archimancy dev` as a process and measures how long it lives after it
 * reports the failure. Nothing may keep a finished command alive: a process
 * that outlives its command holds whatever waits on it (a terminal, a script,
 * a shared-machine claim).
 */
async function runDev(args: readonly string[], options: { readonly cwd: string; readonly budgetMs: number }) {
  // The built CLI, as an application runs it (the implemented-test run builds the packages first).
  const child = spawn('node', [resolve(process.cwd(), 'packages/cli/dist/bin.js'), 'dev', ...args], {
    cwd: options.cwd, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ARCHIMANCY_FAILED_START_FIXTURE_CONTEXT: dockerContext() } });
  let output = '', failedAt: number | undefined;
  const observe = (chunk: Buffer) => {
    output += chunk.toString('utf8');
    if (failedAt === undefined && output.includes('Local application failed')) failedAt = performance.now();
  };
  child.stdout.on('data', observe);
  child.stderr.on('data', observe);
  const timer = setTimeout(() => child.kill('SIGKILL'), options.budgetMs);
  const [status, signal] = await new Promise<[number | null, NodeJS.Signals | null]>(done => child.once('close', (code, killed) => done([code, killed])));
  clearTimeout(timer);
  return { status, signal, output, exitAfterFailureMs: failedAt === undefined ? undefined : performance.now() - failedAt };
}

function dockerContext(): string {
  try { return execFileSync('docker', ['context', 'show'], { encoding: 'utf8' }).trim() || 'default'; }
  catch { return 'default'; }
}

test('a Local start that fails exits non-zero promptly after reporting its failure', async () => {
  // Like an application's own directory, the run directory is outside the workspace: the CLI runs its built packages.
  const cwd = await mkdtemp(join(tmpdir(), 'archimancy-failed-start-exit-'));
  // Hold the fixture's database port: the start is refused by its fresh host observation. A port another
  // process already holds refuses it the same way.
  const holder = createServer(socket => socket.destroy());
  await new Promise<void>(listening => {
    holder.once('error', () => listening());
    holder.listen(25461, '127.0.0.1', listening);
  });
  try {
    const run = await runDev([resolve(process.cwd(), 'packages/cli/test/fixtures/local-failed-start-app.ts'),
      '--profile', 'local', '--no-portal', '--composition-name', 'composition', '--out-dir', join(cwd, 'out')], { cwd, budgetMs: 240_000 });
    expect(run.signal, run.output).toBeNull();
    expect(run.status).toBe(1);
    // Refused inside the start, after compilation: the path whose compiler work outlived the command.
    expect(run.output).toContain('Local application failed: LOCAL_NATIVE_OPERATION_FRESH_HOST_PORT_PRESENT');
    expect(run.output).not.toContain('Local application ready');
    // Exiting needs no more than the command's own teardown, and no handle outlives it
    // (the CLI's exit backstop names any it had to cut off).
    expect(run.exitAfterFailureMs).toBeLessThan(15_000);
    expect(run.output).not.toContain('kept the process alive');
  } finally {
    if (holder.listening) await new Promise(closed => holder.close(closed));
    await rm(cwd, { recursive: true, force: true });
  }
}, 300_000);

test('a combined failure is reported with the distinct reasons beneath it', () => {
  const identity = new Error('LOCAL_ORY_UNREADY');
  const combined = new AggregateError([identity, new Error('wrapped', { cause: identity }), new Error('LOCAL_NEUTRAL_RETIREMENT_FAILED')],
    'Application apply and controller failed.');
  expect(localFailureReason(combined)).toBe(['Application apply and controller failed.', '  - LOCAL_ORY_UNREADY', '  - wrapped',
    '  - LOCAL_NEUTRAL_RETIREMENT_FAILED'].join('\n'));
  expect(localFailureReason(new Error('LOCAL_SINGLE', { cause: identity }))).toBe('LOCAL_SINGLE');
});
