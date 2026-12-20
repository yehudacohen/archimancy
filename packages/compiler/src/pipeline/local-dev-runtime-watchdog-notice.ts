import {types} from 'node:util';
import {localDevQueryProcessVersion} from './local-dev-query-failure-phases.js';
import { isCompilerMemoryObservationCheck, type LocalRuntimeCompilerMemoryObservationCheck } from './local-runtime-compiler-memory-observation.js';

const retirementReasons = ['proof-deadline', 'proof-protocol', 'memory', 'observation-gap', 'wall'] as const;
interface ObservationGapChecks {
  readonly firstCheck: LocalRuntimeCompilerMemoryObservationCheck;
  readonly check: LocalRuntimeCompilerMemoryObservationCheck;
}
export interface LocalDevRuntimeWatchdogNotice {
  readonly kind: 'termination-notice';
  readonly stage: 'imminent' | 'retiring';
  readonly reason: typeof retirementReasons[number];
  readonly index: number;
  readonly observationGap?: ObservationGapChecks;
}
/** No notice grants execution. Imminence is advisory; retiring enters only the
 * owner's existing fail-closed corridor and never proves process absence. */
export function readLocalDevRuntimeWatchdogNotice(value: unknown): LocalDevRuntimeWatchdogNotice | undefined {
  const keys = ['kind', 'stage', 'reason', 'index'];
  const row = fields(value, keys) ?? fields(value, [...keys, 'observationGap']);
  if (!row || row.kind !== 'termination-notice' || (row.stage !== 'imminent' && row.stage !== 'retiring')) return;
  const reason = retirementReasons.find(candidate => candidate === row.reason);
  if (!reason || typeof row.index !== 'number' || !Number.isSafeInteger(row.index) || row.index < 0 || row.index > 8192
    || (reason === 'proof-deadline' ? row.index === 0 : row.index !== 0)) return;
  if (row.stage === 'imminent' && reason !== 'proof-deadline' && reason !== 'wall') return;
  let observationGap: ObservationGapChecks | undefined;
  if (Object.hasOwn(row, 'observationGap')) {
    if (reason !== 'observation-gap' || row.stage !== 'retiring') return;
    const gap = fields(row.observationGap, ['firstCheck', 'check']);
    if (!gap || !isCompilerMemoryObservationCheck(gap.firstCheck) || !isCompilerMemoryObservationCheck(gap.check)) return;
    observationGap = Object.freeze({ firstCheck: gap.firstCheck, check: gap.check });
  }
  return Object.freeze({ kind: 'termination-notice', stage: row.stage, reason, index: row.index,
    ...(observationGap ? { observationGap } : {}) });
}

type Correlation = Readonly<{ nonce: string; binding: string }>;
function fields(value: unknown, names: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || types.isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Reflect.ownKeys(value).length !== names.length) return;
  const row: Record<string, unknown> = Object.create(null);
  for (const name of names) {
    const field = Object.getOwnPropertyDescriptor(value, name);
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) return;
    row[name] = field.value;
  }
  return row;
}

/** The same best-effort packet for an already decoded advisory from either entry. */
export function localDevRuntimeWatchdogPacket(request: Correlation, notice: LocalDevRuntimeWatchdogNotice) {
  return Object.freeze({apiVersion:localDevQueryProcessVersion,kind:'watchdog' as const,nonce:request.nonce,binding:request.binding,notice});
}
export function readLocalDevRuntimeWatchdogPacket(value: unknown, request: Correlation) {
  const row = fields(value, ['apiVersion','kind','nonce','binding','notice']);
  if (!row || row.apiVersion !== localDevQueryProcessVersion || row.kind !== 'watchdog'
    || row.nonce !== request.nonce || row.binding !== request.binding) return;
  const notice = readLocalDevRuntimeWatchdogNotice(row.notice);
  return notice ? localDevRuntimeWatchdogPacket(request, notice) : undefined;
}
