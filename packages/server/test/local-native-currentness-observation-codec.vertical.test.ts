// SOURCE-only codec and parent observation composition; no Worker or SDK.
import { expect, it } from 'vitest';
import { chmod, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompilationObservation, recordLocalCompiledGenerationCacheDecision, recordLocalRuntimeGenerationRetentionObservation, type CompilationObservation } from '../../compiler/src/pipeline/compilation-observation.js';
import { readLocalRuntimeCompilerObservation } from '../../compiler/src/pipeline/local-runtime-compiler-process.js';
import { createLocalNativeAdmissionObservationWriter, encodeLocalNativeAdmissionObservation } from '../src/local-native-admission-observation-writer.js';

it('keeps the compiled generation cache decisions in the durable Local observation', async () => {
  const progress = createCompilationObservation();
  const decisions = ['compile-cache-hit', 'compile-cache-miss', 'compile-cache-disabled',
    'LOCAL_COMPILE_CACHE_ENTRY_CORRUPT', 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED',
    'LOCAL_COMPILE_CACHE_NONDETERMINISTIC', 'LOCAL_COMPILE_CACHE_UNAVAILABLE'] as const;
  await progress.run(async () => {
    for (const decision of decisions) recordLocalCompiledGenerationCacheDecision(decision);
  });
  const { observation } = JSON.parse(encodeLocalNativeAdmissionObservation(progress.snapshot(), 1));
  expect(observation.phases).toHaveLength(decisions.length);
  for (const phase of decisions) expect(observation.phases).toContainEqual(expect.objectContaining({ phase, calls: 1 }));
});

const base: NonNullable<CompilationObservation['generationRetention']> = {
  state: 'open', allocatedGenerations: 1, completedGenerations: 1, chargedBytes: 8, activePins: 0,
  maximumGenerations: 2, maximumStoredBytes: 1024, maximumPins: 1, generationCountRefusals: 0,
  storedBytesRefusals: 0, inventoryRefusals: 0, pinRefusals: 0, releasedPins: 0, inventoryCurrentnessRefusals: 1,
};
const details: NonNullable<NonNullable<CompilationObservation['generationRetention']>['lastInventoryCurrentnessRefusal']>[] = [
  { phase: 'directory-before' }, { phase: 'directory-after' }, { phase: 'inventory-observation' },
  { phase: 'inventory-observation', budget: { limit: 'entries', observed: 3, maximum: 2 } },
  { phase: 'inventory-compare', digestMatches: false, logicalBytesMatch: true },
  { phase: 'inventory-compare', digestMatches: false, logicalBytesMatch: false },
  { phase: 'inventory-compare', digestMatches: false, logicalBytesMatch: false,
    changes: { addedFiles: 2, removedFiles: 1, changedFiles: 1, addedDirectories: 2, removedDirectories: 1, changedDirectories: 1,
      familyMask: 5507, logicalBytesDirection: 'increase' } },
  { phase: 'inventory-compare', digestMatches: false, logicalBytesMatch: true,
    changes: { addedFiles: 0, removedFiles: 0, changedFiles: 1, addedDirectories: 0, removedDirectories: 0, changedDirectories: 0,
      familyMask: 4096, logicalBytesDirection: 'same' } },
];
it.each(details)('round-trips a complete parent reproof sample through the actual strict encoder', async detail => {
  const progress = createCompilationObservation();
  await progress.run(async () => { recordLocalRuntimeGenerationRetentionObservation({ ...base, lastInventoryCurrentnessRefusal: detail }); });
  const text = encodeLocalNativeAdmissionObservation(progress.snapshot(), 1), decoded = JSON.parse(text);
  expect(decoded.observation.generationRetention).toEqual({ ...base, lastInventoryCurrentnessRefusal: detail });
  expect(text).not.toContain('sha256:');
  // The unchanged strict child decoder does not gain parent diagnostic rights.
  expect(readLocalRuntimeCompilerObservation({ kind: 'compilation', observation: progress.snapshot() })).toBeUndefined();
});
it('rejects malformed comparison counts and private fields in both parent capture and the actual strict encoder', async () => {
  let reads = 0;
  const changes = { addedFiles: 1, removedFiles: 0, changedFiles: 0, addedDirectories: 0, removedDirectories: 0, changedDirectories: 0,
    familyMask: 128, logicalBytesDirection: 'increase' };
  for (const bad of [{ ...changes, familyMask: 8192 }, { ...changes, familyMask: 0 }, { ...changes, addedFiles: -1 },
    { ...changes, addedFiles: 0.5 }, { ...changes, addedFiles: 0 }, { ...changes, logicalBytesDirection: 'same' },
    { ...changes, path: '/NEUTRAL_PRIVATE_SENTINEL' },
    { ...changes, get familyMask() { reads++; throw new Error('NEUTRAL_GETTER'); } },
    new Proxy({}, { ownKeys() { reads++; throw new Error('NEUTRAL_PROXY'); } })]) {
    const progress = createCompilationObservation(), detail = { phase: 'inventory-compare', digestMatches: false, logicalBytesMatch: false, changes: bad };
    await progress.run(async () => { Reflect.apply(recordLocalRuntimeGenerationRetentionObservation, undefined,
      [{ ...base, lastInventoryCurrentnessRefusal: detail }]); });
    expect(progress.snapshot().generationRetention).toBeUndefined();
    expect(() => encodeLocalNativeAdmissionObservation({ ...progress.snapshot(), generationRetention: { ...base, lastInventoryCurrentnessRefusal: detail } }, 1))
      .toThrow('INVALID_OBSERVATION');
  }
  expect(reads).toBe(0);
});

it('durably retains the same closed change summary through parent capture, encoding and the existing private writer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-currentness-counts-')); await chmod(root, 0o700);
  const writer = await createLocalNativeAdmissionObservationWriter(root, 'admission', 5_000), progress = createCompilationObservation();
  const detail = { phase: 'inventory-compare', digestMatches: false, logicalBytesMatch: false,
    changes: { addedFiles: 1, removedFiles: 0, changedFiles: 0, addedDirectories: 0, removedDirectories: 0, changedDirectories: 0,
      familyMask: 128, logicalBytesDirection: 'increase' } };
  try {
    await progress.run(async () => { Reflect.apply(recordLocalRuntimeGenerationRetentionObservation, undefined,
      [{ ...base, lastInventoryCurrentnessRefusal: detail }]); });
    writer.capture(progress.snapshot()); await writer.close();
    const parent = join(root, 'owner-diagnostics', 'admission-observations');
    const names = (await readdir(parent)).filter(name => name !== '.retention-slots'); expect(names).toHaveLength(1);
    const text = await readFile(join(parent, names[0] ?? '', 'latest.json'), 'utf8');
    expect(JSON.parse(text).observation.generationRetention.lastInventoryCurrentnessRefusal).toEqual(detail);
    expect(text).not.toMatch(/NEUTRAL|sha256:/u);
  } finally { await writer.close(); await rm(root, { recursive: true, force: true }); }
}, 15_000);
it('refuses malformed details and accessors instead of producing a passing encoding', () => {
  let reads = 0; const snapshot = createCompilationObservation().snapshot();
  for (const detail of [
    { phase: 'inventory-compare', digestMatches: true, logicalBytesMatch: true },
    { phase: 'directory-after', path: '/NEUTRAL_PRIVATE_SENTINEL' },
    { phase: 'inventory-observation', budget: { limit: 'bytes', observed: 2, maximum: 2 } },
    { get phase() { reads++; throw new Error('NEUTRAL_GETTER'); } },
    new Proxy({}, { ownKeys() { reads++; throw new Error('NEUTRAL_PROXY'); } })]) {
    expect(() => encodeLocalNativeAdmissionObservation({ ...snapshot, generationRetention: { ...base, lastInventoryCurrentnessRefusal: detail } }, 1)).toThrow('INVALID_OBSERVATION');
  }
  expect(() => encodeLocalNativeAdmissionObservation({ ...snapshot, generationRetention: { ...base, inventoryCurrentnessRefusals: 0,
    lastInventoryCurrentnessRefusal: { phase: 'directory-before' } } }, 1)).toThrow('INVALID_OBSERVATION');
  expect(reads).toBe(0);
});
