// A neutral generated-runtime bundle whose startup throws. It uses the same
// banner/footer every emitter passes to esbuild, packs the bundle as a worker
// image does (retained launcher plus source map), runs it under Node with
// --enable-source-maps, and observes only the process's stderr.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { packRetainedRuntimeModule } from '../src/retained-runtime-module.js';
import { generatedRuntimeBundleFrame, generatedRuntimeStartupFailureLimits } from '../src/generated-runtime-banner.js';

async function run(source: string, bundled: Record<string, string> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'neutral-startup-failure-'));
  try {
    for (const [name, text] of Object.entries(bundled)) await writeFile(join(home, name), text);
    await writeFile(join(home, 'entry.ts'), source);
    await build({
      absWorkingDir: home, entryPoints: ['entry.ts'], outfile: 'runtime.mjs', bundle: true, format: 'esm', platform: 'node',
      target: 'node22', minify: true, keepNames: true, lineLimit: 160, sourcemap: 'external', sourcesContent: false,
      ...generatedRuntimeBundleFrame,
    });
    expect(await readdir(home)).toContain('runtime.mjs.map');
    const bundle = await readFile(join(home, 'runtime.mjs'), 'utf8');
    await packRetainedRuntimeModule(join(home, 'runtime.mjs'), `sha256:${createHash('sha256').update(bundle).digest('hex')}`, join(home, 'runtime.mjs.map'));
    const result = spawnSync(process.execPath, ['--enable-source-maps', join(home, 'runtime.mjs')], { encoding: 'utf8', timeout: 20_000 });
    return { ...result, bundle };
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

const fill = 'x'.repeat(300_000);

it('prints one bounded structured line, with the message first, when a top-level await throws', async () => {
  const result = await run(`
    const marker = ${JSON.stringify(fill)};
    async function connectProviderClient(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 5));
      throw new Error('No token provided. Provide it by setting the CLIENT_TOKEN environment variable.', { cause: new TypeError('inner cause ' + marker.length) });
    }
    await connectProviderClient();
    console.log('unreachable');
  `);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe('');
  const lines = result.stderr.split('\n').filter((line) => line.length > 0);
  expect(lines).toHaveLength(1);
  expect(result.stderr.length).toBeLessThan(16 * 1024);
  expect(result.stderr.startsWith('{"level":"fatal"')).toBe(true);
  const report = JSON.parse(lines[0] ?? '');
  expect(report).toMatchObject({ component: 'archimancy-startup', msg: 'startup failed' });
  expect(report.error).toMatchObject({ name: 'Error', message: expect.stringContaining('No token provided') });
  expect(report.error.cause).toMatchObject({ name: 'TypeError', message: 'inner cause 300000' });
  expect(report.error.frames.length).toBeGreaterThan(0);
  expect(report.error.frames.length).toBeLessThanOrEqual(generatedRuntimeStartupFailureLimits.frames);
  // Source-mapped: the authored function name and file, not a generated line.
  expect(report.error.frames[0]).toMatch(/connectProviderClient:.*entry\.ts:\d+$/u);
});

it('bounds a huge message, a deep cause chain and a deep stack', async () => {
  const result = await run(`
    const deep = (n: number): never => { if (n === 0) { throw cause(0); } return deep(n - 1); };
    const cause = (depth: number): Error => {
      const error = new Error('m' + depth + ' ' + 'y'.repeat(100_000));
      if (depth < 12) (error as Error & { cause?: unknown }).cause = cause(depth + 1);
      return error;
    };
    deep(80);
  `);
  expect(result.status).toBe(1);
  expect(result.stderr.length).toBeLessThan(16 * 1024);
  expect(result.stderr.split('\n').filter(Boolean)).toHaveLength(1);
  const report = JSON.parse(result.stderr);
  expect(report.error.message.length).toBeLessThan(generatedRuntimeStartupFailureLimits.message + 40);
  expect(report.error.frames.length).toBeLessThanOrEqual(generatedRuntimeStartupFailureLimits.frames);
  let depth = 0;
  for (let cause = report.error.cause; cause; cause = cause.cause) depth += 1;
  expect(depth).toBeLessThanOrEqual(generatedRuntimeStartupFailureLimits.causeDepth + 1);
});

it('reports a non-Error throw and a rejected startup promise', async () => {
  const thrown = await run('throw "plain string failure";');
  expect(JSON.parse(thrown.stderr).error).toMatchObject({ message: 'plain string failure' });
  const rejected = await run('await Promise.reject(new RangeError("rejected at startup"));');
  expect(JSON.parse(rejected.stderr).error).toMatchObject({ name: 'RangeError', message: 'rejected at startup' });
});

it('lets the application own uncaught errors after startup, and never swallows a clean run', async () => {
  const clean = await run('console.log("ready");');
  expect(clean.status).toBe(0);
  expect(clean.stdout).toBe('ready\n');
  expect(clean.stderr).toBe('');
  const later = await run('console.log("ready"); setTimeout(() => { throw new Error("after startup"); }, 5);');
  expect(later.status).not.toBe(0);
  expect(later.stderr).toContain('after startup');
  expect(later.stderr).not.toContain('archimancy-startup');
});

it('leaves no pathological single line in the bundle', async () => {
  const result = await run(`
    import { a } from './lib.ts';
    console.log(a);
  `, { 'lib.ts': `export const a = [${Array.from({ length: 20_000 }, (_, index) => `{ k${index}: ${index} }`).join(', ')}].length;` });
  expect(result.status).toBe(0);
  expect(Math.max(...result.bundle.split('\n').map((line) => line.length))).toBeLessThan(4_000);
});
