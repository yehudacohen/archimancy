import { createHmac, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rmdir, statfs, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { registerApplicationFailureDiagnostic } from './application-failure-diagnostics.js';
import { type FixedBackingCommandScope, fixedBackingCommand, fixedBackingPlist } from './local-fixed-capacity-command.js';
import { type FixedBackingHost, type FixedBackingHostAttachment, linuxFixedBackingHost } from './local-fixed-capacity-linux.js';

export interface FixedBackingAllocation {
  readonly bindingId: string;
  readonly imagePath: string;
  readonly mountPath: string;
  readonly capacityBytes: 1_073_741_824;
  readonly deletion: 'retain' | 'delete';
}
export interface FixedBackingIdentity extends FixedBackingAllocation {
  readonly directoryIdentity: string;
  readonly fileIdentity: string;
  /** The filesystem's own UUID: the APFS VolumeUUID (not the hdiutil content-hint type GUID), or the ext4 UUID. */
  readonly imageUUID: string;
}
export interface FixedBackingMountIdentity {
  readonly image: FixedBackingIdentity;
  readonly rootDisk: string;
  readonly volumeDisk: string;
  readonly mountedIdentity: string;
  readonly placeholderIdentity: string;
  readonly filesystemCapacityBytes: number;
}
interface ImageCapability { readonly identity: FixedBackingIdentity; }
interface MountCapability { readonly identity: FixedBackingMountIdentity; }
const issuedImages = new WeakSet<object>();
const issuedMounts = new WeakSet<object>();
type JsonObject = Record<string, unknown>;
function error(code: string): never { throw new Error('LOCAL_FIXED_BACKING_' + code); }

/**
 * Captured once by the API issuer. Do not put the key into Alchemy props/state. The custody (manifest, signature,
 * placeholder, mount lifecycle) is the same on every host; the disk-image layer is the host's own: hdiutil and
 * diskutil on macOS, a loop-attached ext4 image on Linux (local-fixed-capacity-linux.ts).
 */
export function fixedBackingCustody(scope: FixedBackingCommandScope, input: FixedBackingAllocation, privateCustodyKey: Uint8Array) {
  const platform = process.platform;
  if ((platform !== 'darwin' && platform !== 'linux') || privateCustodyKey.byteLength !== 32) error('PLATFORM_OR_AUTHORITY_INVALID');
  const allocation = Object.freeze({ ...input });
  const key = Buffer.from(privateCustodyKey);
  const imageFile = platform === 'darwin' ? 'data.sparseimage' : 'data.ext4';
  validateAllocation(allocation, imageFile);
  const directory = dirname(allocation.imagePath);
  const manifestPath = `${directory}/custody.json`;
  const current = scope.assertCurrent;
  let mountOperation: Promise<MountCapability> | undefined;
  let mountOperationImage: FixedBackingIdentity | undefined;
  let activeMount: MountCapability | undefined;
  let lastDetached: MountCapability | undefined;
  let detachOperation: Promise<void> | undefined;
  // A capability whose image the host detached and this custody re-attached points at its replacement, so the
  // provider's original release still retires the one current attachment.
  const superseded = new WeakMap<MountCapability, MountCapability>();
  const latest = (capability: MountCapability): MountCapability => {
    let current = capability;
    for (let next = superseded.get(current); next; next = superseded.get(current)) current = next;
    return current;
  };

  function matches(props: FixedBackingAllocation): void {
    exactKeys(props, ['bindingId', 'imagePath', 'mountPath', 'capacityBytes', 'deletion']);
    if (!sameIdentity(props, allocation)) error('DECLARATION_AUTHORITY_INVALID');
  }
  async function absence(path: string): Promise<boolean> {
    await current();
    try { await lstat(path); return false; }
    catch (cause) { if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT') {
      await current(); return true;
    } throw new Error('LOCAL_FIXED_BACKING_OBSERVATION_UNAVAILABLE'); }
  }
  async function privateIdentity(path: string, kind: 'directory' | 'file'): Promise<string> {
    await current();
    const metadata = await lstat(path, { bigint: true });
    if (metadata.isSymbolicLink() || (kind === 'file' ? !metadata.isFile() : !metadata.isDirectory())
      || (metadata.mode & 0o777n) !== (kind === 'file' ? 0o600n : 0o700n)
      || (process.getuid && metadata.uid !== BigInt(process.getuid())) || await realpath(path) !== path) error('PRIVATE_ARTIFACT_INVALID');
    await current();
    return `${metadata.dev}:${metadata.ino}`;
  }
  /** The provider may grant read/traverse on its data root; private outer custody remains 0700. */
  async function mountedDataIdentity(): Promise<string> {
    await current();
    const metadata = await lstat(allocation.mountPath, { bigint: true });
    if (!metadata.isDirectory() || metadata.isSymbolicLink() || (metadata.mode & 0o700n) !== 0o700n
      || (metadata.mode & 0o022n) !== 0n || (process.getuid && metadata.uid !== BigInt(process.getuid()))
      || await realpath(allocation.mountPath) !== allocation.mountPath) error('MOUNTED_DATA_CUSTODY_INVALID');
    await current();
    return `${metadata.dev}:${metadata.ino}`;
  }
  async function assertFile(identity: FixedBackingIdentity): Promise<void> {
    if (await privateIdentity(directory, 'directory') !== identity.directoryIdentity
      || await privateIdentity(allocation.imagePath, 'file') !== identity.fileIdentity) error('IMAGE_CUSTODY_CHANGED');
  }
  function sign(identity: FixedBackingIdentity): string {
    return createHmac('sha256', key).update('archimancy.fixed-capacity-image/v1\0')
      .update(JSON.stringify([identity.bindingId, identity.imagePath, identity.mountPath, identity.capacityBytes,
        identity.deletion, identity.directoryIdentity, identity.fileIdentity, identity.imageUUID])).digest('hex');
  }
  async function readManifest(commandScope: FixedBackingCommandScope = scope): Promise<FixedBackingIdentity> {
    await privateIdentity(directory, 'directory');
    await privateIdentity(manifestPath, 'file');
    const handle = await open(manifestPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    let parsed: JsonObject;
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile() || metadata.size > 16 * 1024 || (metadata.mode & 0o777) !== 0o600
        || (process.getuid && metadata.uid !== process.getuid())) error('MANIFEST_INVALID');
      parsed = object(JSON.parse(await handle.readFile('utf8')));
    } catch { throw new Error('LOCAL_FIXED_BACKING_MANIFEST_INVALID'); }
    finally { await handle.close(); }
    await current();
    exactKeys(parsed, ['version', 'identity', 'signature']);
    if (parsed.version !== 1) error('MANIFEST_INVALID');
    const value = object(parsed.identity);
    exactKeys(value, ['bindingId', 'imagePath', 'mountPath', 'capacityBytes', 'deletion', 'directoryIdentity', 'fileIdentity', 'imageUUID']);
    const identity: FixedBackingIdentity = Object.freeze({ ...allocation,
      directoryIdentity: string(value.directoryIdentity), fileIdentity: string(value.fileIdentity), imageUUID: uuid(value.imageUUID) });
    // typecast: These exact allocation keys index typed desired values only; each parsed manifest value is still compared without coercion.
    for (const field of ['bindingId', 'imagePath', 'mountPath', 'capacityBytes', 'deletion'] as const)
      if (value[field] !== allocation[field]) error('MANIFEST_DECLARATION_CHANGED');
    const signature = string(parsed.signature);
    if (!/^[a-f0-9]{64}$/u.test(signature)
      || !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(sign(identity), 'hex'))) error('MANIFEST_AUTHORITY_INVALID');
    await assertFile(identity);
    await host.assertGeometry(commandScope);
    await assertFile(identity);
    return identity;
  }
  async function assertImageGeometry(commandScope: FixedBackingCommandScope = scope): Promise<void> {
    const info = object(await fixedBackingPlist(commandScope, '/usr/bin/hdiutil', ['imageinfo', '-plist', allocation.imagePath]));
    const size = object(info['Size Information']);
    const properties = object(info.Properties);
    const partitions = object(info.partitions);
    if (info.Format !== 'SPRS' || info['Class Name'] !== 'CSparseDiskImage' || properties.Encrypted !== false
      || size['Total Bytes'] !== allocation.capacityBytes || size['Sector Count'] !== allocation.capacityBytes / 512
      || partitions['block-size'] !== 512 || partitions['partition-scheme'] !== 'GUID') error('IMAGE_GEOMETRY_OR_TYPE_CHANGED');
  }
  async function ownAttachment(commandScope: FixedBackingCommandScope = scope): Promise<JsonObject | undefined> {
    const info = object(await fixedBackingPlist(commandScope, '/usr/bin/hdiutil', ['info', '-plist']));
    if (!Array.isArray(info.images)) error('ATTACHMENT_OBSERVATION_INVALID');
    const matches = info.images.map(object).filter(image => image['image-path'] === allocation.imagePath);
    if (matches.length > 1) error('IMAGE_ATTACHMENT_AMBIGUOUS');
    return matches[0];
  }
  async function observeAttachment(image: JsonObject, expectedUUID?: string, expectedMount?: string,
    commandScope: FixedBackingCommandScope = scope) {
    if (image['image-path'] !== allocation.imagePath || image['image-type'] !== 'sparse disk image'
      || image['image-encrypted'] !== false || image.blocksize !== 512
      || image.blockcount !== allocation.capacityBytes / 512
      || (process.getuid && image['owner-uid'] !== process.getuid())) error('IMAGE_GEOMETRY_OR_OWNER_CHANGED');
    const entities = entityList(image);
    const roots = entities.filter(entity => entity['content-hint'] === 'GUID_partition_scheme');
    const volumes = entities.filter(entity => entity['volume-kind'] === 'apfs'
      || entity['content-hint'] === '41504653-0000-11AA-AA11-00306543ECAC');
    const rootEntity = roots[0], volumeEntity = volumes[0];
    if (roots.length !== 1 || volumes.length !== 1 || !rootEntity || !volumeEntity) error('IMAGE_TOPOLOGY_CHANGED');
    const rootDisk = device(rootEntity['dev-entry']);
    const volumeDisk = device(volumeEntity['dev-entry']);
    // These diskutil keys require the small host qualification noted in README.
    const root = object(await fixedBackingPlist(commandScope, '/usr/sbin/diskutil', ['info', '-plist', rootDisk]));
    const volume = object(await fixedBackingPlist(commandScope, '/usr/sbin/diskutil', ['info', '-plist', volumeDisk]));
    if (root.DeviceNode !== rootDisk || root.TotalSize !== allocation.capacityBytes
      || volume.DeviceNode !== volumeDisk || volume.FilesystemType !== 'apfs') error('DEVICE_GEOMETRY_OR_TYPE_CHANGED');
    const imageUUID = uuid(volume.VolumeUUID);
    if (expectedUUID !== undefined && imageUUID !== expectedUUID) error('IMAGE_UUID_CHANGED');
    const mountPoints = entities.filter(entity => entity['mount-point'] !== undefined);
    const mountedEntity = mountPoints[0];
    if (expectedMount === undefined) {
      if (mountPoints.length !== 0 || volume.MountPoint) error('UNEXPECTED_MOUNT');
    } else if (mountPoints.length !== 1 || !mountedEntity || mountedEntity['dev-entry'] !== volumeDisk
      || mountedEntity['mount-point'] !== expectedMount || volume.MountPoint !== expectedMount) error('MOUNT_LOCATION_CHANGED');
    return { rootDisk, volumeDisk, imageUUID };
  }
  const host: FixedBackingHost = platform === 'darwin' ? Object.freeze({
    imageFile,
    create: (commandScope: FixedBackingCommandScope) => fixedBackingCommand(commandScope, '/usr/bin/hdiutil', ['create', '-sectors',
      String(allocation.capacityBytes / 512), '-fs', 'APFS', '-volname', 'ArchimancyData', '-type', 'SPARSE', '-nospotlight',
      allocation.imagePath]).then(() => undefined),
    assertGeometry: assertImageGeometry,
    attachment: ownAttachment,
    observe: (attachment: FixedBackingHostAttachment, expectedUUID: string | undefined, expectedMount: string | undefined, commandScope: FixedBackingCommandScope) =>
      observeAttachment(object(attachment), expectedUUID, expectedMount, commandScope),
    attachInactive: (commandScope: FixedBackingCommandScope) => fixedBackingPlist(commandScope, '/usr/bin/hdiutil',
      ['attach', '-plist', '-nomount', '-readonly', allocation.imagePath]).then(() => undefined),
    attachWritable: (commandScope: FixedBackingCommandScope) => fixedBackingPlist(commandScope, '/usr/bin/hdiutil', ['attach', '-plist',
      '-nobrowse', '-owners', 'on', '-mountpoint', allocation.mountPath, allocation.imagePath]).then(() => undefined),
    detach: (rootDisk: string, _mountPath: string | undefined, commandScope: FixedBackingCommandScope) =>
      fixedBackingCommand(commandScope, '/usr/bin/hdiutil', ['detach', rootDisk]).then(() => undefined),
  }) : linuxFixedBackingHost(allocation);
  type AttachmentPhase = 'fresh-image-probe' | 'retained-image-probe' | 'mount-probe' | 'delete-probe' | 'writable-mount' | 'rollback' | 'retirement';
  // Host policy: settle asynchronous attachment-table visibility for at most 30s.
  // No force, name-based disk discovery, adoption, or unbounded command retry.
  const settlementBudgetMs = 30_000;
  function settlementFailure(code: 'ATTACH_INCOMPLETE' | 'DETACH_INCOMPLETE', phase: AttachmentPhase, started: number, attempts: number,
    observations: number, commandExitClass: 'none' | 'success' | 'nonzero', cause?: unknown): Error {
    const context = Object.freeze({ member: allocation.bindingId.replace(/[^A-Za-z0-9_.:@/-]/gu, '_').slice(0, 256),
      phase, attempts, observations, elapsedMs: Math.max(0, Math.round(performance.now() - started)), commandExitClass });
    const failure = Object.assign(new Error(`LOCAL_FIXED_BACKING_${code} phase=${phase} attempts=${attempts} observations=${observations} elapsedMs=${context.elapsedMs} commandExitClass=${commandExitClass} member=${context.member}`,
      cause === undefined ? undefined : { cause }), { code: `LOCAL_FIXED_BACKING_${code}`, context });
    registerApplicationFailureDiagnostic(failure, { class: 'Error', code: code === 'ATTACH_INCOMPLETE'
      ? 'LOCAL_FIXED_BACKING_ATTACH_INCOMPLETE' : 'LOCAL_FIXED_BACKING_DETACH_INCOMPLETE', resourceId: context.member,
      phase: phase === 'retirement' || phase === 'rollback' ? 'retirement' : 'startup',
      fixedBacking: { phase, attempts, observations, elapsedMs: context.elapsedMs, commandExitClass } });
    return failure;
  }
  async function backoff(observations: number, commandScope: FixedBackingCommandScope): Promise<void> {
    await current();
    if (commandScope.signal.aborted) error('CANCELLED');
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(new Error('LOCAL_FIXED_BACKING_CANCELLED')); };
      const timer = setTimeout(() => { commandScope.signal.removeEventListener('abort', abort); resolve(); },
        Math.min(1_000, 50 * 2 ** Math.min(observations - 1, 5)));
      commandScope.signal.addEventListener('abort', abort, { once: true });
      if (commandScope.signal.aborted) { commandScope.signal.removeEventListener('abort', abort); abort(); }
    });
    await current();
  }
  async function waitForAttachment(commandScope: FixedBackingCommandScope, phase: AttachmentPhase, writable: boolean): Promise<FixedBackingHostAttachment> {
    const parentSignal = commandScope.signal;
    commandScope = { assertCurrent: commandScope.assertCurrent, signal: AbortSignal.any([parentSignal, AbortSignal.timeout(settlementBudgetMs)]) };
    const started = performance.now();
    let observations = 0;
    try {
      while (performance.now() - started < settlementBudgetMs && observations < 40) {
        const attachment = await host.attachment(commandScope); observations++;
        if (attachment) {
          if (attachment.writeable !== writable) error('ATTACHMENT_MODE_CHANGED');
          return attachment;
        }
        await backoff(observations, commandScope);
      }
    } catch (cause) {
      await current();
      if (parentSignal.aborted || performance.now() - started < settlementBudgetMs || !commandScope.signal.aborted
        || !(cause instanceof Error) || cause.message !== 'LOCAL_FIXED_BACKING_CANCELLED') throw cause;
      throw settlementFailure('ATTACH_INCOMPLETE', phase, started, 1, observations, 'success', cause);
    }
    throw settlementFailure('ATTACH_INCOMPLETE', phase, started, 1, observations, 'success');
  }
  async function detachExact(identity: FixedBackingIdentity, rootDisk: string, volumeDisk: string,
    mountPath: string | undefined, phase: AttachmentPhase): Promise<void> {
    const started = performance.now();
    const cleanupScope = { assertCurrent: current, signal: AbortSignal.timeout(settlementBudgetMs) };
    let attempts = 0, observations = 0;
    let commandExitClass: 'none' | 'success' | 'nonzero' = 'none';
    let commandFailure: Error | undefined;
    try {
      while (performance.now() - started < settlementBudgetMs && observations < 40) {
        await assertFile(identity);
        const attachment = await host.attachment(cleanupScope); observations++;
        // Absence is proven from the exact image path, never inferred from a
        // detach exit code. A repeated retirement is therefore idempotent.
        if (!attachment) return;
        if (attempts === 0 || (commandExitClass === 'nonzero' && attempts < 3)) {
          const observed = await host.observe(attachment, identity.imageUUID, mountPath, cleanupScope);
          if (observed.rootDisk !== rootDisk || observed.volumeDisk !== volumeDisk) error('DEVICE_IDENTITY_CHANGED');
          await assertFile(identity);
          attempts++;
          try {
            // Cancellation of apply does not revoke exact cleanup while its fence holds.
            await host.detach(rootDisk, mountPath, cleanupScope);
            commandExitClass = 'success';
          } catch (cause) {
            // Only a joined nonzero command exit is retryable, and each retry
            // repeats the full file/device/UUID/mount proof above.
            if (!(cause instanceof Error) || Reflect.get(cause, 'code') !== 'LOCAL_FIXED_BACKING_COMMAND_FAILED'
              || Reflect.get(cause, 'exitClass') !== 'nonzero') throw cause;
            commandExitClass = 'nonzero'; commandFailure = cause;
          }
        }
        await backoff(observations, cleanupScope);
      }
    } catch (cause) {
      await current(); // Never turn lease loss into a retry or a settlement result.
      if (performance.now() - started < settlementBudgetMs || !cleanupScope.signal.aborted
        || !(cause instanceof Error) || cause.message !== 'LOCAL_FIXED_BACKING_CANCELLED') throw cause;
      throw settlementFailure('DETACH_INCOMPLETE', phase, started, attempts, observations, commandExitClass, commandFailure ?? cause);
    }
    throw settlementFailure('DETACH_INCOMPLETE', phase, started, attempts, observations, commandExitClass, commandFailure);
  }

  async function rollbackOwnedAttach(identity: Omit<FixedBackingIdentity, 'imageUUID'>,
    expectedUUID: string | undefined, mountPath: string | undefined, writable: boolean,
    originalFailure: unknown, placeholderIdentity?: string, preservePlaceholder = false): Promise<never> {
    try {
      // Apply cancellation does not revoke exact owned cleanup; currentness still fences every effect.
      const cleanupScope = { assertCurrent: current, signal: AbortSignal.timeout(60_000) };
      await assertFile({ ...identity, imageUUID: expectedUUID ?? '' });
      await host.assertGeometry(cleanupScope);
      const attachment = await host.attachment(cleanupScope);
      if (attachment) {
        if (attachment.writeable !== writable) error('ROLLBACK_ATTACHMENT_MODE_CHANGED');
        // No detach from the failed command's output alone. Re-prove source-file
        // custody, geometry, device topology, VolumeUUID and exact mount location.
        const observed = await host.observe(attachment, expectedUUID, mountPath, cleanupScope);
        const complete = Object.freeze({ ...identity, imageUUID: observed.imageUUID });
        await detachExact(complete, observed.rootDisk, observed.volumeDisk, mountPath, 'rollback');
      }
      if (placeholderIdentity !== undefined) {
        if (!mountPath || await host.attachment(cleanupScope)) error('ROLLBACK_ATTACHMENT_NOT_RETIRED');
        if (await privateIdentity(mountPath, 'directory') !== placeholderIdentity
          || (await readdir(mountPath)).length !== 0) error('ROLLBACK_PLACEHOLDER_CHANGED');
        if (!preservePlaceholder) { await current(); await rmdir(mountPath); await current(); }
      }
    } catch (cleanupFailure) {
      if (Object.is(originalFailure, cleanupFailure)) throw originalFailure;
      throw new AggregateError([originalFailure, cleanupFailure],
        'Fixed-capacity attach and rollback failed.', { cause: originalFailure });
    }
    throw originalFailure;
  }
  async function probeInactive(identity: Omit<FixedBackingIdentity, 'imageUUID'>, expectedUUID?: string,
    commandScope: FixedBackingCommandScope = scope, phase: AttachmentPhase = 'retained-image-probe'): Promise<string> {
    await assertFile({ ...identity, imageUUID: expectedUUID ?? '' });
    if (await host.attachment(commandScope)) error('ATTACHED_IMAGE_NOT_ADOPTABLE');
    let observed: Awaited<ReturnType<FixedBackingHost['observe']>>;
    try {
      await host.attachInactive(commandScope);
      const attachment = await waitForAttachment(commandScope, phase, false);
      observed = await host.observe(attachment, expectedUUID, undefined, commandScope);
    } catch (originalFailure) {
      return await rollbackOwnedAttach(identity, expectedUUID, undefined, false, originalFailure);
    }
    const complete = Object.freeze({ ...identity, imageUUID: observed.imageUUID });
    await detachExact(complete, observed.rootDisk, observed.volumeDisk, undefined, phase);
    return observed.imageUUID;
  }

  /** The exact writable attach of a proven image at its proven empty placeholder; returns the new capability. */
  async function attachWritable(image: FixedBackingIdentity, placeholderIdentity: string): Promise<MountCapability> {
    await host.attachWritable(scope);
    const attachment = await waitForAttachment(scope, 'writable-mount', true);
    const observed = await host.observe(attachment, image.imageUUID, allocation.mountPath, scope);
    await assertFile(image);
    await current();
    const mountedRoot = await open(allocation.mountPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { if (!(await mountedRoot.stat()).isDirectory()) error('PRIVATE_ARTIFACT_INVALID'); await mountedRoot.chmod(0o700); }
    finally { await mountedRoot.close(); }
    const mountedIdentity = await mountedDataIdentity();
    const filesystem = await statfs(allocation.mountPath, { bigint: true });
    const bytes = filesystem.blocks * filesystem.bsize;
    if (bytes <= 0n || bytes > BigInt(allocation.capacityBytes)) error('FILESYSTEM_CAPACITY_INVALID');
    await current();
    const mounted = Object.freeze({ identity: Object.freeze({ image,
      rootDisk: observed.rootDisk, volumeDisk: observed.volumeDisk, mountedIdentity, placeholderIdentity,
      filesystemCapacityBytes: Number(bytes) }) });
    return mounted;
  }
  async function assertMounted(capability: MountCapability, observation?: { readonly deadlineMs: number }): Promise<FixedBackingMountIdentity> {
    const assertActiveMount = () => {
      if (!issuedMounts.has(capability) || activeMount !== capability || detachOperation) error('MOUNT_CAPABILITY_INVALID');
    };
    assertActiveMount();
    if (observation !== undefined && (!Number.isSafeInteger(observation.deadlineMs) || observation.deadlineMs <= 0)) error('OBSERVATION_DEADLINE_INVALID');
    // A readiness observation bounds its own disk-tool calls. Only this scope's
    // retirement is cancellation: running out of the observation (or inventory
    // retry) budget is an unavailable observation, never proof about the mount.
    const deadline = observation ? AbortSignal.timeout(observation.deadlineMs) : undefined;
    const observationScope: FixedBackingCommandScope = deadline
      ? { assertCurrent: current, signal: AbortSignal.any([scope.signal, deadline]) } : scope;
    let retryDeadline: AbortSignal | undefined;
    const observeMounted = async (): Promise<FixedBackingMountIdentity> => {
      const expected = capability.identity;
      const image = await readManifest();
      if (!sameIdentity(image, expected.image)) error('IMAGE_CUSTODY_CHANGED');
      let attachment = await host.attachment(observationScope);
      if (!attachment) {
        // The attachment inventory may omit an image while its original APFS
        // mount is still present. Require both observations before proceeding.
        retryDeadline = AbortSignal.timeout(2_000);
        const retryScope = { assertCurrent: current, signal: AbortSignal.any([observationScope.signal, retryDeadline]) };
        for (let sample = 1; !attachment && sample <= 3; sample++) {
          if (await mountedDataIdentity() !== expected.mountedIdentity) break;
          await backoff(sample, retryScope);
          assertActiveMount();
          attachment = await host.attachment(retryScope);
        }
      }
      if (!attachment || attachment.writeable !== true) error('WRITABLE_ATTACHMENT_MISSING');
      const observed = await host.observe(attachment, image.imageUUID, allocation.mountPath, observationScope);
      if (observed.rootDisk !== expected.rootDisk || observed.volumeDisk !== expected.volumeDisk) error('DEVICE_IDENTITY_CHANGED');
      if (await mountedDataIdentity() !== expected.mountedIdentity) error('MOUNT_IDENTITY_CHANGED');
      const filesystem = await statfs(allocation.mountPath, { bigint: true });
      const bytes = filesystem.blocks * filesystem.bsize;
      if (bytes <= 0n || bytes > BigInt(allocation.capacityBytes)
        || bytes !== BigInt(expected.filesystemCapacityBytes)) error('FILESYSTEM_CAPACITY_CHANGED');
      await assertFile(image); await current(); assertActiveMount();
      return expected;
    };
    try { return await observeMounted(); }
    catch (cause) {
      if (cause instanceof Error && cause.message === 'LOCAL_FIXED_BACKING_CANCELLED' && !scope.signal.aborted
        && (deadline?.aborted || retryDeadline?.aborted)) error('OBSERVATION_DEADLINE_EXCEEDED');
      throw cause;
    }
  }

  return Object.freeze({
    allocation,
    async freshImage(props: FixedBackingAllocation): Promise<ImageCapability> {
      matches(props);
      // No missing-file recovery, foreign directory adoption or format of an existing file.
      await privateIdentity(dirname(directory), 'directory');
      if (!await absence(directory)) error('FRESH_DIRECTORY_PRESENT_NO_ADOPTION');
      await current();
      await mkdir(directory, { mode: 0o700 });
      await current();
      const directoryIdentity = await privateIdentity(directory, 'directory');
      await host.create(scope);
      await current();
      const createdFile = await open(allocation.imagePath, constants.O_RDWR | constants.O_NOFOLLOW);
      try { if (!(await createdFile.stat()).isFile()) error('PRIVATE_ARTIFACT_INVALID'); await createdFile.chmod(0o600); }
      finally { await createdFile.close(); }
      const fileIdentity = await privateIdentity(allocation.imagePath, 'file');
      const partial = { ...allocation, directoryIdentity, fileIdentity };
      const imageUUID = await probeInactive(partial, undefined, scope, 'fresh-image-probe');
      const identity = Object.freeze({ ...partial, imageUUID });
      await assertFile(identity);
      const manifest = await open(manifestPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await manifest.writeFile(JSON.stringify({ version: 1, identity, signature: sign(identity) }) + '\n'); await manifest.sync(); }
      finally { await manifest.close(); }
      await current();
      const capability = Object.freeze({ identity });
      issuedImages.add(capability);
      return capability;
    },
    async retainedImage(props: FixedBackingAllocation, expected: FixedBackingIdentity): Promise<ImageCapability> {
      matches(props);
      const identity = await readManifest();
      if (!sameIdentity(identity, expected)) error('RETAINED_IDENTITY_CHANGED');
      const attachment = await host.attachment(scope);
      if (attachment) {
        if (!activeMount) error('ATTACHED_IMAGE_NOT_ADOPTABLE');
        const observed = await host.observe(attachment, identity.imageUUID, allocation.mountPath, scope);
        if (observed.rootDisk !== activeMount.identity.rootDisk || observed.volumeDisk !== activeMount.identity.volumeDisk) error('DEVICE_IDENTITY_CHANGED');
      } // Resource read is observational. Actual mount performs the inactive probe.
      await assertFile(identity);
      const capability = Object.freeze({ identity });
      issuedImages.add(capability);
      return capability;
    },
    /** Read-only clean-stop proof; never runs the inactive attach/detach probe. */
    async observeDetached(capability: MountCapability): Promise<FixedBackingIdentity> {
      if (!issuedMounts.has(capability) || lastDetached !== capability || activeMount || mountOperation || detachOperation) error('DETACHED_PROOF_UNAVAILABLE');
      const expected = capability.identity;
      const image = await readManifest();
      if (!sameIdentity(image, expected.image)) error('RETAINED_IDENTITY_CHANGED');
      if (await host.attachment(scope)) error('ATTACHED_IMAGE_NOT_ADOPTABLE');
      if (await privateIdentity(allocation.mountPath, 'directory') !== expected.placeholderIdentity
        || (await readdir(allocation.mountPath)).length !== 0) error('MOUNT_PLACEHOLDER_CHANGED');
      await assertFile(image); await current();
      return image;
    },
    async destroyDetached(expected: FixedBackingIdentity): Promise<void> {
      if (allocation.deletion !== 'delete') error('DELETE_NOT_AUTHORIZED');
      if (activeMount || mountOperation || detachOperation) error('DELETE_REQUIRES_RETIRED_MOUNT');
      const cleanupScope = { assertCurrent: current, signal: AbortSignal.timeout(60_000) };
      const image = await readManifest(cleanupScope);
      if (!sameIdentity(image, expected)) error('RETAINED_IDENTITY_CHANGED');
      if (await host.attachment(cleanupScope)) error('DELETE_REQUIRES_DETACHED_IMAGE');
      await probeInactive(image, image.imageUUID, cleanupScope, 'delete-probe');
      if (!await absence(allocation.mountPath)) error('DELETE_MOUNT_PLACEHOLDER_PRESENT');
      const entries = await readdir(directory);
      if (entries.length !== 2 || !entries.includes(host.imageFile) || !entries.includes('custody.json')) error('DELETE_DIRECTORY_HAS_FOREIGN_MEMBERS');
      const manifestIdentity = await privateIdentity(manifestPath, 'file');
      await assertFile(image); await current();
      // Exact files only; no recursive rm, detach, format, resize, or directory adoption.
      await unlink(allocation.imagePath); await current();
      if (!await absence(allocation.imagePath)) error('DELETE_OUTCOME_UNKNOWN');
      if (await privateIdentity(directory, 'directory') !== image.directoryIdentity
        || await privateIdentity(manifestPath, 'file') !== manifestIdentity) error('DELETE_CUSTODY_CHANGED');
      await current(); await unlink(manifestPath); await current();
      if ((await readdir(directory)).length !== 0) error('DELETE_DIRECTORY_HAS_FOREIGN_MEMBERS');
      if (await privateIdentity(directory, 'directory') !== image.directoryIdentity) error('DELETE_CUSTODY_CHANGED');
      await current(); await rmdir(directory); await current();
    },
    async assertFreshAbsent(): Promise<void> {
      await privateIdentity(dirname(directory), 'directory');
      if (!await absence(directory)) error('STATE_PRESENT_WITHOUT_RETAINED_RECEIPT');
    },
    mount(capability: ImageCapability): Promise<MountCapability> {
      if (!issuedImages.has(capability)) return Promise.reject(new Error('LOCAL_FIXED_BACKING_IMAGE_CAPABILITY_INVALID'));
      // Serialise the one image within this provider lifetime; not another host lease.
      if (mountOperation && !detachOperation && mountOperationImage && sameIdentity(mountOperationImage, capability.identity)) return mountOperation;
      if (mountOperation) return Promise.reject(new Error('LOCAL_FIXED_BACKING_MOUNT_ALREADY_ACTIVE'));
      if (activeMount && !detachOperation && sameIdentity(activeMount.identity.image, capability.identity)) {
        const mounted = activeMount; return assertMounted(mounted).then(() => mounted);
      }
      if (activeMount || detachOperation) return Promise.reject(new Error('LOCAL_FIXED_BACKING_MOUNT_ALREADY_ACTIVE'));
      const operation = (async () => {
        const image = await readManifest();
        if (!sameIdentity(image, capability.identity)) error('IMAGE_CUSTODY_CHANGED');
        if (await host.attachment(scope)) error('ATTACHED_IMAGE_NOT_ADOPTABLE');
        await probeInactive(image, image.imageUUID, scope, 'mount-probe');
        const placeholderPresent = !await absence(allocation.mountPath);
        if (!placeholderPresent) { await current(); await mkdir(allocation.mountPath, { mode: 0o700 }); await current(); }
        const placeholderIdentity = await privateIdentity(allocation.mountPath, 'directory');
        if ((await readdir(allocation.mountPath)).length !== 0) error('MOUNT_DIRECTORY_NOT_EMPTY');
        await assertFile(image);
        try {
          const mounted = await attachWritable(image, placeholderIdentity);
          issuedMounts.add(mounted); activeMount = mounted;
          return mounted;
        } catch (originalFailure) {
          return await rollbackOwnedAttach(image, image.imageUUID, allocation.mountPath, true, originalFailure, placeholderIdentity,
            placeholderPresent && allocation.deletion === 'retain');
        }
      })();
      mountOperation = operation; mountOperationImage = capability.identity;
      return operation.finally(() => { mountOperation = undefined; mountOperationImage = undefined; });
    },
    /** With `observation`, a readiness read: its disk-tool calls share the deadline. */
    async assertMounted(capability: MountCapability, observation?: { readonly deadlineMs: number }): Promise<FixedBackingMountIdentity> {
      return assertMounted(capability, observation);
    },
    /**
     * Re-attaches this custody's own image after the host detached it while it was the active mount (another Local
     * stack's disk activity, disk arbitration). It proves the image is not attached anywhere, the image file custody
     * and the empty private placeholder are unchanged, then performs the same exact writable attach as `mount`. The
     * returned capability replaces the given one; releasing the original retires the replacement.
     */
    remountDetached(capability: MountCapability): Promise<MountCapability> {
      if (!issuedMounts.has(capability) || activeMount !== capability || mountOperation || detachOperation)
        return Promise.reject(new Error('LOCAL_FIXED_BACKING_MOUNT_CAPABILITY_INVALID'));
      const operation = (async () => {
        const image = await readManifest();
        if (!sameIdentity(image, capability.identity.image)) error('IMAGE_CUSTODY_CHANGED');
        if (await host.attachment(scope)) error('ATTACHED_IMAGE_NOT_ADOPTABLE');
        const placeholderIdentity = capability.identity.placeholderIdentity;
        if (await privateIdentity(allocation.mountPath, 'directory') !== placeholderIdentity
          || (await readdir(allocation.mountPath)).length !== 0) error('MOUNT_PLACEHOLDER_CHANGED');
        await probeInactive(image, image.imageUUID, scope, 'mount-probe');
        await assertFile(image);
        try {
          const mounted = await attachWritable(image, placeholderIdentity);
          issuedMounts.add(mounted); superseded.set(capability, mounted); activeMount = mounted;
          return mounted;
        } catch (originalFailure) {
          return await rollbackOwnedAttach(image, image.imageUUID, allocation.mountPath, true, originalFailure, placeholderIdentity, true);
        }
      })();
      mountOperation = operation; mountOperationImage = capability.identity.image;
      return operation.finally(() => { mountOperation = undefined; mountOperationImage = undefined; });
    },
    detach(given: MountCapability): Promise<void> {
      const capability = latest(given);
      if (!issuedMounts.has(capability) || (activeMount !== capability && (activeMount !== undefined || lastDetached !== capability)))
        return Promise.reject(new Error('LOCAL_FIXED_BACKING_MOUNT_CAPABILITY_INVALID'));
      detachOperation ??= (async () => {
        const identity = capability.identity;
        const cleanupScope = { assertCurrent: current, signal: AbortSignal.timeout(60_000) };
        const image = await readManifest(cleanupScope);
        if (!sameIdentity(image, identity.image)) error('IMAGE_CUSTODY_CHANGED');
        if (await host.attachment(cleanupScope)) {
          if (lastDetached === capability) error('ATTACHED_IMAGE_NOT_ADOPTABLE');
          if (await mountedDataIdentity() !== identity.mountedIdentity) error('MOUNT_IDENTITY_CHANGED');
          await detachExact(image, identity.rootDisk, identity.volumeDisk, allocation.mountPath, 'retirement');
        }
        if (lastDetached === capability && allocation.deletion === 'delete') {
          if (!await absence(allocation.mountPath)) error('MOUNT_PLACEHOLDER_CHANGED');
          await current(); return;
        }
        if (await privateIdentity(allocation.mountPath, 'directory') !== identity.placeholderIdentity
          || (await readdir(allocation.mountPath)).length !== 0) error('MOUNT_PLACEHOLDER_CHANGED');
        // Retained Docker volumes still bind this exact host path after detach.
        // Keep only the proven empty private placeholder; delete-policy cleanup
        // still removes it before exact image/directory destruction.
        if (allocation.deletion === 'delete') { await current(); await rmdir(allocation.mountPath); await current(); }
        await current();
        activeMount = undefined;
        lastDetached = capability;
      })();
      const operation = detachOperation;
      return operation.then(() => { if (detachOperation === operation) detachOperation = undefined; }, cause => {
        // A later explicit retry must run the complete currentness/custody proof
        // again. Never replay a cached rejection or infer a completed detach.
        if (detachOperation === operation) detachOperation = undefined;
        throw cause;
      });
    },
  });
}

function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) error('DOCUMENT_INVALID');
  // typecast: Null and arrays were rejected; record indexing exposes unknown values and callers validate each required field.
  return value as JsonObject;
}
function string(value: unknown): string { if (typeof value !== 'string' || !value || /[\r\n\0]/u.test(value)) error('DOCUMENT_INVALID'); return value; }
function uuid(value: unknown): string {
  const text = string(value).toUpperCase();
  if (!/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/u.test(text)) error('UUID_INVALID');
  return text;
}
function device(value: unknown): string {
  const text = string(value);
  if (!/^\/dev\/disk[0-9]+(?:s[0-9]+)?$/u.test(text)) error('DEVICE_INVALID');
  return text;
}
function entityList(image: JsonObject): JsonObject[] {
  if (!Array.isArray(image['system-entities'])) error('TOPOLOGY_INVALID');
  return image['system-entities'].map(object);
}
function exactKeys(value: object, expected: readonly string[]): void {
  if (Object.keys(value).length !== expected.length || expected.some(key => !Object.hasOwn(value, key))) error('DOCUMENT_INVALID');
}
function validateAllocation(value: FixedBackingAllocation, imageFile: string): void {
  exactKeys(value, ['bindingId', 'imagePath', 'mountPath', 'capacityBytes', 'deletion']);
  string(value.bindingId);
  for (const path of [value.imagePath, value.mountPath]) if (!isAbsolute(path) || resolve(path) !== path || path === '/'
    || /[\r\n\0:]/u.test(path)) error('PATH_INVALID');
  if (!value.imagePath.endsWith(`/${imageFile}`) || !value.mountPath.endsWith('/mount')
    || dirname(value.imagePath) !== dirname(value.mountPath) || value.capacityBytes !== 1_073_741_824
    || !['retain', 'delete'].includes(value.deletion)) error('ALLOCATION_INVALID');
}

function sameIdentity(left: object, right: object): boolean {
  return Object.keys(left).length === Object.keys(right).length
    && Object.keys(left).every(key => Object.hasOwn(right, key) && Reflect.get(left, key) === Reflect.get(right, key));
}
