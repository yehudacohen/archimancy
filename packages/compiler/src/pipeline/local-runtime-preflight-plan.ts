import { isProxy } from 'node:util/types';
import { maximumPreflightBatchInputs, maximumPreflightBatchDescriptorBytes } from './local-runtime-preflight-batch-limits.js';
import { snapshotLocalRuntimePreflightInput, type LocalRuntimePreflightInput } from './local-runtime-preflight-process.js';

const maximumInputs = 16384, maximumDescriptorBytes = 32 * 1024 * 1024;
type PreflightStep = { readonly kind: 'isolated' | 'integrity'; readonly offset: number; readonly inputs: readonly LocalRuntimePreflightInput[] };
const invalid = () => Object.assign(new Error('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID'), { code: 'LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID' });
// Error classification only, never proof/cache/authority. Keep the strict
// planner's existing public error code, without accepting a caller-forged code.
const planningCapacity = new WeakSet<object>();
const capacity = () => { const cause = invalid(); planningCapacity.add(cause); return cause; };

/** @internal Performance planning only. A genuine pure planner capacity miss
 * may retain the original serial path BEFORE any child is dispatched. Errors
 * actually observed by planning, and every later parser/proof refusal, propagate.
 * Capacity stops planning: an unexamined tail retains the exact legacy serial
 * validation/order/mutation behavior, not whole-set batch eligibility. */
export function tryPrepareNativeRuntimePreflightBatches(value: unknown, batchMembers = maximumPreflightBatchInputs): readonly PreflightStep[] | undefined {
  try { return prepareNativeRuntimePreflightBatches(value, batchMembers); }
  catch (cause) {
    if (cause && typeof cause === 'object' && planningCapacity.has(cause)) return undefined;
    throw cause;
  }
}


/** @internal Pure ordered planning for a supplier-owned isolated parser scope.
 * No paths are read and no process/parser is selected here. Copy all descriptors
 * before the first await; bytes-only members remain ordered parent-side barriers.
 * Chunk limits are the exact checked parser transport limits, not app policy. */
export function prepareNativeRuntimePreflightBatches(value: unknown, batchMembers = maximumPreflightBatchInputs): readonly PreflightStep[] {
  if (!Number.isSafeInteger(batchMembers) || batchMembers < 1 || batchMembers > maximumPreflightBatchInputs) throw invalid();
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) throw invalid();
  const length = Object.getOwnPropertyDescriptor(value, 'length')?.value;
  if (!Number.isSafeInteger(length) || length < 0) throw invalid();
  if (length > maximumInputs) throw capacity();
  if (Reflect.ownKeys(value).length !== length + 1) throw invalid();
  const steps: PreflightStep[] = [];
  let pending: LocalRuntimePreflightInput[] = [], start = 0, batchBytes = 2, totalBytes = 2;
  const flush = () => {
    if (pending.length) steps.push(Object.freeze({ kind: 'isolated', offset: start, inputs: Object.freeze(pending) }));
    pending = []; batchBytes = 2;
  };
  for (let index = 0; index < length; index++) {
    const field = Object.getOwnPropertyDescriptor(value, String(index));
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || !field.value || typeof field.value !== 'object' || isProxy(field.value)) throw invalid();
    const allowed = Object.getOwnPropertyDescriptor(field.value, 'allowedExternalFiles');
    if (allowed && Object.hasOwn(allowed, 'value') && isProxy(allowed.value)) throw invalid();
    const modules = Object.getOwnPropertyDescriptor(field.value, 'allowedModuleFiles');
    if (modules && Object.hasOwn(modules, 'value') && isProxy(modules.value)) throw invalid();
    const input = snapshotLocalRuntimePreflightInput(field.value), bytes = Buffer.byteLength(JSON.stringify(input));
    totalBytes += bytes + (index ? 1 : 0);
    if (totalBytes > maximumDescriptorBytes || bytes + 2 > maximumPreflightBatchDescriptorBytes) throw capacity();
    if (input.validation === 'bytes-only') {
      flush(); steps.push(Object.freeze({ kind: 'integrity', offset: index, inputs: Object.freeze([input]) }));
      continue;
    }
    if (pending.length >= batchMembers || batchBytes + bytes + (pending.length ? 1 : 0) > maximumPreflightBatchDescriptorBytes) flush();
    if (!pending.length) start = index;
    batchBytes += bytes + (pending.length ? 1 : 0); pending.push(input);
  }
  flush(); return Object.freeze(steps);
}
