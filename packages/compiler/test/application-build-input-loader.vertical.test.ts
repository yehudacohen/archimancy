// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// The actual new Source body, bounded neutral files and existing witness code.
// The esbuild registration/callback adapter is inert: no SDK build, hooks,
// native helper, Worker, child, application or Alchemy resource is selected.
import { mkdtemp, writeFile, realpath, rm, chmod, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { BuildOptions, BuildResult, OnLoadArgs, OnLoadResult } from 'esbuild';
import { afterEach, expect, it, vi } from 'vitest';
import { applicationBuildInputLoader } from '../internal/application-build-input-loader.js';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';

const faults = vi.hoisted(() => ({ close: false, read: false, grow: false, closes: 0, linkAfterClose: '', syncCloseFault: false, syncOpens: [] as string[], syncCloses: 0 }));
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args);
    return new Proxy(handle, { get(target, key) {
      if (key === 'close') return async () => { await target.close(); faults.closes++; if (faults.linkAfterClose) { const selected = faults.linkAfterClose; faults.linkAfterClose = ''; await actual.unlink(args[0]); await actual.symlink(selected, args[0]); } if (faults.close) throw Error('NEUTRAL_POST_CLOSE_FAULT'); };
      if (key === 'read' && faults.read) return async () => { throw Error('NEUTRAL_READ_FAULT'); };
      if (key === 'read' && faults.grow) return async (...parts: unknown[]) => { const read = await Reflect.apply(target.read, target, parts); faults.grow = false; await actual.appendFile(args[0], 'GROWTH'); return read; };
      const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
  } };
});
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => { if (typeof args[0] === 'string') faults.syncOpens.push(args[0]); return Reflect.apply(actual.openSync, actual, args); },
    closeSync: (fd: number) => { actual.closeSync(fd); faults.syncCloses++; if (faults.syncCloseFault) throw Error('NEUTRAL_SECOND_CLOSE_FAULT'); },
  };
});
const roots: string[] = [];
async function fixture(options: BuildOptions = {}, bounds?: NonNullable<Parameters<typeof applicationBuildInputLoader>[1]>, existing?: { root: string; contents: string }) {
  const root = existing?.root ?? await realpath(await mkdtemp(join(tmpdir(), 'neutral-build-input-witness-'))); if (!existing) roots.push(root); await chmod(root, 0o700);
  const session = new ArtifactWitnessSession(), plugin = applicationBuildInputLoader(session, bounds);
  let start: () => unknown = () => { throw Error('START_CALLBACK_MISSING'); };
  let load: (args: OnLoadArgs) => OnLoadResult | null | undefined | Promise<OnLoadResult | null | undefined> = () => { throw Error('LOAD_CALLBACK_MISSING'); };
  let end: (result: BuildResult) => unknown = () => { throw Error('END_CALLBACK_MISSING'); };
  // Only these actual registration methods are called by the new Source body.
  const builder = { initialOptions: { absWorkingDir: root, ...options, plugins: [plugin] },
    onStart(callback: typeof start) { start = callback; },
    onLoad(_filter: unknown, callback: typeof load) { load = callback; },
    onEnd(callback: typeof end) { end = callback; } };
  Reflect.apply(plugin.setup, undefined, [builder]); start();
  const path = join(root, 'entry.ts'), contents = existing?.contents ?? 'export const answer = 42;'; if (!existing) await writeFile(path, contents, { mode: 0o600 });
  const args = (selected = path): OnLoadArgs => ({ path: selected, namespace: 'file', suffix: '', pluginData: undefined, with: {} });
  return { root, path, contents, session, plugin, builder, start, load, args,
    finish(inputs: Record<string, { bytes: number; imports: [] }> = { 'entry.ts': { bytes: Buffer.byteLength(contents), imports: [] } }, kind?: 'missing-metafile' | 'failed-build') {
      const result: BuildResult = { outputFiles: undefined, mangleCache: undefined, errors: kind === 'failed-build' ? [{ id: '', pluginName: '', text: 'NEUTRAL_BUILD_REFUSAL', location: null, notes: [], detail: undefined }] : [], warnings: [], metafile: { inputs, outputs: {} } };
      // Deliberately malformed absent-field inverse; normal esbuild supplies
      // the required property even when its value is undefined.
      if (kind === 'missing-metafile') expect(Reflect.deleteProperty(result, 'metafile')).toBe(true);
      return end(result);
    } };
}
afterEach(async () => { faults.close = false; faults.read = false; faults.grow = false; faults.closes = 0; faults.linkAfterClose = ''; faults.syncCloseFault = false; faults.syncOpens.length = 0; faults.syncCloses = 0; for (const root of roots.splice(0)) { if (!root.split('/').at(-1)?.startsWith('neutral-build-input-witness-')) throw Error('NEUTRAL_ROOT_REQUIRED'); await rm(root, { recursive: true, force: true }); } });
it('records exact parser bytes as plugin input, requiring fresh virtual replay rather than a pathname reread', async () => {
  const f = await fixture(), forbidden = vi.spyOn(f.session, 'file').mockImplementation(() => { throw Error('PATHNAME_REREAD_FORBIDDEN'); });
  const result = await f.load(f.args()); f.finish();
  expect(result?.contents).toEqual(Buffer.from(f.contents)); expect(result?.loader).toBe('ts'); expect(result?.resolveDir).toBe(f.root);
  const snapshot = f.session.snapshot(); expect(snapshot.files).toEqual([]); expect(snapshot.virtual).toHaveLength(1); expect(snapshot.ineligible).toEqual([]); expect(forbidden).not.toHaveBeenCalled();
  const fresh = await fixture({}, undefined, { root: f.root, contents: f.contents }); await fresh.load(fresh.args()); fresh.finish(); expect(fresh.session.snapshot().virtual).toEqual(snapshot.virtual);
  await writeFile(f.path, 'export const answer = 43;');
  const changed = await fixture({}, undefined, { root: f.root, contents: f.contents }); await changed.load(changed.args()); changed.finish(); expect(changed.session.snapshot().virtual).not.toEqual(snapshot.virtual);
});
it('marks an earlier short-circuiting plugin input unclosed instead of treating its omission as proof', async () => {
  const f = await fixture(); f.finish(); expect(f.session.snapshot().ineligible).toContain('plugin-unclosed');
});
it.each(['changed byte count', 'missing guarded member', 'aliased guarded member'] as const)(
  'keeps a metafile with a %s ineligible', async mismatch => {
    const f = await fixture();
    const parsed = await f.load(f.args());
    expect(parsed?.contents).toEqual(Buffer.from(f.contents));
    const member: { bytes: number; imports: [] } = { bytes: Buffer.byteLength(f.contents), imports: [] };
    const inputs = mismatch === 'missing guarded member' ? {}
      : mismatch === 'aliased guarded member' ? { 'entry.ts': member, [f.path]: member }
        : { 'entry.ts': { ...member, bytes: member.bytes + 1 } };
    f.finish(inputs);
    expect(f.session.snapshot().ineligible).toEqual(['plugin-unclosed']);
    expect(f.session.snapshot().virtual).toHaveLength(1);
  },
);
it('does not let the last callback for a repeated parser path replace another consumed body', async () => {
  const f = await fixture();
  await f.load(f.args());
  const changed = f.contents + ' // a distinct read';
  await writeFile(f.path, changed);
  await f.load(f.args());
  f.finish({ 'entry.ts': { bytes: Buffer.byteLength(changed), imports: [] } });
  expect(f.session.snapshot().ineligible).toEqual(['plugin-unclosed']);
  expect(f.session.snapshot().virtual).toHaveLength(2);
});
it.each(['namespace', 'attributes', 'plugin-data', 'protected', 'account-source', 'unsupported-loader'])('does not add a byte-read grant for %s', async kind => {
  const f = await fixture(kind === 'unsupported-loader' ? { loader: { '.ts': 'binary' } } : {});
  const args = { ...f.args(), ...(kind === 'namespace' ? { namespace: 'virtual' } : kind === 'attributes' ? { with: { type: 'json' } } : kind === 'plugin-data' ? { pluginData: {} } : kind === 'protected' ? { path: join(f.root, '.env', 'entry.ts') } : kind === 'account-source' ? { path: join(f.root, 'packages/start-agentic/src/account.tsx') } : {}) };
  expect(await f.load(args)).toBeUndefined(); expect(f.session.snapshot().files).toEqual([]); expect(f.session.snapshot().ineligible).toContain('plugin-unclosed');
});
it('preserves an explicit supported loader override without closing unrelated configuration/resolution proofs', async () => {
  const f = await fixture({ loader: { '.ts': 'tsx' } }); expect((await f.load(f.args()))?.loader).toBe('tsx');
  f.finish(); const snapshot = f.session.snapshot(); expect(snapshot.ineligible).toEqual([]); expect(snapshot.resolutions).toEqual([]);
  expect(f.plugin).not.toHaveProperty('configurationClosed'); expect(f.plugin).not.toHaveProperty('resolutionsClosed'); expect(f.plugin).not.toHaveProperty('pluginLoadsClosed');
});
it('charges the single owned descriptor stream and growth probe before reading, with no raised bound', async () => {
  const f = await fixture({}, { maximumReads: 1, maximumReadBytes: 8 }); expect(await f.load(f.args())).toBeUndefined();
  expect(f.session.snapshot().files).toEqual([]); expect(f.session.snapshot().ineligible).toContain('witness-bound');
  expect(() => applicationBuildInputLoader(new ArtifactWitnessSession(), { maximumReads: 16385, maximumReadBytes: 1 })).toThrow('POLICY_INVALID');
});
it('concurrent callbacks cannot oversubscribe their pre-read reservation', async () => {
  const f = await fixture({}, { maximumReads: 1, maximumReadBytes: 1024 });
  const values = await Promise.all([f.load(f.args()), f.load(f.args())]); expect(values.filter(Boolean)).toHaveLength(1);
  expect(f.session.snapshot().ineligible).toContain('witness-bound');
});
it.each(['writable', 'symlink'])('does not witness %s inputs by following a different filesystem identity', async kind => {
  const f = await fixture(); let selected = f.path;
  if (kind === 'writable') await chmod(f.path, 0o666); else { selected = join(f.root, 'alias.ts'); await symlink(f.path, selected); }
  expect(await f.load(f.args(selected))).toBeUndefined(); expect(f.session.snapshot().files).toEqual([]); expect(f.session.snapshot().ineligible).toContain('read-indeterminate');
});
it('does not claim a retained context/repeated build is a fresh single-build input proof', async () => {
  const f = await fixture(); await f.load(f.args()); f.start(); f.finish(); expect(f.session.snapshot().ineligible).toContain('plugin-unclosed');
  Reflect.apply(f.plugin.setup, undefined, [f.builder]);
  expect(f.session.snapshot().ineligible).toContain('plugin-unclosed');
});
it.each(['missing-metafile', 'failed-build'] as const)('%s never closes the producer', async kind => {
  const f = await fixture(); await f.load(f.args()); f.finish(undefined, kind);
  expect(f.session.snapshot().ineligible).toContain('plugin-unclosed');
});

it('does not return parser success when descriptor close reports failure', async () => {
  const f = await fixture(); faults.close = true;
  await expect(f.load(f.args())).rejects.toThrow('APPLICATION_BUILD_INPUT_WITNESS_CLOSE_INCOMPLETE');
  expect(faults.closes).toBe(1); expect(f.session.snapshot().ineligible).toContain('read-indeterminate'); expect(f.session.snapshot().virtual).toEqual([]);
});
it('joins the descriptor after a read fault and leaves the native fallback unqualified', async () => {
  const f = await fixture(); faults.read = true; expect(await f.load(f.args())).toBeUndefined();
  expect(faults.closes).toBe(1); expect(f.session.snapshot().files).toEqual([]); expect(f.session.snapshot().ineligible).toContain('read-indeterminate');
});

it('a file growing after the captured descriptor read cannot supply a reusable parser result', async () => {
  const f = await fixture(); faults.grow = true; expect(await f.load(f.args())).toBeUndefined();
  expect(faults.closes).toBe(1); expect(f.session.snapshot().files).toEqual([]); expect(f.session.snapshot().ineligible).toContain('read-indeterminate');
});

it('declines registration before any later plugin instead of overriding its load policy', () => {
  const session = new ArtifactWitnessSession(), plugin = applicationBuildInputLoader(session); let registrations = 0;
  const builder = { initialOptions: { plugins: [plugin, { name: 'later-policy', setup() {} }] },
    onStart() { registrations++; }, onLoad() { registrations++; }, onEnd() { registrations++; } };
  Reflect.apply(plugin.setup, undefined, [builder]);
  expect(registrations).toBe(0); expect(session.snapshot().ineligible).toContain('plugin-unclosed');
});

it('refuses the between-pass replacement before any protected target body read; legacy counterfactual identifies the old corridor', async () => {
  const f = await fixture();
  const target = join(f.root, '.env.neutral-canary.ts'); const canary = 'PRIVATE-CANARY'.padEnd(Buffer.byteLength(f.contents), '!');
  await writeFile(target, canary, { mode: 0o600 }); faults.linkAfterClose = target;
  await expect(f.load(f.args())).rejects.toThrow('APPLICATION_BUILD_INPUT_WITNESS_CHANGED');
  expect(f.session.snapshot().virtual).toEqual([]); expect(faults.syncOpens).not.toContain(target);
  const control = new ArtifactWitnessSession(); control.file(f.path, Buffer.from(f.contents));
  expect(faults.syncOpens).toContain(target); expect(control.snapshot().ineligible).toContain('input-changed');
});
it('eliminates the second descriptor and its swallowed close failure; legacy counterfactual reproduces that distinct failure', async () => {
  const f = await fixture(); faults.syncCloseFault = true;
  expect((await f.load(f.args()))?.contents).toEqual(Buffer.from(f.contents));
  expect(faults.syncOpens).toEqual([]); expect(faults.syncCloses).toBe(0); expect(f.session.snapshot().virtual).toHaveLength(1);
  const control = new ArtifactWitnessSession(); expect(() => control.file(f.path, Buffer.from(f.contents))).not.toThrow();
  expect(faults.syncCloses).toBe(1); expect(control.snapshot().ineligible).toContain('read-indeterminate');
});

it.each(['inherited', 'proxy', 'missing', 'own-symbol', 'non-enumerable'] as const)('declines %s import attributes before reading bytes and without invoking observation hooks', async kind => {
  const f = await fixture(); let hooks = 0; const deny = () => { hooks++; throw Error('NEUTRAL_ATTRIBUTE_HOOK'); };
  const attributes = kind === 'inherited' ? Object.create({ type: 'json' }) : kind === 'proxy' ? new Proxy({}, { ownKeys: deny, getPrototypeOf: deny }) : kind === 'own-symbol' ? { [Symbol('neutral-attribute')]: 'json' } : kind === 'non-enumerable' ? Object.defineProperty({}, 'type', { value: 'json', enumerable: false }) : undefined;
  const input = { ...f.args(), with: attributes };
  expect(await Reflect.apply(f.load, undefined, [input])).toBeUndefined(); expect(hooks).toBe(0); expect(faults.closes).toBe(0);
  expect(f.session.snapshot().virtual).toEqual([]); expect(f.session.snapshot().ineligible).toContain('plugin-unclosed');
});
it('keeps the supported empty null-prototype attribute map on the guarded byte path', async () => {
  const f = await fixture(), input = { ...f.args(), with: Object.create(null) }; expect((await f.load(input))?.contents).toEqual(Buffer.from(f.contents)); f.finish();
  expect(f.session.snapshot().virtual).toHaveLength(1); expect(f.session.snapshot().ineligible).toEqual([]);
});
