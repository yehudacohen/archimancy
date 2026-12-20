// Read-only qualification fixture, not a runtime authority or signal capability.
// Ports must be the owning store/currentness/birth observers in a real gate.
import type { LocalNativeOperationState } from '../../src/local-native-operation-authority.js';

type ReadyState = Pick<LocalNativeOperationState, 'revision' | 'operationId' | 'selectionDigest' | 'epoch' | 'pending' | 'applicationExecution'> & {
  readonly selection: Pick<LocalNativeOperationState['selection'], 'application' | 'profile' | 'selectedPlanDigest' | 'requirementsDigest' | 'cohortDigest'>;
};
export interface M2ProcessBirth { readonly pid: number; readonly seconds: number; readonly microseconds: number; }
interface ProcessRow { readonly nodeId: string; readonly pid: number; readonly configurationDigest: string; }
export interface M2ReadyIncarnationObservation {
  readonly operationId: string; readonly revision: number; readonly epoch: number; readonly activationId: string;
  readonly application: string; readonly profile: string; readonly selectedPlanDigest: string;
  readonly requirementsDigest: string; readonly cohortDigest: string; readonly selectionDigest: string; readonly workloadDigest: string;
  readonly processes: readonly (ProcessRow & { readonly birth: M2ProcessBirth })[];
}
function fail(code: string): never { throw new Error(code); }
function digest(value: string) { return /^(?:sha256:)?[a-f0-9]{64}$/u.test(value); }
function positive(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value > 0; }
function birth(value: M2ProcessBirth, pid: number): M2ProcessBirth {
  if (value.pid !== pid || !positive(value.seconds) || !Number.isSafeInteger(value.microseconds)
    || value.microseconds < 0 || value.microseconds > 999_999) fail('M2_BIRTH_OBSERVATION_INVALID');
  return Object.freeze({ pid, seconds: value.seconds, microseconds: value.microseconds });
}
function sameBirth(a: M2ProcessBirth, b: M2ProcessBirth) { return a.pid === b.pid && a.seconds === b.seconds && a.microseconds === b.microseconds; }

/** Snapshots are issued only to this observer's comparison, never serialized
 * back into runtime authority. This guards the test against copied evidence;
 * unit-test ports alone grant no real lifecycle or operating-system evidence. */
export function createM2ReadyIncarnationObserver(ports: {
  readonly readState: () => Promise<ReadyState | undefined>;
  readonly assertCurrent: () => Promise<void>;
  readonly observeBirth: (pid: number) => Promise<M2ProcessBirth>;
}) {
  const issued = new WeakSet<M2ReadyIncarnationObservation>();
  function project(state: ReadyState | undefined, nodes: readonly string[]) {
    if (!state || !positive(state.revision) || !positive(state.epoch) || !state.pending || state.pending.epoch !== state.epoch || !/^fresh-activation:[a-f0-9]{64}$/u.test(state.pending.id)
      || state.applicationExecution?.state !== 'ready' || state.applicationExecution.epoch !== state.epoch
      || !state.operationId || !state.selection.application || state.selection.profile !== 'local'
      || ![state.selectionDigest, state.applicationExecution.workloadDigest, state.selection.selectedPlanDigest,
        state.selection.requirementsDigest, state.selection.cohortDigest].every(digest)) fail('M2_READY_OBSERVATION_REQUIRED');
    const processes = nodes.map(nodeId => {
      const matches = state.applicationExecution?.processes.filter(row => row.nodeId === nodeId) ?? [];
      if (matches.length !== 1 || !matches[0] || !positive(matches[0].pid) || matches[0].pid > 2_147_483_647
        || !digest(matches[0].configurationDigest)) fail('M2_PROCESS_MEMBERSHIP_INVALID');
      return Object.freeze({ nodeId, pid: matches[0].pid, configurationDigest: matches[0].configurationDigest });
    });
    if (new Set(processes.map(row => row.pid)).size !== nodes.length) fail('M2_PROCESS_MEMBERSHIP_INVALID');
    return Object.freeze({ operationId: state.operationId, revision: state.revision, epoch: state.epoch, activationId:state.pending.id,
      application: state.selection.application, profile: state.selection.profile,
      selectedPlanDigest: state.selection.selectedPlanDigest, requirementsDigest: state.selection.requirementsDigest,
      cohortDigest: state.selection.cohortDigest, selectionDigest: state.selectionDigest,
      workloadDigest: state.applicationExecution.workloadDigest, processes: Object.freeze(processes) });
  }
  const stable = (a: ReturnType<typeof project>, b: ReturnType<typeof project>) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) fail('M2_READY_OBSERVATION_CHANGED');
  };
  return Object.freeze({
    async capture(nodes: readonly string[]): Promise<M2ReadyIncarnationObservation> {
      if (nodes.length !== 2 || nodes.some(node => !node) || new Set(nodes).size !== 2) fail('M2_QUERY_PAIR_REQUIRED');
      const selected = [...nodes];
      await ports.assertCurrent(); const before = project(await ports.readState(), selected);
      const births: M2ProcessBirth[] = [];
      for (const row of before.processes) births.push(birth(await ports.observeBirth(row.pid), row.pid));
      await ports.assertCurrent(); stable(before, project(await ports.readState(), selected));
      for (const [index, row] of before.processes.entries()) {
        const again = birth(await ports.observeBirth(row.pid), row.pid), first = births[index];
        if (!first || !sameBirth(first, again)) fail('M2_PROCESS_BIRTH_CHANGED');
      }
      await ports.assertCurrent(); stable(before, project(await ports.readState(), selected));
      const observed = Object.freeze({ ...before, processes: Object.freeze(before.processes.map((row, index) => {
        const observedBirth = births[index]; if (!observedBirth) fail('M2_BIRTH_OBSERVATION_INVALID');
        return Object.freeze({ ...row, birth: observedBirth });
      })) });
      issued.add(observed); return observed;
    },
    assertUpdate(before: M2ReadyIncarnationObservation, after: M2ReadyIncarnationObservation, alpha: string, beta: string) {
      if (!issued.has(before) || !issued.has(after)) fail('M2_OBSERVATION_NOT_ISSUED');
      if (alpha === beta || before.processes.length !== 2 || after.processes.length !== 2) fail('M2_QUERY_PAIR_REQUIRED');
      if (before.operationId !== after.operationId || before.application !== after.application || before.profile !== after.profile
        || before.selectedPlanDigest !== after.selectedPlanDigest || before.requirementsDigest !== after.requirementsDigest
        || after.epoch !== before.epoch || after.activationId !== before.activationId || after.revision <= before.revision) fail('M2_UPDATE_ROOT_CONTINUITY_INVALID');
      const row = (snapshot: M2ReadyIncarnationObservation, node: string) => snapshot.processes.find(value => value.nodeId === node)
        ?? fail('M2_PROCESS_MEMBERSHIP_INVALID');
      const oldAlpha = row(before, alpha), nextAlpha = row(after, alpha), oldBeta = row(before, beta), nextBeta = row(after, beta);
      if (sameBirth(oldAlpha.birth, nextAlpha.birth)) fail('M2_CHANGED_PROCESS_NOT_REPLACED');
      if (!sameBirth(oldBeta.birth, nextBeta.birth)) fail('M2_UNCHANGED_PROCESS_REPLACED');
      if (oldBeta.configurationDigest !== nextBeta.configurationDigest) fail('M2_UNCHANGED_CONFIGURATION_CHANGED');
      // PID/birth and lifecycle data only. Public changed-response readback,
      // compiler file/currentness proof, original-child join, recovery and close
      // must be independently recorded by the live API gate.
      return Object.freeze({ sameObserver: true, readySnapshotsStable: true, changedAlphaIncarnation: true,
        unchangedBetaIncarnation: true, unchangedBetaConfiguration: true, publicResponsesQualified: false,
        executionFootprintQualified: false, originalRetirementQualified: false, recoveryQualified: false, closeQualified: false });
    },
  });
}
