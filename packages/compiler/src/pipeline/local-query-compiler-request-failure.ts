import { localDevQueryRequestSteps, type LocalDevQueryRequestStep } from './local-dev-query-request-step-data.js';
import { isNativeError, isProxy } from 'node:util/types';
import type { LocalRuntimeQueryCompilerHostFailure } from './local-query-compiler-initialization-failure.js';
import type { LocalDevQueryProcessFailurePhase } from './local-dev-query-failure-phases.js';

type Frontier = 'source-before-send' | 'send' | 'reply' | 'publication' | 'source-after-publication';
type Site = 'before-wait' | 'wait' | 'after-wait' | 'after-reproof';
const frontiers: readonly Frontier[] = Object.freeze(['source-before-send', 'send', 'reply', 'publication', 'source-after-publication']);
const sites: readonly Site[] = Object.freeze(['before-wait', 'wait', 'after-wait', 'after-reproof']);
type RequestExchange = Readonly<{
  childStep: LocalDevQueryRequestStep | 'not-observed'; staged: boolean; advanceJoined: boolean; terminal: boolean;
}>;
export type LocalDevQueryExchangeFailureSite = 'host-failure' | 'invalid-packet' | 'watchdog-retiring'
  | 'startup-packet' | 'child-refused' | 'inactive-transport' | 'invalid-step'
  | 'invalid-observation' | 'advance' | 'validated-stage' | 'unexpected-packet'
  | 'parent-stage-order' | 'parent-stage-invalidated' | 'parent-publication-callback'
  | 'parent-publication-invalidated' | 'parent-reply-order' | 'parent-reply-invalidated';

interface LocalRuntimeQueryCompilerTimeoutFailure {
  readonly code: 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED';
  readonly check: 'timeout';
  readonly frontier: typeof frontiers[number];
  readonly timeoutSite: typeof sites[number];
  readonly configuredRequestTimeoutMs: number;
  readonly effectiveRequestTimeoutMs: number;
  readonly elapsedMs: number;
  readonly exchange?: RequestExchange;
}
interface LocalRuntimeQueryCompilerExchangeFailure {
  readonly code: 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED';
  readonly check: 'exchange';
  readonly exchangeSite: LocalDevQueryExchangeFailureSite;
  readonly exchange: RequestExchange;
  readonly compilerHostFailure?: LocalRuntimeQueryCompilerHostFailure;
  readonly childRefusalPhase?: LocalDevQueryProcessFailurePhase;
}
export type LocalRuntimeQueryCompilerRequestFailure = LocalRuntimeQueryCompilerTimeoutFailure | LocalRuntimeQueryCompilerExchangeFailure;
const issued = new WeakMap<object, Readonly<LocalRuntimeQueryCompilerRequestFailure>>();
const object = (value: unknown): value is object => value !== null && typeof value === 'object';
const time = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 2147483647;

/** @internal Only the actual request owner's deadline throws call this. Keep
 * the SAME Error and all existing wait/retirement semantics. These are parent
 * await frontiers, not child causes, exclusive costs or execution authority. */
export function retainLocalRuntimeQueryCompilerRequestTimeout(cause: Error, observation: unknown): Error {
  if (!isNativeError(cause) || isProxy(cause) || !object(observation) || isProxy(observation)) return cause;
  const fields = Object.getOwnPropertyDescriptors(observation);
  if (Reflect.ownKeys(fields).length !== (Object.hasOwn(fields, 'exchange') ? 6 : 5)) return cause;
  const own = (key: string): unknown => {
    const field = fields[key]; return field?.enumerable && Object.hasOwn(field, 'value') ? field.value : undefined;
  };
  const frontier = frontiers.find(value => value === own('frontier'));
  const timeoutSite = sites.find(value => value === own('timeoutSite'));
  const configured = own('configuredRequestTimeoutMs'), effective = own('effectiveRequestTimeoutMs'), elapsed = own('elapsedMs');
  if (!frontier || !timeoutSite || !time(configured) || configured < 1 || !time(effective) || effective > configured || !time(elapsed)) return cause;
  let exchange: RequestExchange | undefined;
  if (Object.hasOwn(fields, 'exchange')) {
    const value = own('exchange');
    if (!object(value) || isProxy(value)) return cause;
    const members = Object.getOwnPropertyDescriptors(value);
    if (Reflect.ownKeys(members).length !== 4) return cause;
    const data = (key: string): unknown => { const field = members[key]; return field?.enumerable && Object.hasOwn(field, 'value') ? field.value : undefined; };
    const step = data('childStep'), staged = data('staged'), advanceJoined = data('advanceJoined'), terminal = data('terminal');
    const childStep = step === 'not-observed' ? step : localDevQueryRequestSteps.find(value => value === step);
    if (!childStep || typeof staged !== 'boolean' || typeof advanceJoined !== 'boolean' || typeof terminal !== 'boolean') return cause;
    exchange = Object.freeze({ childStep, staged, advanceJoined, terminal });
  }
  if (!issued.has(cause)) issued.set(cause, Object.freeze({ code: 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED', check: 'timeout',
    frontier, timeoutSite, configuredRequestTimeoutMs: configured, effectiveRequestTimeoutMs: effective, elapsedMs: elapsed, ...(exchange ? { exchange } : {}) }));
  return cause;
}

/** @internal Called only for the active request's first exchange rejection.
 * All values come from the owner and its existing bounded protocol readers.
 * The original Error and its cause are unchanged. No payload is exposed. */
export function retainLocalRuntimeQueryCompilerExchangeFailure(cause: Error,
  observation: Omit<LocalRuntimeQueryCompilerExchangeFailure, 'code' | 'check'>): void {
  if (issued.has(cause)) return;
  const { exchangeSite, exchange, compilerHostFailure, childRefusalPhase } = observation;
  issued.set(cause, Object.freeze({ code: 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED', check: 'exchange', exchangeSite,
    exchange: Object.freeze({ childStep: exchange.childStep, staged: exchange.staged, advanceJoined: exchange.advanceJoined, terminal: exchange.terminal }),
    ...(compilerHostFailure ? { compilerHostFailure } : {}), ...(childRefusalPhase ? { childRefusalPhase } : {}),
  }));
}

/** @internal Transfer only nominal DATA when another existing boundary wraps
 * a request failure. Never inspect a message, cause, stack or fields. */
export function inheritLocalRuntimeQueryCompilerRequestFailure(origin: unknown, target: Error): void {
  const diagnostic = object(origin) && !isProxy(origin) ? issued.get(origin) : undefined;
  if (diagnostic && isNativeError(target) && !isProxy(target)) issued.set(target, diagnostic);
}

/** Public passive projection for the exact returned warm request refusal.
 * Initialization/close errors, copies, lookalikes and unrelated failures refuse.
 * No Error field, getter, Proxy trap or private diagnostic body is consulted. */
export function localRuntimeQueryCompilerRequestFailure(cause: unknown): Readonly<LocalRuntimeQueryCompilerRequestFailure> | undefined {
  return object(cause) && !isProxy(cause) ? issued.get(cause) : undefined;
}

/** @internal Same parent wait algorithm. Expiry bounds waiting only; accepted
 * work is still joined by the original owner. No process/quiescence proof. */
export async function awaitLocalDevQueryDeadline<T>(run: () => Promise<T>, deadline: number,
  timeout: (site: 'before-wait' | 'wait' | 'after-wait') => Error): Promise<T> {
  const remaining = deadline - performance.now(); if (remaining <= 0) throw timeout('before-wait');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([run(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timeout('wait')), remaining); })]);
    if (performance.now() >= deadline) throw timeout('after-wait'); return result;
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
