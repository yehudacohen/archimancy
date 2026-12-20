// The Linux fixed-capacity backing on a real loop device: the actual custody and host layer, no mocks. It needs a
// Linux host with mount privilege (root, as in a privileged container) and e2fsprogs; elsewhere it is skipped.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { type FixedBackingAllocation, fixedBackingCustody } from '../src/local-fixed-capacity-custody.js';
import { probeApplicationLocalFixedCapacityHost } from '../src/local-fixed-capacity-host-probe.js';

const supported = process.platform === 'linux' && process.getuid?.() === 0 && existsSync('/usr/sbin/mkfs.ext4')
  && existsSync('/usr/sbin/losetup') && existsSync('/dev/loop-control');

async function loopsOf(imagePath: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of (await readdir('/sys/block')).filter(value => value.startsWith('loop'))) {
    const backing = await readFile(`/sys/block/${name}/loop/backing_file`, 'utf8').catch(() => undefined);
    if (backing?.trim() === imagePath) found.push(name);
  }
  return found;
}
async function mounted(path: string): Promise<boolean> {
  return (await readFile('/proc/self/mountinfo', 'utf8')).split('\n').some(line => line.split(' ')[4] === path);
}
async function withRoot(run: (root: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-linux-fixed-backing-')));
  await chmod(root, 0o700);
  try { await run(root); }
  finally {
    // Leave nothing attached even when an assertion failed mid-way (or a refusal kept a device attached).
    for (const entry of await readdir(root, { recursive: true }).catch(() => [])) {
      const path = join(root, String(entry));
      if (path.endsWith('/mount') && await mounted(path)) execFileSync('/usr/bin/umount', [path]);
      if (path.endsWith('/data.ext4')) for (const name of await loopsOf(path)) execFileSync('/usr/sbin/losetup', ['--detach', `/dev/${name}`]);
    }
    await rm(root, { recursive: true, force: true });
  }
}
const allocation = (root: string, deletion: 'retain' | 'delete'): FixedBackingAllocation => ({ bindingId: 'neutral-linux-events',
  imagePath: `${root}/owned/data.ext4`, mountPath: `${root}/owned/mount`, capacityBytes: 1_073_741_824, deletion });
const scope = () => ({ assertCurrent: async () => {}, signal: new AbortController().signal });

it.runIf(supported)('keeps data in a loop-attached 1GiB ext4 image across detach and remount, then deletes exactly', async () => withRoot(async root => {
  const retained = allocation(root, 'retain');
  const custody = fixedBackingCustody(scope(), retained, Buffer.alloc(32, 3));
  await expect(custody.assertFreshAbsent()).resolves.toBeUndefined();
  const image = await custody.freshImage(retained);
  expect(image.identity.imageUUID).toMatch(/^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/u);
  expect((await stat(retained.imagePath)).size).toBe(1_073_741_824);
  // The probe attached read-only and detached again: nothing remains attached.
  expect(await loopsOf(retained.imagePath)).toEqual([]);

  const first = await custody.mount(image);
  expect(await mounted(retained.mountPath)).toBe(true);
  expect(await loopsOf(retained.imagePath)).toHaveLength(1);
  // The provider's root starts empty and private; the filesystem is bounded by the image.
  expect(await readdir(retained.mountPath)).toEqual([]);
  expect((await stat(retained.mountPath)).mode & 0o777).toBe(0o700);
  const identity = await custody.assertMounted(first);
  expect(identity.filesystemCapacityBytes).toBeGreaterThan(0);
  expect(identity.filesystemCapacityBytes).toBeLessThanOrEqual(1_073_741_824);
  expect(identity.rootDisk).toMatch(/^\/dev\/loop[0-9]+$/u);
  await writeFile(join(retained.mountPath, 'kept'), 'neutral data\n', { mode: 0o600 });

  await custody.detach(first);
  expect(await mounted(retained.mountPath)).toBe(false);
  expect(await loopsOf(retained.imagePath)).toEqual([]);
  expect(await readdir(retained.mountPath)).toEqual([]);
  expect(await custody.observeDetached(first)).toEqual(image.identity);

  // A later custody (a reopened stop) proves the same image from its signed manifest and mounts the same data.
  const reopened = fixedBackingCustody(scope(), retained, Buffer.alloc(32, 3));
  const again = await reopened.mount(await reopened.retainedImage(retained, image.identity));
  expect(again.identity.image.imageUUID).toBe(image.identity.imageUUID);
  expect(await readFile(join(retained.mountPath, 'kept'), 'utf8')).toBe('neutral data\n');
  await reopened.detach(again);
  await expect(reopened.destroyDetached(image.identity)).rejects.toThrow('DELETE_NOT_AUTHORIZED');

  // Another custody key cannot adopt the image.
  const foreign = fixedBackingCustody(scope(), retained, Buffer.alloc(32, 4));
  await expect(foreign.retainedImage(retained, image.identity)).rejects.toThrow('MANIFEST_AUTHORITY_INVALID');

  const deletable = { ...retained, deletion: 'delete' as const };
  const deleting = fixedBackingCustody(scope(), deletable, Buffer.alloc(32, 5));
  const fresh = await deleting.freshImage(deletable).catch((cause: unknown) => cause);
  expect(fresh).toMatchObject({ message: 'LOCAL_FIXED_BACKING_FRESH_DIRECTORY_PRESENT_NO_ADOPTION' });
}));

it.runIf(supported)('deletes a detached delete-policy image and its directory, nothing else', async () => withRoot(async root => {
  const deletable = allocation(root, 'delete');
  const custody = fixedBackingCustody(scope(), deletable, Buffer.alloc(32, 6));
  const image = await custody.freshImage(deletable);
  const mount = await custody.mount(image);
  await custody.assertMounted(mount);
  await custody.detach(mount);
  await custody.destroyDetached(image.identity);
  expect(existsSync(dirname(deletable.imagePath))).toBe(false);
  expect(await readdir(root)).toEqual([]);
}));

it.runIf(supported)('refuses to mount an image whose filesystem was replaced behind the custody, and never adopts it', async () => withRoot(async root => {
  const retained = allocation(root, 'retain');
  const custody = fixedBackingCustody(scope(), retained, Buffer.alloc(32, 7));
  const image = await custody.freshImage(retained);
  const mount = await custody.mount(image);
  await custody.detach(mount);
  // Reformat the same file in place (same path and inode, a new filesystem UUID).
  execFileSync('/usr/sbin/mkfs.ext4', ['-q', '-F', retained.imagePath]);
  const refusal = await custody.mount(await custody.retainedImage(retained, image.identity)).catch((cause: unknown) => cause);
  // The identity probe sees the foreign filesystem; the rollback refuses to detach a device it cannot prove either
  // (as on macOS), so the read-only probe device stays attached for an operator, and nothing is mounted.
  expect(refusal).toMatchObject({ cause: { message: 'LOCAL_FIXED_BACKING_IMAGE_UUID_CHANGED' } });
  expect(await mounted(retained.mountPath)).toBe(false);
  expect(await readdir(retained.mountPath)).toEqual([]);
}));

it.runIf(supported)('the host probe proves the backend end to end and leaves its root empty', async () => withRoot(async root => {
  expect(await probeApplicationLocalFixedCapacityHost(root)).toMatchObject({ state: 'ready' });
  expect(await readdir(root)).toEqual([]);
}));
