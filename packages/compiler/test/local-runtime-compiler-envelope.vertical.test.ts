// Pure DTO/hash work only: no filesystem, hooks, resolver, child or authority.
import { afterEach, expect, it, vi } from 'vitest';
import * as digests from '../src/pipeline/local-runtime-value-digest.js';
import { snapshotLocalDevRuntimeFootprint } from '../src/pipeline/local-dev-runtime-footprint-data.js';
import { localRuntimeCompilerWarmEnvelopeMatches, snapshotLocalRuntimeCompilerEmissionDescriptor } from '../src/pipeline/local-runtime-compiler-process.js';

const hash = `sha256:${'a'.repeat(64)}`;
const input = () => ({ entrypoint: '/neutral/application.ts', compositionName: 'composition', profile: 'neutral', outDir: '/neutral/cold',
  sourceBundleDigest: hash, graphDigest: hash, sourcePlanDigest: hash, requirementsDigest: hash, expectedRuntimeSourceIdentity: hash,
  retainedOutputBudgetBytes: 700 * 1024 * 1024, configurationEnvironment: { NEUTRAL: 'before' }, privateConfiguration: [{ nested: ['before'] }], privateCredentialMetadata: [] });
const footprint = () => ({ state: 'complete', sourceBundleDigest: hash, bundleURL: 'file:///neutral/bundle.mjs', roots: ['/neutral'],
  baseline: { tuple: 'neutral-Node22', imports: [], files: [] }, resolutions: [{ query: 'neutral', outcome: 'neutral' }], hostEntrypoint: '/neutral/compiler.mjs' });
function previous(coldValue: unknown, warmValue: unknown, footprintValue?: unknown) {
  const cold = snapshotLocalRuntimeCompilerEmissionDescriptor(coldValue), warm = snapshotLocalRuntimeCompilerEmissionDescriptor(warmValue);
  const data = footprintValue === undefined ? undefined : snapshotLocalDevRuntimeFootprint(footprintValue);
  if (!!cold.captureRuntimeFootprint !== !!data) return false;
  const { outDir: coldDirectory, captureRuntimeFootprint, ...coldEnvelope } = cold;
  const { outDir: warmDirectory, ...warmEnvelope } = warm; void coldDirectory; void warmDirectory; void captureRuntimeFootprint;
  return digests.digestLocalRuntimeValue({ ...coldEnvelope, ...(data ? { runtimeFootprintBaseline: data } : {}) }) === digests.digestLocalRuntimeValue(warmEnvelope);
}
afterEach(() => { vi.restoreAllMocks(); });

it.each([undefined, { state: 'unavailable', check: 'unobserved' }, footprint()])('keeps the exact previous transition semantics for %j', data => {
  const cold = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...input(), ...(data ? { captureRuntimeFootprint: true } : {}) });
  const warm = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...input(), outDir: '/neutral/warm', ...(data ? { runtimeFootprintBaseline: data } : {}) });
  for (const changed of [warm, { ...warm, outDir: '/neutral/another' }, { ...warm, compositionName: 'different' },
    { ...warm, profile: 'different' }, { ...warm, entrypoint: '/neutral/other.ts' }, { ...warm, sourceBundleDigest: hash.replaceAll('a', 'b') },
    { ...warm, graphDigest: hash.replaceAll('a', 'b') }, { ...warm, sourcePlanDigest: hash.replaceAll('a', 'b') },
    { ...warm, requirementsDigest: hash.replaceAll('a', 'b') }, { ...warm, expectedRuntimeSourceIdentity: hash.replaceAll('a', 'b') },
    { ...warm, configurationEnvironment: { NEUTRAL: 'after' } }, { ...warm, privateConfiguration: [{ nested: ['after'] }] },
    { ...warm, privateCredentialMetadata: [{ different: true }] }, { ...warm, retainedOutputBudgetBytes: 1 },
    { ...warm, localResourceAuthorityModule: '/neutral/authority.js' }]) {
    // Some malformed source/footprint pairs must still refuse, not become false.
    const outcome = (use: () => boolean) => { try { return { value: use() }; } catch (cause) { if (!(cause instanceof Error)) throw cause; return { error: cause.message }; } };
    expect(outcome(() => localRuntimeCompilerWarmEnvelopeMatches(cold, changed, data))).toEqual(outcome(() => previous(cold, changed, data)));
  }
  expect(localRuntimeCompilerWarmEnvelopeMatches(cold, warm, data)).toBe(true);
  expect(localRuntimeCompilerWarmEnvelopeMatches(cold, warm, data)).toBe(true);
  expect(localRuntimeCompilerWarmEnvelopeMatches(cold, warm, data ? undefined : footprint())).toBe(false);
});

it('memoizes exact immutable DATA only and still detects mutable/frozen caller changes', () => {
  const data = snapshotLocalDevRuntimeFootprint(footprint());
  const cold = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...input(), captureRuntimeFootprint: true });
  const warm = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...input(), outDir: '/neutral/warm', runtimeFootprintBaseline: data });
  const digest = vi.spyOn(digests, 'digestLocalRuntimeValue');
  expect(localRuntimeCompilerWarmEnvelopeMatches(cold, warm, data)).toBe(true);
  expect(digest).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 8; i++) expect(localRuntimeCompilerWarmEnvelopeMatches(cold, warm, data)).toBe(true);
  expect(digest).toHaveBeenCalledTimes(2);
  const caller = Object.freeze({ ...warm, configurationEnvironment: { NEUTRAL: 'before' } });
  expect(localRuntimeCompilerWarmEnvelopeMatches(cold, caller, data)).toBe(true);
  caller.configurationEnvironment.NEUTRAL = 'changed';
  expect(localRuntimeCompilerWarmEnvelopeMatches(cold, caller, data)).toBe(false);
  const clone = JSON.parse(JSON.stringify(data));
  expect(localRuntimeCompilerWarmEnvelopeMatches(cold, warm, clone)).toBe(true);
  clone.resolutions[0].outcome = 'changed';
  expect(localRuntimeCompilerWarmEnvelopeMatches(cold, warm, clone)).toBe(false);
  expect(localRuntimeCompilerWarmEnvelopeMatches(cold, warm, data)).toBe(true);
});

it('returns only its own recursively frozen footprint snapshots and never promotes caller freezing or traps', () => {
  const original = footprint(), owned = snapshotLocalDevRuntimeFootprint(original);
  expect(owned).not.toBe(original); expect(snapshotLocalDevRuntimeFootprint(owned)).toBe(owned);
  expect(Object.isFrozen(owned)).toBe(true);
  if (owned.state !== 'complete') throw Error('NEUTRAL_COMPLETE_REQUIRED');
  expect(Object.isFrozen(owned.baseline)).toBe(true); expect(Object.isFrozen(owned.resolutions[0])).toBe(true);
  expect(Reflect.set(owned.resolutions[0] ?? {}, 'outcome', 'corrupt')).toBe(false);
  const originalRow = original.resolutions[0]; if (!originalRow) throw Error('NEUTRAL_RESOLUTION_REQUIRED');
  originalRow.outcome = 'changed';
  expect(owned.resolutions[0]?.outcome).toBe('neutral');
  const shallow = Object.freeze(footprint()), copied = snapshotLocalDevRuntimeFootprint(shallow);
  expect(copied).not.toBe(shallow);
  const shallowRow = shallow.resolutions[0]; if (!shallowRow) throw Error('NEUTRAL_RESOLUTION_REQUIRED');
  shallowRow.outcome = 'changed';
  expect(snapshotLocalDevRuntimeFootprint(shallow)).not.toEqual(copied);
  let traps = 0;
  for (const bad of [new Proxy(owned, { get() { traps++; throw Error('PRIVATE'); } }),
    Object.defineProperty({ ...owned }, 'state', { enumerable: true, get() { traps++; throw Error('PRIVATE'); } })]) {
    expect(() => snapshotLocalDevRuntimeFootprint(bad)).toThrow('FOOTPRINT_INVALID');
  }
  expect(traps).toBe(0);
});

it('keeps baseline-scale pure metadata comparisons identical on repeated use', () => {
  const source = { ...footprint(), resolutions: Array.from({ length: 4252 }, (_, index) => ({ query: `query:${index}:${'q'.repeat(190)}`, outcome: `outcome:${index}:${'o'.repeat(190)}` })) };
  const data = snapshotLocalDevRuntimeFootprint(source);
  const cold = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...input(), captureRuntimeFootprint: true });
  const warm = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...input(), outDir: '/neutral/warm', runtimeFootprintBaseline: data });
  expect(localRuntimeCompilerWarmEnvelopeMatches(cold, warm, data)).toBe(true); // Exclude first-cache population.
  let previousMs = 0, repeatedMs = 0;
  for (let index = 0; index < 8; index++) {
    const first = performance.now(); expect(previous(cold, warm, data)).toBe(true); previousMs += performance.now() - first;
    const second = performance.now(); expect(localRuntimeCompilerWarmEnvelopeMatches(cold, warm, data)).toBe(true); repeatedMs += performance.now() - second;
  }
  console.info(JSON.stringify({ scope: 'pure-in-process-synthetic-envelope-not-native-SLI', comparisons: 8, resolutions: source.resolutions.length,
    encodedBytes: Buffer.byteLength(JSON.stringify(data)), previousMs, repeatedMs, initialCachePopulationExcluded: true, filesystemProofsSelected: false }));
});
