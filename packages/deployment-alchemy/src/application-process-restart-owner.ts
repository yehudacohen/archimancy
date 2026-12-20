import { applicationMemberProcessReplacement, type ApplicationLocalMemberUpdateHandle } from '@archimancy/runtime/member-slot';
import type { ApplicationProcessMemberChannel } from './application-process-member-update.js';

/** @internal Same-provider-lifetime process control. Not a public fault API.
 * The provider supplies its actual owned stop/join and invalidation closures;
 * callers cannot turn a PID, status DTO or copied token into that authority.
 */
export interface ApplicationProcessRestartOwner {
  readonly kind: 'application-process-restart-owner';
}
export interface ApplicationProcessRestartSelection {
  readonly kind: 'application-process-restart-selection';
}
interface ReadyBinding {
  readonly nodeId: string;
  readonly pid: number;
  readonly configurationDigest: string;
}
type RestartOperations = Readonly<{ retire(): Promise<void>; invalidate(): Promise<void>;
  memberChannel?: ApplicationProcessMemberChannel }>;
interface Registration {
  readonly binding: ReadyBinding;
  /** Must await the existing ChildProcess stop/group/custody join. */
  readonly retire: () => Promise<void>;
  /** Must join this resource's existing Alchemy invalidation. */
  readonly invalidate: () => Promise<void>;
  readonly memberChannel?: ApplicationProcessMemberChannel;
  memberHandle?: ApplicationLocalMemberUpdateHandle;
  active: boolean;
  pending?: Promise<void>;
  failure?: unknown;
}
interface OwnerRecord {
  readonly assertCurrent: () => Promise<void>;
  readonly members: Map<string, Registration>;
  readonly pending: Set<Promise<unknown>>;
  open: boolean;
  failed: boolean;
  failure?: unknown;
  closing?: Promise<void>;
}
interface SelectionRecord {
  readonly owner: ApplicationProcessRestartOwner;
  readonly registration: Registration;
}
const owners = new WeakMap<ApplicationProcessRestartOwner, OwnerRecord>();
const selections = new WeakMap<ApplicationProcessRestartSelection, SelectionRecord>();
const refuse = (check: string) => new Error(`LOCAL_APPLICATION_PROCESS_RESTART_UNAVAILABLE check=${check}`);

export function createApplicationProcessRestartOwner(assertCurrent: () => Promise<void>): ApplicationProcessRestartOwner {
  const owner: ApplicationProcessRestartOwner = Object.freeze({ kind: 'application-process-restart-owner' });
  owners.set(owner, { assertCurrent, members: new Map(), pending: new Set(), open: true, failed: false });
  return owner;
}

/** The provider prepares registrations using its owned children. A group of
 * ready listeners prepares every registration and commits them in one turn.
 * A joined retirement can release only its own registration. */
export function prepareApplicationProcessRestartHandle(
  owner: ApplicationProcessRestartOwner,
  binding: ReadyBinding,
  operations: RestartOperations,
  previous?: Pick<ReadyBinding, 'pid' | 'configurationDigest'>,
): () => () => void {
  const record = owners.get(owner);
  if (!record?.open) throw refuse('closed');
  if (!binding.nodeId || binding.nodeId.length > 1024 || !Number.isSafeInteger(binding.pid) || binding.pid <= 1
    || !binding.configurationDigest || binding.configurationDigest.length > 1024) throw refuse('binding');
  const incumbent = record.members.get(binding.nodeId);
  if (incumbent && (!previous || !incumbent.active || incumbent.pending || incumbent.binding.pid !== previous.pid
    || incumbent.binding.configurationDigest !== previous.configurationDigest)) throw refuse('busy');
  const registration: Registration = {
    binding: Object.freeze({ nodeId: binding.nodeId, pid: binding.pid, configurationDigest: binding.configurationDigest }),
    retire: operations.retire,
    invalidate: operations.invalidate,
    ...(operations.memberChannel ? { memberChannel: operations.memberChannel } : {}),
    active: true,
  };
  if (operations.memberChannel) {
    const { handle } = operations.memberChannel;
    const live = () => record.open && registration.active && !registration.pending
      && record.members.get(binding.nodeId) === registration;
    registration.memberHandle = Object.freeze({
      workerId: handle.workerId,
      // A worker that changed, exited or refused selects process replacement.
      // Only the owner's lease failure rejects, so a race cannot fail the apply.
      deliver(update: Parameters<typeof handle.deliver>[0], signal: AbortSignal) {
        const work = Promise.resolve().then(async () => {
          await record.assertCurrent();
          if (!live()) return applicationMemberProcessReplacement;
          let result: Awaited<ReturnType<typeof handle.deliver>>;
          try { result = await handle.deliver(update, signal); }
          catch { await record.assertCurrent(); return applicationMemberProcessReplacement; }
          await record.assertCurrent();
          return live() ? result : applicationMemberProcessReplacement;
        });
        record.pending.add(work);
        void work.then(() => record.pending.delete(work), () => record.pending.delete(work));
        return work;
      },
    });
  }
  return () => {
    if (incumbent) incumbent.active = false;
    record.members.set(binding.nodeId, registration);
    return () => {
      registration.active = false;
      if (record.members.get(binding.nodeId) === registration) record.members.delete(binding.nodeId);
    };
  };
}

/** The runtime derives this complete binding from its CURRENT issued Ready
 * member while holding the existing operation/lease fence. This function is
 * private; a public request will carry only node + expected Ready generation.
 */
export function selectApplicationProcessRestart(
  owner: ApplicationProcessRestartOwner,
  expected: ReadyBinding,
): ApplicationProcessRestartSelection {
  const record = owners.get(owner);
  if (!record?.open) throw refuse('closed');
  const registration = record.members.get(expected.nodeId);
  if (!registration?.active || registration.binding.pid !== expected.pid
    || registration.binding.configurationDigest !== expected.configurationDigest) throw refuse('generation');
  const token: ApplicationProcessRestartSelection = Object.freeze({ kind: 'application-process-restart-selection' });
  selections.set(token, { owner, registration });
  return token;
}

/** True when the provider itself already retired this exact Ready incarnation:
 * its child exited and released its handle (or was already replaced). Nothing
 * is left to stop; re-applying the unchanged workloads starts only that host. */
export function applicationProcessRestartReleased(owner: ApplicationProcessRestartOwner, expected: ReadyBinding): boolean {
  const record = owners.get(owner);
  if (!record?.open) throw refuse('closed');
  const registration = record.members.get(expected.nodeId);
  return !registration?.active || registration.binding.pid !== expected.pid;
}

/** Provider bindings are capabilities over the current registered worker.
 * An acknowledged update can never change this physical launch identity. */
export function applicationProcessMemberHandle(owner: ApplicationProcessRestartOwner, workerId: string): ApplicationLocalMemberUpdateHandle | undefined {
  const record = owners.get(owner);
  if (!record?.open) return;
  for (const registration of record.members.values()) {
    const handle = registration.memberHandle;
    if (handle?.workerId === workerId && registration.active && !registration.pending) return handle;
  }
  return undefined;
}

export async function prepareApplicationProcessMemberBinding(owner: ApplicationProcessRestartOwner, expected: ReadyBinding,
  workloads: Parameters<ApplicationProcessMemberChannel['prepare']>[0], memberId?: string) {
  const record = owners.get(owner), registration = record?.members.get(expected.nodeId);
  if (!record?.open || !registration?.active || registration.pending
    || registration.binding.pid !== expected.pid || registration.binding.configurationDigest !== expected.configurationDigest) {
    throw refuse('generation');
  }
  const channel = registration.memberChannel;
  if (!channel) return;
  await record.assertCurrent();
  const update = await channel.prepare(workloads, memberId);
  if (!update) return;
  if (applicationProcessMemberHandle(owner, update.workerId) !== registration.memberHandle) {
    channel.discard(update);
    throw refuse('generation');
  }
  return Object.freeze({ update, release: () => channel.discard(update), declined: () => channel.declined(update) });
}

/** Idempotent only for the same privately selected incarnation. An accepted
 * action remains joined after owner retirement, including a rejected action.
 * A failed attempt is sticky; this component never retries a signal or issues
 * a replacement process, application Ready, lease release or custody receipt.
 */
export function retireSelectedApplicationProcess(
  owner: ApplicationProcessRestartOwner,
  selected: ApplicationProcessRestartSelection,
): Promise<void> {
  const record = owners.get(owner), selection = selections.get(selected);
  if (!record || selection?.owner !== owner) return Promise.reject(refuse('selection'));
  const registration = selection.registration;
  if (registration.pending) return registration.pending;
  if (!record.open || !registration.active || record.members.get(registration.binding.nodeId) !== registration)
    return Promise.reject(refuse('generation'));
  // Reserve before calling an external synchronous callback or abort listener.
  const pending = Promise.resolve().then(async () => {
    await record.assertCurrent();
    if (!record.open || !registration.active || record.members.get(registration.binding.nodeId) !== registration)
      throw refuse('generation');
    await registration.retire();
    await record.assertCurrent();
    await registration.invalidate();
  });
  registration.pending = pending;
  record.pending.add(pending);
  void pending.catch(cause => {
    registration.failure = cause;
    if (!record.failed) { record.failed = true; record.failure = cause; }
  });
  void pending.finally(() => { record.pending.delete(pending); }).catch(() => {});
  return pending;
}

/** Read-only completion check against the provider's actual new registration.
 * A copied output or a reused old incarnation cannot attest replacement. The
 * new ChildProcess handle, rather than numeric PID inequality, distinguishes
 * incarnations even if the host OS eventually reuses a PID.
 */
export function assertApplicationProcessRestartReplacement(
  owner: ApplicationProcessRestartOwner,
  selected: ApplicationProcessRestartSelection,
  replacement: ReadyBinding,
): void {
  const record = owners.get(owner), selection = selections.get(selected);
  if (!record?.open || record.failed || selection?.owner !== owner) throw refuse('replacement');
  const previous = selection.registration, current = record.members.get(previous.binding.nodeId);
  if (!previous.pending || previous.active || !current?.active || current === previous
    || replacement.nodeId !== previous.binding.nodeId || replacement.configurationDigest !== previous.binding.configurationDigest
    || current.binding.nodeId !== replacement.nodeId || current.binding.pid !== replacement.pid
    || current.binding.configurationDigest !== replacement.configurationDigest) throw refuse('replacement');
}

/** Metadata/accepted-action retirement only. Provider scopes still own actual
 * child retirement, and the application owner still owns full teardown/Ready.
 * This close cannot itself attest that every registered child has exited.
 */
export function closeApplicationProcessRestartOwner(owner: ApplicationProcessRestartOwner): Promise<void> {
  const record = owners.get(owner);
  if (!record) return Promise.resolve();
  if (record.closing) return record.closing;
  record.open = false;
  const accepted = [...record.pending];
  const closing = Promise.allSettled(accepted).then(results => {
    const rejected = results.find(row => row.status === 'rejected');
    if (rejected?.status === 'rejected') throw rejected.reason;
    if (record.failed) throw record.failure;
    record.members.clear();
  });
  record.closing = closing;
  return closing;
}
