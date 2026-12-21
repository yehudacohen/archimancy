import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createCompilationObservation, observeCompilationInputBytes, observeCompilationPhase } from '../src/pipeline/compilation-observation.js';
import { assertLocalRuntimeEntrypoint } from '../src/pipeline/local-runtime-entrypoint-validation.js';
import * as parser from '../src/pipeline/local-runtime-preflight-core.js';

// Real validator scheduling and entry-size metadata. Parser execution is inert;
// this source gate does not create compiler/parser/esbuild children.
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
it('observes actual preflight entry bytes and calls without persisting source or path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-preflight-bytes-')); roots.push(root);
  const source = join(root, 'entry.mjs'), bytes = Buffer.from('export const value = "private source marker";');
  await writeFile(source, bytes);
  const parse = vi.spyOn(parser, 'assertLocalRuntimeEntrypointInParser').mockResolvedValue(undefined);
  const observation = createCompilationObservation();
  await observation.run(async () => {
    for (let index = 0; index < 2; index++) await assertLocalRuntimeEntrypoint({ workload: 'neutral', source, digest: 'sha256:' + 'a'.repeat(64) });
  });
  expect(parse).toHaveBeenCalledTimes(2);
  expect(observation.snapshot()).toMatchObject({ state: 'complete', phases: expect.arrayContaining([expect.objectContaining({ phase: 'preflight', calls: 2, active: 0, inputBytes: bytes.length * 2 })]) });
  expect(JSON.stringify(observation.snapshot())).not.toContain(source);
  expect(JSON.stringify(observation.snapshot())).not.toContain('private source marker');
});
it('does not perform diagnostic measurements outside active phases and ignores failed or invalid samples', async () => {
  const measure = vi.fn(async () => 5); await observeCompilationInputBytes('preflight', measure); expect(measure).not.toHaveBeenCalled();
  const observation = createCompilationObservation();
  await observation.run(async () => {
    await observeCompilationInputBytes('preflight', measure); expect(measure).not.toHaveBeenCalled();
    await observeCompilationPhase('preflight', async () => {
      await observeCompilationInputBytes('preflight', async () => { throw new Error('PRIVATE_DIAGNOSTIC'); });
      for (const value of [-1, NaN, Infinity, 0.5]) await observeCompilationInputBytes('preflight', async () => value);
      await observeCompilationInputBytes('preflight', measure);
    });
  });
  expect(observation.snapshot().phases).toMatchObject([{ inputBytes: 5 }]);
  await observeCompilationInputBytes('preflight', measure); expect(measure).toHaveBeenCalledOnce();
});
it('keeps a validator failure when entry-size observation fails', async () => {
  const failure = new Error('NEUTRAL_VALIDATION_FAILURE');
  vi.spyOn(parser, 'assertLocalRuntimeEntrypointInParser').mockRejectedValueOnce(failure);
  const observation = createCompilationObservation();
  await expect(observation.run(() => assertLocalRuntimeEntrypoint({ workload: 'neutral', source: '/absent/neutral-entry.mjs', digest: 'sha256:' + 'a'.repeat(64) }))).rejects.toBe(failure);
  expect(observation.snapshot()).toMatchObject({ state: 'failed', phases: expect.arrayContaining([expect.objectContaining({ phase: 'preflight', calls: 1, failures: 1 })]) });
  expect(observation.snapshot().phases[0]).not.toHaveProperty('inputBytes');
});

it('does not attach a delayed size result to a phase that already finished', async () => {
  let release = () => {}; const gate = new Promise<void>(resolve => { release = resolve; });
  const observation = createCompilationObservation();
  await observation.run(async () => {
    let sample: Promise<void> | undefined;
    await observeCompilationPhase('preflight', async () => { sample = observeCompilationInputBytes('preflight', async () => { await gate; return 99; }); });
    release(); await sample;
  });
  expect(observation.snapshot().phases[0]).not.toHaveProperty('inputBytes');
});

it('bounds a never-settling size diagnostic and observes its late rejection', async () => {
  vi.useFakeTimers(); let reject = (_cause: unknown) => {};
  const held = new Promise<number>((_resolve, fail) => { reject = fail; }), observation = createCompilationObservation();
  try {
    const work = observation.run(() => observeCompilationPhase('preflight', () => observeCompilationInputBytes('preflight', () => held)));
    await vi.advanceTimersByTimeAsync(251); await work;
    expect(observation.snapshot()).toMatchObject({ state: 'complete', phases: [{ phase: 'preflight', active: 0 }] });
    expect(observation.snapshot().phases[0]).not.toHaveProperty('inputBytes');
    reject(new Error('PRIVATE_LATE_STAT_FAILURE')); await Promise.resolve();
  } finally { vi.useRealTimers(); }
});
it('does not count a symlink entry as file input bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-preflight-link-')); roots.push(root);
  const source = join(root, 'entry.mjs'), link = join(root, 'linked.mjs'); await writeFile(source, 'export const value=1;'); await symlink(source, link);
  vi.spyOn(parser, 'assertLocalRuntimeEntrypointInParser').mockResolvedValue(undefined);
  const observation = createCompilationObservation();
  await observation.run(() => assertLocalRuntimeEntrypoint({ workload: 'neutral', source: link, digest: 'sha256:' + 'a'.repeat(64) }));
  expect(observation.snapshot().phases[0]).not.toHaveProperty('inputBytes');
});
