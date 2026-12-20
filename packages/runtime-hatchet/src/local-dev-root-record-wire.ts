import { types } from 'node:util';

export const localDevRootRecordWireVersion = 'archimancy.localDevWorkflowRootCandidates/v1alpha1';
const version = localDevRootRecordWireVersion;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
export interface LocalDevRootRecordSession {
  readonly nonce: string;
  readonly binding: string;
  readonly generation: number;
  readonly request: number;
}
export interface LocalDevRootRecordFrame extends LocalDevRootRecordSession {
  readonly apiVersion: typeof version;
  readonly kind: 'root-candidate-data';
  readonly fenceRevision: number;
  readonly runIds: readonly string[];
}
/** @internal Strict own data snapshot shared by the private transfer codecs. */
export function localDevRootRecordDataFields(value: unknown, names: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || types.isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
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
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER;
}
/** Correlation DATA only. The future ApplicationProcess owner must supply the
 * exact retained channel and source-issued generation/currentness. No JSON,
 * nonce, PID, diagnostic token or session object grants native-read authority. */
export function captureLocalDevRootRecordSession(value: unknown): LocalDevRootRecordSession {
  const data = localDevRootRecordDataFields(value, ['nonce', 'binding', 'generation', 'request']);
  if (!data || typeof data.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(data.nonce)
    || typeof data.binding !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(data.binding)
    || !positive(data.generation) || !positive(data.request)) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_TRANSFER_SESSION_INVALID');
  return Object.freeze({ nonce: data.nonce, binding: data.binding, generation: data.generation, request: data.request });
}
/** Strict bounded decoder, not an authority/idle/completeness validator. At most
 * 4096 UUIDs (~148 KiB JSON); no payload, SQL, coordinates, paths or credentials.
 * Reject proxies/accessors/extra fields before reading their values. */
export function readLocalDevRootRecordFrame(value: unknown, expected: LocalDevRootRecordSession): LocalDevRootRecordFrame | undefined {
  const session = captureLocalDevRootRecordSession(expected);
  const data = localDevRootRecordDataFields(value, ['apiVersion', 'kind', 'nonce', 'binding', 'generation', 'request', 'fenceRevision', 'runIds']);
  if (!data || data.apiVersion !== version || data.kind !== 'root-candidate-data' || data.nonce !== session.nonce
    || data.binding !== session.binding || data.generation !== session.generation || data.request !== session.request
    || typeof data.fenceRevision !== 'number' || !Number.isSafeInteger(data.fenceRevision)
    || data.fenceRevision < 0 || data.fenceRevision >= Number.MAX_SAFE_INTEGER) return;
  const ids = data.runIds;
  if (!ids || typeof ids !== 'object' || types.isProxy(ids) || !Array.isArray(ids) || Object.getPrototypeOf(ids) !== Array.prototype) return;
  const length = Object.getOwnPropertyDescriptor(ids, 'length');
  if (!length || !Object.hasOwn(length, 'value') || !Number.isSafeInteger(length.value) || length.value < 0 || length.value > 4096) return;
  if (Reflect.ownKeys(ids).length !== length.value + 1) return;
  const captured: string[] = [], seen = new Set<string>();
  for (let index = 0; index < length.value; index++) {
    const field = Object.getOwnPropertyDescriptor(ids, String(index)), id: unknown = field?.value;
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || typeof id !== 'string' || id.length !== 36 || !uuid.test(id) || seen.has(id)) return;
    seen.add(id); captured.push(id);
  }
  return Object.freeze({ apiVersion: version, kind: 'root-candidate-data', ...session,
    fenceRevision: data.fenceRevision, runIds: Object.freeze(captured) });
}
export function localDevRootRecordFrame(session: LocalDevRootRecordSession, fenceRevision: number, runIds: readonly string[]): LocalDevRootRecordFrame {
  const frame = readLocalDevRootRecordFrame({ apiVersion: version, kind: 'root-candidate-data', ...captureLocalDevRootRecordSession(session), fenceRevision, runIds }, session);
  if (!frame) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_TRANSFER_FRAME_INVALID');
  return frame;
}
