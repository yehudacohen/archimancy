import { lstat, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createCompilerOutputRun, pruneCompletedCompilerOutputRuns, withBoundedCompilerOutputRetention,
  withCompilerOutputRun } from '../src/output-lifecycle.js';

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-bounded-output-')));
  return { root, category: join(root, '.archimancy', 'check') };
}
const absent = async (path: string) => lstat(path).then(() => false, cause => {
  if (cause.code === 'ENOENT') return true; throw cause;
});

it.each(['check', 'generated', 'web-artifacts'])('keeps the last completed owned %s runs, defaulting to three', async category => {
  const { root } = await fixture();
  const parent = join(root, '.archimancy', category);
  try {
    for (let index = 0; index < 5; index++) await withCompilerOutputRun({ root: parent, runId: `run-${index}`,
      retention: 'retained' }, async run => { await writeFile(join(run.path, 'artifact.bin'), 'inert'); });
    expect((await readdir(parent)).sort()).toEqual(['run-2', 'run-3', 'run-4']);
  } finally { await rm(root, { recursive: true }); }
});

it('preserves active, pinned, unowned, symlinked and state-containing output', async () => {
  const { root, category } = await fixture();
  try {
    await createCompilerOutputRun({ root: category, runId: 'active', retention: 'retained' });
    await mkdir(join(category, 'unowned')); await writeFile(join(category, 'unowned', 'value'), 'consumer');
    for (const name of ['pinned', 'protected', 'linked']) await withCompilerOutputRun({ root: category,
      runId: name, retention: 'retained', maxCompletedRuns: 50 }, async run => {
      if (name === 'pinned') await writeFile(join(run.path, '.archimancy-output-pin'), 'review');
      if (name === 'protected') { await mkdir(join(run.path, 'state')); await writeFile(join(run.path, 'state', 'value'), 'inert state'); }
      if (name === 'linked') await symlink(join(category, 'unowned'), join(run.path, 'elsewhere'));
    });
    await withCompilerOutputRun({ root: category, runId: 'latest', retention: 'retained', maxCompletedRuns: 1 }, async () => {});
    expect((await readdir(category)).sort()).toEqual(['active', 'latest', 'linked', 'pinned', 'protected', 'unowned']);
  } finally { await rm(root, { recursive: true }); }
});

it.each(['state', 'local', 'runtime', 'deploy'])('never prunes the protected %s root or nested disposable-looking roots', async name => {
  const { root } = await fixture();
  const parent = join(root, '.archimancy', name, '.archimancy', 'check');
  try {
    for (let index = 0; index < 3; index++) await withCompilerOutputRun({ root: parent,
      runId: `run-${index}`, retention: 'retained', maxCompletedRuns: 1 }, async () => {});
    expect(await pruneCompletedCompilerOutputRuns(parent, 1)).toEqual([]);
    expect(await readdir(parent)).toHaveLength(3);
  } finally { await rm(root, { recursive: true }); }
});

it('does not adopt preexisting output and refuses reopening an owned run', async () => {
  const { root, category } = await fixture();
  try {
    await mkdir(join(category, 'existing'), { recursive: true });
    let calls = 0;
    await withBoundedCompilerOutputRetention(join(category, 'existing'), async () => { calls++; });
    expect(await readdir(join(category, 'existing'))).toEqual([]);
    await withBoundedCompilerOutputRetention(join(category, 'new-run'), async () => { calls++; });
    await expect(withBoundedCompilerOutputRetention(join(category, 'new-run'), async () => { calls++; }))
      .rejects.toThrow('already owned');
    expect(calls).toBe(2);
  } finally { await rm(root, { recursive: true }); }
});

it('bounds failed completed runs without replacing the original compiler failure', async () => {
  const { root, category } = await fixture();
  const failure = new Error('inert compile failure');
  try {
    await withCompilerOutputRun({ root: category, runId: 'older', retention: 'retained' }, async () => {});
    await expect(withCompilerOutputRun({ root: category, runId: 'failure', retention: 'retained', maxCompletedRuns: 1 },
      async () => { throw failure; })).rejects.toBe(failure);
    expect(await absent(join(category, 'older'))).toBe(true);
    expect(await absent(join(category, 'failure'))).toBe(false);
  } finally { await rm(root, { recursive: true }); }
});

it('preserves malformed completion markers and rejects limits before allocating output', async () => {
  const { root, category } = await fixture();
  try {
    await withCompilerOutputRun({ root: category, runId: 'bad-marker', retention: 'retained' }, async () => {});
    await writeFile(join(category, 'bad-marker', '.archimancy-output-completed.json'), '{invalid');
    await withCompilerOutputRun({ root: category, runId: 'newest', retention: 'retained', maxCompletedRuns: 1 }, async () => {});
    expect(await absent(join(category, 'bad-marker'))).toBe(false);
    await expect(withBoundedCompilerOutputRetention(join(category, 'invalid-limit'), async () => {}, 0)).rejects.toThrow('1..50');
    expect(await absent(join(category, 'invalid-limit'))).toBe(true);
  } finally { await rm(root, { recursive: true }); }
});

it.each([0, -1, 51, 1.5, NaN])('rejects explicit helper limit %s before allocation and callback', async maxCompletedRuns => {
  const { root, category } = await fixture();
  let called = false;
  try {
    await expect(withCompilerOutputRun({ root: category, runId: 'invalid', retention: 'retained', maxCompletedRuns },
      async () => { called = true; })).rejects.toThrow('1..50');
    expect(called).toBe(false);
    expect(await absent(category)).toBe(true);
    await expect(createCompilerOutputRun({ root: category, runId: 'invalid', retention: 'retained', maxCompletedRuns }))
      .rejects.toThrow('1..50');
    expect(await absent(category)).toBe(true);
  } finally { await rm(root, { recursive: true }); }
});

it('preserves explicit ephemeral and noncategory lifecycle compatibility', async () => {
  const { root, category } = await fixture();
  try {
    let calls = 0;
    await withCompilerOutputRun({ root: category, runId: 'ephemeral', retention: 'ephemeral', maxCompletedRuns: 0 }, async () => { calls++; });
    await withCompilerOutputRun({ root: join(root, 'ordinary-output'), runId: 'retained', retention: 'retained', maxCompletedRuns: 0 }, async () => { calls++; });
    expect(calls).toBe(2);
    expect(await absent(join(category, 'ephemeral'))).toBe(true);
    expect(await absent(join(root, 'ordinary-output', 'retained'))).toBe(false);
  } finally { await rm(root, { recursive: true }); }
});
