// Real neutral files; no compiler child, provider, authority or serving proof.
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { observeLocalRuntimeGenerationFiles, observeLocalRuntimeStagedArtifactFiles } from '../src/pipeline/local-runtime-generation-inventory.js';

interface InventoryReadProbe {
  opened: number; live: number; maximumLive: number; closed: number; enumerated: number;
  onOpen: (() => void) | undefined; onEntry: (() => void) | undefined; onDrained: (() => void) | undefined;
  beforeRead: (() => Promise<void>) | undefined; afterRead: ((path: unknown) => Promise<void>) | undefined;
}
const probe = vi.hoisted<InventoryReadProbe>(() => ({
  opened: 0, live: 0, maximumLive: 0, closed: 0, enumerated: 0,
  onOpen: undefined, onEntry: undefined, onDrained: undefined,
  beforeRead: undefined, afterRead: undefined,
}));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual,
    opendir: async (...args: Parameters<typeof actual.opendir>) => {
      const stream = await actual.opendir(...args), read = stream.read;
      Reflect.set(stream, 'read', async () => {
        const row = await Reflect.apply(read, stream, []);
        if (row) { probe.enumerated++; probe.onEntry?.(); }
        return row;
      });
      return stream;
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args), read = handle.read, close = handle.close;
      probe.opened++; probe.live++; probe.maximumLive = Math.max(probe.maximumLive, probe.live); probe.onOpen?.();
      Reflect.set(handle, 'read', async (...readArgs: unknown[]) => {
        await probe.beforeRead?.();
        const result = await Reflect.apply(read, handle, readArgs);
        if (probe.afterRead) { const action = probe.afterRead; probe.afterRead = undefined; await action(args[0]); }
        return result;
      });
      Reflect.set(handle, 'close', async () => {
        try { return await Reflect.apply(close, handle, []); }
        finally { probe.live--; probe.closed++; if (probe.live === 0) probe.onDrained?.(); }
      });
      return handle;
    },
  };
});
afterEach(() => {
  probe.onOpen = undefined; probe.onEntry = undefined; probe.onDrained = undefined; probe.beforeRead = undefined; probe.afterRead = undefined;
  probe.opened = 0; probe.live = 0; probe.maximumLive = 0; probe.closed = 0; probe.enumerated = 0;
});
function latch() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
async function within<T>(pending: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([pending, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('NEUTRAL_SCHEDULING_DEADLINE')), 3000); })]); }
  finally { if (timer) clearTimeout(timer); }
}
const bounds = { maximumEntries: 512, maximumBytes: 1024 * 1024, maximumDepth: 8 };
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-inventory-concurrency-')));
  return { root, close: async () => {
    // Test cleanup joins its instrumented accepted descriptors independently of
    // the production observation. A missing production drain must fail the
    // assertion without deleting a fixture whose reads are still outstanding.
    if (probe.live > 0) await within(new Promise<void>(resolve => {
      probe.onDrained = resolve; if (probe.live === 0) resolve();
    }));
    if (probe.live !== 0) throw new Error('NEUTRAL_READ_CUSTODY_OPEN');
    await rm(root, { recursive: true, force: true });
  } };
}
async function members(root: string, count: number) {
  for (let i = 0; i < count; i++) await writeFile(join(root, `member-${String(i).padStart(3, '0')}.mjs`), `export const value=${i};`, { mode: 0o600 });
}

it('matches the full canonical inventory for multiple read batches, nested files, modes and empty directories', async () => {
  const f = await fixture();
  try {
    await members(f.root, 40); await mkdir(join(f.root, 'nested'), { mode: 0o755 }); await chmod(join(f.root, 'nested'), 0o755); await mkdir(join(f.root, 'empty'), { mode: 0o700 });
    await writeFile(join(f.root, 'nested', 'asset'), 'closed neutral asset', { mode: 0o644 }); await chmod(join(f.root, 'nested', 'asset'), 0o644);
    const digest = (value: string) => 'sha256:' + createHash('sha256').update(value).digest('hex');
    const files = Array.from({ length: 40 }, (_, i) => {
      const value = `export const value=${i};`;
      return { path: `member-${String(i).padStart(3, '0')}.mjs`, mode: 0o600, bytes: Buffer.byteLength(value), digest: digest(value) };
    });
    files.push({ path: 'nested/asset', mode: 0o644, bytes: Buffer.byteLength('closed neutral asset'), digest: digest('closed neutral asset') });
    const directories = [{ path: '', mode: 0o700 }, { path: 'empty', mode: 0o700 }, { path: 'nested', mode: 0o755 }];
    const result = await observeLocalRuntimeGenerationFiles(f.root, bounds);
    expect(result).toEqual({ files, directories, logicalBytes: files.reduce((n, f) => n + f.bytes, 0),
      digest: digest(JSON.stringify({ apiVersion: 'archimancy.localRuntimeGenerationInventory/v1alpha1', directories, files })) });
    expect(probe.closed).toBe(41); expect(probe.live).toBe(0);
  } finally { await f.close(); }
});

it('allows sixteen actual descriptor reads together and joins every descriptor before publication', { timeout: 10000 }, async () => {
  const f = await fixture(), held = latch(), firstBatch = latch();
  let settled = false;
  let observation: Promise<unknown> | undefined;
  try {
    await members(f.root, 49);
    probe.beforeRead = () => held.promise;
    probe.onOpen = () => { if (probe.live === 16) firstBatch.release(); };
    const result = observeLocalRuntimeGenerationFiles(f.root, bounds).finally(() => { settled = true; });
    observation = result; void result.catch(() => {});
    await within(firstBatch.promise);
    expect(probe.live).toBe(16); expect(settled).toBe(false);
    held.release();
    expect((await result).files).toHaveLength(49);
    expect(probe.maximumLive).toBe(16); expect(probe.closed).toBe(49); expect(probe.live).toBe(0);
  } finally { held.release(); await observation?.catch(() => {}); await f.close(); }
});

it.each([false, true])('joins an accepted read before returning traversal budget refusal; read failure takes precedence=%s', { timeout: 10000 }, async readFails => {
  const f = await fixture(), held = latch(), opened = latch(), traversed = latch();
  let settled = false;
  let observation: Promise<unknown> | undefined;
  try {
    await members(f.root, 2);
    probe.onOpen = opened.release;
    probe.onEntry = () => { if (probe.enumerated === 2) traversed.release(); };
    probe.beforeRead = async () => { await held.promise; if (readFails) throw new Error('NEUTRAL_READ_FAILED'); };
    // Attach the rejection handler immediately, including while the read is held.
    const result = observeLocalRuntimeGenerationFiles(f.root, { ...bounds, maximumEntries: 1 })
      .then(value => ({ value, cause: undefined }), cause => ({ value: undefined, cause }))
      .finally(() => { settled = true; });
    observation = result;
    await within(Promise.all([opened.promise, traversed.promise]));
    expect(settled).toBe(false); expect(probe.live).toBe(1);
    held.release();
    const outcome = await result;
    expect(outcome.value).toBeUndefined();
    expect(outcome.cause).toBeInstanceOf(Error);
    expect(outcome.cause.message).toBe(readFails ? 'LOCAL_RUNTIME_GENERATION_INVENTORY_INVALID' : 'LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED');
    expect(probe.live).toBe(0); expect(probe.closed).toBe(1); expect(probe.opened).toBe(1);
  } finally { held.release(); await observation?.catch(() => {}); await f.close(); }
});

it('refuses one changed file in a parallel batch without publishing the other successful reads', async () => {
  const f = await fixture();
  try {
    await members(f.root, 40);
    // Any selected file changing during this observation must invalidate the set.
    probe.afterRead = async path => {
      if (typeof path !== 'string' || !path.startsWith(f.root + '/')) throw new Error('NEUTRAL_DESCRIPTOR_PATH_REQUIRED');
      await writeFile(path, 'changed neutral body');
    };
    await expect(observeLocalRuntimeGenerationFiles(f.root, bounds)).rejects.toThrow('INVENTORY_INVALID');
    expect(probe.live).toBe(0); expect(probe.closed).toBe(probe.opened);
  } finally { await f.close(); }
});

it('joins parallel reads and refuses a staging ancestor mutation between independently allowed modes', async () => {
  const f = await fixture();
  try {
    const parent = join(f.root, 'reactive'), context = join(parent, 'receiver');
    await mkdir(context, { recursive: true, mode: 0o755 }); await chmod(parent, 0o755); await members(context, 40);
    probe.afterRead = () => chmod(parent, 0o700);
    await expect(observeLocalRuntimeStagedArtifactFiles(f.root, context, bounds)).rejects.toThrow('INVENTORY_INVALID');
    expect(probe.live).toBe(0); expect(probe.closed).toBe(probe.opened);
  } finally { await f.close(); }
});
