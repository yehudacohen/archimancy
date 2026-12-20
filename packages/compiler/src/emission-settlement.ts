import { AsyncLocalStorage } from 'node:async_hooks';

const concurrency = new AsyncLocalStorage<number>();
/** @internal Native compiler host resource policy; CLI/cloud keep existing semantics. */
export function withCompilerEmissionConcurrency<T>(maximum: number, use: () => Promise<T>): Promise<T> {
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 16) throw new Error('COMPILER_EMISSION_CONCURRENCY_INVALID');
  return concurrency.run(maximum, use);
}

/**
 * Join every concurrent artifact emitter before exposing its first failure.
 * The async callback is intentional: a synchronous per-item contract error
 * must become one of the settled promises, not escape map while an earlier
 * emitter is still writing to the caller's owned output run.
 */
export async function settleCompilerEmissions<Item, Artifact>(
  items: readonly Item[],
  emit: (item: Item) => Promise<Artifact>,
): Promise<readonly Artifact[]> {
  // Capture membership BEFORE any emitter starts. Bounded workers must not
  // select a different queued target when a caller later mutates its array.
  // This shallow copy retains the actual private item objects; it is not a
  // graph/content snapshot or proof that their consumed inputs remain current.
  const captured = items.slice();
  const invoke = async (index: number): Promise<Artifact> => {
    if (!Object.hasOwn(captured, index)) throw new Error('COMPILER_EMISSION_ITEM_MISSING');
    // typecast: Own indexed entry is proven; undefined can itself be a valid Item.
    return emit(captured[index] as Item);
  };
  const maximum = concurrency.getStore();
  let settled: PromiseSettledResult<Artifact>[];
  if (maximum === undefined) settled = await Promise.allSettled(Array.from({ length: captured.length }, (_, index) => invoke(index)));
  else {
    settled = []; let next = 0;
    const workers = Array.from({ length: Math.min(maximum, captured.length) }, async () => {
      for (;;) {
        const index = next++; if (index >= captured.length) return;
        try {
          settled[index] = { status: 'fulfilled', value: await invoke(index) };
        }
        catch (reason) { settled[index] = { status: 'rejected', reason }; }
      }
    });
    await Promise.all(workers);
  }
  const failed = settled.find(result => result.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;
  return settled.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}
