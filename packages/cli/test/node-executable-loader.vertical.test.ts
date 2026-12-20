// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, test } from 'vitest';

const execFileAsync = promisify(execFile);
const temporaryDirectories: string[] = [];

describe('installed Node executable TypeScript loading', () => {
  afterAll(async () => {
    await Promise.all(temporaryDirectories.map((path) => rm(path, { recursive: true, force: true })));
  });

  test('registers the extensionless authored-TypeScript resolver before loading CLI commands', async () => {
    const bin = await readFile(resolve('packages/cli/dist/bin.js'), 'utf8');
    expect(bin).toContain('node-register-typescript.mjs');
    expect(bin).toMatch(/nodeOnlyCommands = new Set\(\[[\s\S]*["']build["']/u);
    expect(bin).toMatch(/nodeOnlyCommands = new Set\(\[[\s\S]*["']dev["']/u);

    const directory = await mkdtemp(join(tmpdir(), 'archimancy-node-loader-'));
    temporaryDirectories.push(directory);
    await writeFile(join(directory, 'dependency.ts'), 'export const value = "resolved";\n');
    await writeFile(join(directory, 'entrypoint.ts'), 'import { value } from "./dependency"; console.log(value);\n');

    const result = await execFileAsync(process.execPath, [
      '--import',
      resolve('packages/cli/dist/node-register-typescript.mjs'),
      join(directory, 'entrypoint.ts'),
    ]);
    expect(result.stdout.trim()).toBe('resolved');
  });

  test('hands CommonJS bytes to a synchronous hook that a Worker registers under the TypeScript loader', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-node-loader-cjs-'));
    temporaryDirectories.push(directory);
    await writeFile(join(directory, 'dependency.cjs'), 'module.exports = { value: "commonjs" };\n');
    // The Worker inherits the TypeScript loader and adds a synchronous pass-through hook, as discovery does.
    await writeFile(join(directory, 'worker.mjs'), [
      "import { registerHooks } from 'node:module';",
      "import { parentPort } from 'node:worker_threads';",
      'registerHooks({ load: (url, context, nextLoad) => nextLoad(url, context) });',
      "const { default: { value } } = await import('./dependency.cjs');",
      'parentPort.postMessage(value);',
    ].join('\n'));
    await writeFile(join(directory, 'entrypoint.mjs'), [
      "import { Worker } from 'node:worker_threads';",
      "const worker = new Worker(new URL('./worker.mjs', import.meta.url));",
      "worker.on('message', (value) => { console.log(value); worker.terminate(); });",
      "worker.on('error', (error) => { console.error(error.message); process.exitCode = 1; });",
    ].join('\n'));
    const result = await execFileAsync(process.execPath, [
      '--import',
      resolve('packages/cli/src/node-register-typescript.mjs'),
      join(directory, 'entrypoint.mjs'),
    ]).catch((error: { stdout: string; stderr: string }) => error);
    expect(result.stderr).not.toContain('"source" from the "load" hook');
    expect(result.stdout.trim()).toBe('commonjs');
  });

  test('fails closed after one node-build handoff when node resolves to Bun', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-node-handoff-'));
    temporaryDirectories.push(directory);
    const fakeBin = join(directory, 'bin');
    const attempts = join(directory, 'node-attempts.log');
    await mkdir(fakeBin, { recursive: true });
    const fakeNode = join(fakeBin, 'node');
    await writeFile(fakeNode, [
      '#!/bin/sh',
      'printf "attempt\\n" >> "$ARCHIMANCY_NODE_HANDOFF_COUNTER"',
      'exec bun "$@"',
      '',
    ].join('\n'));
    await chmod(fakeNode, 0o755);
    const runner = resolve('packages/cli/src/node-build-runner.mjs');
    const outcome = await new Promise<{ readonly code: number; readonly output: string }>((resolveOutcome, reject) => {
      const child = execFile('bun', [runner, '{}'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
          ARCHIMANCY_NODE_HANDOFF_COUNTER: attempts,
          ARCHIMANCY_NODE_BUILD_HANDOFF_ATTEMPT: undefined,
        },
      }, (error, stdout, stderr) => {
        if (error?.killed) return reject(new Error('node handoff exceeded its 5s process bound'));
        resolveOutcome({ code: error && typeof error.code === 'number' ? error.code : 0, output: `${stdout}${stderr}` });
      });
      const timeout = setTimeout(() => child.kill('SIGKILL'), 5_000);
      child.once('close', () => clearTimeout(timeout));
    });
    expect(outcome.code).not.toBe(0);
    expect(outcome.output).toContain('node handoff resolved to Bun');
    expect((await readFile(attempts, 'utf8')).trim().split('\n')).toEqual(['attempt']);
  }, 10_000);

  test('fails closed after one CLI entrypoint handoff when node resolves to Bun', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-cli-handoff-'));
    temporaryDirectories.push(directory);
    const fakeBin = join(directory, 'bin');
    const attempts = join(directory, 'node-attempts.log');
    await mkdir(fakeBin, { recursive: true });
    const fakeNode = join(fakeBin, 'node');
    await writeFile(fakeNode, [
      '#!/bin/sh',
      'printf "attempt\\n" >> "$ARCHIMANCY_NODE_HANDOFF_COUNTER"',
      'exec bun "$@"',
      '',
    ].join('\n'));
    await chmod(fakeNode, 0o755);
    const outcome = await new Promise<{ readonly code: number; readonly output: string }>((resolveOutcome, reject) => {
      const child = execFile('bun', [resolve('packages/cli/src/bin.ts'), 'build'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
          ARCHIMANCY_NODE_HANDOFF_COUNTER: attempts,
          ARCHIMANCY_NODE_CLI_HANDOFF_ATTEMPT: undefined,
        },
      }, (error, stdout, stderr) => {
        if (error?.killed) return reject(new Error('CLI node handoff exceeded its 5s process bound'));
        resolveOutcome({ code: error && typeof error.code === 'number' ? error.code : 0, output: `${stdout}${stderr}` });
      });
      const timeout = setTimeout(() => child.kill('SIGKILL'), 5_000);
      child.once('close', () => clearTimeout(timeout));
    });
    expect(outcome.code).not.toBe(0);
    expect(outcome.output).toContain('CLI requires Node for this command, but the node handoff resolved to Bun');
    expect((await readFile(attempts, 'utf8')).trim().split('\n')).toEqual(['attempt']);
  }, 10_000);

  test('forwards parent-only termination to the owned dev child and waits for cleanup', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-dev-signal-handoff-'));
    temporaryDirectories.push(directory);
    const fakeBin = join(directory, 'bin');
    const ready = join(directory, 'child-ready');
    const childPidPath = join(directory, 'child.pid');
    const signals = join(directory, 'child-signals.log');
    await mkdir(fakeBin, { recursive: true });
    const fakeNode = join(fakeBin, 'node');
    await writeFile(fakeNode, [
      '#!/bin/sh',
      'printf "%s\\n" "$$" > "$ARCHIMANCY_NODE_HANDOFF_CHILD_PID"',
      'trap \'printf "INT\\n" >> "$ARCHIMANCY_NODE_HANDOFF_SIGNALS"; exit 0\' INT',
      'trap \'printf "TERM\\n" >> "$ARCHIMANCY_NODE_HANDOFF_SIGNALS"; exit 0\' TERM',
      'printf "ready\\n" > "$ARCHIMANCY_NODE_HANDOFF_CHILD_READY"',
      'while :; do sleep 1; done',
      '',
    ].join('\n'));
    await chmod(fakeNode, 0o755);
    let childPid: number | undefined;
    let resolveOutcome!: (value: { readonly code: number; readonly signal?: string }) => void;
    const outcome = new Promise<{ readonly code: number; readonly signal?: string }>((resolve) => { resolveOutcome = resolve; });
    const parent = execFile('bun', [resolve('packages/cli/src/bin.ts'), 'dev'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
        ARCHIMANCY_NODE_HANDOFF_CHILD_READY: ready,
        ARCHIMANCY_NODE_HANDOFF_CHILD_PID: childPidPath,
        ARCHIMANCY_NODE_HANDOFF_SIGNALS: signals,
        ARCHIMANCY_NODE_CLI_HANDOFF_ATTEMPT: undefined,
      },
    }, (error) => resolveOutcome({
      code: error && typeof error.code === 'number' ? error.code : 0,
      ...(error?.signal ? { signal: error.signal } : {}),
    }));
    try {
      await waitForFile(ready);
      childPid = Number.parseInt(await readFile(childPidPath, 'utf8'), 10);
      parent.kill('SIGTERM');
      const completed = await Promise.race([
        outcome,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('dev handoff did not stop within 5s')), 5_000)),
      ]);
      expect(completed).toEqual({ code: 143 });
      expect(await readFile(signals, 'utf8')).toBe('TERM\n');
      expect(childPid).toBeTypeOf('number');
      expect(() => process.kill(childPid as number, 0)).toThrow();
    } finally {
      if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGKILL');
      if (childPid !== undefined) {
        try { process.kill(childPid, 'SIGKILL'); } catch { /* already stopped */ }
      }
    }
  }, 10_000);
});

async function waitForFile(path: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    try { await readFile(path); return; } catch { await new Promise(resolveWait => setTimeout(resolveWait, 10)); }
  }
  throw new Error(`Timed out waiting for ${path}.`);
}
