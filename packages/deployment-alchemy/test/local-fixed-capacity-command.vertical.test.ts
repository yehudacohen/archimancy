import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import type { fixedBackingCommand } from '../src/local-fixed-capacity-command.js';

interface CommandRuntimeExports { readonly fixedBackingCommand: typeof fixedBackingCommand; }

async function runner() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
    stderr: new PassThrough(), kill: vi.fn(() => true) });
  const spawn = vi.fn(() => child);
  const path = new URL('../src/local-fixed-capacity-command.ts', import.meta.url).pathname;
  const source = await readFile(path, 'utf8');
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const executable = ts.transpileModule(parsed.statements.filter(statement => !ts.isImportDeclaration(statement))
    .map(statement => statement.getText(parsed)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports: Partial<CommandRuntimeExports> = {};
  runInNewContext(executable, { exports, spawn, Buffer, setTimeout, clearTimeout, Error, Promise });
  // VM export boundary: assert the expected callable before using its source type.
  const command = exports.fixedBackingCommand;
  if (typeof command !== 'function') throw new Error('Missing actual command helper export');
  return { command, child, spawn };
}
afterEach(() => vi.useRealTimers());

it('cancellation joins TERM/KILL and child close before rejecting; uses exact argv and a closed env', async () => {
  vi.useFakeTimers(); const f = await runner();
  const controller = new AbortController(); const current = vi.fn(async () => {});
  let settled = false;
  const result = f.command({ assertCurrent: current, signal: controller.signal }, '/usr/bin/hdiutil',
    ['attach', '-plist', '-nomount', '-readonly', '/private/inert/data.sparseimage']);
  const observed = result.then(() => { throw new Error('Unexpected command success'); },
    (cause: unknown) => { settled = true; return cause; });
  await vi.waitFor(() => expect(f.spawn).toHaveBeenCalledTimes(1));
  expect(f.spawn).toHaveBeenCalledWith('/usr/bin/hdiutil',
    ['attach', '-plist', '-nomount', '-readonly', '/private/inert/data.sparseimage'],
    { shell: false, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' }, stdio: ['pipe', 'pipe', 'pipe'] });
  controller.abort();
  expect(f.child.kill).toHaveBeenCalledWith('SIGTERM');
  await vi.advanceTimersByTimeAsync(1001);
  expect(f.child.kill).toHaveBeenCalledWith('SIGKILL'); expect(settled).toBe(false);
  f.child.emit('close', null);
  expect(await observed).toHaveProperty('message', 'LOCAL_FIXED_BACKING_CANCELLED');
  expect(current).toHaveBeenCalledTimes(2);
});

it('preserves falsy fence loss after a launched child closes and returns no usable stdout', async () => {
  const f = await runner(); let checks = 0;
  const result = f.command({ assertCurrent: async () => { if (++checks === 2) throw false; },
    signal: new AbortController().signal }, '/usr/bin/hdiutil', ['info', '-plist']);
  const observed = result.catch((cause: unknown) => cause);
  await vi.waitFor(() => expect(f.spawn).toHaveBeenCalledTimes(1));
  f.child.stdout.emit('data', Buffer.from('private disk metadata'));
  f.child.emit('close', 0);
  expect(await observed).toBe(false);
});

it('already-lost authority prevents even a read-only command launch', async () => {
  const f = await runner();
  await expect(f.command({ assertCurrent: async () => { throw false; }, signal: new AbortController().signal },
    '/usr/bin/hdiutil', ['info', '-plist'])).rejects.toBe(false);
  expect(f.spawn).not.toHaveBeenCalled();
});


it.each([[16, 'nonzero'], [null, 'signal']] as const)('joined exit %s exposes only the closed command exit class', async (status, exitClass) => {
  const f = await runner();
  const result = f.command({ assertCurrent: async () => {}, signal: new AbortController().signal }, '/usr/bin/hdiutil', ['detach', '/dev/disk7']);
  const observed = result.catch((cause: unknown) => cause);
  await vi.waitFor(() => expect(f.spawn).toHaveBeenCalledTimes(1));
  f.child.stderr.emit('data', Buffer.from('private image path and daemon error'));
  f.child.emit('close', status);
  expect(await observed).toMatchObject({ message: 'LOCAL_FIXED_BACKING_COMMAND_FAILED', code: 'LOCAL_FIXED_BACKING_COMMAND_FAILED', exitClass });
  expect(String(await observed)).not.toContain('private image');
});
