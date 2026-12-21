import { decodeArtifactResolutionFrame } from '../src/bundling/artifact-resolution-frame-codec.js';
import type { OnResolveArgs, PluginBuild, ResolveResult } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
import { nativeCompilerDiscoveryResolutionPlugin, nativeDiscoveryResolutionMarker } from '../src/pipeline/entrypoint-native-resolution-witness.js';

const args = (pluginData?: unknown): OnResolveArgs => ({
  path: './module.js', importer: '/neutral/entry.ts', namespace: 'file', resolveDir: '/neutral',
  kind: 'import-statement', pluginData, with: {},
});
const result = (): ResolveResult => ({
  path: '/neutral/module.js', namespace: 'file', external: false, sideEffects: true, suffix: '',
  pluginData: undefined, errors: [], warnings: [],
});
function register(witness: ArtifactWitnessSession, resolve: PluginBuild['resolve']) {
  let callback: Parameters<PluginBuild['onResolve']>[1] | undefined;
  nativeCompilerDiscoveryResolutionPlugin(witness).setup({
    resolve, onResolve(options, use) { expect(options.namespace).toBe('file'); callback = use; },
  });
  if (!callback) throw Error('NEUTRAL_RESOLVER_NOT_REGISTERED');
  return callback;
}

it('uses the actual resolver, preserving result identity and all original query fields', async () => {
  const witness = new ArtifactWitnessSession(), returned = result(), resolve = vi.fn(async () => returned);
  const run = register(witness, resolve), query = args();
  query.with = { type: 'json' };
  expect(await run(query)).toBe(returned);
  expect(resolve).toHaveBeenCalledWith('./module.js', {
    importer: query.importer, namespace: 'file', resolveDir: '/neutral', kind: 'import-statement',
    with: { type: 'json' }, pluginData: { [nativeDiscoveryResolutionMarker]: true },
  });
  const snapshot = witness.snapshot(); expect(snapshot.ineligible).toEqual([]);
  expect(snapshot.resolutions).toHaveLength(1);
  const parts = frameParts(witness);
  expect(JSON.parse(parts[0]?.[1] ?? '')).toMatchObject({ path: returned.path, sideEffects: true, suffix: '' });
  expect(snapshot.files).toHaveLength(0); // Final resolver DATA is not a file-load/closure proof.
});

it('stops its own recursive resolver callback while retaining the original outer outcome', async () => {
  const witness = new ArtifactWitnessSession(), returned = result();
  let run: ReturnType<typeof register> | undefined;
  const resolve: PluginBuild['resolve'] = vi.fn(async (_path, options) => {
    if (!run) throw Error('NEUTRAL_MISSING_CALLBACK');
    expect(await run({ ...args(), pluginData: options?.pluginData })).toBeUndefined();
    return returned;
  });
  run = register(witness, resolve);
  expect(await run(args())).toBe(returned); expect(resolve).toHaveBeenCalledTimes(1);
  expect(witness.snapshot().resolutions).toHaveLength(1);
});

it.each(['path', 'sideEffects', 'suffix', 'external', 'namespace'])('detects changed native %s for the same exact query', async change => {
  const witness = new ArtifactWitnessSession(); let returned = result();
  const run = register(witness, async () => returned);
  await run(args());
  returned = { ...returned,
    ...(change === 'path' ? { path: '/neutral/next.js' } : {}),
    ...(change === 'sideEffects' ? { sideEffects: false } : {}),
    ...(change === 'suffix' ? { suffix: '?next' } : {}),
    ...(change === 'external' ? { external: true } : {}),
    ...(change === 'namespace' ? { namespace: 'other' } : {}),
  };
  expect(await run(args())).toBe(returned);
  expect(witness.snapshot().ineligible).toContain('resolution-changed');
});

it('keeps distinct import attributes and supplier recursion markers in distinct query identities', async () => {
  const witness = new ArtifactWitnessSession(), run = register(witness, async () => result());
  await run(args()); await run({ ...args(), with: { type: 'json' } });
  await run(args({ compilerOwnedDiscoveryDependency: true }));
  await run(args({ __archimancyAbsoluteExternalResolution: false }));
  expect(witness.snapshot().resolutions).toHaveLength(4); expect(witness.snapshot().ineligible).toEqual([]);
});

it.each(['getter', 'proxy', 'inherited', 'unknown', 'nonboolean'])('does not inspect or alter unsupported %s plugin data', async shape => {
  const witness = new ArtifactWitnessSession(), resolve = vi.fn(async () => result()), run = register(witness, resolve);
  let reads = 0;
  const unknown = shape === 'getter' ? { get secret() { reads++; return 'MUST_NOT_LEAK'; } }
    : shape === 'proxy' ? new Proxy({}, { ownKeys() { reads++; throw Error('MUST_NOT_LEAK'); } })
    : shape === 'inherited' ? Object.create({ secret: 'MUST_NOT_LEAK' })
    : shape === 'nonboolean' ? { compilerOwnedDiscoveryDependency: 'MUST_NOT_LEAK' }
    : { secret: 'MUST_NOT_LEAK' };
  expect(await run(args(unknown))).toBeUndefined();
  expect(resolve).not.toHaveBeenCalled(); expect(reads).toBe(0);
  expect(witness.snapshot().ineligible).toEqual(['plugin-unclosed']);
  expect(JSON.stringify(witness.snapshot())).not.toContain('MUST_NOT_LEAK');
});

it('preserves thrown falsy causes and marks a failed observation ineligible', async () => {
  const witness = new ArtifactWitnessSession(), run = register(witness, () => Promise.reject(0));
  await expect(run(args())).rejects.toBe(0); expect(witness.snapshot().ineligible).toEqual(['read-indeterminate']);
});

it('preserves errors/warnings but records counts instead of private diagnostic bodies', async () => {
  const witness = new ArtifactWitnessSession(), returned = result();
  returned.errors.push({ id: '', pluginName: '', text: 'MUST_NOT_LEAK', location: null, notes: [], detail: undefined });
  returned.warnings.push({ id: '', pluginName: '', text: 'MUST_NOT_LEAK', location: null, notes: [], detail: undefined });
  const run = register(witness, async () => returned);
  expect(await run(args())).toBe(returned); expect(witness.snapshot().ineligible).toEqual(['resolution-unclosed']);
  expect(JSON.stringify(witness.snapshot())).not.toContain('MUST_NOT_LEAK');
});

it('bounds individual tuple metadata and leaves an unobserved original fallback unchanged', async () => {
  const witness = new ArtifactWitnessSession(), resolve = vi.fn(async () => result()), run = register(witness, resolve);
  expect(await run({ ...args(), path: 'n'.repeat(17000) })).toBeUndefined();
  expect(resolve).not.toHaveBeenCalled(); expect(witness.snapshot().resolutions).toHaveLength(0);
  expect(witness.snapshot().ineligible).toEqual(['witness-bound']);
});

it('bounds aggregate metadata while repeated unchanged queries do not consume another budget', async () => {
  const stable = new ArtifactWitnessSession(), returned = { ...result(), path: '/' + 'n'.repeat(7000) };
  const replay = register(stable, async () => returned);
  for (let index = 0; index < 700; index++) await replay(args());
  expect(stable.snapshot().ineligible).toEqual([]); expect(stable.snapshot().resolutions).toHaveLength(1);
  let sequence=0;
  const changing = new ArtifactWitnessSession(), capture = register(changing, async () => ({ ...returned,path:'/'+String(sequence++)+'n'.repeat(14000) }));
  for (let index = 0; index < 1400; index++) await capture({ ...args(), path: './module-' + index + '.js' });
  expect(changing.snapshot().ineligible).toContain('witness-bound');
  expect(changing.snapshot().resolutions.length).toBeLessThan(1400);
});

it('preserves an unknown returned plugin value without reading it or serializing it as metadata', async () => {
  const witness = new ArtifactWitnessSession(), returned = result(); let reads = 0;
  returned.pluginData = { get secret() { reads++; return 'MUST_NOT_LEAK'; } };
  const run = register(witness, async () => returned);
  expect(await run(args())).toBe(returned); expect(reads).toBe(0);
  expect(witness.snapshot().ineligible).toEqual(['resolution-unclosed']);
  expect(JSON.stringify(witness.snapshot())).not.toContain('MUST_NOT_LEAK');
});

it('refuses accessor-based import attributes without invoking them or selecting an alternative resolution', async () => {
  const witness = new ArtifactWitnessSession(), resolve = vi.fn(async () => result()), run = register(witness, resolve); let reads = 0;
  const query = args(); query.with = { get type() { reads++; return 'MUST_NOT_LEAK'; } };
  expect(await run(query)).toBeUndefined(); expect(reads).toBe(0); expect(resolve).not.toHaveBeenCalled();
  expect(witness.snapshot().ineligible).toEqual(['resolution-unclosed']);
});

it('keeps private recursion data independent of inherited Object prototype fields', async () => {
  const witness = new ArtifactWitnessSession(), returned = result();
  const resolve = vi.fn<PluginBuild['resolve']>(async (_path, options) => {
    expect(Object.getPrototypeOf(options?.pluginData)).toBeNull();
    expect(Object.getPrototypeOf(options?.with)).toBeNull();
    expect(Object.hasOwn(options?.pluginData, nativeDiscoveryResolutionMarker)).toBe(true);
    return returned;
  });
  const run = register(witness, resolve); let reads = 0;
  Object.defineProperty(Object.prototype, nativeDiscoveryResolutionMarker, { configurable: true, get() { reads++; return true; } });
  try {
    expect(await run(args())).toBe(returned);
    expect(resolve).toHaveBeenCalledTimes(1); expect(reads).toBe(0);
    expect(witness.snapshot().ineligible).toEqual([]);
  } finally { Reflect.deleteProperty(Object.prototype, nativeDiscoveryResolutionMarker); }
});

function frameParts(session: ArtifactWitnessSession): readonly (readonly [string,string])[] {
  const snapshot=session.snapshot(),row=snapshot.resolutions[0];
  const decoded=row && snapshot.resolutionEncoding ? decodeArtifactResolutionFrame(row,snapshot.resolutionEncoding) : undefined;
  if (!decoded) throw Error('NEUTRAL_FRAME_DECODE'); return decoded.parts;
}
