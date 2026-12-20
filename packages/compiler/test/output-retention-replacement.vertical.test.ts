import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';

const interception = vi.hoisted(() => {
  const state: { replace: undefined | ((path: string) => Promise<void>) } = { replace: undefined };
  return state;
});
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, readdir: async (path: string, options: { withFileTypes: true }) => {
    if (interception.replace && path.includes('/.archimancy-retired-')) {
      const replace = interception.replace; interception.replace = undefined;
      await replace(path);
    }
    return actual.readdir(path, options);
  } };
});
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { pruneCompletedCompilerOutputRuns, withCompilerOutputRun } from '../src/output-lifecycle.js';

it('preserves an unowned replacement introduced during the quarantine scan', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-output-race-')));
  const category = join(root, '.archimancy', 'check');
  let replacement: string | undefined;
  try {
    for (const runId of ['older', 'current']) await withCompilerOutputRun({ root: category, runId,
      retention: 'retained', maxCompletedRuns: 50 }, async run => { await writeFile(join(run.path, 'artifact'), 'owned'); });
    interception.replace = async path => {
      await rename(path, join(root, 'preserved-original'));
      await mkdir(path); await writeFile(join(path, 'ordinary.bin'), 'inert unowned replacement');
      replacement = path;
    };
    expect(await pruneCompletedCompilerOutputRuns(category, 1, join(category, 'current'))).toEqual([]);
    expect(replacement).toBeDefined();
    expect(await readFile(join(replacement ?? 'missing', 'ordinary.bin'), 'utf8')).toBe('inert unowned replacement');
    expect(await readFile(join(root, 'preserved-original', 'artifact'), 'utf8')).toBe('owned');
  } finally { interception.replace = undefined; await rm(root, { recursive: true }); }
});

it.each(['state', 'runtime', '.archimancy-output-pin'])('preserves %s introduced during the quarantine scan', async protectedName => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-output-race-')));
  const category = join(root, '.archimancy', 'check');
  let preserved: string | undefined;
  try {
    for (const runId of ['older', 'current']) await withCompilerOutputRun({ root: category, runId,
      retention: 'retained', maxCompletedRuns: 50 }, async () => {});
    interception.replace = async path => {
      if (protectedName.startsWith('.')) await writeFile(join(path, protectedName), 'pin');
      else { await mkdir(join(path, protectedName)); await writeFile(join(path, protectedName, 'value'), 'inert protected'); }
      preserved = path;
    };
    expect(await pruneCompletedCompilerOutputRuns(category, 1, join(category, 'current'))).toEqual([]);
    expect(preserved).toBeDefined();
    expect(await readFile(join(preserved ?? 'missing', protectedName,
      ...(protectedName.startsWith('.') ? [] : ['value'])), 'utf8')).toBe(protectedName.startsWith('.') ? 'pin' : 'inert protected');
  } finally { interception.replace = undefined; await rm(root, { recursive: true }); }
});
