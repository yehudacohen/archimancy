import { inspectLocalDevHatchetRootDispatch, type LocalDevHatchetRootDispatch } from './local-dev-worker-root.js';

interface CandidateBatch {
  readonly kind: 'accepted-root-record-candidates';
  readonly coverage: 'fenced-maintained-runtime-roots-only';
  readonly offset: number;
  readonly totalCandidates: number;
  readonly fenceRevision: number;
  readonly runIds: readonly string[];
}

/** @internal Exact process-local ledger correspondence ONLY. No package
 * entrypoint export, selected/provider authority, operational materialization,
 * lease currentness, complete ingress, IPC attestation or idle/restart grant.
 * JSON/copies/proxies lose nominal correspondence. Per cursor: max4096 IDs,
 * max32 cached batches of128; the future owner controls cursor lifetime. */
export function prepareLocalDevHatchetRootRecordCandidates(candidate: LocalDevHatchetRootDispatch) {
  const root = inspectLocalDevHatchetRootDispatch(candidate);
  const revision = root.fenceRevision();
  const fenced = () => {
    const outer = root.gatewayAdmissionObservation(), inner = root.observation();
    if (revision >= Number.MAX_SAFE_INTEGER || root.fenceRevision() !== revision || outer.state !== 'fenced'
      || inner.state !== 'fenced' || !outer.dispatchDrained || !inner.dispatchDrained) {
      throw new Error('LOCAL_DEV_WORKFLOW_ROOT_CANDIDATES_NOT_FENCED');
    }
  };
  fenced();
  const snapshot = root.acceptedRoots(); root.reproveAcceptedRoots(snapshot);
  const ids = Object.freeze(snapshot.entries.map((entry, index) => {
    if (entry.sequence !== index || entry.phase !== 'identified' || !entry.runId) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_CANDIDATES_UNCONFIRMED');
    return entry.runId;
  }));
  if (ids.length > 4096) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_CANDIDATES_UNCONFIRMED');
  const check = () => { fenced(); root.reproveAcceptedRoots(snapshot); fenced(); };
  check();
  const count = Math.ceil(ids.length / 128), cache = new Map<number, CandidateBatch>(), issued = new WeakMap<object, CandidateBatch>();
  const reprove = (value: unknown): CandidateBatch => {
    const batch = value && typeof value === 'object' ? issued.get(value) : undefined;
    if (!batch) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_CANDIDATE_BATCH_UNREGISTERED');
    check(); return batch;
  };
  return Object.freeze({
    kind: 'accepted-root-record-candidate-cursor' as const,
    coverage: 'fenced-maintained-runtime-roots-only' as const,
    totalCandidates: ids.length,
    batchCount: count,
    // Empty local history produces NO SQL batch. It does not mean engine idle.
    batch(index: number): CandidateBatch {
      check();
      if (!Number.isSafeInteger(index) || index < 0 || index >= count) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_CANDIDATE_BATCH_INDEX_INVALID');
      const previous = cache.get(index); if (previous) return reprove(previous);
      const offset = index * 128;
      const batch = Object.freeze({ kind: 'accepted-root-record-candidates' as const,
        coverage: 'fenced-maintained-runtime-roots-only' as const, offset, totalCandidates: ids.length, fenceRevision: revision,
        runIds: Object.freeze(ids.slice(offset, offset + 128)) });
      cache.set(index, batch); issued.set(batch, batch); return reprove(batch);
    },
    reprove,
  });
}
