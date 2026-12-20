import {snapshotCompilerModuleRootRefusal} from '../src/bundling/compiler-module-root-refusal.js';
import { afterEach, expect, it, vi } from 'vitest';
import { type CompilationObservation, type CompilationPhase, createCompilationObservation, observeCompilationPhase, observeCompilationSync, recordCompilerProcessObservation, recordLocalRuntimeGenerationRetentionObservation, recordLocalRuntimeRootReferenceObservation } from '../src/pipeline/compilation-observation.js';

function latch() {
  let release: () => void = () => { throw new Error('UNINITIALIZED_NEUTRAL_LATCH'); };
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}
function phase(snapshot: CompilationObservation, name: CompilationPhase) {
  const entry = snapshot.phases.find(value => value.phase === name);
  if (!entry) throw new Error('Missing expected neutral observation phase: ' + name);
  return entry;
}
function controlledBoundaries() {
  let clock = 0, level = 10;
  const usage = process.resourceUsage();
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(process, 'memoryUsage').mockImplementation(() => ({ rss: level, heapUsed: level - 1,
    heapTotal: level + 4, external: 2, arrayBuffers: 1 }));
  vi.spyOn(process, 'resourceUsage').mockImplementation(() => ({ ...usage, maxRSS: level }));
  return { advance(value: number, memory: number) { clock = value; level = memory; } };
}
afterEach(() => { vi.restoreAllMocks(); });

it('observes nested concurrent phases with inclusive durations and bounded boundary memory', async () => {
  const boundary = controlledBoundaries(), firstGate = latch(), secondGate = latch();
  const observation = createCompilationObservation();
  const children: { first?: Promise<string>; second?: Promise<string> } = {};
  const result = observation.run(() => observeCompilationPhase('issuer', async () => {
    boundary.advance(10, 20);
    children.first = observeCompilationPhase('bundling', async () => {
      await firstGate.wait;
      boundary.advance(40, 40);
      return 'FIRST_RESULT_NOT_OBSERVED';
    });
    boundary.advance(20, 30);
    children.second = observeCompilationPhase('bundling', async () => {
      await secondGate.wait;
      boundary.advance(60, 50);
      return 'SECOND_RESULT_NOT_OBSERVED';
    });
    return Promise.all([children.first, children.second]);
  }));
  try {
    const active = observation.snapshot();
    expect(active.state).toBe('active');
    expect(active.elapsedMs).toBe(20);
    expect(phase(active, 'issuer')).toMatchObject({ calls: 1, active: 1, failures: 0, inclusiveMs: 0, firstStartedMs: 0 });
    expect(phase(active, 'bundling')).toMatchObject({ calls: 2, active: 2, failures: 0, inclusiveMs: 0, firstStartedMs: 10 });
    expect(phase(active, 'bundling').maximumBoundaryMemory?.rssBytes).toBe(30);
    firstGate.release();
    if (!children.first) throw new Error('Missing neutral first phase promise');
    expect(await children.first).toBe('FIRST_RESULT_NOT_OBSERVED');
    const partial = observation.snapshot();
    expect(phase(partial, 'bundling')).toMatchObject({ calls: 2, active: 1, inclusiveMs: 30, lastFinishedMs: 40 });
    secondGate.release();
    expect(await result).toEqual(['FIRST_RESULT_NOT_OBSERVED', 'SECOND_RESULT_NOT_OBSERVED']);
    const complete = observation.snapshot();
    expect(complete.state).toBe('complete');
    expect(complete.elapsedMs).toBe(60);
    expect(phase(complete, 'issuer')).toMatchObject({ calls: 1, active: 0, failures: 0, inclusiveMs: 60, lastFinishedMs: 60 });
    expect(phase(complete, 'bundling')).toMatchObject({ calls: 2, active: 0, failures: 0, inclusiveMs: 70, firstStartedMs: 10, lastFinishedMs: 60 });
    expect(phase(complete, 'bundling').maximumBoundaryMemory).toEqual({ rssBytes: 50, heapUsedBytes: 49,
      heapTotalBytes: 54, externalBytes: 2, arrayBufferBytes: 1, maximumRssKiB: 50 });
    // Inclusive overlap deliberately exceeds wall time; it is not exclusive attribution.
    expect(phase(complete, 'bundling').inclusiveMs).toBeGreaterThan(complete.elapsedMs);
    expect(Object.isFrozen(complete)).toBe(true);
    expect(Object.isFrozen(complete.phases)).toBe(true);
    expect(Object.isFrozen(phase(complete, 'bundling'))).toBe(true);
    boundary.advance(90, 25);
    expect(observation.snapshot().elapsedMs).toBe(60);
    expect(phase(observation.snapshot(), 'bundling').maximumBoundaryMemory?.rssBytes).toBe(50);
  } finally {
    firstGate.release(); secondGate.release();
    await result.catch(() => undefined);
  }
});

it.each(['sync', 'rejected'])('preserves exact %s error identity and excludes error/path/env data', async mode => {
  controlledBoundaries();
  const error = new Error('PRIVATE_ERROR_SENTINEL /private/source-sentinel TOKEN_ENV_SENTINEL');
  Object.defineProperty(error, 'privateValue', { get() { throw new Error('ERROR_GETTER_MUST_NOT_BE_READ'); } });
  const observation = createCompilationObservation();
  const work = observation.run(() => observeCompilationPhase('compile-emit', () => {
    if (mode === 'sync') throw error;
    return Promise.reject(error);
  }));
  await expect(work).rejects.toBe(error);
  const snapshot = observation.snapshot();
  expect(snapshot.state).toBe('failed');
  expect(phase(snapshot, 'compile-emit')).toMatchObject({ calls: 1, active: 0, failures: 1 });
  const json = JSON.stringify(snapshot);
  for (const sentinel of ['PRIVATE_ERROR_SENTINEL', '/private/source-sentinel', 'TOKEN_ENV_SENTINEL', 'privateValue']) expect(json).not.toContain(sentinel);
});

it.each([undefined, null, false, 0])('preserves a falsy rejection without changing observation semantics: %s', async cause => {
  controlledBoundaries();
  const observation = createCompilationObservation();
  await expect(observation.run(() => observeCompilationPhase('lowering', () => Promise.reject(cause)))).rejects.toBe(cause);
  expect(observation.snapshot().state).toBe('failed');
  expect(phase(observation.snapshot(), 'lowering')).toMatchObject({ calls: 1, failures: 1, active: 0 });
});

it('passes callback results through and treats unknown phases and absent scopes as no-op observations', async () => {
  controlledBoundaries();
  const result = Object.freeze({ source: 'PRIVATE_SOURCE_SENTINEL', path: '/private/result-sentinel', env: 'PRIVATE_ENV_SENTINEL' });
  expect(await observeCompilationPhase('issuer', async () => result)).toBe(result);
  const observation = createCompilationObservation();
  // typecast: Deliberately invalid phase tests the runtime no-op guard; it grants no phase vocabulary or compiler authority.
  const unknown = 'PRIVATE_PHASE_SENTINEL /private/phase-sentinel ENV_PHASE_SENTINEL' as CompilationPhase;
  await expect(observation.run(() => observeCompilationPhase(unknown, async () => result))).resolves.toBe(result);
  expect(observation.snapshot().phases).toEqual([]);
  for (const sentinel of ['PRIVATE_SOURCE_SENTINEL', '/private/result-sentinel', 'PRIVATE_ENV_SENTINEL', 'PRIVATE_PHASE_SENTINEL', '/private/phase-sentinel', 'ENV_PHASE_SENTINEL']) {
    expect(JSON.stringify(observation.snapshot())).not.toContain(sentinel);
  }
});

it('bounds rows to the exercised closed phases despite repeated calls and unknown labels', async () => {
  controlledBoundaries();
  const names: readonly CompilationPhase[] = ['issuer', 'discovery', 'source-inventory', 'compile-emit', 'bundling', 'preflight',
    'artifact-inventory', 'launch-proof', 'lowering', 'cache-revalidation', 'cache-hit', 'cache-miss', 'refresh', 'apply-readiness', 'ready-commit', 'artifact-emission', 'emit-agents', 'emit-http', 'emit-migrations', 'emit-mcp', 'emit-processors', 'emit-jobs', 'emit-managed-models', 'emit-lakehouse', 'emit-workflows', 'emit-reactive', 'emit-host', 'retained-packing', 'artifact-storage', 'discovery-evaluation', 'callback-preparation', 'callback-preparation-build', 'callback-preparation-unclosed', 'compiler-unit-proof', 'compiler-unit-layout', 'compiler-unit-files'];
  const observation = createCompilationObservation();
  await observation.run(async () => {
    for (let index = 0; index < 2; index++) for (const name of names) await observeCompilationPhase(name, async () => index);
    for (let index = 0; index < 100; index++) {
      // typecast: Unknown runtime labels must never allocate new rows or enter snapshots.
      const invalid = 'PRIVATE_UNKNOWN_PHASE_' + index as CompilationPhase;
      await observeCompilationPhase(invalid, async () => index);
    }
  });
  const snapshot = observation.snapshot();
  expect(snapshot.phases.map(value => value.phase)).toEqual(names);
  expect(snapshot.phases).toHaveLength(36);
  expect(snapshot.phases.every(value => value.calls === 2 && value.active === 0 && value.failures === 0)).toBe(true);
  expect(JSON.stringify(snapshot)).not.toContain('PRIVATE_UNKNOWN_PHASE_');
});

it('isolates concurrent scopes across latched await boundaries', async () => {
  controlledBoundaries();
  const first = createCompilationObservation(), second = createCompilationObservation(), firstGate = latch(), secondGate = latch();
  const firstWork = first.run(async () => {
    await observeCompilationPhase('discovery', () => firstGate.wait);
    return observeCompilationPhase('lowering', async () => 'FIRST_SCOPE_RESULT');
  });
  const secondWork = second.run(() => observeCompilationPhase('preflight', async () => { await secondGate.wait; return 'SECOND_SCOPE_RESULT'; }));
  try {
    expect(first.snapshot().phases.map(value => value.phase)).toEqual(['discovery']);
    expect(second.snapshot().phases.map(value => value.phase)).toEqual(['preflight']);
    expect(phase(first.snapshot(), 'discovery').active).toBe(1);
    expect(phase(second.snapshot(), 'preflight').active).toBe(1);
    firstGate.release();
    expect(await firstWork).toBe('FIRST_SCOPE_RESULT');
    expect(first.snapshot().state).toBe('complete');
    expect(first.snapshot().phases.map(value => value.phase)).toEqual(['discovery', 'lowering']);
    expect(second.snapshot().state).toBe('active');
    expect(phase(second.snapshot(), 'preflight').active).toBe(1);
    secondGate.release();
    expect(await secondWork).toBe('SECOND_SCOPE_RESULT');
    expect(second.snapshot().state).toBe('complete');
    expect(second.snapshot().phases.map(value => value.phase)).toEqual(['preflight']);
  } finally {
    firstGate.release(); secondGate.release();
    await Promise.allSettled([firstWork, secondWork]);
  }
});

it('does not mutate a closed scope when inherited descendants finish or reject later', async () => {
  controlledBoundaries();
  const observation = createCompilationObservation(), gate = latch();
  const lateError = new Error('PRIVATE_LATE_ERROR_SENTINEL');
  const child: { work?: Promise<never> } = {};
  await observation.run(async () => {
    child.work = observeCompilationPhase('preflight', async () => {
      await gate.wait;
      await observeCompilationPhase('lowering', async () => 'PRIVATE_LATE_RESULT_SENTINEL');
      throw lateError;
    });
    void child.work.catch(() => undefined);
    return 'OWNER_FINISHED';
  });
  const before = observation.snapshot();
  expect(before.state).toBe('complete');
  expect(phase(before, 'preflight')).toMatchObject({ calls: 1, active: 1, failures: 0 });
  const work = child.work;
  if (!work) throw new Error('Missing latched neutral descendant');
  gate.release();
  await expect(work).rejects.toBe(lateError);
  const after = observation.snapshot();
  expect(after.state).toBe('complete');
  expect(after.elapsedMs).toBe(before.elapsedMs);
  expect(after.phases).toEqual(before.phases);
  expect(JSON.stringify(after)).not.toContain('PRIVATE_LATE');
});

it('keeps callback success and original failures when memory collection is unavailable', async () => {
  vi.spyOn(process, 'memoryUsage').mockImplementation(() => { throw new Error('PRIVATE_MEMORY_ERROR_SENTINEL'); });
  const success = createCompilationObservation();
  await expect(success.run(() => observeCompilationPhase('issuer', async () => 17))).resolves.toBe(17);
  expect(success.snapshot().memory).toBeUndefined();
  expect(phase(success.snapshot(), 'issuer').maximumBoundaryMemory).toBeUndefined();
  const error = new Error('PRIVATE_ORIGINAL_FAILURE_SENTINEL'), failed = createCompilationObservation();
  await expect(failed.run(() => observeCompilationPhase('issuer', () => Promise.reject(error)))).rejects.toBe(error);
  expect(failed.snapshot().state).toBe('failed');
  expect(phase(failed.snapshot(), 'issuer')).toMatchObject({ failures: 1, active: 0 });
  expect(JSON.stringify(failed.snapshot())).not.toContain('PRIVATE_');
});


it('publishes active phase and terminal numeric snapshots without replacing a result or failure', async () => {
  const snapshots: CompilationObservation[] = [];
  const observation = createCompilationObservation({ onSnapshot(value) { snapshots.push(value); if (value.state === 'complete') throw new Error('PRIVATE_SINK_FAILURE'); } });
  const value = {};
  expect(await observation.run(() => observeCompilationPhase('bundling', async () => value))).toBe(value);
  expect(snapshots.some(value => value.state === 'active' && value.phases.some(row => row.phase === 'bundling' && row.active === 1))).toBe(true);
  expect(snapshots.at(-1)?.state).toBe('complete');
  expect(JSON.stringify(snapshots)).not.toContain('PRIVATE_SINK_FAILURE');
  const error = new Error('PRIVATE_COMPILER_FAILURE');
  const failed = createCompilationObservation({ onSnapshot() { throw new Error('PRIVATE_OBSERVER_FAILURE'); } });
  await expect(failed.run(async () => { throw error; })).rejects.toBe(error);
  expect(failed.snapshot().state).toBe('failed');
});

it('keeps child memory separate and stores bounded per-bundle durations with no source paths', async () => {
  const boundary = controlledBoundaries(), observation = createCompilationObservation();
  await observation.run(async () => {
    boundary.advance(1, 20);
    recordCompilerProcessObservation({ kind: 'compilation', observation: { apiVersion: 'archimancy.compilationObservation/v1alpha1', state: 'active', elapsedMs: 3,
      process: { mainThread: true, threadId: 0 }, memory: { rssBytes: 900, heapUsedBytes: 800, heapTotalBytes: 850, externalBytes: 5, arrayBufferBytes: 2, maximumRssKiB: 901 }, phases: [] } });
    for (let index = 0; index < 260; index++) recordCompilerProcessObservation({ kind: 'bundling', index, entryCount: 1, outputPathDigest: 'sha256:' + 'a'.repeat(64), durationMs: index });
  });
  const snapshot = observation.snapshot();
  expect(snapshot.memory?.rssBytes).toBe(20); expect(snapshot.compilerProcess?.observation?.memory?.rssBytes).toBe(900);
  expect(snapshot.compilerProcess?.bundling).toHaveLength(256);
  expect(snapshot.compilerProcess?.bundling[255]?.durationMs).toBe(255);
  expect(Object.isFrozen(snapshot.compilerProcess?.bundling)).toBe(true);
});

it('drops malformed storage diagnostics without invoking accessors or replacing compiler outcomes', async () => {
  const observation = createCompilationObservation(); let reads = 0;
  const good = { state: 'open' as const, allocatedGenerations: 0, completedGenerations: 0, chargedBytes: 0, activePins: 0,
    maximumGenerations: 1, maximumStoredBytes: 4096, maximumPins: 1, generationCountRefusals: 0, storedBytesRefusals: 0,
    inventoryRefusals: 0, pinRefusals: 0, releasedPins: 0 }; // typecast: Fixed diagnostic state only.
  const value = {};
  expect(await observation.run(async () => {
    recordLocalRuntimeGenerationRetentionObservation(good);
    recordLocalRuntimeGenerationRetentionObservation({ ...good, get chargedBytes(): number { reads++; throw new Error('PRIVATE_DIAGNOSTIC'); } });
    recordLocalRuntimeGenerationRetentionObservation({ ...good, activePins: NaN });
    return value;
  })).toBe(value);
  expect(reads).toBe(0); expect(observation.snapshot().generationRetention).toEqual(good);
  expect(Object.isFrozen(observation.snapshot().generationRetention)).toBe(true);
});

it('keeps root fallback diagnostics bounded and ignores malformed/accessor values without affecting the result', async () => {
  const observation = createCompilationObservation(); let reads = 0;
  const good = { state: 'open' as const, boundRoots: 2, pendingPreparations: 1, servingRoots: 1, retiredRoots: 4,
    pinCapFallbacks: 1, candidateCapFallbacks: 0, lastCleanFallback: 'pin-capacity' as const }; // typecast: Closed neutral diagnostic classes.
  const value = {};
  expect(await observation.run(async () => {
    recordLocalRuntimeRootReferenceObservation(good);
    recordLocalRuntimeRootReferenceObservation({ ...good, get boundRoots(): number { reads++; throw Error('NO_ACCESSOR_READ'); } });
    recordLocalRuntimeRootReferenceObservation({ ...good, servingRoots: 2 });
    recordLocalRuntimeRootReferenceObservation({ ...good, pinCapFallbacks: NaN });
    Reflect.apply(recordLocalRuntimeRootReferenceObservation, undefined, [{ ...good, lastCleanFallback: 'PRIVATE_UNKNOWN_CLASS' }]);
    Reflect.apply(recordLocalRuntimeRootReferenceObservation, undefined, [{ ...good, path: '/PRIVATE_ROOT_SENTINEL' }]);
    return value;
  })).toBe(value);
  expect(reads).toBe(0); expect(observation.snapshot().generationRoots).toEqual(good);
  expect(Object.isFrozen(observation.snapshot().generationRoots)).toBe(true);
});


it('records inclusive process CPU for nested async/sync phases without treating wall wait as CPU', async () => {
  const boundary = controlledBoundaries();
  let usage = { user: 1000, system: 2000 };
  vi.spyOn(process, 'cpuUsage').mockImplementation(() => ({ ...usage }));
  const observation = createCompilationObservation();
  await observation.run(() => observeCompilationPhase('compile-emit', async () => {
    boundary.advance(1000, 10); // Deliberate wall-only wait: no CPU increments.
    observeCompilationSync('callback-preparation', () => { usage = { user: 6000, system: 4000 }; });
    usage = { user: 9000, system: 5000 };
  }));
  const result = observation.snapshot();
  expect(phase(result, 'compile-emit').inclusiveMs).toBe(1000);
  expect(phase(result, 'compile-emit').processCpu).toEqual({ userMs: 8, systemMs: 3, measuredCalls: 1, unavailableCalls: 0 });
  expect(phase(result, 'callback-preparation').processCpu).toEqual({ userMs: 5, systemMs: 2, measuredCalls: 1, unavailableCalls: 0 });
  expect(Object.isFrozen(phase(result, 'compile-emit').processCpu)).toBe(true);
});

it('counts missing/regressing CPU boundaries and preserves exact falsy failures', async () => {
  controlledBoundaries();
  const sampled = vi.spyOn(process, 'cpuUsage').mockReturnValue({ user: 1000, system: 2000 });
  const observation = createCompilationObservation();
  await expect(observation.run(() => observeCompilationPhase('compile-emit', async () => {
    observeCompilationSync('callback-preparation', () => { sampled.mockReturnValue({ user: 0, system: 0 }); });
    sampled.mockImplementation(() => { throw new Error('PRIVATE_CPU_ERROR'); });
    throw false;
  }))).rejects.toBe(false);
  for (const name of ['compile-emit', 'callback-preparation'] as const) { // typecast: Fixed supplier phase fixture vocabulary.
    expect(phase(observation.snapshot(), name).processCpu).toEqual({ userMs: 0, systemMs: 0, measuredCalls: 0, unavailableCalls: 1 });
  }
  expect(JSON.stringify(observation.snapshot())).not.toContain('PRIVATE_CPU_ERROR');
});

const inventoryBudgetLimits: ('entries' | 'bytes' | 'depth')[] = ['entries', 'bytes', 'depth'];
it.each(inventoryBudgetLimits)('copies closed inventory %s detail and ignores malformed nested samples', async limit => {
  const observation = createCompilationObservation(); let reads = 0;
  const lastInventoryBudgetRefusal = { limit, observed: 5, maximum: 4 };
  const good = { state: 'open' as const, allocatedGenerations: 1, completedGenerations: 0, chargedBytes: 4096, activePins: 0,
    maximumGenerations: 1, maximumStoredBytes: 4096, maximumPins: 1, generationCountRefusals: 0, storedBytesRefusals: 0,
    inventoryRefusals: 1, pinRefusals: 0, releasedPins: 0, lastInventoryBudgetRefusal }; // typecast: Fixed diagnostic state only.
  const result = {};
  await expect(observation.run(async () => {
    recordLocalRuntimeGenerationRetentionObservation(good);
    for (const detail of [{ ...lastInventoryBudgetRefusal, path: '/PRIVATE_SENTINEL' },
      { ...lastInventoryBudgetRefusal, observed: 4 }, { ...lastInventoryBudgetRefusal, maximum: -1 },
      { ...lastInventoryBudgetRefusal, observed: NaN }, { ...lastInventoryBudgetRefusal, limit: 'PRIVATE_SENTINEL' },
      { get limit(): string { reads++; throw new Error('PRIVATE_SENTINEL'); }, observed: 5, maximum: 4 },
      new Proxy({}, { ownKeys() { reads++; throw new Error('PRIVATE_SENTINEL'); } })]) {
      Reflect.apply(recordLocalRuntimeGenerationRetentionObservation, undefined, [{ ...good, lastInventoryBudgetRefusal: detail }]);
    }
    return result;
  })).resolves.toBe(result);
  expect(reads).toBe(0);
  expect(observation.snapshot().generationRetention).toEqual(good);
  expect(Object.isFrozen(observation.snapshot().generationRetention?.lastInventoryBudgetRefusal)).toBe(true);
  lastInventoryBudgetRefusal.observed = 900;
  expect(observation.snapshot().generationRetention?.lastInventoryBudgetRefusal?.observed).toBe(5);
});


it('retains a closed reproof sample and ignores malformed nested fields without invoking accessors', async () => {
  const progress = createCompilationObservation(); let reads = 0;
  const good: NonNullable<CompilationObservation['generationRetention']> = {
    state: 'open', allocatedGenerations: 1, completedGenerations: 1, chargedBytes: 8, activePins: 0,
    maximumGenerations: 2, maximumStoredBytes: 1024, maximumPins: 1, generationCountRefusals: 0,
    storedBytesRefusals: 0, inventoryRefusals: 0, pinRefusals: 0, releasedPins: 0, inventoryCurrentnessRefusals: 1,
    lastInventoryCurrentnessRefusal: { phase: 'inventory-compare', digestMatches: false, logicalBytesMatch: true } };
  await progress.run(async () => {
    recordLocalRuntimeGenerationRetentionObservation(good);
    for (const detail of [
      { phase: 'inventory-compare', digestMatches: true, logicalBytesMatch: true },
      { phase: 'inventory-compare', digestMatches: false },
      { phase: 'directory-before', path: '/NEUTRAL_PRIVATE_SENTINEL' },
      { phase: 'inventory-observation', budget: { limit: 'entries', observed: 2, maximum: 2 } },
      { get phase() { reads++; throw new Error('NEUTRAL_GETTER'); } },
      new Proxy({}, { ownKeys() { reads++; throw new Error('NEUTRAL_PROXY'); } })]) {
      Reflect.apply(recordLocalRuntimeGenerationRetentionObservation, undefined, [{ ...good, lastInventoryCurrentnessRefusal: detail }]);
      expect(progress.snapshot().generationRetention).toEqual(good);
    }
  });
  expect(reads).toBe(0);
  expect(Object.isFrozen(progress.snapshot().generationRetention?.lastInventoryCurrentnessRefusal)).toBe(true);
  expect(JSON.stringify(progress.snapshot())).not.toContain('NEUTRAL_PRIVATE_SENTINEL');
});


it('retains only the first bound root-refusal progress independently of final footprint result issuance',async()=>{
 const observation=createCompilationObservation(),first=snapshotCompilerModuleRootRefusal({predicate:'lexical',target:'javascript',format:'module',targetStore:'other',suffix:'none',unitRelation:'other',parent:'selected-root',specifier:'file',roots:[{role:'discovery',up:1}]});
 await observation.run(async()=>{
  recordCompilerProcessObservation({kind:'root-refusal',refusal:first});
  expect(observation.snapshot().state).toBe('active');expect(observation.snapshot().compilerProcess?.rootRefusal).toEqual(first);
  expect(observation.snapshot().compilerProcess?.runtimeFootprint).toBeUndefined();
  recordCompilerProcessObservation({kind:'root-refusal',refusal:{...first,predicate:'physical'}});
  expect(observation.snapshot().compilerProcess?.rootRefusal).toEqual(first);
 });
 expect(observation.snapshot().compilerProcess?.rootRefusal).toEqual(first);
});
