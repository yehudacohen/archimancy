import { randomUUID } from 'node:crypto';
import type { ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import { isIssuedLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import type { ApplicationAlchemyBorrowedOperationalLease } from './operational-lease.js';
import type { ApplicationProcessStartCustody } from './application-process-resource.js';

// Private native-host policy: at most 4096 initial child attempts per scope.
// Independent of application semantics; overflow refuses before another spawn.
const maximumInitialProcessCustodyAttempts = 4096;
interface InitialAttempt {
  readonly apiVersion: 'archimancy.initialProcessCustody/v1alpha1';
  readonly epoch: number;
  readonly applyGeneration: 1;
  readonly scope: string;
  readonly attempt: number;
  readonly nodeId: string;
  readonly requirementsDigest: string;
  readonly configurationDigest: string;
  readonly state: 'intent' | 'spawned' | 'joined-close' | 'no-spawn';
  readonly pid?: number;
}

/** Aggregate snapshot of locally observed attempt transitions. Spawned rows
 * can include a process whose exit has not joined. */
export interface ApplicationInitialProcessObservation {
  readonly selected: number;
  readonly pending: number;
  readonly spawned: number;
  readonly ready: number;
  readonly joined: number;
  readonly noSpawn: number;
}

/** @internal Append-only initial-start attempt rows and their in-memory observation. Rows grant no effects or adoption. */
export function createApplicationInitialProcessCustody(lease: ApplicationAlchemyBorrowedOperationalLease,
  workloads: ApplicationLocalRuntimeWorkloadContract, maximumAttempts = maximumInitialProcessCustodyAttempts) {
  if (!isIssuedLocalRuntimeWorkloadContributions(workloads)
    || !Number.isSafeInteger(maximumAttempts) || maximumAttempts < 1 || maximumAttempts > maximumInitialProcessCustodyAttempts) {
    throw new Error('LOCAL_INITIAL_PROCESS_CUSTODY_INPUT_INVALID');
  }
  const declarations = new Map(workloads.processes.map(value => [value.nodeId, value.props.configurationDigest]));
  if (declarations.size !== workloads.processes.length) throw new Error('LOCAL_INITIAL_PROCESS_CUSTODY_INPUT_INVALID');
  const scope = randomUUID(), epoch = lease.epoch;
  let next = 0, recording = true;
  const prefix = `native-application/initial-process-custody-v1/${epoch}/${scope}/`;
  const records = new Map<string, { revision: number; value: InitialAttempt }>();
  // Readiness is observed in memory alongside the existing durable attempt.
  const readyAttempts = new Set<string>();
  const fail = (code: string): never => { throw new Error('LOCAL_INITIAL_PROCESS_CUSTODY_' + code); };
  // Source-owned row transitions share one local queue.
  let pending: Promise<unknown> = Promise.resolve();
  const serialize = <T>(run: () => Promise<T>): Promise<T> => {
    const result = pending.then(run); pending = result.catch(() => undefined); return result;
  };
  const commit = (key: string, previous: number, value: InitialAttempt) => serialize(async () => {
    await lease.assertCurrent();
    const revision = await lease.commitRecord({ key, expectedRevision: previous, value });
    await lease.assertCurrent();
    records.set(key, { revision, value: Object.freeze(value) });
  });
  const custody: ApplicationProcessStartCustody = Object.freeze({
    async begin(nodeId: string, configurationDigest: string) {
      if (!recording) return undefined;
      if (declarations.get(nodeId) !== configurationDigest) return fail('DECLARATION_CHANGED');
      if (next >= maximumAttempts) return fail('OVERFLOW');
      const attempt = ++next;
      const key = `${prefix}${attempt}`;
      const origin: Omit<InitialAttempt, 'state' | 'pid'> = { apiVersion: 'archimancy.initialProcessCustody/v1alpha1',
        epoch, applyGeneration: 1, scope, attempt, nodeId, requirementsDigest: workloads.requirementsDigest, configurationDigest };
      await commit(key, 0, { ...origin, state: 'intent' });
      let pid: number | undefined, closed: Promise<void> | undefined, absent: Promise<void> | undefined;
      return Object.freeze({
        async spawned(actualPid: number) {
          if (!Number.isSafeInteger(actualPid) || actualPid < 1 || pid !== undefined || closed || absent) return fail('TRANSITION_INVALID');
          pid = actualPid;
          const row = records.get(key); if (!row || row.value.state !== 'intent') return fail('TRANSITION_INVALID');
          await commit(key, row.revision, { ...origin, state: 'spawned', pid });
        },
        ready() {
          if (records.get(key)?.value.state === 'spawned') readyAttempts.add(key);
        },
        joinedClose(actualPid: number) {
          if (!Number.isSafeInteger(actualPid) || actualPid < 1 || (pid !== undefined && actualPid !== pid) || absent) { return Promise.reject(new Error('LOCAL_INITIAL_PROCESS_CUSTODY_TRANSITION_INVALID')); }
          if (closed) return closed;
          pid = actualPid;
          closed = (async () => {
            const row = records.get(key); if (!row || (row.value.state !== 'spawned' && row.value.state !== 'intent')) return fail('TRANSITION_INVALID');
            await commit(key, row.revision, { ...origin, state: 'joined-close', pid });
          })();
          return closed;
        },
        noSpawn() {
          if (absent) return absent;
          absent = (async () => {
            const row = records.get(key); if (pid !== undefined || closed || !row || row.value.state !== 'intent') return fail('TRANSITION_INVALID');
            await commit(key, row.revision, { ...origin, state: 'no-spawn' });
          })();
          return absent;
        },
      });
    },
  });
  return Object.freeze({ custody,
    observation(): ApplicationInitialProcessObservation {
      let pending = next - records.size, spawned = 0, ready = 0, joined = 0, noSpawn = 0;
      for (const [key, { value }] of records) {
        switch (value.state) {
          case 'intent': pending++; break;
          case 'spawned':
            spawned++;
            if (readyAttempts.has(key)) ready++;
            break;
          case 'joined-close': joined++; break;
          case 'no-spawn': noSpawn++; break;
        }
      }
      return Object.freeze({ selected: declarations.size, pending, spawned, ready, joined, noSpawn });
    },
    finishInitialApply() { recording = false; },
  });
}
