import { maximumLocalDevQueryRequests } from './local-dev-query-protocol.js';
import { isLocalRuntimeRootEditBaseline } from './local-application-runtime.js';
import { captureLocalDevQueryNativeRuntimeBytes, reproveLocalDevQueryNativeRuntimeBinding, reproveLocalDevQueryNativeRuntimeBytes,
  releaseLocalDevQueryNativeRuntimeBytes, type LocalDevQueryNativeRuntimeBytes } from './local-dev-query-native-runtime.js';

type Workloads = Awaited<ReturnType<typeof reproveLocalDevQueryNativeRuntimeBytes>>;
export interface LocalDevQueryPreparedRootBytes { readonly kind: 'prepared-query-root-bytes'; }
const invalid = (check: 'policy' | 'closed' | 'capacity' | 'busy' | 'origin' | 'state' | 'currentness' | 'selection') =>
  new Error(`LOCAL_DEV_QUERY_BYTE_LIFETIME_CHECKPOINT_REQUIRED check=${check}`);

/** @internal Issuer-owned BYTE bookkeeping only, not another resource graph or
 * lease. No process/provider call, Ready receipt, private adoption or API issuance
 * occurs here. The API must join all root users before closing this owner, then
 * close the underlying warm and cold storage owners.
 * The private host selects one existing query under the exact baseline and
 * supplies its existing generation-pin capacity explicitly;
 * total accepted preparations are bounded by the supplier request ceiling too. */
export function createLocalDevQueryRuntimeByteLifetime(baseline: unknown, queryNodeId: string, maximumRoots: number) {
  if (typeof queryNodeId !== 'string' || !queryNodeId || /[\0\r\n]/u.test(queryNodeId)) throw invalid('policy');
  if (!Number.isSafeInteger(maximumRoots) || maximumRoots < 1 || maximumRoots > maximumLocalDevQueryRequests) throw invalid('policy');
  type Record = { candidate: unknown; state: 'preparing' | 'prepared' | 'serving' | 'retired';
    bytes?: LocalDevQueryNativeRuntimeBytes; workloads?: Workloads };
  const origins = new WeakMap<object, Record>(), retained = new Set<Record>();
  let phase: 'open' | 'closing' | 'closed' = 'open', serial: Promise<void> = Promise.resolve(), closing: Promise<void> | undefined;
  const retainedBaseline = isLocalRuntimeRootEditBaseline(baseline);
  let serving: Record | undefined, accepted = 0, pending = 0, retired = 0;
  const clearRetired = (record: Record) => { record.state = 'retired'; record.candidate = undefined; delete record.bytes; delete record.workloads; };
  const assertOpen = () => { if (phase !== 'open') throw invalid('closed'); };
  const recordFor = (token: unknown) => {
    const record = token && typeof token === 'object' ? origins.get(token) : undefined;
    if (!record) throw invalid('origin'); return record;
  };
  const enqueue = <T>(use: () => Promise<T>, preparation = false): Promise<T> => {
    if (phase !== 'open') return Promise.reject(invalid('closed'));
    if (pending >= maximumRoots) return Promise.reject(invalid('busy'));
    if (preparation && accepted >= maximumLocalDevQueryRequests) return Promise.reject(invalid('capacity'));
    if (preparation) accepted++; pending++;
    const result = serial.then(async () => { assertOpen(); return use(); }).finally(() => { pending--; });
    serial = result.then(() => {}, () => {}); return result;
  };
  const heldBytes = (record: Record) => {
    if (!record.bytes || !record.workloads || !retained.has(record) || record.state === 'preparing' || record.state === 'retired') throw invalid('state');
    return record.bytes;
  };
  const historical = async (record: Record) => {
    const current = await reproveLocalDevQueryNativeRuntimeBytes(heldBytes(record)); assertOpen();
    if (current !== record.workloads) throw invalid('currentness'); return current;
  };
  const bindingFor = async (candidate: unknown) => {
    const next = await reproveLocalDevQueryNativeRuntimeBinding(candidate); assertOpen();
    if (next.baseline !== baseline) throw invalid('origin');
    if (next.queryNodeId !== queryNodeId) throw invalid('selection'); return next.workloads;
  };
  const prospective = async (record: Record, verifyOwnerReads?: () => Promise<void>) => {
    const next = await bindingFor(record.candidate);
    // The root edit proof already reads the exact publication and changed
    // launch files. The serial owner holds that same publication for serving.
    if (retainedBaseline) {
      heldBytes(record);
      if (next !== record.workloads) throw invalid('currentness');
      if (verifyOwnerReads) {
        await verifyOwnerReads();
        if (await bindingFor(record.candidate) !== next) throw invalid('currentness');
      }
      return next;
    }
    if (next !== await historical(record)) throw invalid('currentness');
    if (verifyOwnerReads) {
      await verifyOwnerReads();
      if (next !== await historical(record)) throw invalid('currentness');
    }
    if (await bindingFor(record.candidate) !== next) throw invalid('currentness'); return next;
  };
  return Object.freeze({
    observation() { return Object.freeze({ state: phase, retainedRoots: retained.size, servingRoots: serving ? 1 : 0,
      preparedRoots: [...retained].filter(row => row.state === 'prepared').length, pending, acceptedPreparations: accepted, retired, maximumRoots }); },
    prepare(candidate: unknown): Promise<LocalDevQueryPreparedRootBytes> {
      if (phase !== 'open') return Promise.reject(invalid('closed'));
      if (retained.size >= maximumRoots) return Promise.reject(invalid('capacity'));
      const record: Record = { candidate, state: 'preparing' }; retained.add(record);
      const result = enqueue(async () => {
        try {
          record.workloads = await bindingFor(candidate); assertOpen();
          record.bytes = await captureLocalDevQueryNativeRuntimeBytes(candidate); assertOpen();
          record.state = 'prepared';
          // Capture finishes by re-entering the exact candidate and its
          // publication. No effect or external observer runs before issuance.
          if (!retainedBaseline) await prospective(record);
          assertOpen();
          const token: LocalDevQueryPreparedRootBytes = Object.freeze({ kind: 'prepared-query-root-bytes' }); origins.set(token, record); return token;
        } catch (cause) {
          if (record.bytes) await releaseLocalDevQueryNativeRuntimeBytes(record.bytes);
          clearRetired(record); retained.delete(record); throw cause;
        }
      }, true);
      // A queued operation refused before its body starts has acquired no byte
      // reference. Remove only that empty reservation, never a failed live root.
      return result.catch(cause => { if (record.state === 'preparing' && !record.bytes) retained.delete(record); throw cause; });
    },
    /** Re-enter current source and historical bytes for a prospective issuance.
     * The enclosing private owner can include its fixed read-only checks in the
     * same before/after proofs. Those checks may not re-enter this serial owner. */
    reprovePrepared(token: unknown, verifyOwnerReads?: () => Promise<void>): Promise<Workloads> {
      let record: Record; try { record = recordFor(token); } catch (cause) { return Promise.reject(cause); }
      return enqueue(async () => {
        if (record.state !== 'prepared') throw invalid('state');
        return prospective(record, verifyOwnerReads);
      });
    },
    /** Call ONLY after the API's owning apply joined and durable Ready committed.
     * The callback is its existing claim/currentness fence, never a request flag.
     * A refused/suspended callback keeps both generations and prior serving hold.
     * Source currentness was fenced before issuance. A new unsubmitted edit after
     * durable Ready must not invalidate accounting for that committed generation. */
    commitServingBytes(token: unknown, assertCurrent: () => Promise<void>): Promise<void> {
      let record: Record; try { record = recordFor(token); } catch (cause) { return Promise.reject(cause); }
      return enqueue(async () => {
        if (serving === record) { await assertCurrent(); assertOpen(); await historical(record); return; }
        if (record.state !== 'prepared') throw invalid('state');
        await assertCurrent(); assertOpen(); await historical(record); await assertCurrent(); assertOpen();
        const previous = serving;
        record.state = 'serving'; serving = record;
        if (previous) {
          // Accounting only; the existing storage owners retain shared physical
          // pins until their joined close. No deletion or process stop occurs.
          if (previous.bytes) await releaseLocalDevQueryNativeRuntimeBytes(previous.bytes);
          clearRetired(previous); retained.delete(previous); retired++;
        }
      });
    },
    /** Release only an unissued preparation after its API preparation failed,
     * or after all users of a refused generation have joined. This is byte
     * accounting, never process retirement. A serving root cannot be discarded. */
    discardPrepared(token: unknown): Promise<void> {
      let record: Record; try { record = recordFor(token); } catch (cause) { return Promise.reject(cause); }
      return enqueue(async () => {
        if (record.state === 'retired') return;
        if (record.state !== 'prepared' || serving === record) throw invalid('state');
        if (record.bytes) await releaseLocalDevQueryNativeRuntimeBytes(record.bytes);
        clearRetired(record); retained.delete(record); retired++;
      });
    },
    /** Existing serving bytes only: a later edit is not falsely reported as
     * permission to issue that historical source again. */
    reproveServing(token: unknown): Promise<Workloads> {
      let record: Record; try { record = recordFor(token); } catch (cause) { return Promise.reject(cause); }
      return enqueue(async () => { if (serving !== record || record.state !== 'serving') throw invalid('state'); return historical(record); });
    },
    close(): Promise<void> {
      if (closing) return closing;
      phase = 'closing';
      closing = serial.then(async () => {
        for (const record of retained) {
          if (record.bytes) await releaseLocalDevQueryNativeRuntimeBytes(record.bytes);
          clearRetired(record);
        }
        retained.clear(); serving = undefined; phase = 'closed';
      });
      return closing;
    },
  });
}
