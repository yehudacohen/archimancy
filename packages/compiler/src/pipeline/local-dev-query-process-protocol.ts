import {localDevRuntimeWatchdogPacket,readLocalDevRuntimeWatchdogNotice,type LocalDevRuntimeWatchdogNotice} from './local-dev-runtime-watchdog-notice.js';
import { type CompilerFailureCause, readCompilerFailureCause } from './compiler-failure-cause.js';
import {readLocalDevDiscoveryWitnessBound,type LocalDevDiscoveryWitnessBound} from '../bundling/artifact-witness-bound.js';
import { localDevQueryProcessVersion,localDevQueryFailurePacket,localDevQueryStartupPacket,localDevQueryProcessFailurePhases, type LocalDevQueryProcessFailurePhase } from './local-dev-query-failure-phases.js';
import { createHash } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { types } from 'node:util';
import { maximumLocalDevModuleBytes } from './local-dev-body-source-tracker.js';
import { localRuntimeCompilerBinding, snapshotLocalRuntimeCompilerEmissionDescriptor, snapshotLocalRuntimeCompilerJson,
  type LocalRuntimeCompilerEmissionDescriptor } from './local-runtime-compiler-process.js';
import { localDevQueryRequestVersion, type LocalDevQuerySession } from './local-dev-query-protocol.js';
import { defaultCompilerProofDeadlineMs, isCompilerProofDeadlineMs } from '../bundling/compiler-proof-deadline.js';

export {localDevQueryProcessVersion} from './local-dev-query-failure-phases.js';
export interface LocalDevQueryProcessSelection { readonly modulePath: string; readonly baselineSource: string; readonly queryNodeId: string; readonly rootModules?:readonly Readonly<{modulePath:string;baselineSource:string}>[]; }
export interface LocalDevQueryProcessBoot {
  readonly apiVersion: typeof localDevQueryProcessVersion; readonly kind: 'boot'; readonly nonce: string; readonly binding: string;
  readonly input: LocalRuntimeCompilerEmissionDescriptor; readonly selection: LocalDevQueryProcessSelection;
  readonly timeBudgetMs: number; readonly initializationBudgetMs: number; readonly maximumGroupRssBytes: number;
  readonly proofDeadlineMs: number;
}
export type LocalDevQueryProcessControlKind = 'ready' | 'close' | 'closed';
export interface LocalDevQueryProcessControl {
  readonly apiVersion: typeof localDevQueryProcessVersion; readonly kind: LocalDevQueryProcessControlKind; readonly nonce: string; readonly binding: string;
}
function fields(value: unknown, names: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || types.isProxy(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== names.length || keys.some(key => typeof key !== 'string' || !names.includes(key))) return;
  const result: Record<string, unknown> = Object.create(null);
  for (const key of names) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) return;
    result[key] = field.value;
  }
  return result;
}
function selectionSnapshot(value: unknown): LocalDevQueryProcessSelection | undefined {
  const input = fields(value, ['modulePath', 'baselineSource', 'queryNodeId'])??fields(value,['modulePath','baselineSource','queryNodeId','rootModules']);
  if (!input || typeof input.modulePath !== 'string' || input.modulePath.length > 32768 || !isAbsolute(input.modulePath)
    || resolve(input.modulePath) !== input.modulePath || /[\r\n\0]/u.test(input.modulePath)
    || typeof input.baselineSource !== 'string' || Buffer.byteLength(input.baselineSource) > maximumLocalDevModuleBytes
    || typeof input.queryNodeId !== 'string' || !input.queryNodeId || input.queryNodeId.length > 1024 || /[\r\n\0]/u.test(input.queryNodeId)) return;
  if(Object.hasOwn(input,'rootModules')){
    const list=input.rootModules;if(!Array.isArray(list)||types.isProxy(list)||Object.getPrototypeOf(list)!==Array.prototype)return;
    const length=Object.getOwnPropertyDescriptor(list,'length')?.value;
    if(typeof length!=='number'||!Number.isSafeInteger(length)||length<1||length>64||Reflect.ownKeys(list).length!==length+1)return;
    const rootModules:{modulePath:string;baselineSource:string}[]=[],paths=new Set<string>();let bytes=0;
    for(let index=0;index<length;index++){
      const field=Object.getOwnPropertyDescriptor(list,String(index));if(!field?.enumerable||!Object.hasOwn(field,'value'))return;
      const row=fields(field.value,['modulePath','baselineSource']);
      if(!row||typeof row.modulePath!=='string'||row.modulePath.length>32768||!isAbsolute(row.modulePath)||resolve(row.modulePath)!==row.modulePath||/[\r\n\0]/u.test(row.modulePath)||paths.has(row.modulePath)||typeof row.baselineSource!=='string')return;
      const size=Buffer.byteLength(row.baselineSource);bytes+=size;if(size>maximumLocalDevModuleBytes||bytes>16*1024*1024)return;
      paths.add(row.modulePath);rootModules.push(Object.freeze({modulePath:row.modulePath,baselineSource:row.baselineSource}));
    }
    if(!rootModules.some(row=>row.modulePath===input.modulePath&&row.baselineSource===input.baselineSource))return;
    return Object.freeze({modulePath:input.modulePath,baselineSource:input.baselineSource,queryNodeId:input.queryNodeId,rootModules:Object.freeze(rootModules)});
  }
  return Object.freeze({ modulePath: input.modulePath, baselineSource: input.baselineSource, queryNodeId: input.queryNodeId });
}
function binding(input: LocalRuntimeCompilerEmissionDescriptor, selection: LocalDevQueryProcessSelection): string {
  const fixed=[localRuntimeCompilerBinding(input),selection.modulePath,selection.queryNodeId,createHash('sha256').update(selection.baselineSource).digest('hex')];
  if(selection.rootModules)fixed.push(JSON.stringify(selection.rootModules.map(row=>[row.modulePath,createHash('sha256').update(row.baselineSource).digest('hex')])));
  return `sha256:${createHash('sha256').update(JSON.stringify(fixed)).digest('hex')}`;
}
/** Private parent encoder. The maintained JSON bound includes source bytes and
 * emission metadata together; no arbitrary child entry/executable/env selector. */
export function localDevQueryProcessBoot(input: LocalRuntimeCompilerEmissionDescriptor, selection: LocalDevQueryProcessSelection,
  nonce: string, policy: { readonly timeBudgetMs: number; readonly initializationBudgetMs?: number; readonly maximumGroupRssBytes: number;
    readonly proofDeadlineMs?: number }): LocalDevQueryProcessBoot {
  const snapshot = snapshotLocalRuntimeCompilerEmissionDescriptor(input), selected = selectionSnapshot(selection);
  if (!selected) throw new Error('LOCAL_DEV_QUERY_PROCESS_INPUT_INVALID');
  const request = readLocalDevQueryProcessBoot({ apiVersion: localDevQueryProcessVersion, kind: 'boot', nonce,
    binding: binding(snapshot, selected), input: snapshot, selection: selected, timeBudgetMs: policy.timeBudgetMs, initializationBudgetMs: policy.initializationBudgetMs ?? policy.timeBudgetMs, maximumGroupRssBytes: policy.maximumGroupRssBytes,
    proofDeadlineMs: policy.proofDeadlineMs ?? defaultCompilerProofDeadlineMs });
  if (!request) throw new Error('LOCAL_DEV_QUERY_PROCESS_INPUT_INVALID');
  return request;
}
/** Data decoder only. Genuine discovery/comparison remains in fixed boot code. */
export function readLocalDevQueryProcessBoot(value: unknown): LocalDevQueryProcessBoot | undefined {
  try {
    // Reuse the maintained 8 MiB/node/depth/no-hooks JSON corridor before any
    // nested input processing; it never imports/evaluates the authored source.
    const snapshot = snapshotLocalRuntimeCompilerJson(value);
    const keys = ['apiVersion', 'kind', 'nonce', 'binding', 'input', 'selection', 'timeBudgetMs', 'initializationBudgetMs', 'maximumGroupRssBytes'];
    const data = fields(snapshot, [...keys, 'proofDeadlineMs']) ?? fields(snapshot, keys);
    if (!data || data.apiVersion !== localDevQueryProcessVersion || data.kind !== 'boot'
      || typeof data.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(data.nonce)
      || typeof data.binding !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(data.binding)
      || typeof data.timeBudgetMs !== 'number' || !Number.isSafeInteger(data.timeBudgetMs) || data.timeBudgetMs < 1 || data.timeBudgetMs > 2147483647
      || typeof data.initializationBudgetMs !== 'number' || !Number.isSafeInteger(data.initializationBudgetMs) || data.initializationBudgetMs < 1 || data.initializationBudgetMs > data.timeBudgetMs
      || typeof data.maximumGroupRssBytes !== 'number' || !Number.isSafeInteger(data.maximumGroupRssBytes) || data.maximumGroupRssBytes < 1 || data.maximumGroupRssBytes > 131072 * 1024 * 1024) return;
    const input = snapshotLocalRuntimeCompilerEmissionDescriptor(data.input), selection = selectionSnapshot(data.selection);
    if (!selection || data.binding !== binding(input, selection)) return;
    const proofDeadlineMs = Object.hasOwn(data, 'proofDeadlineMs') ? data.proofDeadlineMs : defaultCompilerProofDeadlineMs;
    if (!isCompilerProofDeadlineMs(proofDeadlineMs)) return;
    return Object.freeze({ apiVersion: localDevQueryProcessVersion, kind: 'boot', nonce: data.nonce, binding: data.binding, input, selection,
      timeBudgetMs: data.timeBudgetMs, initializationBudgetMs: data.initializationBudgetMs, maximumGroupRssBytes: data.maximumGroupRssBytes,
      proofDeadlineMs: Math.min(proofDeadlineMs, data.timeBudgetMs) });
  } catch { return; }
}
export function localDevQueryProcessSession(boot: LocalDevQueryProcessBoot): LocalDevQuerySession {
  return Object.freeze({ apiVersion: localDevQueryRequestVersion, nonce: boot.nonce, binding: boot.binding });
}
export function localDevQueryProcessControl(boot: Pick<LocalDevQueryProcessBoot, 'nonce' | 'binding'>, kind: LocalDevQueryProcessControlKind): LocalDevQueryProcessControl {
  return Object.freeze({ apiVersion: localDevQueryProcessVersion, kind, nonce: boot.nonce, binding: boot.binding });
}
export function readLocalDevQueryProcessControl(value: unknown, boot: Pick<LocalDevQueryProcessBoot, 'nonce' | 'binding'>,
  kind: LocalDevQueryProcessControlKind): LocalDevQueryProcessControl | undefined {
  const data = fields(value, ['apiVersion', 'kind', 'nonce', 'binding']);
  if (!data || data.apiVersion !== localDevQueryProcessVersion || data.kind !== kind || data.nonce !== boot.nonce || data.binding !== boot.binding) return;
  return localDevQueryProcessControl(boot, kind);
}


export { localDevQueryProcessFailurePhases, type LocalDevQueryProcessFailurePhase } from './local-dev-query-failure-phases.js';
export interface LocalDevQueryProcessRefusal {
  readonly apiVersion: typeof localDevQueryProcessVersion; readonly kind: 'refused'; readonly nonce: string; readonly binding: string;
  readonly phase: LocalDevQueryProcessFailurePhase;
  readonly witnessBound?: LocalDevDiscoveryWitnessBound;
  /** The refusal's underlying error, bounded and redacted. */
  readonly cause?: CompilerFailureCause;
}
/** Closed phase data plus a bounded, redacted cause; not an exception/path transport or liveness proof. */
export function localDevQueryProcessRefusal(boot: Pick<LocalDevQueryProcessBoot, 'nonce' | 'binding'>, phase: LocalDevQueryProcessFailurePhase, bound?: LocalDevDiscoveryWitnessBound, cause?: CompilerFailureCause): LocalDevQueryProcessRefusal {
  return localDevQueryFailurePacket(boot,phase,bound,cause);
}
export function readLocalDevQueryProcessRefusal(value: unknown, boot: Pick<LocalDevQueryProcessBoot, 'nonce' | 'binding'>): LocalDevQueryProcessRefusal | undefined {
  const base = ['apiVersion', 'kind', 'nonce', 'binding', 'phase'];
  const data = fields(value, base) ?? fields(value, [...base, 'witnessBound']) ?? fields(value, [...base, 'cause']) ?? fields(value, [...base, 'witnessBound', 'cause']);
  if (!data || data.apiVersion !== localDevQueryProcessVersion || data.kind !== 'refused' || data.nonce !== boot.nonce || data.binding !== boot.binding) return;
  const phase = localDevQueryProcessFailurePhases.find(value => value === data.phase);
  const bound=Object.hasOwn(data,'witnessBound')?readLocalDevDiscoveryWitnessBound(data.witnessBound):undefined;
  if(Object.hasOwn(data,'witnessBound')&&(!bound||phase!=='source-closure-witness-witness-bound'))return;
  const cause=Object.hasOwn(data,'cause')?readCompilerFailureCause(data.cause):undefined;
  if(Object.hasOwn(data,'cause')&&!cause)return;
  return phase ? localDevQueryProcessRefusal(boot, phase,bound,cause) : undefined;
}

export function readLocalDevQueryProcessStartup(value:unknown,boot:Pick<LocalDevQueryProcessBoot,'nonce'|'binding'>){
  const data=fields(value,['apiVersion','kind','nonce','binding','phase'])??fields(value,['apiVersion','kind','nonce','binding','phase','witnessBound']);
  if(!data||data.apiVersion!==localDevQueryProcessVersion||data.kind!=='startup'||data.nonce!==boot.nonce||data.binding!==boot.binding)return;
  const phase=localDevQueryProcessFailurePhases.find(value=>value===data.phase);
  const bound=Object.hasOwn(data,'witnessBound')?readLocalDevDiscoveryWitnessBound(data.witnessBound):undefined;
  if(Object.hasOwn(data,'witnessBound')&&(!bound||phase!=='source-closure-witness-witness-bound'))return;
  return phase?localDevQueryStartupPacket(boot,phase,bound):undefined;
}

export function localDevQueryProcessWatchdog(boot:Pick<LocalDevQueryProcessBoot,'nonce'|'binding'>,notice:LocalDevRuntimeWatchdogNotice){
  const checked=readLocalDevRuntimeWatchdogNotice(notice);if(!checked)throw new Error('LOCAL_DEV_QUERY_PROCESS_INPUT_INVALID');
  return localDevRuntimeWatchdogPacket(boot,checked);
}
export { readLocalDevRuntimeWatchdogPacket as readLocalDevQueryProcessWatchdog } from './local-dev-runtime-watchdog-notice.js';
