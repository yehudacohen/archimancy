// typecast-file-boundary: the test spawns its worker with stdin, stdout and an fd 3 pipe, and reads JSON-line replies.
// Delivery through Archimancy's real Local worker channel on fd 3, in a plain Node worker.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, expect, it } from 'vitest';

const compatibilityId = 'sha256:' + 'c'.repeat(64);
const callback = (module: string) => ({ module, digest: 'sha256:' + createHash('sha256').update(module).digest('hex') });
let directory = '', worker = '';

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'archimancy-biomancy-worker-'));
  worker = join(directory, 'worker.mjs');
  await build({ entryPoints: [fileURLToPath(new URL('./fixtures/local-worker.ts', import.meta.url))], outfile: worker,
    bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent',
    tsconfig: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) });
});
afterAll(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

function lines(stream: NodeJS.ReadableStream) {
  const queue: string[] = [], waiting: ((line: string) => void)[] = [];
  let buffered = '';
  stream.on('data', chunk => {
    buffered += String(chunk);
    for (let end = buffered.indexOf('\n'); end >= 0; end = buffered.indexOf('\n')) {
      const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
      const next = waiting.shift(); if (next) next(line); else queue.push(line);
    }
  });
  return () => new Promise<string>((resolve, reject) => {
    const line = queue.shift(); if (line !== undefined) { resolve(line); return; }
    const timer = setTimeout(() => reject(new Error('Timed out waiting for the worker')), 5_000);
    waiting.push(value => { clearTimeout(timer); resolve(value); });
  });
}

it('installs a named-binding callback, declines an unusable one with its reason, and keeps the channel open', async () => {
  const child = spawn('node', [worker], { stdio: ['pipe', 'pipe', 'inherit', 'pipe'] });
  try {
    const output = lines(child.stdout!), pipe = child.stdio[3] as Duplex, replies = lines(pipe);
    expect(await output()).toBe('"ready"');
    const call = async () => { child.stdin!.write('\n'); return JSON.parse(await output()) as unknown; };
    const send = async (sequence: number, expectedGeneration: number, expectedArtifactId: string | null,
      artifact: ReturnType<typeof callback>, bindingNames: string[]) => {
      pipe.write(JSON.stringify({ version: 'archimancy.local-member-update/v1', sequence, pid: child.pid, memberId: 'query',
        expectedGeneration, expectedArtifactId, compatibilityId, bindingNames, artifact }) + '\n');
      return JSON.parse(await replies()) as Record<string, unknown>;
    };
    expect(await call()).toBe('old:x');
    const edited = callback('export default (database, helper) => (input => "new:" + helper(database, input));\n');
    expect(await send(1, 1, null, edited, ['database', 'helper'])).toMatchObject({ outcome: 'replaced', generation: 2 });
    expect(await call()).toBe('new:row:x');
    expect(await send(2, 2, edited.digest, callback('export default () => 1;\n'), [])).toMatchObject({
      outcome: 'restart-required', generation: 2, reason: 'restart-required (process: callback factory did not return a function)' });
    expect(await call()).toBe('new:row:x');
    const restored = callback('export default (helper) => (input => "restored:" + input);\n');
    expect(await send(3, 2, edited.digest, restored, ['helper'])).toMatchObject({ outcome: 'replaced', generation: 3 });
    expect(await call()).toBe('restored:x');
  } finally { child.kill(); }
});
