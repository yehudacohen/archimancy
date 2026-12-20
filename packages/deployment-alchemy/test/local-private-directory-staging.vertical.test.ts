import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { localOryConfigurationSource, localOryStagedConfiguration, prepareLocalOryConfiguration } from '../src/local-ory-resources.js';
import { applicationLocalImageRuntimeIdentity, stageApplicationLocalPrivateDirectory } from '../src/local-private-mounts.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-private-staging-'));
  const source = join(root, 'artifacts');
  await mkdir(source, { mode: 0o700 });
  await writeFile(join(source, 'secrets.json'), '{"a":1}', { mode: 0o600 });
  await writeFile(join(source, 'service.json'), '{"b":2}', { mode: 0o600 });
  return { root, source };
}
const pinned = `oryd/service:v1@sha256:${'b'.repeat(64)}`;
const me = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };

it('resolves the image user by asking the image, and caches a content-pinned image', async () => {
  const calls: string[][] = [];
  const run = async (args: readonly string[]) => { calls.push([...args]); return args.at(-1) === '-u' ? '10000\n' : '101\n'; };
  expect(await applicationLocalImageRuntimeIdentity(pinned, run)).toEqual({ uid: 10000, gid: 101 });
  expect(calls[0]).toEqual(['run', '--rm', '--network', 'none', '--entrypoint', 'id', pinned, '-u']);
  await applicationLocalImageRuntimeIdentity(pinned, run);
  expect(calls).toHaveLength(2);
  await expect(applicationLocalImageRuntimeIdentity('plain:latest', async () => 'nonroot')).rejects.toThrow('LOCAL_PRIVATE_MOUNT_IMAGE_USER_UNRESOLVED');
});

it('stages a private copy owned by the image user, 0400 in a 0700 directory, leaving the source alone', async () => {
  const { root, source } = await fixture();
  try {
    const target = join(root, 'service-private');
    await stageApplicationLocalPrivateDirectory({ source, target, identity: me });
    expect((await stat(target)).mode & 0o777).toBe(0o700);
    expect((await readdir(target)).sort()).toEqual(['secrets.json', 'service.json']);
    for (const name of ['secrets.json', 'service.json']) {
      expect((await stat(join(target, name))).mode & 0o777).toBe(0o400);
      expect(await readFile(join(target, name), 'utf8')).toBe(await readFile(join(source, name), 'utf8'));
    }
    expect((await stat(join(source, 'secrets.json'))).mode & 0o777).toBe(0o600);
    // Staging again replaces the earlier copy.
    await writeFile(join(source, 'service.json'), '{"b":3}', { mode: 0o600 });
    await stageApplicationLocalPrivateDirectory({ source, target, identity: me });
    expect(await readFile(join(target, 'service.json'), 'utf8')).toBe('{"b":3}');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses non-regular entries and an owner the host user may not grant, naming the cause', async () => {
  const { root, source } = await fixture();
  try {
    await symlink('/etc/hosts', join(source, 'link'));
    await expect(stageApplicationLocalPrivateDirectory({ source, target: join(root, 't1'), identity: me })).rejects.toThrow('LOCAL_PRIVATE_MOUNT_SOURCE_INVALID');
    await rm(join(source, 'link'));
    if (process.getuid?.() !== 0) {
      await expect(stageApplicationLocalPrivateDirectory({ source, target: join(root, 't2'), identity: { uid: 0, gid: 0 } })).rejects.toThrow('LOCAL_PRIVATE_MOUNT_CHOWN_UNSUPPORTED');
      expect(await readdir(root)).not.toContain('t2');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('Ory binds the artifact directory as it was off Linux, and a staged copy on Linux', async () => {
  const { root, source } = await fixture();
  try {
    const props = { context: 'c', image: pinned, artifactDirectory: source, containerName: 'ory-kratos' };
    const identityOf = async () => me;
    expect(localOryConfigurationSource('darwin', props)).toBe(source);
    await prepareLocalOryConfiguration('darwin', props, identityOf);
    expect(await readdir(root)).toEqual(['artifacts']);
    expect(localOryConfigurationSource('linux', props)).toBe(localOryStagedConfiguration(source, 'ory-kratos'));
    await prepareLocalOryConfiguration('linux', props, identityOf);
    expect((await readdir(localOryConfigurationSource('linux', props))).sort()).toEqual(['secrets.json', 'service.json']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
