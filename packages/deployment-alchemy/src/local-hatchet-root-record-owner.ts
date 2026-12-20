import { captureLocalHatchetRootCandidateIds, captureLocalHatchetRootRecordIds, type LocalHatchetRootRecordObservation } from './local-hatchet-root-records.js';

interface Request { readonly bindingId: string; readonly runIds: readonly string[]; readonly scope?: 'candidate-root-records' }
type Reader = (request: Request, signal: AbortSignal) => Promise<LocalHatchetRootRecordObservation>;
const owners = new WeakMap<object, (request: Request) => Promise<LocalHatchetRootRecordObservation>>();
// Keep the exact owned pool reachable when its retirement was not confirmed.
// Neither an error message nor a lookalike error grants this custody class.
const unretiredPools = new WeakMap<object, object>();
export function localHatchetRootRecordRetirementFailure(pool: object): Error {
  const failure = new Error('LOCAL_HATCHET_ROOT_RECORD_POOL_RETIREMENT_UNCONFIRMED');
  unretiredPools.set(failure, pool); return failure;
}

/** @internal Bound ONLY by the existing native owner; not a public entrypoint.
 * One read, no queue. Close withholds success until the read and its own pool
 * join. A failed pool retirement remains sticky; this is not a retry/repair API.
 * No deadline-success receipt: a hung owned driver can keep close incomplete. */
export function bindLocalHatchetRootRecordOwner(handle: object, reader: Reader): { close(): Promise<void> } {
  if (owners.has(handle)) throw new Error('LOCAL_HATCHET_ROOT_RECORD_OWNER_ALREADY_BOUND');
  let active: { readonly cancellation: AbortController; readonly joined: Promise<LocalHatchetRootRecordObservation> } | undefined;
  let closing: Promise<void> | undefined, closed = false, custodyFailure: unknown;
  owners.set(handle, async request => {
    if (closed) throw new Error('LOCAL_HATCHET_ROOT_RECORD_OWNER_RETIRED');
    if (active) throw new Error('LOCAL_HATCHET_ROOT_RECORD_OWNER_BUSY');
    const cancellation = new AbortController();
    const joined = Promise.resolve().then(() => {
      cancellation.signal.throwIfAborted(); return reader(request, cancellation.signal);
    }).then(value => {
      cancellation.signal.throwIfAborted(); return value;
    }).catch(cause => {
      if (cause && typeof cause === 'object' && unretiredPools.has(cause)) custodyFailure = cause;
      throw cause;
    }).finally(() => { if (active?.joined === joined) active = undefined; });
    active = { cancellation, joined };
    return joined;
  });
  return Object.freeze({ close() {
    if (!closing) {
      closed = true;
      const pending = active;
      pending?.cancellation.abort(new Error('LOCAL_HATCHET_ROOT_RECORD_OWNER_RETIRED'));
      closing = (async () => {
        try { await pending?.joined; } catch { /* A joined read refusal is not a pool retirement failure. */ }
        if (custodyFailure) throw custodyFailure;
      })();
    }
    return closing;
  } });
}

/** Exact handle lookup. No method/getter/proxy invocation and no caller SQL,
 * database coordinates, tenant or credentials. No copied/proxied handle works. */
export async function readLocalHatchetRootRecordsFromOwner(handle: object, bindingId: string,
  runIds: readonly string[]): Promise<LocalHatchetRootRecordObservation> {
  const reader = owners.get(handle);
  if (!reader) throw new Error('LOCAL_HATCHET_ROOT_RECORD_OWNER_UNAVAILABLE');
  if (typeof bindingId !== 'string' || bindingId.length < 1 || bindingId.length > 4096 || [...bindingId].some(value => value.charCodeAt(0) < 32 || value.charCodeAt(0) === 127)) {
    throw new Error('LOCAL_HATCHET_ROOT_RECORD_REQUEST_INVALID');
  }
  const request = Object.freeze({ bindingId, runIds: captureLocalHatchetRootRecordIds(runIds) });
  // The registry owns cancellation; callers cannot replace the owner's fence.
  return reader(request);
}

/** @internal One joined candidate read through the SAME selected owner. The
 * fixed scope only requests bounded batches, never caller SQL/credentials,
 * selected authority, task completeness, quiescence or permission to restart.
 * Empty candidates make no SQL request and do not mean engine idle. */
export async function readLocalHatchetRootCandidateRecordsFromOwner(handle: object, bindingId: string,
  runIds: readonly string[]): Promise<LocalHatchetRootRecordObservation> {
  const reader = owners.get(handle);
  if (!reader) throw new Error('LOCAL_HATCHET_ROOT_RECORD_OWNER_UNAVAILABLE');
  if (typeof bindingId !== 'string' || bindingId.length < 1 || bindingId.length > 4096 || [...bindingId].some(value => value.charCodeAt(0) < 32 || value.charCodeAt(0) === 127)) {
    throw new Error('LOCAL_HATCHET_ROOT_RECORD_REQUEST_INVALID');
  }
  const request: Request = Object.freeze({ bindingId,runIds:captureLocalHatchetRootCandidateIds(runIds),scope:'candidate-root-records' });
  return reader(request);
}
