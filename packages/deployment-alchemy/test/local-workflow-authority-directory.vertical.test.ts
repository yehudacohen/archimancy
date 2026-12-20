import { mkdtemp, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { assertApplicationLocalFreshPrivateDirectoryAbsent, createLocalWorkflowAuthorityDirectory,
  assertLocalWorkflowAuthorityDirectory, captureLocalWorkflowAuthorityStopEvidence, reopenLocalWorkflowAuthorityDirectory } from '../src/local-workflow-authority-directory.js';

it('exclusively creates the admitted private authority directory and preserves retained state', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-workflow-authority-')));
  try {
    const directory = join(root, 'workflow-authority'), statePath = join(directory, 'state.json');
    const current = async () => {};
    const capability = await createLocalWorkflowAuthorityDirectory(statePath, current);
    await writeFile(statePath, '{"inertRetainedLease":"original"}', { mode: 0o600 });
    const stop = await captureLocalWorkflowAuthorityStopEvidence(capability, current);
    const reopened = await reopenLocalWorkflowAuthorityDirectory(statePath, stop, current);
    await assertLocalWorkflowAuthorityDirectory(reopened, current);
    expect(reopened.identity).toBe(capability.identity);
    await assertLocalWorkflowAuthorityDirectory(capability, current);
    await expect(createLocalWorkflowAuthorityDirectory(statePath, current)).rejects.toThrow('PRESENT_NO_ADOPTION');
    await expect(assertApplicationLocalFreshPrivateDirectoryAbsent(directory, current)).rejects.toThrow('PRESENT_NO_ADOPTION');
    expect(await readFile(statePath, 'utf8')).toBe('{"inertRetainedLease":"original"}');
    await writeFile(statePath, '{"inertRetainedLease":"changed"}');
    await expect(reopenLocalWorkflowAuthorityDirectory(statePath, stop, current)).rejects.toThrow('RETAINED_STATE_CHANGED');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('does not accept a replaced directory or a copied capability during process restart', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-workflow-authority-')));
  try {
    const directory = join(root, 'workflow-authority'), statePath = join(directory, 'state.json'), current = async () => {};
    const capability = await createLocalWorkflowAuthorityDirectory(statePath, current);
    const emptyStop = await captureLocalWorkflowAuthorityStopEvidence(capability, current);
    expect(emptyStop.stateDigest).toBeNull();
    await expect(assertLocalWorkflowAuthorityDirectory({ ...capability }, current)).rejects.toThrow('CAPABILITY_INVALID');
    await rename(directory, join(root, 'original-directory'));
    await mkdir(directory, { mode: 0o700 });
    await expect(assertLocalWorkflowAuthorityDirectory(capability, current)).rejects.toThrow('DIRECTORY_CHANGED');
    await expect(reopenLocalWorkflowAuthorityDirectory(statePath, emptyStop, current)).rejects.toThrow('RETAINED_STATE_CHANGED');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('creates no authority state after loss of the existing epoch', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-workflow-authority-')));
  try {
    const directory = join(root, 'workflow-authority');
    await expect(createLocalWorkflowAuthorityDirectory(join(directory, 'state.json'), async () => { throw new Error('INERT_EPOCH_LOST'); }))
      .rejects.toThrow('INERT_EPOCH_LOST');
    await assertApplicationLocalFreshPrivateDirectoryAbsent(directory, async () => {});
  } finally { await rm(root, { recursive: true, force: true }); }
});
