import { constants } from 'node:fs';
import { open, readdir, readFile, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { type FixedBackingCommandScope, fixedBackingCommand } from './local-fixed-capacity-command.js';

/** What the custody needs from one host's disk-image layer; macOS hdiutil and Linux loop devices implement it. */
export interface FixedBackingHostAttachment { readonly writeable?: unknown }
export interface FixedBackingHostDevice { readonly rootDisk: string; readonly volumeDisk: string; readonly imageUUID: string }
export interface FixedBackingHost {
  /** The image file name inside the backing's private directory. */
  readonly imageFile: string;
  /** Creates the formatted image at the absent image path. */
  create(scope: FixedBackingCommandScope): Promise<void>;
  assertGeometry(scope: FixedBackingCommandScope): Promise<void>;
  /** The one attachment of this exact image file, if any. */
  attachment(scope: FixedBackingCommandScope): Promise<FixedBackingHostAttachment | undefined>;
  /** Proves the attachment's device, filesystem and mount location; returns its device and filesystem identity. */
  observe(attachment: FixedBackingHostAttachment, expectedUUID: string | undefined, expectedMount: string | undefined,
    scope: FixedBackingCommandScope): Promise<FixedBackingHostDevice>;
  /** Attaches read-only without mounting (the identity probe). */
  attachInactive(scope: FixedBackingCommandScope): Promise<void>;
  /** Attaches writable and mounts at the allocation's mount path. */
  attachWritable(scope: FixedBackingCommandScope): Promise<void>;
  /** Unmounts (when mounted at exactly `mountPath`) and detaches the device. */
  detach(rootDisk: string, mountPath: string | undefined, scope: FixedBackingCommandScope): Promise<void>;
}

interface LinuxAttachment extends FixedBackingHostAttachment { readonly device: string; readonly name: string; readonly writeable: boolean }
interface MountEntry { readonly mountPoint: string; readonly fstype: string; readonly options: readonly string[] }

const EXT4_MAGIC = 0xef53;
const INCOMPAT_64BIT = 0x80;
function error(code: string): never { throw new Error('LOCAL_FIXED_BACKING_' + code); }

/**
 * Linux backing: an ext4 filesystem in a sparse image file, attached through a loop device. Every observation reads
 * the kernel's own records (sysfs for loop devices, /proc/self/mountinfo for mounts, the ext4 superblock for the
 * filesystem identity), so a readiness sample never waits on a command. Attach, mount and detach use util-linux
 * (`losetup`, `mount`, `umount`) and need mount privilege: root, or a container's root with that capability.
 */
export function linuxFixedBackingHost(allocation: { readonly imagePath: string; readonly mountPath: string; readonly capacityBytes: number }): FixedBackingHost {
  const imagePath = allocation.imagePath;
  async function sys(name: string, leaf: string): Promise<string> {
    try { return (await readFile(`/sys/block/${name}/${leaf}`, 'utf8')).trim(); }
    catch { return error('ATTACHMENT_OBSERVATION_INVALID'); }
  }
  async function superblock(): Promise<{ readonly uuid: string; readonly bytes: number }> {
    const handle = await open(imagePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    const block = Buffer.alloc(1024);
    try { if ((await handle.read(block, 0, 1024, 1024)).bytesRead !== 1024) error('IMAGE_GEOMETRY_OR_TYPE_CHANGED'); }
    finally { await handle.close(); }
    if (block.readUInt16LE(0x38) !== EXT4_MAGIC) error('IMAGE_GEOMETRY_OR_TYPE_CHANGED');
    const blockSize = 1024 * 2 ** block.readUInt32LE(0x18);
    const high = block.readUInt32LE(0x60) & INCOMPAT_64BIT ? block.readUInt32LE(0x150) : 0;
    if (high !== 0 || blockSize > 65536) error('IMAGE_GEOMETRY_OR_TYPE_CHANGED');
    const hex = block.subarray(0x68, 0x78).toString('hex').toUpperCase();
    return { uuid: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
      bytes: block.readUInt32LE(0x04) * blockSize };
  }
  async function attachments(): Promise<LinuxAttachment[]> {
    let names: string[];
    try { names = (await readdir('/sys/block')).filter(name => /^loop[0-9]+$/u.test(name)); }
    catch { return error('ATTACHMENT_OBSERVATION_INVALID'); }
    const found: LinuxAttachment[] = [];
    for (const name of names) {
      let backing: string;
      try { backing = (await readFile(`/sys/block/${name}/loop/backing_file`, 'utf8')).replace(/\n$/u, ''); }
      catch { continue; } // An unattached loop device has no backing file.
      // A deleted backing file reads as "<path> (deleted)" and is never this image.
      if (backing !== imagePath) continue;
      found.push({ device: `/dev/${name}`, name, writeable: await sys(name, 'ro') === '0' });
    }
    return found;
  }
  async function mountsOf(name: string): Promise<MountEntry[]> {
    const device = await sys(name, 'dev');
    let table: string;
    try { table = await readFile('/proc/self/mountinfo', 'utf8'); }
    catch { return error('MOUNT_OBSERVATION_INVALID'); }
    const decodePath = (value: string) => value.replace(/\\([0-7]{3})/gu, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)));
    const entries: MountEntry[] = [];
    for (const line of table.split('\n')) {
      const fields = line.split(' ');
      const separator = fields.indexOf('-');
      if (separator < 6 || fields[2] !== device) continue;
      entries.push({ mountPoint: decodePath(fields[4] ?? ''), fstype: fields[separator + 1] ?? '', options: (fields[5] ?? '').split(',') });
    }
    return entries;
  }
  function loopName(device: string): string {
    const match = /^\/dev\/(loop[0-9]+)$/u.exec(device);
    if (!match?.[1]) error('DEVICE_INVALID');
    return match[1];
  }
  return Object.freeze({
    imageFile: 'data.ext4',
    async create(scope: FixedBackingCommandScope) {
      await scope.assertCurrent();
      const file = await open(imagePath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await file.truncate(allocation.capacityBytes); await file.sync(); }
      finally { await file.close(); }
      const owner = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
      await fixedBackingCommand(scope, '/usr/sbin/mkfs.ext4', ['-q', '-F', '-m', '0', '-L', 'ArchimancyData',
        '-E', `root_owner=${owner},nodiscard`, imagePath]);
    },
    async assertGeometry(scope: FixedBackingCommandScope) {
      await scope.assertCurrent();
      const handle = await open(imagePath, constants.O_RDONLY | constants.O_NOFOLLOW);
      let size: number;
      try { size = (await handle.stat()).size; } finally { await handle.close(); }
      if (size !== allocation.capacityBytes || (await superblock()).bytes !== allocation.capacityBytes) error('IMAGE_GEOMETRY_OR_TYPE_CHANGED');
      await scope.assertCurrent();
    },
    async attachment(scope: FixedBackingCommandScope) {
      await scope.assertCurrent();
      if (scope.signal.aborted) error('CANCELLED');
      const found = await attachments();
      if (found.length > 1) error('IMAGE_ATTACHMENT_AMBIGUOUS');
      await scope.assertCurrent();
      return found[0];
    },
    async observe(attachment: FixedBackingHostAttachment, expectedUUID: string | undefined, expectedMount: string | undefined,
      scope: FixedBackingCommandScope) {
      await scope.assertCurrent();
      const device = Reflect.get(attachment, 'device');
      const name = loopName(typeof device === 'string' ? device : '');
      if (await sys(name, 'loop/backing_file') !== imagePath || await sys(name, 'loop/offset') !== '0'
        || await sys(name, 'loop/sizelimit') !== '0' || Number(await sys(name, 'size')) * 512 !== allocation.capacityBytes) {
        error('DEVICE_GEOMETRY_OR_TYPE_CHANGED');
      }
      const filesystem = await superblock();
      if (filesystem.bytes !== allocation.capacityBytes) error('DEVICE_GEOMETRY_OR_TYPE_CHANGED');
      if (expectedUUID !== undefined && filesystem.uuid !== expectedUUID) error('IMAGE_UUID_CHANGED');
      const mounts = await mountsOf(name);
      if (expectedMount === undefined) {
        if (mounts.length !== 0) error('UNEXPECTED_MOUNT');
      } else if (mounts.length !== 1 || mounts[0]?.mountPoint !== expectedMount || mounts[0].fstype !== 'ext4') error('MOUNT_LOCATION_CHANGED');
      await scope.assertCurrent();
      return { rootDisk: `/dev/${name}`, volumeDisk: `/dev/${name}`, imageUUID: filesystem.uuid };
    },
    async attachInactive(scope: FixedBackingCommandScope) {
      await fixedBackingCommand(scope, '/usr/sbin/losetup', ['--find', '--read-only', imagePath]);
    },
    async attachWritable(scope: FixedBackingCommandScope) {
      await fixedBackingCommand(scope, '/usr/bin/mount', ['-t', 'ext4', '-o', 'loop,nosuid,nodev', imagePath, allocation.mountPath]);
      // mkfs leaves an empty lost+found in the root; the provider owns the root's contents, so it starts empty.
      await scope.assertCurrent();
      try { await rmdir(join(allocation.mountPath, 'lost+found')); }
      catch (cause) {
        const code = cause && typeof cause === 'object' ? Reflect.get(cause, 'code') : undefined;
        if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') throw cause;
      }
    },
    async detach(rootDisk: string, mountPath: string | undefined, scope: FixedBackingCommandScope) {
      const name = loopName(rootDisk);
      const mounts = await mountsOf(name);
      if (mounts.length) {
        if (mounts.length !== 1 || mountPath === undefined || mounts[0]?.mountPoint !== mountPath) error('MOUNT_LOCATION_CHANGED');
        await fixedBackingCommand(scope, '/usr/bin/umount', [mountPath]);
      }
      // A mount made with `-o loop` frees its device on unmount (autoclear); the probe's read-only device does not.
      const remaining = (await attachments()).find(value => value.device === rootDisk);
      if (remaining && await sys(name, 'loop/autoclear') !== '1') await fixedBackingCommand(scope, '/usr/sbin/losetup', ['--detach', rootDisk]);
    },
  });
}
