import { chmod, lstat, mkdtemp, readFile, realpath, rm, writeFile, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createApplicationLocalS3Artifacts, readApplicationLocalS3Artifacts, applicationLocalS3CredentialsAreIdentical } from '../src/local-s3-artifacts.js';
import { captureLocalRetainedProviderCredentials } from '../src/local-application-stop-custody.js';

it('creates private retained S3 configuration without serializing credential bytes or rotating on reopen', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-s3-artifacts-')));
  const directory = join(root, 'selected');
  let fences = 0;
  const current = async () => { fences += 1; };
  try {
    const capability = await createApplicationLocalS3Artifacts(directory, current);
    const values = capability.credentials();
    const first = await readFile(capability.artifacts.configFile);
    expect(values.accessKeyId).not.toBe(values.secretAccessKey);
    expect(JSON.stringify(capability)).not.toContain(values.accessKeyId);
    expect(JSON.stringify(capability)).not.toContain(values.secretAccessKey);
    expect((await lstat(capability.artifacts.configFile)).mode & 0o777).toBe(0o600);
    expect((await lstat(capability.artifacts.startupFile)).mode & 0o777).toBe(0o700);
    const reopened = await readApplicationLocalS3Artifacts(directory, current);
    expect(reopened.credentials()).toEqual(values);
    expect(await readFile(reopened.artifacts.configFile)).toEqual(first);
    expect(fences).toBeGreaterThan(6);
    await expect(createApplicationLocalS3Artifacts(directory, current)).rejects.toThrow('PRESERVE_OUTCOME');
    expect(await readFile(reopened.artifacts.configFile)).toEqual(first);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses unsafe retained permissions and symlinks without regeneration', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-s3-artifacts-')));
  const directory = join(root, 'selected');
  try {
    const capability = await createApplicationLocalS3Artifacts(directory, async () => {});
    const bytes = await readFile(capability.artifacts.configFile);
    await chmod(capability.artifacts.configFile, 0o644);
    await expect(readApplicationLocalS3Artifacts(directory, async () => {})).rejects.toThrow('NO_REGENERATION');
    expect(await readFile(capability.artifacts.configFile)).toEqual(bytes);
    await chmod(capability.artifacts.configFile, 0o600);
    await unlink(capability.artifacts.startupFile);
    await symlink(capability.artifacts.configFile, capability.artifacts.startupFile);
    await expect(readApplicationLocalS3Artifacts(directory, async () => {})).rejects.toThrow('NO_REGENERATION');
    expect(await readFile(capability.artifacts.configFile)).toEqual(bytes);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('denies artifact creation at a lost fence and preserves exact partial outcome', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-s3-artifacts-')));
  const directory = join(root, 'selected');
  try {
    await expect(createApplicationLocalS3Artifacts(directory, async () => { throw new Error('Lost lease'); })).rejects.toThrow('Lost lease');
    await expect(lstat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses silent credential identity substitution even when the replacement file is format-valid', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-s3-continuity-')));
  try {
    const original = await createApplicationLocalS3Artifacts(join(root, 'selected'), async () => {});
    const capture = (capability: typeof original, implementationId = 'neutral-storage') =>
      captureLocalRetainedProviderCredentials(new Map([[implementationId, capability]]), new Map(), 'a'.repeat(64));
    const custody = capture(original);
    expect(custody).toEqual([{ implementationId: 'neutral-storage', digest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u) }]);
    expect(JSON.stringify(custody)).not.toContain(original.credentials().secretAccessKey);
    expect(capture(await readApplicationLocalS3Artifacts(join(root, 'selected'), async () => {}))).toEqual(custody);
    expect(capture(original, 'other-storage')[0]?.digest).not.toBe(custody[0]?.digest);
    const other = await createApplicationLocalS3Artifacts(join(root, 'other'), async () => {});
    const replacement = await readFile(other.artifacts.configFile);
    await writeFile(original.artifacts.configFile, replacement);
    const reread = await readApplicationLocalS3Artifacts(join(root, 'selected'), async () => {});
    expect(applicationLocalS3CredentialsAreIdentical(original, reread)).toBe(false);
    expect(capture(reread)).not.toEqual(custody);
    expect(JSON.stringify(reread)).not.toContain(reread.credentials().secretAccessKey);
  } finally { await rm(root, { recursive: true, force: true }); }
});
