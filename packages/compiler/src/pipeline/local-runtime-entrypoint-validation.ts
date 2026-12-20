import { lstat } from 'node:fs/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import { observeCompilationInputBytes, observeCompilationPhase } from './compilation-observation.js';
import { assertLocalRuntimeEntrypointInParser } from './local-runtime-preflight-core.js';
import { type LocalRuntimePreflightHostPolicy, resolveLocalRuntimePreflightHostPolicy } from './local-runtime-preflight-host-policy.js';
import { maximumPreflightBatchInputs, maximumPreflightBatchProcessingMs } from './local-runtime-preflight-batch-limits.js';
import { prepareNativeRuntimePreflightBatches, tryPrepareNativeRuntimePreflightBatches } from './local-runtime-preflight-plan.js';
import { assertLocalRuntimePreflightOwnerCurrent, withLocalRuntimePreflightOwner, runIsolatedLocalRuntimePreflightBatch, runIsolatedLocalRuntimePreflightBatchWithRotation, runIsolatedLocalRuntimePreflight, localRuntimePreflightLaneCount } from './local-runtime-preflight-process.js';

// CLI and native share one parser algorithm. Only native executes it off-loop.
const isolatedNativeScope = new AsyncLocalStorage<LocalRuntimePreflightHostPolicy>();
const batchQualificationScope = new AsyncLocalStorage<{ active: boolean; serialOnCapacity: boolean }>();
async function withNativeBatchSession<T>(use: () => Promise<T>, serialOnCapacity: boolean): Promise<T> {
  const scope = { active: true, serialOnCapacity };
  try { return await batchQualificationScope.run(scope, use); }
  finally { scope.active = false; }
}
/** @internal Retained strict qualification entry. No public request/graph/env
 * selector; exact original planner caps/refusals remain. Default API sessions
 * may instead keep the old serial algorithm for pure planning-capacity misses. */
export function withNativeRuntimePreflightBatchQualification<T>(use: () => Promise<T>): Promise<T> {
  return withNativeBatchSession(use, false);
}
/** @internal Fixed API-owned resource boundary; no request/plan execution selector. */
export function withIsolatedNativeRuntimePreflight<T>(use: () => Promise<T>, hostPolicy?: LocalRuntimePreflightHostPolicy, ownerSignal?: AbortSignal): Promise<T> {
  if (process.release.name !== 'node' || process.versions.bun !== undefined || Number(process.versions.node.split('.')[0]) < 22
    || !['darwin', 'linux'].includes(process.platform)) throw new Error('LOCAL_RUNTIME_PREFLIGHT_RUNTIME_UNSUPPORTED');
  const policy = resolveLocalRuntimePreflightHostPolicy(hostPolicy);
  // Reuse an explicit strict qualification session. Otherwise this fixed
  // API-owned resource boundary selects the same existing parser dispatcher.
  // A pure planning-capacity miss keeps the OLD serial algorithm, never a
  // retry after a child or any observed integrity/currentness/parser refusal.
  // A capacity-unexamined tail keeps legacy serial checks and mutation semantics.
  return withLocalRuntimePreflightOwner(ownerSignal, () => isolatedNativeScope.run(policy, () => {
    const enclosing = batchQualificationScope.getStore();
    return enclosing?.active && enclosing.serialOnCapacity === false
      ? use() : withNativeBatchSession(use, true);
  }));
}
export async function assertLocalRuntimeEntrypoint(input: Parameters<typeof assertLocalRuntimeEntrypointInParser>[0]): Promise<void> {
  assertLocalRuntimePreflightOwnerCurrent();
  return observeCompilationPhase('preflight', async () => {
    await observeCompilationInputBytes('preflight', async () => {
      const metadata = await lstat(input.source); return metadata.isFile() && !metadata.isSymbolicLink() ? metadata.size : NaN;
    });
    assertLocalRuntimePreflightOwnerCurrent();
    // Closed diagnostic phases distinguish dispatcher calls, not successful
    // Popen/child starts. The same fixed parser/checker, input and owner run once.
    // Inventory assets still hash through a bounded64KiB buffer in the parent.
    const policy = isolatedNativeScope.getStore();
    // Preserve the original short circuit: parent-only callers must not read
    // validation before the existing parser/checker owns input validation.
    if (!policy || input.validation === 'bytes-only') {
      await observeCompilationPhase(!policy ? 'preflight-in-process' : 'preflight-integrity',
        () => assertLocalRuntimeEntrypointInParser(input));
      assertLocalRuntimePreflightOwnerCurrent(); return;
    }
    try { await observeCompilationPhase('preflight-parser-single',
      () => runIsolatedLocalRuntimePreflight(input, policy)); }
    catch (cause) {
      if (cause instanceof Error && typeof Reflect.get(cause, 'code') === 'string'
        && /^LOCAL_RUNTIME_(?:ENTRYPOINT|PREFLIGHT)_[A-Z_]+$/u.test(Reflect.get(cause, 'code'))) {
        const workload = input.workload.slice(0,256).replace(/[^A-Za-z0-9._:/-]/gu,'?');
        const specifier: unknown = Reflect.get(cause,'specifier');
        cause.message = `${Reflect.get(cause,'code')}: workload=${workload}${typeof specifier === 'string' ? ` specifier=${specifier}` : ''}`;
      }
      throw cause;
    }
  });
}


/** @internal Complete ordered set. CLI/in-process callers retain the serial
 * validator. The active isolated API session amortizes parser startup only;
 * source/digest/resolver checks remain per member and integrity-only assets stay
 * on their bounded parent checker. No partial success returns to an issuer. */
export async function assertLocalRuntimeEntrypoints(inputs: readonly Parameters<typeof assertLocalRuntimeEntrypointInParser>[0][]): Promise<void> {
  assertLocalRuntimePreflightOwnerCurrent();
  const policy = isolatedNativeScope.getStore();
  if (!policy || !batchQualificationScope.getStore()?.active) {
    for (const input of inputs) await assertLocalRuntimeEntrypoint(input);
    return;
  }
  const normalSession = batchQualificationScope.getStore()?.serialOnCapacity === true;
  // The same ten-minute child wall and original member deadline remain. The
  // normal owner rotates at a joined boundary before a next member would get
  // a shortened deadline, instead of limiting every fast batch to five inputs.
  // A member policy longer than the child wall retains the old serial owner.
  const batchMembers = policy.timeoutMs > maximumPreflightBatchProcessingMs ? 0 : maximumPreflightBatchInputs;
  const steps = normalSession
    ? (batchMembers < 1 ? undefined : tryPrepareNativeRuntimePreflightBatches(inputs, batchMembers))
    : prepareNativeRuntimePreflightBatches(inputs);
  if (steps === undefined) {
    for (const input of inputs) await assertLocalRuntimeEntrypoint(input);
    return;
  }
  for (const step of steps) {
    assertLocalRuntimePreflightOwnerCurrent();
    if (step.kind === 'integrity') {
      for (const input of step.inputs) await assertLocalRuntimeEntrypoint(input);
      continue;
    }
    await observeCompilationPhase('preflight', async () => {
      // A diagnostic timeout is once per batch, not once per member. Failed or
      // incomplete aggregate samples supply no input-byte observation.
      await observeCompilationInputBytes('preflight', async () => {
        let bytes = 0;
        for (const input of step.inputs) {
          assertLocalRuntimePreflightOwnerCurrent();
          const metadata = await lstat(input.source);
          if (!metadata.isFile() || metadata.isSymbolicLink()) return NaN;
          bytes += metadata.size;
        }
        return bytes;
      });
      assertLocalRuntimePreflightOwnerCurrent();
      try { await observeCompilationPhase('preflight-parser-batch',
        () => normalSession ? runIsolatedLocalRuntimePreflightBatchWithRotation(step.inputs, policy, undefined, localRuntimePreflightLaneCount(policy))
          : runIsolatedLocalRuntimePreflightBatch(step.inputs, policy)); }
      catch (cause) {
        if (cause instanceof Error && typeof Reflect.get(cause, 'code') === 'string'
          && /^LOCAL_RUNTIME_(?:ENTRYPOINT|PREFLIGHT)_[A-Z_]+$/u.test(Reflect.get(cause, 'code'))) {
          const index: unknown = Reflect.get(cause, 'inputIndex');
          const member = typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? step.inputs[index] : undefined;
          const specifier: unknown = Reflect.get(cause, 'specifier');
          const workload = member?.workload.slice(0,256).replace(/[^A-Za-z0-9._:/-]/gu,'?');
          cause.message = `${Reflect.get(cause,'code')}${workload === undefined ? '' : `: workload=${workload}`}${typeof specifier === 'string' ? ` specifier=${specifier}` : ''}`;
          if (member && typeof index === 'number') Object.defineProperty(cause, 'entryIndex', { value: step.offset + index, enumerable: false });
        }
        throw cause;
      }
    });
  }
}
