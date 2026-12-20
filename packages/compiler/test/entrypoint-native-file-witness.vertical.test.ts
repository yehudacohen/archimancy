import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { OnLoadArgs, PluginBuild } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { ArtifactWitnessSession, revalidateArtifactFileWitnesses } from '../src/bundling/artifact-build-witnesses.js';
import { nativeCompilerDiscoveryFilePlugin } from '../src/pipeline/entrypoint-native-file-witness.js';
import { nativeCompilerBuildFilePlugin } from '../src/bundling/native-build-file-witness.js';

const probe = vi.hoisted((): { inflate?: string | undefined; opens: number; closes: number; allocations: number; beforeRead?: (() => Promise<void>) | undefined } => ({ opens: 0, closes: 0, allocations: 0 }));
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual,
    async lstat(...args: Parameters<typeof actual.lstat>) {
      const row = await actual.lstat(...args);
      return probe.inflate === String(args[0]) ? Object.assign(row, { size: 16 * 1024 * 1024 + 1 }) : row;
    },
    async open(...args: Parameters<typeof actual.open>) {
      probe.opens++; const handle = await actual.open(...args), close = handle.close.bind(handle);
      handle.close = async () => { probe.closes++; await close(); }; return handle;
    },
  };
});
vi.mock('../src/bundling/artifact-cache-wire.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-cache-wire.js')>();
  return { ...actual,
    async readArtifactCacheWire(...args: Parameters<typeof actual.readArtifactCacheWire>) {
      probe.allocations++; return actual.readArtifactCacheWire(...args);
    },
    async visitArtifactCacheWire(...args: Parameters<typeof actual.visitArtifactCacheWire>) {
      const run = probe.beforeRead; probe.beforeRead = undefined; await run?.();
      return actual.visitArtifactCacheWire(...args);
    },
  };
});
function register(
  witness: ArtifactWitnessSession,
  family: 'discovery' | 'http' = 'discovery',
  inventory?: Parameters<typeof nativeCompilerBuildFilePlugin>[2],
) {
  let start: Parameters<PluginBuild['onStart']>[0] | undefined;
  let load: Parameters<PluginBuild['onLoad']>[1] | undefined;
  let end: Parameters<PluginBuild['onEnd']>[0] | undefined;
  const plugin = family === 'http' ? nativeCompilerBuildFilePlugin(witness, 'http', inventory) : nativeCompilerDiscoveryFilePlugin(witness);
  plugin.setup({
    onStart(use) { start = use; }, onLoad(options, use) { expect(options.namespace).toBe('file'); load = use; },
    onEnd(use) { end = use; },
  });
  if (!start || !load || !end) throw Error('NEUTRAL_FILE_OBSERVER_NOT_REGISTERED');
  return { start, load, end };
}
const args = (path: string): OnLoadArgs => ({ path, namespace: 'file', suffix: '', pluginData: undefined, with: {} });
const buildResult = () => ({ errors: [], warnings: [], mangleCache: undefined, outputFiles: undefined, metafile: undefined });
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'neutral-native-file-')), path = join(home, 'helper.js');
  await writeFile(path, 'export const value="MUST_NOT_LEAK";', { mode: 0o600 });
  const witness = new ArtifactWitnessSession(), hooks = register(witness); await hooks.start();
  return { home, path, witness, ...hooks, async close() { probe.inflate = undefined; probe.beforeRead = undefined; await rm(home, { recursive: true, force: true }); } };
}

it('records actual bounded file bytes and leaves native loading selected, with no raw source in the snapshot', async () => {
  const f = await fixture();
  try {
    probe.opens = 0; probe.allocations = 0;
    const oldByteCapture = vi.spyOn(f.witness, 'file');
    expect(await f.load(args(f.path))).toBeUndefined(); await f.end(buildResult());
    expect(probe.opens).toBe(1); expect(probe.allocations).toBe(0); expect(oldByteCapture).not.toHaveBeenCalled();
    expect(f.witness.snapshot().files[0]?.digest).toBe(createHash('sha256').update('export const value="MUST_NOT_LEAK";').digest('hex'));
    expect(f.witness.observation()).toMatchObject({ files: 1, incomplete: false });
    expect(f.witness.snapshot().files[0]).toMatchObject({ path: f.path, realPath: f.path });
    expect(JSON.stringify(f.witness.snapshot())).not.toContain('MUST_NOT_LEAK');
  } finally { await f.close(); }
});

it.each(['bytes', 'replace', 'symlink', 'missing'])('detects a %s change across the original native read interval', async change => {
  const f = await fixture();
  try {
    await f.load(args(f.path));
    if (change === 'bytes') await writeFile(f.path, 'export const value="CHANGED_BYTES";');
    if (change === 'replace') { await rename(f.path, join(f.home, 'previous.js')); await writeFile(f.path, 'export const value="MUST_NOT_LEAK";', { mode: 0o600 }); }
    if (change === 'symlink') { await rename(f.path, join(f.home, 'previous.js')); await symlink(join(f.home, 'previous.js'), f.path); }
    if (change === 'missing') await rm(f.path);
    await f.end(buildResult());
    expect(f.witness.snapshot().ineligible).toContain(change === 'missing' ? 'read-indeterminate' : 'input-changed');
  } finally { await f.close(); }
});

it('refuses an unknown or private-looking file before opening it, without replacing the original loader result', async () => {
  const f = await fixture();
  try {
    probe.opens = 0;
    expect(await f.load(args(join(f.home, '.env.js')))).toBeUndefined();
    expect(await f.load(args(join(f.home, 'unknown.css')))).toBeUndefined();
    expect(probe.opens).toBe(0); expect(f.witness.snapshot().ineligible).toEqual(['plugin-unclosed']);
  } finally { await f.close(); }
});

it('keeps protected HTTP inputs and plugin-selected load requests outside the native file observer', async () => {
  const witness = new ArtifactWitnessSession(), hooks = register(witness, 'http');
  const f = await fixture();
  try {
    probe.opens = 0;
    await hooks.start();
    expect(await hooks.load(args(join(f.home, '.ENV.local.ts')))).toBeUndefined();
    expect(await hooks.load(args(join(f.home, 'packages/start-agentic/src/account.tsx')))).toBeUndefined();
    expect(await hooks.load({ ...args(f.path), pluginData: {} })).toBeUndefined();
    await hooks.end(buildResult());
    expect(probe.opens).toBe(0);
    expect(witness.snapshot().ineligible).toEqual(['plugin-unclosed']);
  } finally { await f.close(); }
});

it('records a Source read failure only as ineligibility and leaves the original native error path untouched', async () => {
  const f = await fixture();
  try {
    expect(await f.load(args(join(f.home, 'missing.js')))).toBeUndefined();
    expect(f.witness.snapshot().ineligible).toEqual(['read-indeterminate']);
  } finally { await f.close(); }
});

it('applies the Source byte ceiling before file open/allocation rather than reading an oversized body', async () => {
  const f = await fixture();
  try {
    probe.opens = 0; probe.inflate = f.path;
    expect(await f.load(args(f.path))).toBeUndefined();
    expect(probe.opens).toBe(0); expect(f.witness.snapshot().ineligible).toEqual(['witness-bound']);
    expect(f.witness.snapshot().files).toHaveLength(0);
  } finally { await f.close(); }
});

it('detects a same-byte inode replacement during the bounded descriptor observation', async () => {
  const f = await fixture();
  try {
    probe.beforeRead = async () => { await rename(f.path, join(f.home, 'previous.js')); await writeFile(f.path, 'export const value="MUST_NOT_LEAK";', { mode: 0o600 }); };
    expect(await f.load(args(f.path))).toBeUndefined();
    expect(f.witness.snapshot().ineligible).toContain('read-indeterminate');
    expect(f.witness.snapshot().files).toHaveLength(0);
  } finally { await f.close(); }
});

it('preserves the cumulative session witness while resetting per-build fences only after joined reads', async () => {
  const f = await fixture();
  try {
    await f.load(args(f.path)); await f.end(buildResult());
    await f.start(); await f.load(args(f.path)); await f.end(buildResult());
    expect(f.witness.snapshot().files).toHaveLength(1); expect(f.witness.snapshot().ineligible).toEqual([]);
  } finally { await f.close(); }
});

it('marks an overlapping build start ineligible and does not abandon the admitted descriptor read', async () => {
  const f = await fixture();
  try {
    let entered: () => void = () => {}, resume: () => void = () => {};
    const started = new Promise<void>(done => { entered = done; }), gate = new Promise<void>(done => { resume = done; });
    probe.beforeRead = async () => { entered(); await gate; };
    const reading = f.load(args(f.path)); await started;
    await f.start(); resume(); expect(await reading).toBeUndefined();
    await f.end(buildResult()); expect(f.witness.snapshot().ineligible).toContain('plugin-unclosed');
  } finally { await f.close(); }
});

it('reserves the original session file count before parallel descriptor reads', async () => {
  const f = await fixture();
  try {
    const witness = new ArtifactWitnessSession({ maximumWitnesses: 1, maximumReadBytes: 1024 });
    let entered: () => void = () => {}, resume: () => void = () => {};
    const started = new Promise<void>(done => { entered = done; }), gate = new Promise<void>(done => { resume = done; });
    probe.beforeRead = async () => { entered(); await gate; };
    const first = witness.observeFile(f.path, Buffer.byteLength('export const value="MUST_NOT_LEAK";'));
    await started;
    expect(witness.observation().incomplete).toBe(true);
    expect(witness.snapshot().ineligible).toContain('plugin-unclosed');
    try { await witness.observeFile(f.path, 1); }
    finally { resume(); await first; }
    expect(witness.snapshot().files).toHaveLength(1);
    expect(witness.snapshot().ineligible).toContain('witness-bound');
  } finally { await f.close(); }
});

it('enforces cumulative read bytes and invalid sizes before opening another descriptor', async () => {
  const f = await fixture();
  try {
    const size = Buffer.byteLength('export const value="MUST_NOT_LEAK";');
    const witness = new ArtifactWitnessSession({ maximumWitnesses: 4, maximumReadBytes: size });
    await witness.observeFile(f.path, size); probe.opens = 0;
    await witness.observeFile(f.path, size); await witness.observeFile(f.path, -1);
    expect(probe.opens).toBe(0); expect(witness.snapshot().ineligible).toContain('witness-bound');
    expect(witness.snapshot().files).toHaveLength(1);
  } finally { await f.close(); }
});

it.each(['grow', 'shrink', 'throw'])('retains no file witness after %s during the descriptor stream', async change => {
  const f = await fixture();
  try {
    probe.beforeRead = async () => {
      if (change === 'throw') throw Error('NEUTRAL_READ_FAILURE');
      await writeFile(f.path, change === 'grow' ? 'export const value="MUST_NOT_LEAK";more' : 'short');
    };
    probe.closes = 0;
    await f.load(args(f.path)); await f.end(buildResult());
    expect(probe.closes).toBe(1);
    expect(f.witness.snapshot().files).toHaveLength(0);
    expect(f.witness.snapshot().ineligible).toContain('read-indeterminate');
  } finally { await f.close(); }
});

it.each([0, 65537])('hashes a %i-byte Source file with exact EOF and no full-body wire allocation', async size => {
  const f = await fixture();
  try {
    const body = Buffer.alloc(size, 97); await writeFile(f.path, body);
    probe.allocations = 0; probe.opens = 0;
    await f.load(args(f.path)); await f.end(buildResult());
    expect(probe.opens).toBe(1); expect(probe.allocations).toBe(0);
    expect(f.witness.snapshot().files[0]).toMatchObject({ bytes: size, digest: createHash('sha256').update(body).digest('hex') });
    expect(f.witness.snapshot().ineligible).toEqual([]);
  } finally { await f.close(); }
});

it('does not publish a complete snapshot while a read is pending and clears only that transient status after join', async () => {
  const f = await fixture();
  try {
    let entered: () => void = () => {}, resume: () => void = () => {};
    const started = new Promise<void>(done => { entered = done; }), gate = new Promise<void>(done => { resume = done; });
    probe.beforeRead = async () => { entered(); await gate; };
    const reading = f.load(args(f.path)); await started;
    try { expect(f.witness.snapshot().ineligible).toContain('plugin-unclosed'); }
    finally { resume(); await reading; }
    await f.end(buildResult());
    expect(f.witness.snapshot().files).toHaveLength(1); expect(f.witness.snapshot().ineligible).toEqual([]);
  } finally { await f.close(); }
});

it('binds the normal Bun package spelling to the exact installed bytes and rejects retargeting', async () => {
  const home = await mkdtemp(join(tmpdir(), 'neutral-native-bun-alias-'));
  try {
    const modules = join(home, 'node_modules');
    const store = join(modules, '.bun');
    const alias = join(modules, 'neutral');
    const makePackage = async (version: string) => {
      const directory = join(store, `neutral@${version}`, 'node_modules', 'neutral');
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'index.js'), 'export const answer = 42;');
      return directory;
    };
    const before = await makePackage('1.0.0'), after = await makePackage('1.0.1');
    await symlink(before, alias, 'dir');
    const path = join(alias, 'index.js');
    const witness = new ArtifactWitnessSession(), hooks = register(witness, 'http');
    await hooks.start();
    expect(await hooks.load(args(path))).toBeUndefined();
    await hooks.end(buildResult());
    const snapshot = witness.snapshot();
    expect(snapshot.links).toEqual([{ path, realPath: join(before, 'index.js') }]);
    expect(snapshot.files[0]?.path).toBe(join(before, 'index.js'));
    expect(await revalidateArtifactFileWitnesses(snapshot)).toBeUndefined();
    await rm(alias);
    await symlink(after, alias, 'dir');
    expect(await revalidateArtifactFileWitnesses(snapshot)).toBe('symlink-changed');

    // An arbitrary alias of identical bytes must never select a read.
    const external = join(home, 'outside');
    await mkdir(external);
    await writeFile(join(external, 'index.js'), 'export const answer = 42;');
    await rm(alias);
    await symlink(external, alias, 'dir');
    const fresh = new ArtifactWitnessSession(), outside = register(fresh, 'http');
    probe.opens = 0;
    await outside.start();
    expect(await outside.load(args(path))).toBeUndefined();
    await outside.end(buildResult());
    expect(probe.opens).toBe(0);
    expect(fresh.snapshot().links).toEqual([]);
    expect(fresh.snapshot().ineligible).toContain('read-indeterminate');
  } finally { await rm(home, { recursive: true, force: true }); }
});

it.each(['unknown', 'unconsumed', 'wrong-size'] as const)(
  'withholds HTTP input correspondence for a %s member',
  async change => {
    const f = await fixture();
    try {
      const label = JSON.stringify(['compiler-http-parser-input-count/v1', 'echo']);
      const witness = new ArtifactWitnessSession(), hooks = register(witness, 'http', {
        workingDirectory: process.cwd(), target: 'echo', transformed: new Map(),
      });
      await hooks.start();
      await hooks.load(args(f.path));
      const size = Buffer.byteLength('export const value="MUST_NOT_LEAK";');
      const inputs = change === 'wrong-size' ? { [f.path]: { bytes: size + 1, imports: [] } }
        : change === 'unconsumed' ? {} : { [join(f.home, 'other.js')]: { bytes: size, imports: [] } };
      await hooks.end({ ...buildResult(), metafile: { inputs, outputs: {} } });
      expect(witness.snapshot().ineligible).toContain('plugin-unclosed');
      expect(witness.snapshot().virtual.some(row => row.label === label)).toBe(false);
    } finally { await f.close(); }
  },
);
