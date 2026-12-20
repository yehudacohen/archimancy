// Actual private files + actual source, mocked fixed-array disk commands; no daemon/disk effects.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { applicationReaggregateFailure, registerApplicationFailureDiagnostic } from '../src/application-failure-diagnostics.js';
import { fixedBackingObservationUnavailable, type FixedBackingCommandScope } from '../src/local-fixed-capacity-command.js';
import type { fixedBackingCustody } from '../src/local-fixed-capacity-custody.js';
import { applicationLocalFixedCapacityIdentityStore } from '../src/local-fixed-capacity-identity-store.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';

interface CustodyRuntimeExports { readonly fixedBackingCustody: typeof fixedBackingCustody; }
interface FixtureState {
  attached: boolean; writable: boolean; uuid: string; capacity: number;
  imagePath: string; mountPath: string; inodeOffset: bigint; mountedUidOffset: bigint; mountedMode: bigint;
  failAttach: boolean; loseFenceAfterAttach: boolean; leased: boolean;
  failReadbackOnce: boolean; readbackMode: 'readonly' | 'writable' | undefined; readbackFailure: unknown;
  readbackOccurred: boolean; corruptAfterReadback: 'capacity' | 'uuid' | undefined;
  failDetach: boolean; detachFailure: unknown; replacePlaceholderOnDetach: boolean;
  failStatfsOnce: boolean; statfsFailure: unknown;
  detachLag: number; detachPending: boolean; attachLag: number; attachPending: number; busyDetaches: number; afterBusyDetach: 'uuid' | 'device' | 'lease' | undefined; rootDisk: string; lateProofDelay: number; stallDiskutil: boolean;
}

async function fixture(run: (input: Awaited<ReturnType<typeof makeFixture>>) => Promise<void>, deletion: 'retain' | 'delete' = 'retain') {
  const parent = await fs.mkdtemp(join(tmpdir(), 'archimancy-fixed-backing-inert-'));
  await fs.chmod(parent, 0o700);
  try { await run(await makeFixture(await fs.realpath(parent), deletion)); }
  finally { await fs.rm(parent, { recursive: true, force: true }); }
}
async function makeFixture(parent: string, deletion: 'retain' | 'delete' = 'retain') {
  const allocation: Parameters<typeof fixedBackingCustody>[1] = { bindingId: 'inert-source-owned-object-store', imagePath: `${parent}/owned/data.sparseimage`,
    mountPath: `${parent}/owned/mount`, capacityBytes: 1_073_741_824, deletion };
  const state: FixtureState = { attached: false, writable: false, uuid: '12345678-1234-1234-1234-123456789ABC',
    capacity: allocation.capacityBytes, imagePath: allocation.imagePath, mountPath: allocation.mountPath,
    inodeOffset: 0n, mountedUidOffset: 0n, mountedMode: 0o700n, failAttach: false, loseFenceAfterAttach: false, leased: true,
    failReadbackOnce: false, readbackMode: undefined, readbackFailure: undefined, readbackOccurred: false,
    corruptAfterReadback: undefined, failDetach: false, detachFailure: undefined, replacePlaceholderOnDetach: false,
    failStatfsOnce: false, statfsFailure: undefined, detachLag: 0, detachPending: false, attachLag: 0, attachPending: 0, busyDetaches: 0, afterBusyDetach: undefined, rootDisk: '/dev/disk7', lateProofDelay: 0, stallDiskutil: false };
  const calls: { executable: string; args: string[]; writable: boolean }[] = [];
  const fenceLoss = false;
  const current = async () => { if (!state.leased) throw fenceLoss; };
  const record = (executable: string, args: readonly string[]) => { calls.push({ executable, args: [...args], writable: state.writable }); };
  const attachment = () => ({ 'image-path': state.imagePath, 'image-type': 'sparse disk image',
    'image-encrypted': false, blocksize: 512, blockcount: state.capacity / 512,
    'owner-uid': process.getuid?.() ?? 0, writeable: state.writable,
    'system-entities': [{ 'content-hint': 'GUID_partition_scheme', 'dev-entry': state.rootDisk },
      { 'content-hint': 'Apple_APFS', 'dev-entry': '/dev/disk7s1' },
      { 'content-hint': 'EF57347C-0000-11AA-AA11-00306543ECAC', 'dev-entry': '/dev/disk8' },
      { 'content-hint': '41504653-0000-11AA-AA11-00306543ECAC', 'volume-kind': 'apfs', 'dev-entry': '/dev/disk8s1',
        ...(state.writable ? { 'mount-point': state.mountPath } : {}) }] });
  const command = async (scope: FixedBackingCommandScope, executable: string, args: readonly string[]) => {
    await current();
    if (scope.signal.aborted) throw new Error('LOCAL_FIXED_BACKING_CANCELLED');
    record(executable, args);
    if (args[0] === 'create') { await fs.writeFile(allocation.imagePath, 'INERT IMAGE; NOT A DISK', { flag: 'wx', mode: 0o600 }); }
    else if (args[0] === 'detach') {
      expect(args).toEqual(['detach', '/dev/disk7']);
      if (state.failDetach && state.readbackOccurred) throw state.detachFailure;
      if (state.busyDetaches > 0) {
        state.busyDetaches--;
        if (state.afterBusyDetach === 'uuid') state.uuid = 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF';
        if (state.afterBusyDetach === 'device') state.rootDisk = '/dev/disk9';
        if (state.afterBusyDetach === 'lease') state.leased = false;
        throw Object.assign(new Error('LOCAL_FIXED_BACKING_COMMAND_FAILED'),
        { code: 'LOCAL_FIXED_BACKING_COMMAND_FAILED', exitClass: 'nonzero' }); }
      const wasWritable = state.writable;
      if (state.detachLag > 0) state.detachPending = true; else state.attached = false;
      if (state.replacePlaceholderOnDetach && wasWritable) {
        await fs.rename(allocation.mountPath, allocation.mountPath + '-foreign-old');
        await fs.mkdir(allocation.mountPath, { mode: 0o700 });
      }
    }
    else throw new Error('Unexpected command');
    await current(); return Buffer.alloc(0);
  };
  const plist = async (scope: FixedBackingCommandScope, executable: string, args: readonly string[]) => {
    await current();
    if (scope.signal.aborted) throw new Error('LOCAL_FIXED_BACKING_CANCELLED');
    record(executable, args);
    if (executable === '/usr/bin/hdiutil') {
      if (args[0] === 'info') {
        if (state.detachPending && state.detachLag-- <= 0) { state.attached = false; state.detachPending = false; }
        if (state.attachPending > 0) { state.attachPending--; return { images: [] }; }
        if (state.attached && state.failReadbackOnce && state.readbackMode === (state.writable ? 'writable' : 'readonly')) {
          state.failReadbackOnce = false; state.readbackOccurred = true;
          if (state.corruptAfterReadback === 'capacity') state.capacity *= 2;
          if (state.corruptAfterReadback === 'uuid') state.uuid = 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF';
          throw state.readbackFailure;
        }
        return { images: state.attached ? [attachment()] : [] };
      }
      if (args[0] === 'imageinfo') return { Format: 'SPRS', 'Class Name': 'CSparseDiskImage', Properties: { Encrypted: false },
        'Size Information': { 'Total Bytes': state.capacity, 'Sector Count': state.capacity / 512 },
        partitions: { 'block-size': 512, 'partition-scheme': 'GUID' } };
      if (args[0] === 'attach') {
        if (state.failAttach) throw new Error('LOCAL_FIXED_BACKING_COMMAND_FAILED');
        expect(args.at(-1)).toBe(allocation.imagePath);
        state.attached = true; state.writable = !args.includes('-readonly'); state.attachPending = state.attachLag;
        if (state.loseFenceAfterAttach) { state.leased = false; await current(); }
        return { 'system-entities': attachment()['system-entities'] };
      }
    }
    if (executable === '/usr/sbin/diskutil' && state.stallDiskutil) {
      // A disk tool stalled under host contention answers only when its caller gives up.
      await new Promise<void>(resolve => { if (scope.signal.aborted) resolve(); else scope.signal.addEventListener('abort', () => resolve(), { once: true }); });
      throw new Error('LOCAL_FIXED_BACKING_CANCELLED');
    }
    if (executable === '/usr/sbin/diskutil') {
      if (state.busyDetaches === 0 && state.afterBusyDetach === 'uuid' && state.lateProofDelay) { clock += state.lateProofDelay; state.lateProofDelay = 0; }
      if (args.at(-1) === state.rootDisk) return { DeviceNode: state.rootDisk, TotalSize: state.capacity };
      if (args.at(-1) === '/dev/disk8s1') return { DeviceNode: '/dev/disk8s1', FilesystemType: 'apfs', VolumeUUID: state.uuid,
        ...(state.writable ? { MountPoint: state.mountPath } : {}) };
    }
    throw new Error('Unexpected plist command');
  };
  const path = new URL('../src/local-fixed-capacity-custody.ts', import.meta.url).pathname;
  const source = await fs.readFile(path, 'utf8');
  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const executable = ts.transpileModule(parsed.statements.filter(statement => !ts.isImportDeclaration(statement))
    .map(statement => statement.getText(parsed)).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports: Partial<CustodyRuntimeExports> = {};
  let clock = 0;
  runInNewContext(executable, { exports, Buffer, AbortSignal, Error, Promise, registerApplicationFailureDiagnostic,
    performance: { now: () => clock }, clearTimeout,
    setTimeout: (callback: () => void, delay: number) => setTimeout(() => { clock += delay; callback(); }, 0),
    process: { platform: 'darwin', getuid: () => process.getuid?.() ?? 0 },
    ...fs, lstat: async (path: string, options?: { readonly bigint?: boolean }) => {
      if (!options?.bigint) return fs.lstat(path);
      // Actual bigint Stats preserve bigint mode/uid and native predicate methods.
      const metadata = await fs.lstat(path, { bigint: true });
      if (path === allocation.mountPath && state.attached && state.writable) {
        metadata.dev = 99n; metadata.ino = 100n + state.inodeOffset;
        // Only the simulated mounted filesystem changes. The covered host
        // placeholder and private image directory retain their actual mode/UID.
        metadata.mode = (metadata.mode & ~0o777n) | state.mountedMode;
        metadata.uid += state.mountedUidOffset;
      }
      return metadata;
    }, statfs: async () => {
      if (state.attached && state.writable && state.failStatfsOnce) { state.failStatfsOnce = false; throw state.statfsFailure; }
      return { blocks: 262134n, bsize: 4096n };
    },
    createHmac, timingSafeEqual, dirname, isAbsolute, resolve,
    fixedBackingCommand: command, fixedBackingPlist: plist });
  const controller = new AbortController();
  // VM export boundary: validate the expected callable before using its source type.
  const factory = exports.fixedBackingCustody;
  if (typeof factory !== 'function') throw new Error('Missing actual custody helper export');
  const custody = factory({ assertCurrent: current, signal: controller.signal }, allocation, Buffer.alloc(32, 7));
  return { allocation, state, calls, custody, controller, current,
    reopen: (assertCurrent = current, key = Buffer.alloc(32, 7)) => factory({ assertCurrent,
      signal: new AbortController().signal }, allocation, key) };
}

it('retains data through exact detach and remount; never issues delete/resize/force', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  expect((await f.custody.assertMounted(mounted)).filesystemCapacityBytes).toBe(1_073_700_864);
  await f.custody.detach(mounted);
  expect(await fs.readFile(f.allocation.imagePath, 'utf8')).toBe('INERT IMAGE; NOT A DISK');
  const retained = await f.custody.retainedImage(f.allocation, image.identity);
  const second = await f.custody.mount(retained);
  expect(second.identity.image.imageUUID).toBe(image.identity.imageUUID);
  await f.custody.detach(second);
  expect(f.calls.some(call => call.args.some(arg => ['resize', 'eraseDisk', 'delete', '-force'].includes(arg)))).toBe(false);
  expect(await fs.stat(`${dirname(f.allocation.imagePath)}/custody.json`)).toBeDefined();
}));

it('ends a stalled readiness read at its own deadline as an unavailable observation; retirement stays cancellation', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  f.state.stallDiskutil = true;
  const stalled = await f.custody.assertMounted(mounted, { deadlineMs: 50 }).then(() => undefined, cause => cause);
  expect(stalled?.message).toBe('LOCAL_FIXED_BACKING_OBSERVATION_DEADLINE_EXCEEDED');
  expect(fixedBackingObservationUnavailable(stalled)).toBe('timed-out');
  await expect(f.custody.assertMounted(mounted, { deadlineMs: 0 })).rejects.toThrow('LOCAL_FIXED_BACKING_OBSERVATION_DEADLINE_INVALID');
  // The next sample after the stall reads the same mount.
  f.state.stallDiskutil = false;
  expect((await f.custody.assertMounted(mounted, { deadlineMs: 5_000 })).filesystemCapacityBytes).toBe(1_073_700_864);
  // The custody scope's own retirement is cancellation, not a slow observation.
  f.state.stallDiskutil = true;
  const retiring = f.custody.assertMounted(mounted, { deadlineMs: 5_000 }).then(() => undefined, cause => cause);
  setTimeout(() => f.controller.abort(), 20);
  const retired = await retiring;
  expect(retired?.message).toBe('LOCAL_FIXED_BACKING_CANCELLED');
  expect(fixedBackingObservationUnavailable(retired)).toBeUndefined();
}));

it('re-attaches its own image the host detached while mounted; the original release retires the replacement', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  // Still attached: nothing to re-attach, and nothing is detached.
  await expect(f.custody.remountDetached(mounted)).rejects.toThrow('ATTACHED_IMAGE_NOT_ADOPTABLE');
  // The host detaches the image (another stack's disk activity); the mounted view is gone.
  f.state.attached = false; f.state.writable = false;
  await expect(f.custody.assertMounted(mounted)).rejects.toThrow('LOCAL_FIXED_BACKING_WRITABLE_ATTACHMENT_MISSING');
  const replacement = await f.custody.remountDetached(mounted);
  expect(f.state.attached && f.state.writable).toBe(true);
  expect(replacement.identity.image).toEqual(mounted.identity.image);
  expect(replacement.identity.placeholderIdentity).toBe(mounted.identity.placeholderIdentity);
  expect((await f.custody.assertMounted(replacement)).filesystemCapacityBytes).toBe(1_073_700_864);
  await expect(f.custody.assertMounted(mounted)).rejects.toThrow('MOUNT_CAPABILITY_INVALID');
  await expect(f.custody.remountDetached(mounted)).rejects.toThrow('MOUNT_CAPABILITY_INVALID');
  // The provider still releases the capability it acquired; that retires the current attachment.
  const detaches = f.calls.filter(call => call.args[0] === 'detach').length;
  await f.custody.detach(mounted);
  expect(f.state.attached).toBe(false);
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(detaches + 1);
  expect(f.calls.some(call => call.args.some(arg => ['resize', 'eraseDisk', 'delete', '-force'].includes(arg)))).toBe(false);
}));

it('refuses to re-attach when the image or placeholder custody changed while detached', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  f.state.attached = false; f.state.writable = false;
  await fs.writeFile(join(f.allocation.mountPath, 'foreign'), 'x');
  const attaches = f.calls.filter(call => call.args[0] === 'attach').length;
  await expect(f.custody.remountDetached(mounted)).rejects.toThrow('MOUNT_PLACEHOLDER_CHANGED');
  expect(f.calls.filter(call => call.args[0] === 'attach')).toHaveLength(attaches);
}));

it.each(['uuid', 'capacity', 'mountPath', 'imagePath', 'inodeOffset'])
('refuses changed %s custody before container admission and sends no detach', async field => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation); const mounted = await f.custody.mount(image);
  const before = f.calls.filter(call => call.args[0] === 'detach').length;
  if (field === 'uuid') f.state.uuid = 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF';
  if (field === 'capacity') f.state.capacity *= 2;
  if (field === 'mountPath') f.state.mountPath += '-foreign';
  if (field === 'imagePath') f.state.imagePath += '-foreign';
  if (field === 'inodeOffset') f.state.inodeOffset = 1n;
  await expect(f.custody.assertMounted(mounted)).rejects.toThrow('LOCAL_FIXED_BACKING_');
  await expect(f.custody.detach(mounted)).rejects.toThrow('LOCAL_FIXED_BACKING_');
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(before);
}));

it('fails closed on failed attach and on a foreign preexisting attachment', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  f.state.failAttach = true;
  await expect(f.custody.mount(image)).rejects.toThrow('LOCAL_FIXED_BACKING_COMMAND_FAILED');
  f.state.failAttach = false; f.state.attached = true;
  const before = f.calls.length;
  await expect(f.custody.mount(image)).rejects.toThrow('ATTACHED_IMAGE_NOT_ADOPTABLE');
  expect(f.calls.slice(before).some(call => call.args[0] === 'detach')).toBe(false);
}));

it('preserves a falsy lease loss after attach and performs no stale cleanup or container admission', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation); const before = f.calls.length;
  f.state.loseFenceAfterAttach = true;
  await expect(f.custody.mount(image)).rejects.toBe(false);
  expect(f.state.attached).toBe(true);
  expect(f.calls.slice(before).some(call => call.args[0] === 'detach')).toBe(false);
}));

it('reads retained custody without attach effects, rejects copied capabilities and file replacement', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation); const before = f.calls.length;
  await f.custody.retainedImage(f.allocation, image.identity);
  expect(f.calls.slice(before).some(call => call.args[0] === 'attach')).toBe(false);
  await expect(f.custody.mount({ ...image })).rejects.toThrow('IMAGE_CAPABILITY_INVALID');
  await fs.rename(f.allocation.imagePath, f.allocation.imagePath + '.old');
  await fs.writeFile(f.allocation.imagePath, 'REPLACEMENT', { mode: 0o600 });
  await expect(f.custody.retainedImage(f.allocation, image.identity)).rejects.toThrow('IMAGE_CUSTODY_CHANGED');
}));

it('keeps cleanup available after apply cancellation, while exact currentness is still required', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation); const mounted = await f.custody.mount(image);
  f.controller.abort(); await f.custody.detach(mounted);
  expect(f.state.attached).toBe(false);
  expect(await fs.stat(f.allocation.imagePath)).toBeDefined();
}));

it('retention refuses deletion while a selected delete policy removes only exact detached custody', async () => {
  await fixture(async f => {
    const image = await f.custody.freshImage(f.allocation);
    await expect(f.custody.destroyDetached(image.identity)).rejects.toThrow('DELETE_NOT_AUTHORIZED');
    expect(await fs.stat(f.allocation.imagePath)).toBeDefined();
  });
  await fixture(async f => {
    const image = await f.custody.freshImage(f.allocation); const mounted = await f.custody.mount(image);
    await expect(f.custody.destroyDetached(image.identity)).rejects.toThrow('DELETE_REQUIRES_RETIRED_MOUNT');
    await f.custody.detach(mounted); await f.custody.destroyDetached(image.identity);
    await expect(fs.lstat(dirname(f.allocation.imagePath))).rejects.toMatchObject({ code: 'ENOENT' });
  }, 'delete');
});

it('selected deletion refuses foreign directory members and preserves the image', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  await fs.writeFile(`${dirname(f.allocation.imagePath)}/foreign`, 'untouched');
  await expect(f.custody.destroyDetached(image.identity)).rejects.toThrow('DELETE_DIRECTORY_HAS_FOREIGN_MEMBERS');
  expect(await fs.readFile(f.allocation.imagePath, 'utf8')).toBe('INERT IMAGE; NOT A DISK');
}, 'delete'));

it.each([false, 0, '', null, undefined])('joins writable attach rollback and preserves original falsy failure %j', async originalFailure => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  f.state.failReadbackOnce = true; f.state.readbackMode = 'writable'; f.state.readbackFailure = originalFailure;
  await expect(f.custody.mount(image)).rejects.toBe(originalFailure);
  expect(f.state.attached).toBe(false);
  expect(f.calls.filter(call => call.args[0] === 'detach' && call.writable)).toHaveLength(1);
  await expect(fs.lstat(f.allocation.mountPath)).rejects.toMatchObject({ code: 'ENOENT' });
  // A retained image remains reusable after the failed acquisition never issued a mount capability.
  const next = await f.custody.mount(await f.custody.retainedImage(f.allocation, image.identity));
  await f.custody.detach(next);
  expect(await fs.readFile(f.allocation.imagePath, 'utf8')).toBe('INERT IMAGE; NOT A DISK');
}));

it.each([false, 0, '', null, undefined])('joins readonly probe rollback and preserves original falsy failure %j', async originalFailure => fixture(async f => {
  f.state.failReadbackOnce = true; f.state.readbackMode = 'readonly'; f.state.readbackFailure = originalFailure;
  await expect(f.custody.freshImage(f.allocation)).rejects.toBe(originalFailure);
  expect(f.state.attached).toBe(false);
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(1);
  expect(f.calls.some(call => call.args.some(arg => ['-force', 'resize', 'eraseDisk'].includes(arg)))).toBe(false);
}));

it('rolls back a verified writable attachment when later filesystem readback fails', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const originalFailure = new Error('inert-filesystem-readback-failed');
  f.state.failStatfsOnce = true; f.state.statfsFailure = originalFailure;
  await expect(f.custody.mount(image)).rejects.toBe(originalFailure);
  expect(f.state.attached).toBe(false);
  await expect(fs.lstat(f.allocation.mountPath)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(f.calls.filter(call => call.args[0] === 'detach' && call.writable)).toHaveLength(1);
}));

it('preserves the primary failure and distinct owned rollback failure without claiming retirement', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const cleanupFailure = new Error('inert-owned-detach-failed');
  f.state.failReadbackOnce = true; f.state.readbackMode = 'writable'; f.state.readbackFailure = false;
  f.state.failDetach = true; f.state.detachFailure = cleanupFailure;
  let outcome: unknown;
  try { await f.custody.mount(image); } catch (failure) { outcome = failure; }
  expect(outcome).toMatchObject({ name: 'AggregateError', cause: false });
  if (!outcome || typeof outcome !== 'object') throw new Error('Expected aggregate failure.');
  const failures = Reflect.get(outcome, 'errors');
  expect(Array.isArray(failures)).toBe(true);
  expect(failures[0]).toBe(false); expect(failures[1]).toBe(cleanupFailure);
  expect(f.state.attached).toBe(true);
  expect(f.calls.filter(call => call.args[0] === 'detach' && call.writable)).toHaveLength(1);
}));

// typecast: The closed corruption cases fit FixtureState.corruptAfterReadback, so no unsupported mutation can enter the mock observer.
it.each(['capacity', 'uuid'] as const)('does not detach an unproved changed %s during rollback', async field => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  f.state.failReadbackOnce = true; f.state.readbackMode = 'writable'; f.state.readbackFailure = false;
  f.state.corruptAfterReadback = field;
  let outcome: unknown;
  try { await f.custody.mount(image); } catch (failure) { outcome = failure; }
  expect(outcome).toMatchObject({ name: 'AggregateError', cause: false });
  expect(f.state.attached).toBe(true);
  expect(f.calls.filter(call => call.args[0] === 'detach' && call.writable)).toHaveLength(0);
}));

it('allows selected image deletion after known writable rollback removes its exact empty placeholder', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  f.state.failReadbackOnce = true; f.state.readbackMode = 'writable'; f.state.readbackFailure = false;
  await expect(f.custody.mount(image)).rejects.toBe(false);
  expect(f.state.attached).toBe(false);
  await f.custody.destroyDetached(image.identity);
  await expect(fs.lstat(dirname(f.allocation.imagePath))).rejects.toMatchObject({ code: 'ENOENT' });
}, 'delete'));

it('preserves a changed placeholder after owned detach instead of removing another directory', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  f.state.failReadbackOnce = true; f.state.readbackMode = 'writable'; f.state.readbackFailure = false;
  f.state.replacePlaceholderOnDetach = true;
  await expect(f.custody.mount(image)).rejects.toMatchObject({ name: 'AggregateError', cause: false });
  expect(f.state.attached).toBe(false);
  expect((await fs.stat(f.allocation.mountPath)).isDirectory()).toBe(true);
  expect((await fs.stat(f.allocation.mountPath + '-foreign-old')).isDirectory()).toBe(true);
}));

it('accepts service-owned mounted data mode0755 and still joins exact detach with private artifacts unchanged', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation); const mounted = await f.custody.mount(image);
  f.state.mountedMode = 0o755n;
  expect((await f.custody.assertMounted(mounted)).mountedIdentity).toBe(mounted.identity.mountedIdentity);
  await f.custody.detach(mounted);
  expect(f.state.attached).toBe(false);
  expect((await fs.lstat(dirname(f.allocation.imagePath))).mode & 0o777).toBe(0o700);
  expect((await fs.lstat(f.allocation.imagePath)).mode & 0o777).toBe(0o600);
  expect((await fs.lstat(`${dirname(f.allocation.imagePath)}/custody.json`)).mode & 0o777).toBe(0o600);
}));

it('refuses group/other-writable mounted data mode0777 before admission or detach', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation); const mounted = await f.custody.mount(image);
  const before = f.calls.filter(call => call.args[0] === 'detach').length;
  f.state.mountedMode = 0o777n;
  await expect(f.custody.assertMounted(mounted)).rejects.toThrow('LOCAL_FIXED_BACKING_');
  await expect(f.custody.detach(mounted)).rejects.toThrow('LOCAL_FIXED_BACKING_');
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(before);
  expect(f.state.attached).toBe(true);
}));

it.each(['uid', 'symlink', 'inode'])('still refuses changed mounted data %s after a legitimate0755 service update', async field => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation); const mounted = await f.custody.mount(image);
  f.state.mountedMode = 0o755n;
  await f.custody.assertMounted(mounted);
  const before = f.calls.filter(call => call.args[0] === 'detach').length;
  if (field === 'uid') f.state.mountedUidOffset = 1n;
  if (field === 'inode') f.state.inodeOffset = 1n;
  if (field === 'symlink') {
    await fs.rename(f.allocation.mountPath, f.allocation.mountPath + '-foreign-target');
    await fs.symlink(f.allocation.mountPath + '-foreign-target', f.allocation.mountPath, 'dir');
  }
  await expect(f.custody.assertMounted(mounted)).rejects.toThrow('LOCAL_FIXED_BACKING_');
  await expect(f.custody.detach(mounted)).rejects.toThrow('LOCAL_FIXED_BACKING_');
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(before);
  expect(f.state.attached).toBe(true);
}));


it('reissues signed physical custody in a new provider scope from its durable operation identity', async () => fixture(async f => {
  const identity = applicationAlchemyOperationalIdentity({ application: 'neutral-capacity-reopen', name: 'development' });
  const stateRoot = join(dirname(dirname(f.allocation.imagePath)), 'operation-state');
  const first = await acquireApplicationAlchemyOperationalLease(stateRoot, identity, { owner: 'first-api' });
  try {
    const image = await f.custody.freshImage(f.allocation);
    await applicationLocalFixedCapacityIdentityStore(first).persist(f.allocation, image.identity);
    const mounted = await f.custody.mount(image);
    await f.custody.detach(mounted);
    await first.release();
    const second = await acquireApplicationAlchemyOperationalLease(stateRoot, identity, { owner: 'second-api' });
    try {
      const expected = await applicationLocalFixedCapacityIdentityStore(second).read(f.allocation);
      if (!expected) throw new Error('Missing durable custody');
      const current = async () => { await second.assertCurrent(); await f.current(); };
      const reopened = f.reopen(current);
      await expect(reopened.freshImage(f.allocation)).rejects.toThrow('FRESH_DIRECTORY_PRESENT_NO_ADOPTION');
      const admitted = await reopened.retainedImage(f.allocation, expected);
      const replacement = await reopened.mount(admitted);
      expect(replacement.identity.image).toEqual(image.identity);
      await reopened.detach(replacement);
      const before = f.calls.length;
      await expect(f.reopen(current, Buffer.alloc(32, 9)).retainedImage(f.allocation, expected))
        .rejects.toThrow('MANIFEST_AUTHORITY_INVALID');
      expect(f.calls.slice(before).some(call => ['attach', 'detach', 'create'].includes(call.args[0] ?? ''))).toBe(false);
      expect(f.calls.filter(call => call.args[0] === 'create')).toHaveLength(1);
    } finally { await second.release(); }
  } finally { await first.release(); }
}));

it('retained detach preserves the proven empty bind target for the next owned mount', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  const placeholder = mounted.identity.placeholderIdentity;
  await f.custody.detach(mounted);
  const state = await fs.lstat(f.allocation.mountPath, { bigint: true });
  expect(`${state.dev}:${state.ino}`).toBe(placeholder);
  expect(state.mode & 0o777n).toBe(0o700n);
  expect(await fs.readdir(f.allocation.mountPath)).toEqual([]);
  const reopened = f.reopen();
  const retained = await reopened.retainedImage(f.allocation, image.identity);
  const remounted = await reopened.mount(retained);
  expect(remounted.identity.placeholderIdentity).toBe(placeholder);
  expect(remounted.identity.image).toEqual(image.identity);
  await reopened.detach(remounted);
  expect(`${(await fs.lstat(f.allocation.mountPath, { bigint: true })).ino}`).toBe(`${state.ino}`);
}));

it('failed remount preserves a preexisting retained bind target after exact joined rollback', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const first = await f.custody.mount(image);
  await f.custody.detach(first);
  const placeholder = first.identity.placeholderIdentity;
  const reopened = f.reopen();
  const failure = new Error('neutral-retained-remount-readback');
  f.state.failReadbackOnce = true; f.state.readbackMode = 'writable'; f.state.readbackFailure = failure;
  await expect(reopened.mount(await reopened.retainedImage(f.allocation, image.identity))).rejects.toBe(failure);
  expect(f.state.attached).toBe(false);
  const directory = await fs.lstat(f.allocation.mountPath, { bigint: true });
  expect(`${directory.dev}:${directory.ino}`).toBe(placeholder);
  expect(await fs.readdir(f.allocation.mountPath)).toEqual([]);
  const retried = await reopened.mount(await reopened.retainedImage(f.allocation, image.identity));
  expect(retried.identity.placeholderIdentity).toBe(placeholder);
  await reopened.detach(retried);
}));

it.each([false, undefined, new Error('neutral-detach-failure')])('re-proves exact live custody on an explicit detach retry after %j', async failure => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  f.state.failDetach = true; f.state.detachFailure = failure; f.state.readbackOccurred = true;
  await expect(f.custody.detach(mounted)).rejects.toBe(failure);
  expect(f.state.attached).toBe(true);
  f.state.failDetach = false;
  const attempts = f.calls.filter(call => call.args[0] === 'detach').length;
  await f.custody.detach(mounted);
  expect(f.calls.filter(call => call.args[0] === 'detach').length).toBe(attempts + 1);
  expect(f.state.attached).toBe(false);
}));

it('an explicit detach retry after failure cannot bypass revoked currentness', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  f.state.failDetach = true; f.state.detachFailure = new Error('neutral-first-detach-failure'); f.state.readbackOccurred = true;
  await expect(f.custody.detach(mounted)).rejects.toBe(f.state.detachFailure);
  const attempts = f.calls.filter(call => call.args[0] === 'detach').length;
  f.state.failDetach = false; f.state.leased = false;
  await expect(f.custody.detach(mounted)).rejects.toBe(false);
  expect(f.calls.filter(call => call.args[0] === 'detach').length).toBe(attempts);
  expect(f.state.attached).toBe(true);
}));

it('an explicit detach retry refuses changed mounted identity before another command', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  const failure = new Error('neutral-detach-failure-before-drift');
  f.state.failDetach = true; f.state.detachFailure = failure; f.state.readbackOccurred = true;
  await expect(f.custody.detach(mounted)).rejects.toBe(failure);
  const attempts = f.calls.filter(call => call.args[0] === 'detach').length;
  f.state.failDetach = false; f.state.inodeOffset = 1n;
  await expect(f.custody.detach(mounted)).rejects.toThrow('MOUNT_IDENTITY_CHANGED');
  expect(f.calls.filter(call => call.args[0] === 'detach').length).toBe(attempts);
  expect(f.state.attached).toBe(true);
}));


it('observes only its original successfully detached mount and unchanged empty placeholder without mount probes', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  await expect(f.custody.observeDetached(mounted)).rejects.toThrow('DETACHED_PROOF_UNAVAILABLE');
  await f.custody.detach(mounted);
  const before = f.calls.length;
  expect(await f.custody.observeDetached(mounted)).toEqual(image.identity);
  expect(f.calls.slice(before).some(call => ['attach', 'detach', 'create'].includes(call.args[0] ?? ''))).toBe(false);
  await expect(f.reopen(f.current).observeDetached(mounted)).rejects.toThrow('DETACHED_PROOF_UNAVAILABLE');
}));


it('waits for slow detach visibility in the actual fresh-image and retirement paths, without redispatch after success', async () => fixture(async f => {
  f.state.detachLag = 3;
  const image = await f.custody.freshImage(f.allocation);
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(1);
  const mounted = await f.custody.mount(image);
  const before = f.calls.filter(call => call.args[0] === 'detach').length;
  f.state.detachLag = 4;
  await f.custody.detach(mounted);
  expect(f.state.attached).toBe(false);
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(before + 1);
  await f.custody.detach(mounted);
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(before + 1);
  expect(await fs.readFile(f.allocation.imagePath, 'utf8')).toBe('INERT IMAGE; NOT A DISK');
}));

it('waits for delayed attach visibility and joins duplicate pending mount requests', async () => fixture(async f => {
  f.state.attachLag = 3;
  const image = await f.custody.freshImage(f.allocation);
  const first = f.custody.mount(image), second = f.custody.mount(image);
  const mounted = await first;
  expect(await second).toBe(mounted);
  expect(await f.custody.mount(image)).toBe(mounted);
  await f.custody.detach(mounted);
}));

it('re-observes a running writable backing omitted by two inventory reads', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  f.state.attachPending = 2;
  const before = f.calls.length;
  await expect(f.custody.assertMounted(mounted)).resolves.toBe(mounted.identity);
  const commands = f.calls.slice(before);
  expect(commands.filter(call => call.args[0] === 'info' && call.executable === '/usr/bin/hdiutil')).toHaveLength(3);
  expect(commands.every(call => call.args[0] === 'info' || call.args[0] === 'imageinfo')).toBe(true);
  expect(commands.some(call => call.executable === '/usr/sbin/diskutil' && call.args.at(-1) === mounted.identity.volumeDisk)).toBe(true);
  await f.custody.detach(mounted);
}));

it.each(['absent', 'read-only', 'replaced', 'inventory-missing'])('refuses a %s writable attachment without changing disk custody', async scenario => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  if (scenario === 'absent') f.state.attached = false;
  if (scenario === 'read-only') f.state.writable = false;
  if (scenario === 'replaced') { f.state.inodeOffset = 1n; f.state.attachPending = 1; }
  if (scenario === 'inventory-missing') f.state.attachPending = 10;
  const before = f.calls.length;
  await expect(f.custody.assertMounted(mounted)).rejects.toThrow('LOCAL_FIXED_BACKING_WRITABLE_ATTACHMENT_MISSING');
  const commands = f.calls.slice(before);
  expect(commands.filter(call => call.args[0] === 'info' && call.executable === '/usr/bin/hdiutil')).toHaveLength(
    scenario === 'inventory-missing' ? 4 : 1);
  expect(commands.every(call => call.args[0] === 'info' || call.args[0] === 'imageinfo')).toBe(true);
}));

it('re-proves the exact image/device before a bounded retry of a joined busy detach exit', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation);
  const mounted = await f.custody.mount(image);
  f.state.busyDetaches = 2;
  const before = f.calls.length;
  await f.custody.detach(mounted);
  const attempts = f.calls.slice(before).filter(call => call.args[0] === 'detach');
  expect(attempts).toHaveLength(3);
  for (const attempt of attempts) expect(attempt.args).toEqual(['detach', '/dev/disk7']);
  expect(f.calls.slice(before).filter(call => call.executable === '/usr/sbin/diskutil' && call.args.at(-1) === '/dev/disk8s1')).toHaveLength(3);
}));

it('keeps a permanently present attachment quarantined with bounded closed phase/attempt evidence', async () => fixture(async f => {
  f.state.detachLag = 1_000;
  const failure = await f.custody.freshImage(f.allocation).catch((cause: unknown) => cause);
  expect(failure).toMatchObject({ code: 'LOCAL_FIXED_BACKING_DETACH_INCOMPLETE', context: {
    phase: 'fresh-image-probe', attempts: 1, commandExitClass: 'success' } });
  const context = Reflect.get(Object(failure), 'context');
  expect(context.elapsedMs).toBeGreaterThanOrEqual(30_000);
  expect(context.observations).toBeLessThan(40);
  expect(applicationReaggregateFailure([failure], [], 'closed')).toMatchObject({ primaryFailure: {
    code: 'LOCAL_FIXED_BACKING_DETACH_INCOMPLETE', resourceId: f.allocation.bindingId,
    fixedBacking: { phase: 'fresh-image-probe', attempts: 1, commandExitClass: 'success' } } });
  expect(f.state.attached).toBe(true);
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(1);
  expect(String(failure)).not.toContain(f.allocation.imagePath);
  await expect(fs.stat(f.allocation.imagePath)).resolves.toBeDefined();
}));

it('a repeated completed detach refuses a newly attached image and sends no effect', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation), mounted = await f.custody.mount(image);
  await f.custody.detach(mounted);
  f.state.attached = true;
  const before = f.calls.filter(call => call.args[0] === 'detach').length;
  await expect(f.custody.detach(mounted)).rejects.toThrow('ATTACHED_IMAGE_NOT_ADOPTABLE');
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(before);
}));


it('exhausts at three joined nonzero detach commands and preserves the closed cause', async () => fixture(async f => {
  f.state.busyDetaches = 100;
  const failure = await f.custody.freshImage(f.allocation).catch((cause: unknown) => cause);
  expect(failure).toMatchObject({ code: 'LOCAL_FIXED_BACKING_DETACH_INCOMPLETE', context: {
    attempts: 3, commandExitClass: 'nonzero', phase: 'fresh-image-probe' }, cause: { code: 'LOCAL_FIXED_BACKING_COMMAND_FAILED', exitClass: 'nonzero' } });
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(3);
  expect(f.state.attached).toBe(true);
}));

it('bounds missing attach visibility with a specific phase and preserves uncertain custody', async () => fixture(async f => {
  f.state.attachLag = 1000;
  await expect(f.custody.freshImage(f.allocation)).rejects.toMatchObject({ code: 'LOCAL_FIXED_BACKING_ATTACH_INCOMPLETE', context: {
    attempts: 1, commandExitClass: 'success', phase: 'fresh-image-probe' } });
  expect(f.calls.filter(call => call.args[0] === 'attach')).toHaveLength(1);
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(0);
}));

it.each([['uuid', 'IMAGE_UUID_CHANGED'], ['device', 'DEVICE_IDENTITY_CHANGED']] as const)
('a %s change between detach attempts refuses without a second effect', async (change, code) => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation), mounted = await f.custody.mount(image);
  f.state.busyDetaches = 1; f.state.afterBusyDetach = change;
  const before = f.calls.filter(call => call.args[0] === 'detach').length;
  await expect(f.custody.detach(mounted)).rejects.toThrow(code);
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(before + 1);
  expect(f.state.attached).toBe(true);
}));

it('lease loss between retries is preserved and prevents another command', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation), mounted = await f.custody.mount(image);
  f.state.busyDetaches = 1; f.state.afterBusyDetach = 'lease';
  const before = f.calls.filter(call => call.args[0] === 'detach').length;
  await expect(f.custody.detach(mounted)).rejects.toBe(false);
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(before + 1);
}));


it('a late foreign UUID refusal is never relabelled as settlement timeout', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation), mounted = await f.custody.mount(image);
  f.state.busyDetaches = 1; f.state.afterBusyDetach = 'uuid'; f.state.lateProofDelay = 31_000;
  await expect(f.custody.detach(mounted)).rejects.toThrow('LOCAL_FIXED_BACKING_IMAGE_UUID_CHANGED');
}));

it('an externally absent attachment retires only with the original exact empty placeholder', async () => fixture(async f => {
  const image = await f.custody.freshImage(f.allocation), mounted = await f.custody.mount(image);
  f.state.attached = false;
  const before = f.calls.filter(call => call.args[0] === 'detach').length;
  await f.custody.detach(mounted);
  expect(f.calls.filter(call => call.args[0] === 'detach')).toHaveLength(before);
  expect(await f.custody.observeDetached(mounted)).toEqual(image.identity);
}));
