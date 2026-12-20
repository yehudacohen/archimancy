// Actual Source-owned heartbeat callback and guarded file loader execute;
// SDK registration/metafile are inert. No SDK build, generated code, provider,
// native helper, application or permission/complete-closure grant executes.
import { createHash } from 'node:crypto';
import type { BuildOptions, OnLoadArgs, PluginBuild } from 'esbuild';
import { expect, it } from 'vitest';
import { ArtifactWitnessSession, type ArtifactWitnessSnapshot } from '../src/bundling/artifact-build-witnesses.js';
import { applicationBuildInputLoader } from '../src/bundling/application-build-input-loader.js';
import { workflowHeartbeatInputIntent, hatchetSingleFileHeartbeatPlugin } from '../src/application-workflows/source.js';
import { applicationBuildPluginInputName as name, decodeApplicationBuildPluginInputObservation as decode, encodeApplicationBuildPluginInputObservation as encode } from '../src/bundling/application-build-input-observation.js';
const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
function required<T>(value: T | undefined): T { if (value === undefined) throw Error('NEUTRAL_REQUIRED'); return value; }
function setup(session: ArtifactWitnessSession, intents: ArtifactWitnessSnapshot['virtual'] = [workflowHeartbeatInputIntent()]) {
  const heartbeat = session.run(() => hatchetSingleFileHeartbeatPlugin()), loader = applicationBuildInputLoader(session, undefined, intents);
  const options: BuildOptions = { absWorkingDir: '/neutral/plugin-input', plugins: [heartbeat, loader] };
  const starts: Parameters<PluginBuild['onStart']>[0][] = [], ends: Parameters<PluginBuild['onEnd']>[0][] = [];
  const loads: { namespace: string | undefined; callback: Parameters<PluginBuild['onLoad']>[1] }[] = [];
  let resolve: Parameters<PluginBuild['onResolve']>[1] | undefined;
  const builder = { initialOptions: options, onResolve(_filter: unknown, callback: Parameters<PluginBuild['onResolve']>[1]) { resolve = callback; },
    onStart(callback: Parameters<PluginBuild['onStart']>[0]) { starts.push(callback); },
    onEnd(callback: Parameters<PluginBuild['onEnd']>[0]) { ends.push(callback); },
    onLoad(filter: Parameters<PluginBuild['onLoad']>[0], callback: Parameters<PluginBuild['onLoad']>[1]) { loads.push({ namespace: filter.namespace, callback }); } };
  for (const plugin of [heartbeat, loader]) Reflect.apply(plugin.setup, plugin, [builder]);
  for (const start of starts) start();
  const frame = required(decode(workflowHeartbeatInputIntent().label)), key = name(frame);
  const args: OnLoadArgs = { namespace: frame.namespace, path: frame.path, suffix: '', pluginData: undefined, with: {} };
  const load = (changed: Partial<OnLoadArgs> = {}) => required(loads.find(row => row.namespace === frame.namespace)).callback({ ...args, ...changed });
  const metafile = { inputs: { [key]: { bytes: frame.bytes, imports: [] } }, outputs: {} };
  const finish = () => { for (const end of ends) end({ metafile, errors: [], warnings: [], outputFiles: undefined, mangleCache: undefined }); };
  return { frame, key, args, load, finish, metafile, resolve, heartbeat, loader, options };
}
it('captures known intent before the actual callback, and records the exact normal module bytes in the original session', async () => {
  const session = new ArtifactWitnessSession(), f = setup(session);
  expect(session.snapshot().virtual).toEqual([]);
  const result = await f.load(), contents = result?.contents;
  if (typeof contents !== 'string') throw Error('NEUTRAL_SOURCE_REQUIRED');
  expect(result?.loader).toBe('js'); expect(Buffer.byteLength(contents)).toBe(f.frame.bytes);
  expect(sha(contents)).toBe(workflowHeartbeatInputIntent().digest);
  expect(contents).toContain('export class Heartbeat'); // Never evaluate this generated body.
  f.finish();
  expect(session.snapshot().ineligible).toEqual([]);
  expect(session.snapshot().virtual).toEqual([workflowHeartbeatInputIntent()]);
  expect(Object.keys(required(session.snapshot().virtual[0]))).toEqual(['label', 'digest']);
  expect(session.virtualObservationRevision(workflowHeartbeatInputIntent().label)).toBeGreaterThan(0);
});
it('does not record outside the session selected when the producer was created', async () => {
  const first = new ArtifactWitnessSession(), second = new ArtifactWitnessSession(), f = setup(first);
  await second.run(() => f.load()); f.finish();
  expect(first.snapshot().virtual).toHaveLength(1); expect(second.snapshot().virtual).toEqual([]);
});
it.each(['missing-intent', 'missing-callback', 'stale-callback', 'wrong-bytes', 'wrong-digest', 'duplicate-intent'] as const)('withholds %s without granting virtual fallback', async kind => {
  const session = new ArtifactWitnessSession(), intent = workflowHeartbeatInputIntent();
  if (kind === 'stale-callback') session.transformed(intent.label, 'unrelated'); // A prior callback cannot close this build.
  const intents = kind === 'missing-intent' ? [] : kind === 'wrong-digest' ? [{ ...intent, digest: 'a'.repeat(64) }]
    : kind === 'duplicate-intent' ? [intent, intent] : [intent];
  const f = setup(session, intents);
  if (kind !== 'missing-callback' && kind !== 'stale-callback') await f.load();
  if (kind === 'wrong-bytes') required(f.metafile.inputs[f.key]).bytes++;
  f.finish(); expect(session.snapshot().ineligible.length).toBeGreaterThan(0);
});
it('rejects an identical stale frame while accepting a genuinely repeated callback in a new build', async () => {
  const session = new ArtifactWitnessSession(), first = setup(session); await first.load(); first.finish();
  const stale = setup(session); stale.finish(); expect(session.snapshot().ineligible).toContain('plugin-unclosed');
  const fresh = new ArtifactWitnessSession(), old = setup(fresh); await old.load(); old.finish();
  const again = setup(fresh); const revision = fresh.virtualObservationRevision(workflowHeartbeatInputIntent().label);
  await again.load(); again.finish(); expect(fresh.virtualObservationRevision(workflowHeartbeatInputIntent().label)).toBeGreaterThan(revision);
  expect(fresh.snapshot().ineligible).toEqual([]); expect(fresh.snapshot().virtual).toHaveLength(1);
});
it.each(['namespace', 'path', 'attributes', 'plugin-data'] as const)('preserves normal heartbeat fallback but withholds observation for unexpected %s', async kind => {
  const session = new ArtifactWitnessSession(), f = setup(session);
  const result = await f.load(kind === 'namespace' ? { namespace: 'unknown' } : kind === 'path' ? { path: 'unknown' }
    : kind === 'attributes' ? { with: { type: 'json' } } : { pluginData: {} });
  expect(result?.loader).toBe('js'); expect(result?.contents).toBeTypeOf('string'); f.finish();
  expect(session.snapshot().virtual).toEqual([]); expect(session.snapshot().ineligible).toContain('plugin-unclosed');
});
it('captures intent values before registration and refuses unknown namespace metadata', async () => {
  const session = new ArtifactWitnessSession(), row = { ...workflowHeartbeatInputIntent() }, f = setup(session, [row]);
  row.digest = 'a'.repeat(64); await f.load(); f.finish(); expect(session.snapshot().ineligible).toEqual([]);
  f.metafile.inputs['unknown:module'] = { bytes: 0, imports: [] }; f.finish();
  expect(session.snapshot().ineligible).toContain('plugin-unclosed');
});
it('round-trips canonical plugin DATA without invoking object/array toJSON hooks', () => {
  const intent = workflowHeartbeatInputIntent(), frame = required(decode(intent.label));
  expect(encode(frame)).toBe(intent.label); expect(Object.isFrozen(frame)).toBe(true);
  const object = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON'), array = Object.getOwnPropertyDescriptor(Array.prototype, 'toJSON');
  let calls = 0; const deny = () => { calls++; throw Error('NEUTRAL_TOJSON'); };
  try {
    Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, get: deny }); Object.defineProperty(Array.prototype, 'toJSON', { configurable: true, get: deny });
    expect(decode(required(encode(frame)))).toEqual(frame); expect(calls).toBe(0);
  } finally {
    if (object) Object.defineProperty(Object.prototype, 'toJSON', object); else Reflect.deleteProperty(Object.prototype, 'toJSON');
    if (array) Object.defineProperty(Array.prototype, 'toJSON', array); else Reflect.deleteProperty(Array.prototype, 'toJSON');
  }
});
it.each(['file', 'absolute', 'parent', 'colon', 'backslash', 'loader', 'size', 'noncanonical'] as const)('refuses malformed %s plugin DATA', kind => {
  const frame = required(decode(workflowHeartbeatInputIntent().label));
  const changed = kind === 'file' ? { ...frame, namespace: 'file' } : kind === 'absolute' ? { ...frame, path: '/module' }
    : kind === 'parent' ? { ...frame, path: 'a/../module' } : kind === 'colon' ? { ...frame, path: 'a:module' }
      : kind === 'backslash' ? { ...frame, path: 'a\\module' } : kind === 'size' ? { ...frame, bytes: 256 * 1024 * 1024 + 1 } : frame;
  if (kind === 'loader') expect(decode(workflowHeartbeatInputIntent().label.replace('"js",', '"binary",'))).toBeUndefined();
  else if (kind === 'noncanonical') expect(decode(workflowHeartbeatInputIntent().label.replace(/,(\d+)\]$/u, ',$1.0]'))).toBeUndefined();
  else expect(encode(changed)).toBeUndefined();
});
