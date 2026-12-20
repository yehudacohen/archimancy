import { chmod, mkdir, mkdtemp, open, readdir, readFile, realpath, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { fixedBackingCustody } from '../src/local-fixed-capacity-custody.js';
import { probeApplicationLocalFixedCapacityHost } from '../src/local-fixed-capacity-host-probe.js';

// Disk custody is mocked in this unit fixture; make the supported host branch
// explicit so these no-disk tests also run on Linux, without changing production.
const platform = Object.getOwnPropertyDescriptor(process, 'platform');
if (!platform) throw new Error('Missing process platform descriptor');
beforeEach(() => Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' }));
afterEach(() => Object.defineProperty(process, 'platform', platform));
const native = vi.hoisted(() => ({ factory: vi.fn() }));
vi.mock('../src/local-fixed-capacity-custody.js', () => ({ fixedBackingCustody: native.factory }));

it('the public early probe uses only a unique disposable allocation, verifies I/O, and joins exact retirement', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'archimancy-neutral-host-probe-'));
  const root = await realpath(temporary); await chmod(root, 0o700);
  const steps: string[] = [];
  native.factory.mockImplementation((scope: Parameters<typeof fixedBackingCustody>[0], allocation: Parameters<typeof fixedBackingCustody>[1], key: Uint8Array) => {
    expect(allocation.imagePath.startsWith(root + '/fixed-backing-host-probe-')).toBe(true);
    expect(allocation.deletion).toBe('delete'); expect(key.byteLength).toBe(32);
    const image = { identity: allocation }, mounted = { identity: { image: allocation } };
    return {
      async freshImage() { steps.push('fresh'); await scope.assertCurrent(); await mkdir(dirname(allocation.imagePath), { mode: 0o700 }); return image; },
      async mount() { steps.push('mount'); await mkdir(allocation.mountPath, { mode: 0o700 }); return mounted; },
      async assertMounted() { steps.push('verify'); },
      async detach(value: unknown) { steps.push('detach'); expect(value).toBe(mounted); const marker = await open(join(allocation.mountPath, 'probe')); try { expect(await marker.readFile('utf8')).toContain('host-probe/v1'); } finally { await marker.close(); } },
      async destroyDetached(value: unknown) { steps.push('destroy'); expect(value).toBe(image.identity); await rm(join(allocation.mountPath, 'probe')); await rmdir(allocation.mountPath); await rmdir(dirname(allocation.imagePath)); },
    };
  });
  try {
    expect(await probeApplicationLocalFixedCapacityHost(root)).toMatchObject({ state: 'ready' });
    expect(steps).toEqual(['fresh', 'mount', 'verify', 'detach', 'destroy']);
    expect(await readdir(root)).toEqual([]);
  } finally { native.factory.mockReset(); await rm(root, { recursive: true, force: true }); }
});

it('never recursively deletes an incomplete probe and preserves primary plus retirement causes', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-neutral-host-probe-'))); await chmod(root, 0o700);
  const primary = new Error('LOCAL_FIXED_BACKING_DETACH_INCOMPLETE');
  native.factory.mockImplementation((_scope: unknown, allocation: Parameters<typeof fixedBackingCustody>[1]) => ({
    async freshImage() { await mkdir(dirname(allocation.imagePath), { mode: 0o700 }); await (await open(allocation.imagePath, 'wx', 0o600)).close(); throw primary; },
  }));
  try {
    const failure = await probeApplicationLocalFixedCapacityHost(root).catch((cause: unknown) => cause);
    expect(failure).toBeInstanceOf(AggregateError);
    expect(failure).toMatchObject({ cause: primary });
    const entries = await readdir(root); expect(entries).toHaveLength(1);
    const directory = entries[0]; if (!directory) throw new Error('Missing quarantined probe');
    expect(JSON.parse(await readFile(join(root, directory, 'quarantine.json'), 'utf8'))).toMatchObject({ cleanupRequired: true, outcome: 'quarantined', authority: 'none-operator-diagnostic-only' });
    native.factory.mockClear();
    await expect(probeApplicationLocalFixedCapacityHost(root)).rejects.toThrow('HOST_PROBE_QUARANTINED');
    expect(native.factory).not.toHaveBeenCalled();
  } finally { native.factory.mockReset(); await rm(root, { recursive: true, force: true }); }
});


it('removes an empty failed-create skeleton without deleting any file', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-neutral-host-probe-'))); await chmod(root, 0o700);
  const primary = new Error('LOCAL_FIXED_BACKING_COMMAND_FAILED');
  native.factory.mockImplementation((_scope: unknown, allocation: Parameters<typeof fixedBackingCustody>[1]) => ({
    async freshImage() { await mkdir(dirname(allocation.imagePath), { mode: 0o700 }); throw primary; },
  }));
  try {
    await expect(probeApplicationLocalFixedCapacityHost(root)).rejects.toMatchObject({ message: 'LOCAL_FIXED_BACKING_HOST_PROBE_FAILED', cause: primary });
    expect(await readdir(root)).toEqual([]);
  } finally { native.factory.mockReset(); await rm(root, { recursive: true, force: true }); }
});


it('refuses a nonempty crashed probe even when it has no quarantine record, without starting another image', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-neutral-host-probe-'))); await chmod(root, 0o700);
  const old = join(root, 'fixed-backing-host-probe-prior'); await mkdir(old, { mode: 0o700 }); await mkdir(join(old, 'image'), { mode: 0o700 });
  native.factory.mockReset();
  try {
    await expect(probeApplicationLocalFixedCapacityHost(root)).rejects.toThrow('HOST_PROBE_QUARANTINED');
    expect(native.factory).not.toHaveBeenCalled(); expect(await readdir(root)).toEqual(['fixed-backing-host-probe-prior']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
