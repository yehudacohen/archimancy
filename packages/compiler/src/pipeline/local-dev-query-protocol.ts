import { inheritLocalRuntimeQueryCompilerRequestFailure, localRuntimeQueryCompilerRequestFailure, type LocalDevQueryExchangeFailureSite } from './local-query-compiler-request-failure.js';
import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { maximumLocalDevModuleBytes } from './local-dev-body-source-tracker.js';

export const localDevQueryRequestVersion = 'archimancy.localDevQueryRequest/v1alpha1', maximumLocalDevQueryRequests = 1024;
const digest = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const failures = new WeakMap<Error, string>();
export const localDevQueryRequestFailure = (check: string, options?: ErrorOptions) => {
  const message = `LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED check=${check}`;
  const cause = new Error(message, options);
  failures.set(cause, message);
  return cause;
};
const exchangeSites = new WeakMap<object, LocalDevQueryExchangeFailureSite>();
export function localDevQueryExchangeFailure(site: LocalDevQueryExchangeFailureSite, options?: ErrorOptions): Error {
  const error = localDevQueryRequestFailure('exchange', options);
  exchangeSites.set(error, site);
  return error;
}
export function localDevQueryExchangeFailureSite(cause: unknown): LocalDevQueryExchangeFailureSite | undefined {
  return cause && typeof cause === 'object' ? exchangeSites.get(cause) : undefined;
}
const forwarded = new Set([
  ['DISCOVERY_CLOSURE', 'input closed busy capacity candidate baseline environment build output member external digest module witness resolver close-incomplete'],
  ['BODY_MODULE', 'candidate path file-stat file-absent file-type file-size file-open file-read file-currentness file-digest'],
  ['QUERY_BODY', 'candidate nested generation callback capacity not-emitted target scope-closed busy writer module-currentness output output-owner output-generation output-changed output-membership output-incomplete output-stale production'],
  ['QUERY_ROOT_SOURCE', 'closed candidate state'],
  ['QUERY_ROOT_BODY_TABLE', 'input generation closed candidate source capture'],
  ['QUERY_ROOT_PARENT_BODY', 'input generation closed busy candidate state source capture'],
  ['QUERY_STAGE', 'frame entries request plan generation collision membership member digest'],
  ['QUERY_PUBLICATION', 'policy private-root context capacity source storage released closed'],
  ['REACTIVE_BUILD', 'policy generation environment lifetime body-baseline body-member body-target option-shape option-size options-changed capacity context-retirement owner-closed owner writer-quiescent writer-active scope-closed writer-failed'],
].flatMap(([family, checks]) => (checks ?? '').split(' ').map(check => `LOCAL_DEV_${family}_CHECKPOINT_REQUIRED check=${check}`)));
export interface LocalDevQuerySession { readonly apiVersion: typeof localDevQueryRequestVersion; readonly nonce: string; readonly binding: string; }
export interface LocalDevQueryBodyRequest extends LocalDevQuerySession { readonly revision: number; readonly source: string; readonly sourceDigest: string; }
export const maximumLocalDevQueryRootModules = 64, maximumLocalDevQueryRootSourceBytes = 16 * 1024 * 1024;
export interface LocalDevQueryRootSourceRow { readonly index: number; readonly source: string; readonly sourceDigest: string; }
export interface LocalDevQueryRootBodyRequest extends LocalDevQuerySession {
  readonly kind: 'root-body-request'; readonly revision: number; readonly queryNodeId: string;
  readonly modules: readonly LocalDevQueryRootSourceRow[]; readonly sourceDigest: string;
}
export interface LocalDevQueryPublicationFrame extends LocalDevQuerySession {
  readonly kind: 'quiescent-byte-publication'; readonly revision: number;
  readonly sourceDigest: string; readonly outputDigest: string; readonly changedArtifactCount: number;
}
function fields(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || types.isProxy(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
  const keys = Reflect.ownKeys(value);
  if (keys.length > 8 || keys.some(key => typeof key !== 'string')) return;
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    if (typeof key !== 'string') return;
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) return;
    Object.defineProperty(result, key, { value: field.value, enumerable: true });
  }
  return result;
}
export function readLocalDevQuerySession(value: unknown): LocalDevQuerySession | undefined {
  const input = fields(value);
  if (!input || Object.keys(input).length !== 3 || input.apiVersion !== localDevQueryRequestVersion
    || typeof input.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(input.nonce)
    || typeof input.binding !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(input.binding)) return;
  return Object.freeze({ apiVersion: localDevQueryRequestVersion, nonce: input.nonce, binding: input.binding });
}
export function readLocalDevQueryBodyRequest(value: unknown, session: LocalDevQuerySession): LocalDevQueryBodyRequest | undefined {
  const input = fields(value);
  if (!input || Object.keys(input).length !== 6 || input.apiVersion !== session.apiVersion || input.nonce !== session.nonce || input.binding !== session.binding
    || typeof input.revision !== 'number' || !Number.isSafeInteger(input.revision) || input.revision < 1 || input.revision > maximumLocalDevQueryRequests
    || typeof input.source !== 'string' || Buffer.byteLength(input.source) > maximumLocalDevModuleBytes || input.sourceDigest !== digest(input.source)) return;
  return Object.freeze({ ...session, revision: input.revision, source: input.source, sourceDigest: digest(input.source) });
}
export function readLocalDevQueryRootSources(value: unknown, expectedCount?: number): readonly LocalDevQueryRootSourceRow[] | undefined {
  if (!value || typeof value !== 'object' || types.isProxy(value) || !Array.isArray(value)
    || Object.getPrototypeOf(value) !== Array.prototype) return;
  const length = Object.getOwnPropertyDescriptor(value, 'length')?.value;
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 || length > maximumLocalDevQueryRootModules
    || expectedCount !== undefined && length !== expectedCount || Reflect.ownKeys(value).length !== length + 1) return;
  const rows: LocalDevQueryRootSourceRow[] = []; let bytes = 0;
  for (let index = 0; index < length; index++) {
    const member = Object.getOwnPropertyDescriptor(value, String(index));
    if (!member?.enumerable || !Object.hasOwn(member, 'value')) return;
    const row = fields(member.value);
    if (!row || Object.keys(row).length !== 3 || row.index !== index || typeof row.source !== 'string') return;
    const size = Buffer.byteLength(row.source); bytes += size;
    if (size > maximumLocalDevModuleBytes || bytes > maximumLocalDevQueryRootSourceBytes) return;
    const sourceDigest = digest(row.source); if (row.sourceDigest !== sourceDigest) return;
    rows.push(Object.freeze({ index, source: row.source, sourceDigest }));
  }
  return Object.freeze(rows);
}
const rootSourceDigest = (queryNodeId: string, modules: readonly LocalDevQueryRootSourceRow[]) =>
  digest(JSON.stringify([queryNodeId, modules.map(row => [row.index, row.sourceDigest])]));
/** @internal Private data only. Count and module ordinals come from the owning
 * cold table, never the request. Distinct kind/exact keys refuse legacy frames.
 * Child graph/capture, source-file, closure and origin checks remain mandatory. */
export function readLocalDevQueryRootBodyRequest(value: unknown, session: LocalDevQuerySession,
  expectedModuleCount: number): LocalDevQueryRootBodyRequest | undefined {
  if (!Number.isSafeInteger(expectedModuleCount) || expectedModuleCount < 1 || expectedModuleCount > maximumLocalDevQueryRootModules) return;
  const input = fields(value);
  if (!input || Object.keys(input).length !== 8 || input.apiVersion !== session.apiVersion || input.nonce !== session.nonce || input.binding !== session.binding
    || input.kind !== 'root-body-request' || typeof input.revision !== 'number' || !Number.isSafeInteger(input.revision)
    || input.revision < 1 || input.revision > maximumLocalDevQueryRequests || typeof input.queryNodeId !== 'string'
    || !input.queryNodeId || input.queryNodeId.length > 2048 || /[\0\r\n]/u.test(input.queryNodeId)) return;
  const modules = readLocalDevQueryRootSources(input.modules, expectedModuleCount);
  if (!modules) return;
  const sourceDigest = rootSourceDigest(input.queryNodeId, modules); if (input.sourceDigest !== sourceDigest) return;
  return Object.freeze({ ...session, kind: 'root-body-request', revision: input.revision,
    queryNodeId: input.queryNodeId, modules, sourceDigest });
}
/** @internal Encoder for the parent-derived whole-source proposal. It carries
 * no path, environment, graph, provider, credential, process or Ready field. */
export function localDevQueryRootBodyRequest(session: LocalDevQuerySession, revision: number, queryNodeId: string,
  sources: readonly LocalDevQueryRootSourceRow[]): LocalDevQueryRootBodyRequest {
  const current = readLocalDevQuerySession(session), modules = readLocalDevQueryRootSources(sources);
  if (!current || !modules || typeof queryNodeId !== 'string') throw localDevQueryRequestFailure('root-request');
  const request = readLocalDevQueryRootBodyRequest({ ...current, kind: 'root-body-request', revision, queryNodeId,
    modules, sourceDigest: rootSourceDigest(queryNodeId, modules) }, current, modules.length);
  if (!request) throw localDevQueryRequestFailure('root-request');
  return request;
}
export function isLocalDevQueryPublicationAdvance(value: unknown, frame: LocalDevQueryPublicationFrame): boolean {
  const ack = fields(value);
  return !!ack && Object.keys(ack).length === 6 && ack.apiVersion === frame.apiVersion && ack.nonce === frame.nonce && ack.binding === frame.binding
    && ack.kind === 'advance' && ack.revision === frame.revision && ack.outputDigest === frame.outputDigest;
}

/** @internal Data encoder only. It carries source bytes on the private request,
 * never evaluates them or issues a source/currentness/authority receipt. */
export function localDevQueryBodyRequest(session: LocalDevQuerySession, revision: number, source: string) {
  return Object.freeze({ ...session, revision, source, sourceDigest: digest(source) });
}

/** The public message remains closed; preserve the original local cause without
 * serializing it into the private IPC/nominal diagnostic DATA. */
export function localDevQueryRequestCause(cause: unknown): Error {
  const fallback = 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED check=preparation';
  let message = fallback;
  if (types.isNativeError(cause) && !types.isProxy(cause)) {
    const issued = failures.get(cause);
    if (issued !== undefined
      && (exchangeSites.has(cause) || localRuntimeQueryCompilerRequestFailure(cause)?.check === 'exchange')) return cause;
    const field = Object.getOwnPropertyDescriptor(cause, 'message');
    message = issued ?? (field && Object.hasOwn(field, 'value') && typeof field.value === 'string' && forwarded.has(field.value)
      ? field.value : fallback);
  }
  const result = new Error(message, { cause });
  failures.set(result, message);
  inheritLocalRuntimeQueryCompilerRequestFailure(cause, result);
  return result;
}

const exchangeVersion = 'archimancy.localDevQueryExchange/v1alpha1';
export interface LocalDevQueryStageExchange {
  readonly apiVersion: typeof exchangeVersion; readonly kind: 'advance-stage' | 'validated-stage';
  readonly nonce: string; readonly binding: string; readonly revision: number;
  readonly sourceDigest: string; readonly stageDigest: string; readonly outputDigest: string;
}
const isDigest = (value: unknown): value is string => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
export function localDevQueryStageExchange(kind: LocalDevQueryStageExchange['kind'],
  frame: { readonly nonce: string; readonly binding: string; readonly revision: number; readonly sourceDigest: string; readonly stageDigest: string },
  outputDigest: string): LocalDevQueryStageExchange {
  return Object.freeze({ apiVersion: exchangeVersion, kind, nonce: frame.nonce, binding: frame.binding, revision: frame.revision,
    sourceDigest: frame.sourceDigest, stageDigest: frame.stageDigest, outputDigest });
}
/** A matching data frame is correlation, never compiler completion or custody. */
export function readLocalDevQueryStageExchange(value: unknown, expected: Omit<LocalDevQueryStageExchange, 'apiVersion' | 'outputDigest'>,
  outputDigest?: string): LocalDevQueryStageExchange {
  const input = fields(value);
  if (!input || Object.keys(input).length !== 8 || input.apiVersion !== exchangeVersion || input.kind !== expected.kind
    || input.nonce !== expected.nonce || input.binding !== expected.binding || input.revision !== expected.revision
    || input.sourceDigest !== expected.sourceDigest || input.stageDigest !== expected.stageDigest || !isDigest(input.outputDigest)
    || (outputDigest !== undefined && input.outputDigest !== outputDigest)) throw localDevQueryRequestFailure('acknowledgement');
  return localDevQueryStageExchange(expected.kind, expected, input.outputDigest);
}
