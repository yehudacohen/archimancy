import { describe, expect, it } from 'vitest';
import { applicationLocalFixedCapacityBacking, assertApplicationLocalFixedCapacityBackingRoot,
  assertApplicationLocalFixedCapacitySelection, snapshotApplicationLocalFixedCapacityBacking,
  applicationLocalFixedCapacityDockerContextSupported, applicationLocalFixedCapacityHostKind, applicationLocalFixedCapacityImageFile,
  applicationLocalFixedCapacityDriverOptions, applicationLocalFixedCapacityPlan } from '../src/local-fixed-capacity-plan.js';

const implementationId = 'neutral-owned-events';
const sourceRoot = '/private/neutral-issued-artifacts';
const backing = () => applicationLocalFixedCapacityBacking(sourceRoot, implementationId, 'darwin-apfs-sparseimage-1gi');

describe('pure fixed nominal 1Gi backing contract', () => {
  it('derives stable exact paths and snapshots closed data without granting a runtime capability', () => {
    const input = { ...backing() };
    const captured = snapshotApplicationLocalFixedCapacityBacking(input, implementationId);
    expect(captured).toMatchObject({ kind: 'darwin-apfs-sparseimage-1gi', capacityBytes: 1073741824, sectors: 2097152 });
    expect(captured.imagePath).toBe(`${captured.rootPath}/data.sparseimage`);
    expect(captured.mountPath).toBe(`${captured.rootPath}/mount`);
    expect(Object.isFrozen(captured)).toBe(true);
    Object.assign(input, { mountPath: '/private/foreign', capacityBytes: 1 });
    expect(captured).toEqual(backing());
    expect(assertApplicationLocalFixedCapacityBackingRoot(captured, implementationId, sourceRoot)).toEqual(captured);
    expect(() => assertApplicationLocalFixedCapacityBackingRoot(captured, implementationId, '/private/other-root')).toThrow('ALLOCATION_INVALID');
  });
  it('names one backing kind per supported host, each with its own image file, and no other', () => {
    expect(applicationLocalFixedCapacityHostKind('darwin')).toBe('darwin-apfs-sparseimage-1gi');
    expect(applicationLocalFixedCapacityHostKind('linux')).toBe('linux-ext4-loop-1gi');
    for (const platform of ['win32', 'freebsd', 'aix', '']) expect(applicationLocalFixedCapacityHostKind(platform)).toBeUndefined();
    const linux = applicationLocalFixedCapacityBacking(sourceRoot, implementationId, 'linux-ext4-loop-1gi');
    expect(linux).toMatchObject({ kind: 'linux-ext4-loop-1gi', capacityBytes: 1073741824, sectors: 2097152 });
    expect(linux.imagePath).toBe(`${linux.rootPath}/${applicationLocalFixedCapacityImageFile('linux-ext4-loop-1gi')}`);
    expect(linux.imagePath.endsWith('/data.ext4')).toBe(true);
    expect(linux.rootPath).toBe(backing().rootPath);
    expect(snapshotApplicationLocalFixedCapacityBacking({ ...linux }, implementationId)).toEqual(linux);
    expect(assertApplicationLocalFixedCapacityBackingRoot(linux, implementationId, sourceRoot)).toEqual(linux);
    // A kind is never translated into another host's image: the path must match the kind.
    expect(() => snapshotApplicationLocalFixedCapacityBacking({ ...linux, imagePath: backing().imagePath }, implementationId)).toThrow('ALLOCATION_INVALID');
    expect(() => snapshotApplicationLocalFixedCapacityBacking({ ...backing(), kind: 'linux-ext4-loop-1gi' }, implementationId)).toThrow('ALLOCATION_INVALID');
    // typecast: an unknown kind reaching the runtime boundary from untyped input.
    expect(() => applicationLocalFixedCapacityBacking(sourceRoot, implementationId, 'tmpfs' as never)).toThrow('ALLOCATION_INVALID');
  });
  it('binds a macOS backing only through OrbStack and a Linux backing through the host daemon of any context', () => {
    expect(applicationLocalFixedCapacityDockerContextSupported('darwin-apfs-sparseimage-1gi', 'orbstack')).toBe(true);
    expect(applicationLocalFixedCapacityDockerContextSupported('darwin-apfs-sparseimage-1gi', 'default')).toBe(false);
    expect(applicationLocalFixedCapacityDockerContextSupported('linux-ext4-loop-1gi', 'default')).toBe(true);
    expect(applicationLocalFixedCapacityDockerContextSupported('linux-ext4-loop-1gi', 'orbstack')).toBe(true);
    expect(applicationLocalFixedCapacityDockerContextSupported('linux-ext4-loop-1gi', '')).toBe(false);
  });
  it.each([undefined, '2Gi', '256Mi', '1024Mi', 1073741824])('does not reinterpret explicit size or missing selection %s', size => {
    expect(() => assertApplicationLocalFixedCapacitySelection(size, backing())).toThrow('SELECTED_BACKING_INVALID');
  });
  it('requires a backing allocation even for the exact authored 1Gi', () => {
    expect(() => assertApplicationLocalFixedCapacitySelection('1Gi', undefined)).toThrow('SELECTED_BACKING_INVALID');
    expect(() => assertApplicationLocalFixedCapacitySelection('1Gi', backing())).not.toThrow();
  });
  it.each([
    { kind: 'tmpfs' }, { capacityBytes: 2147483648 }, { sectors: 2097151 },
    { imagePath: '/private/foreign/data.sparseimage' }, { mountPath: '/private/foreign/mount' },
    { rootPath: '/private/../foreign' }, { extra: true },
  ])('rejects altered, noncanonical or extra data %j', mutation => {
    expect(() => snapshotApplicationLocalFixedCapacityBacking({ ...backing(), ...mutation }, implementationId)).toThrow('ALLOCATION_INVALID');
  });
  it('rejects accessor, inherited and symbol fields without invoking a getter', () => {
    let reads = 0;
    const accessor = { ...backing() };
    Object.defineProperty(accessor, 'imagePath', { enumerable: true, get() { reads += 1; return backing().imagePath; } });
    expect(() => snapshotApplicationLocalFixedCapacityBacking(accessor, implementationId)).toThrow('ALLOCATION_INVALID');
    expect(reads).toBe(0);
    expect(() => snapshotApplicationLocalFixedCapacityBacking(Object.create(backing()), implementationId)).toThrow('ALLOCATION_INVALID');
    expect(() => snapshotApplicationLocalFixedCapacityBacking({ ...backing(), [Symbol('extra')]: true }, implementationId)).toThrow('ALLOCATION_INVALID');
  });
  it('declares a retained image and a separately detachable mount before the existing named volume', () => {
    const value = backing();
    const plan = applicationLocalFixedCapacityPlan({ implementationId, context: 'inert-daemon', backing: value,
      deletion: 'retain', provider: { interface: 'EventLog', implementation: 'alchemy-docker-jetstream', version: '1' } });
    expect(plan.nodes.map(node => node.spec.resourceType)).toEqual(['alchemy/Local/FixedCapacityImage', 'alchemy/Local/FixedCapacityMount']);
    expect(plan.nodes.map(node => node.lifecycle.deletion)).toEqual(['retain', 'delete']);
    expect(plan.nodes[0]?.outputs).toEqual([{ name: 'imageIdentity', type: 'json', sensitivity: 'public', persistence: 'state' }]);
    expect(plan.nodes[1]?.inputs).toEqual({ imageIdentity: { kind: 'output', nodeId: `${implementationId}.backing-image`, output: 'imageIdentity', sensitivity: 'public', persistence: 'state' } });
    expect(plan.edges).toEqual([
      { from: `${implementationId}.backing-image`, to: `${implementationId}.backing-mount`, relationship: 'requiresOutput', output: 'imageIdentity' },
      { from: `${implementationId}.backing-mount`, to: `${implementationId}.data`, relationship: 'requiresOutput', output: 'mountPath' },
    ]);
    expect(plan.claims.map(claim => claim.identity)).toEqual([value.imagePath, value.mountPath]);
    expect(applicationLocalFixedCapacityDriverOptions(value)).toEqual({ type: 'none', o: 'bind', device: value.mountPath });
  });
});
