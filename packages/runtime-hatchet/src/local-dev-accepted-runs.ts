/** @internal Bounded, process-local root dispatch candidates. No provider
 * materialization, complete ingress, idle, currentness or authority proof. */
const maximumEntries = 4096;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Phase = 'awaiting-reference' | 'awaiting-run-id' | 'identified' |
  'dispatch-unconfirmed' | 'run-id-unconfirmed' | 'run-id-invalid' | 'duplicate-run-id';
interface Entry { readonly sequence: number; phase: Phase; runId?: string; }
/** @internal Named only so private cross-module declaration emit can refer to it. */
export interface LocalDevHatchetAcceptedRootSnapshot {
  readonly kind: 'accepted-root-candidates';
  readonly coverage: 'maintained-runtime-roots-only';
  readonly capacityExceeded: boolean;
  readonly entries: readonly Readonly<Entry>[];
}

/** Reservation precedes the SDK effect. Failed/ambiguous requests never vanish;
 * timeout of the caller does not settle a reservation. Only actual SDK settlement
 * changes it. Full/colliding/invalid histories remain unsuitable for reuse. */
export function createLocalDevHatchetAcceptedRuns() {
  const entries: Entry[] = [];
  const ids = new Set<string>();
  let capacityExceeded = false, version = 0;
  const snapshots = new WeakMap<object, { version: number; snapshot: LocalDevHatchetAcceptedRootSnapshot }>();
  const phase = (entry: Entry, next: Phase) => { entry.phase = next; version++; };
  return Object.freeze({
    reserve() {
      if (entries.length === maximumEntries) { if (!capacityExceeded) version++; capacityExceeded = true; return undefined; }
      const entry: Entry = { sequence: entries.length, phase: 'awaiting-reference' };
      entries.push(entry); version++;
      return Object.freeze({
        reference() { if (entry.phase === 'awaiting-reference') phase(entry, 'awaiting-run-id'); },
        identified(value: unknown) {
          if (entry.phase !== 'awaiting-run-id') return;
          if (typeof value !== 'string' || value.length !== 36 || !uuid.test(value)) { phase(entry, 'run-id-invalid'); return; }
          const id = value.toLowerCase();
          if (ids.has(id)) { phase(entry, 'duplicate-run-id'); return; }
          ids.add(id); entry.runId = id; phase(entry, 'identified');
        },
        unconfirmed() {
          if (entry.phase === 'awaiting-reference') phase(entry, 'dispatch-unconfirmed');
          else if (entry.phase === 'awaiting-run-id') phase(entry, 'run-id-unconfirmed');
        },
      });
    },
    observation() {
      const snapshot = Object.freeze({ kind: 'accepted-root-candidates' as const,
        coverage: 'maintained-runtime-roots-only' as const, capacityExceeded,
        entries: Object.freeze(entries.map(entry => Object.freeze({ ...entry }))),
      });
      snapshots.set(snapshot, { version, snapshot });
      return snapshot;
    },
    // Local point-in-time correspondence only. The selected provider must still
    // establish operational materialization/currentness and complete ingress.
    reprove(snapshot: unknown): LocalDevHatchetAcceptedRootSnapshot {
      const issued = typeof snapshot === 'object' && snapshot !== null ? snapshots.get(snapshot) : undefined;
      if (!issued) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_SNAPSHOT_UNREGISTERED');
      if (issued.version !== version) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_SNAPSHOT_STALE');
      if (capacityExceeded || entries.some(entry => entry.phase !== 'identified')) throw new Error('LOCAL_DEV_WORKFLOW_ROOT_HISTORY_UNCONFIRMED');
      return issued.snapshot;
    },
  });
}
