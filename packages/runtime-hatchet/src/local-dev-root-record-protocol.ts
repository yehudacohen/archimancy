import { captureLocalDevRootRecordSession, localDevRootRecordDataFields, localDevRootRecordWireVersion, type LocalDevRootRecordSession } from './local-dev-root-record-wire.js';
export type LocalDevRootRecordControlKind = 'request-root-candidates' | 'accept-root-candidates' | 'root-candidates-joined';
export interface LocalDevRootRecordControl extends LocalDevRootRecordSession {
  readonly apiVersion: typeof localDevRootRecordWireVersion;
  readonly kind: LocalDevRootRecordControlKind;
  readonly fenceRevision: number;
}
const kinds = ['request-root-candidates','accept-root-candidates','root-candidates-joined'];
/** @internal Closed correlation controls only. Request revision is always0;
 * accept/joined must correspond to the data frame's exact local revision. No
 * payload, path, deadline/clock override, SQL, resume or authority operation. */
export function readLocalDevRootRecordControl(value: unknown, expected: LocalDevRootRecordSession,
  kind: LocalDevRootRecordControlKind, revision?: number): LocalDevRootRecordControl | undefined {
  const session = captureLocalDevRootRecordSession(expected);
  const data = localDevRootRecordDataFields(value,['apiVersion','kind','nonce','binding','generation','request','fenceRevision']);
  if (!kinds.includes(kind) || !data || data.apiVersion !== localDevRootRecordWireVersion || data.kind !== kind
    || data.nonce !== session.nonce || data.binding !== session.binding || data.generation !== session.generation || data.request !== session.request
    || typeof data.fenceRevision !== 'number' || !Number.isSafeInteger(data.fenceRevision) || data.fenceRevision < 0 || data.fenceRevision >= Number.MAX_SAFE_INTEGER
    || (kind === 'request-root-candidates' && data.fenceRevision !== 0) || (revision !== undefined && data.fenceRevision !== revision)) return;
  return Object.freeze({ apiVersion:localDevRootRecordWireVersion,kind,...session,fenceRevision:data.fenceRevision });
}
export function localDevRootRecordControl(session: LocalDevRootRecordSession, kind: LocalDevRootRecordControlKind, fenceRevision: number): LocalDevRootRecordControl {
  const data = readLocalDevRootRecordControl({ apiVersion:localDevRootRecordWireVersion,kind,...captureLocalDevRootRecordSession(session),fenceRevision },session,kind);
  if (!data) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_CONTROL_INVALID');
  return data;
}
