import { recordLocalRuntimeGenerationRetentionObservation } from './compilation-observation.js';
import { types } from 'node:util';
import { recordLocalRuntimeGenerationCustody } from './local-runtime-generation-custody.js';
import { allocateLocalRuntimeGeneration, createLocalRuntimeGenerationDirectory, completeAllocatedLocalRuntimeGeneration, type LocalRuntimeGenerationAllocation } from './local-runtime-generation-directory.js';
import type { LocalRuntimeCompilerGenerationCompletion } from './local-runtime-compiler-process.js';
import { assertCompletedLocalRuntimeGenerationInventoryCurrent, captureCompletedLocalRuntimeGenerationInventory,
  snapshotLocalRuntimeGenerationInventoryPolicy, localRuntimeGenerationInventoryBudgetObservation, localRuntimeGenerationInventoryCurrentnessObservation, type LocalRuntimeGenerationInventoryCurrentnessObservation, type LocalRuntimeGenerationInventoryBudgetObservation, type LocalRuntimeGenerationFileInventory, type LocalRuntimeGenerationInventoryPolicy } from './local-runtime-generation-inventory.js';

/** @internal Explicit issuer storage bounds. Pending/failed allocations reserve
 * their full per-generation byte budget until joined close; no eviction/adoption.
 * These bounds limit retained proof sets, not a compiler writer's disk quota. */
export interface LocalRuntimeGenerationRetentionPolicy {
  readonly maximumGenerations: number;
  readonly maximumStoredBytes: number;
  readonly maximumPins: number;
  readonly inventory: LocalRuntimeGenerationInventoryPolicy;
}
export interface LocalRuntimeRetainedGeneration { readonly directory: string; readonly inventory: LocalRuntimeGenerationFileInventory; }
export interface LocalRuntimeGenerationPin { readonly generation: LocalRuntimeRetainedGeneration; assertCurrent(): Promise<void>; assertRetainedFilesCurrent(): Promise<void>; release(): void; }
const invalid = () => new Error('LOCAL_RUNTIME_GENERATION_RETENTION_UNISSUED');
const budget = () => new Error('LOCAL_RUNTIME_GENERATION_RETENTION_BUDGET_EXCEEDED');

/** @internal Optional retention is an optimization. Only initial capacity refusals
 * select clean compilation; invalid origin, changed bytes, owner loss and I/O
 * errors must propagate. Never use this around a retained-byte reproof. */
export async function optionalLocalRuntimeGenerationRetention<T>(run: () => Promise<T>): Promise<T | undefined> {
  try { return await run(); }
  catch (cause) {
    if (cause instanceof Error && (cause.message === 'LOCAL_RUNTIME_GENERATION_RETENTION_BUDGET_EXCEEDED'
      || cause.message === 'LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED')) return undefined;
    throw cause;
  }
}

/** @internal Capture host data before opening any storage or awaiting anything. */
export function snapshotLocalRuntimeGenerationRetentionPolicy(value: LocalRuntimeGenerationRetentionPolicy): Readonly<LocalRuntimeGenerationRetentionPolicy> {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw invalid();
  const names = ['maximumGenerations', 'maximumStoredBytes', 'maximumPins', 'inventory'];
  const keys = Reflect.ownKeys(value);
  if (keys.length !== names.length || keys.some(key => typeof key !== 'string' || !names.includes(key))) throw invalid();
  const data = (name: string): unknown => {
    const field = Object.getOwnPropertyDescriptor(value, name);
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw invalid(); return field.value;
  };
  const number = (name: string) => { const n = data(name); if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw invalid(); return n; };
  const inventory = data('inventory');
  // typecast: Nested data is validated without invoking getters by its snapshotter.
  const captured = snapshotLocalRuntimeGenerationInventoryPolicy(inventory as LocalRuntimeGenerationInventoryPolicy);
  return Object.freeze({ maximumGenerations: number('maximumGenerations'), maximumStoredBytes: number('maximumStoredBytes'),
    maximumPins: number('maximumPins'), inventory: captured });
}

/** @internal Storage component of the existing issuer owner, not another lease
 * or operational lifetime. The owner supplies its existing lock currentness and
 * invokes close only after all issuer calls and owning application roots join.
 * A pin proves original bytes only; no artifact selection or launch grant. */
export function createLocalRuntimeGenerationRetention(root: string, supplied: LocalRuntimeGenerationRetentionPolicy,
  assertOwnerCurrent: () => Promise<void>) {
  const policy = snapshotLocalRuntimeGenerationRetentionPolicy(supplied);
  const allocations = new WeakMap<LocalRuntimeGenerationAllocation, { writer?: LocalRuntimeCompilerGenerationCompletion; retained?: LocalRuntimeRetainedGeneration; custodyFailure?: Error }>();
  const generations = new WeakSet<LocalRuntimeRetainedGeneration>();
  const releases = new Set<() => void>();
  let phase: 'open' | 'closing' | 'closed' = 'open', count = 0, chargedBytes = 0, completedCount = 0;
  let generationCountRefusals = 0, storedBytesRefusals = 0, inventoryRefusals = 0, pinRefusals = 0, releasedPins = 0;
  let lastInventoryBudgetRefusal: Readonly<LocalRuntimeGenerationInventoryBudgetObservation> | undefined;
  let inventoryCurrentnessRefusals = 0;
  let lastInventoryCurrentnessRefusal: Readonly<LocalRuntimeGenerationInventoryCurrentnessObservation> | undefined;
  const increment = (value: number) => Math.min(Number.MAX_SAFE_INTEGER, value + 1);
  const observation = () => Object.freeze({ state: phase, allocatedGenerations: count, completedGenerations: completedCount,
    chargedBytes, activePins: releases.size, maximumGenerations: policy.maximumGenerations,
    maximumStoredBytes: policy.maximumStoredBytes, maximumPins: policy.maximumPins,
    generationCountRefusals, storedBytesRefusals, inventoryRefusals, pinRefusals, releasedPins,
    ...(lastInventoryBudgetRefusal ? { lastInventoryBudgetRefusal } : {}), inventoryCurrentnessRefusals,
    ...(lastInventoryCurrentnessRefusal ? { lastInventoryCurrentnessRefusal } : {}) });
  const notify = () => recordLocalRuntimeGenerationRetentionObservation(observation());
  let serial: Promise<void> = Promise.resolve(), closing: Promise<void> | undefined;
  const enqueue = <T>(run: () => Promise<T>): Promise<T> => {
    if (phase !== 'open') return Promise.reject(invalid());
    const result = serial.then(async () => { try { if (phase !== 'open') throw invalid(); await assertOwnerCurrent(); if (phase !== 'open') throw invalid(); return await run(); } finally { notify(); } });
    serial = result.then(() => {}, () => {}); return result;
  };
  const current = async (generation: LocalRuntimeRetainedGeneration, reuseUnchanged = false) => {
    if (phase !== 'open' || !generations.has(generation)) throw invalid();
    await assertOwnerCurrent();
    try { await assertCompletedLocalRuntimeGenerationInventoryCurrent(generation.inventory, reuseUnchanged); }
    catch (cause) {
      inventoryCurrentnessRefusals = increment(inventoryCurrentnessRefusals);
      // An unavailable new sample clears old detail; do not relabel an old
      // refusal or owner-lease loss as the current inventory failure.
      lastInventoryCurrentnessRefusal = localRuntimeGenerationInventoryCurrentnessObservation(cause);
      throw cause;
    }
    if (phase !== 'open') throw invalid(); await assertOwnerCurrent();
  };
  return Object.freeze({
    /** Passive bounded view; it performs no I/O/currentness check and grants nothing. */
    observation,
    allocate(key: string): Promise<LocalRuntimeGenerationAllocation> {
      return enqueue(async () => {
        const reserved = chargedBytes + policy.inventory.maximumBytes;
        if (count >= policy.maximumGenerations) { generationCountRefusals = increment(generationCountRefusals); throw budget(); }
        if (!Number.isSafeInteger(reserved) || reserved > policy.maximumStoredBytes) { storedBytesRefusals = increment(storedBytesRefusals); throw budget(); }
        // Reserve before filesystem effects; a failed/ambiguous allocation never
        // frees budget for an unbounded sequence of orphaned output directories.
        count++; chargedBytes = reserved;
        const allocation = await allocateLocalRuntimeGeneration(root, key);
        await assertOwnerCurrent(); allocations.set(allocation, {}); return allocation;
      });
    },
    complete(allocation: LocalRuntimeGenerationAllocation, writer: LocalRuntimeCompilerGenerationCompletion): Promise<LocalRuntimeRetainedGeneration> {
      return enqueue(async () => {
        const record = allocations.get(allocation); if (!record) throw invalid();
        if (record.custodyFailure) throw record.custodyFailure;
        if (record.retained) {
          if (record.writer !== writer) throw invalid(); await current(record.retained); return record.retained;
        }
        const completed = await completeAllocatedLocalRuntimeGeneration(allocation, writer);
        let inventory: LocalRuntimeGenerationFileInventory;
        try { inventory = await captureCompletedLocalRuntimeGenerationInventory(completed, policy.inventory); }
        catch (cause) {
          if (cause instanceof Error && cause.message === 'LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED') {
            inventoryRefusals = increment(inventoryRefusals);
            // Clear an earlier detail if this refusal has no issued finite sample;
            // never mislabel a previous budget as the current inventory failure.
            lastInventoryBudgetRefusal = localRuntimeGenerationInventoryBudgetObservation(cause);
          }
          throw cause;
        }
        await assertOwnerCurrent(); if (phase !== 'open') throw invalid();
        // Durable identity for post-run lifecycle. Advisory and data only: it grants no pin, reuse or launch
        // authority. Ordinary failed writes are advisory; unresolved publication is not. A code-only warning
        // (no paths or causes) is emitted; it does not assert whether publication occurred.
        // A partial initial publication is consequential and propagates unchanged.
        try { await recordLocalRuntimeGenerationCustody(root, completed.directory, inventory, 'archimancy.localRuntimeGenerationRetention'); }
        catch (cause) {
          if (cause instanceof Error && cause.message === 'LOCAL_RUNTIME_GENERATION_CUSTODY_RECORD_PUBLICATION_UNRESOLVED') {
            record.custodyFailure = cause; throw cause;
          }
          // Our own codes are path-free; any other error (for example a filesystem error whose message names a path) is reduced to its errno code.
          const own = cause instanceof Error && cause.message.startsWith('LOCAL_RUNTIME_GENERATION_CUSTODY_') ? cause.message : undefined;
          const errno = typeof cause === 'object' && cause !== null ? Reflect.get(cause, 'code') : undefined;
          const code = own ?? `LOCAL_RUNTIME_GENERATION_CUSTODY_WRITE_FAILED_${typeof errno === 'string' && /^[A-Z0-9_]{1,24}$/u.test(errno) ? errno : 'UNKNOWN'}`;
          process.emitWarning(`${code} (custody record write failed; publication state not established)`, { code: 'ARCHIMANCY_RUNTIME_GENERATION_CUSTODY_WRITE_FAILED' });
        }
        // Advisory IO cannot extend an expired owner or publish after close.
        // This check must remain outside the advisory failure catch above.
        await assertOwnerCurrent(); if (phase !== 'open') throw invalid();
        const retained = Object.freeze({ directory: completed.directory, inventory });
        chargedBytes -= policy.inventory.maximumBytes - inventory.logicalBytes;
        record.writer = writer; record.retained = retained; generations.add(retained); completedCount++; return retained;
      });
    },
    pin(generation: LocalRuntimeRetainedGeneration): Promise<LocalRuntimeGenerationPin> {
      return enqueue(async () => {
        await current(generation); if (releases.size >= policy.maximumPins) { pinRefusals = increment(pinRefusals); throw budget(); }
        let released = false;
        const release = () => { if (!released) { released = true; releases.delete(release); releasedPins = increment(releasedPins); notify(); } };
        releases.add(release);
        const reprove = (reuseUnchanged: boolean) => enqueue(async () => {
          if (released) throw invalid();
          await current(generation, reuseUnchanged);
          if (released) throw invalid();
        });
        return Object.freeze({ generation, assertCurrent: () => reprove(false), assertRetainedFilesCurrent: () => reprove(true), release });
      });
    },
    close(): Promise<void> {
      if (closing) return closing;
      phase = 'closing'; notify();
      closing = serial.then(() => { for (const release of releases) release(); releases.clear(); phase = 'closed'; notify(); });
      return closing;
    },
  });
}

/** @internal Full retention registries do not prevent clean source compilation.
 * No fallback reclaims a reservation, adopts a path or weakens an origin check. */
export async function allocateOptionalLocalRuntimeGeneration(root: string, key: string,
  storage?: ReturnType<typeof createLocalRuntimeGenerationRetention>) {
  const allocation = storage ? await optionalLocalRuntimeGenerationRetention(() => storage.allocate(key)) : undefined;
  return { allocation, directory: allocation?.directory ?? await createLocalRuntimeGenerationDirectory(root, key) };
}
