import { randomUUID } from 'node:crypto';
import { applicationMemberProcessReplacement, decodeApplicationLocalMemberUpdateReply,
  decodeApplicationLocalMemberUpdateRequest, type ApplicationLocalMemberUpdate, type ApplicationLocalMemberUpdateHandle,
  type ApplicationLocalMemberUpdateReply, type ApplicationLocalMemberUpdateRequest, type ApplicationLocalMemberUpdateResult,
  type ApplicationMemberVersion } from '@archimancy/runtime/member-slot';
import { localDevelopmentMemberProcess } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { isIssuedLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { localRuntimeMemberUpdates } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import type { ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import { bindApplicationProcessQualificationPipe } from './application-process-qualification-pipe.js';

const unavailable = () => new Error('LOCAL_DEV_MEMBER_UPDATE_UNAVAILABLE');

/** ApplicationProcess owns the channel and the compiler reference. A Layer or
 * Resource receives only the handle and a one-use reference, never module bytes
 * in its properties or persistent output. It chooses when to deliver. */
export function bindApplicationProcessMemberUpdates(stream: unknown, pid: number, nodeId: string, selection: LocalDevelopmentMemberProcess,
  assertCurrent: () => Promise<void>, authorityLost?: AbortSignal) {
  const channel = bindApplicationProcessQualificationPipe(stream, assertCurrent, authorityLost, 'local-member-update');
  const workerId = randomUUID();
  const versions = new Map<string, ApplicationMemberVersion>();
  let sequence = 0;
  const refusals = new WeakMap<ApplicationLocalMemberUpdate, string>();
  const staged = new Map<string, {
    readonly workloads: ApplicationLocalRuntimeWorkloadContract;
    readonly update: ApplicationLocalMemberUpdate;
  }>();
  let deliveries: Promise<unknown> = Promise.resolve(), closed = false;
  let pending: {
    readonly request: ApplicationLocalMemberUpdateRequest;
    readonly resolve: (reply?: ApplicationLocalMemberUpdateReply) => void;
  } | undefined;
  const current = async () => { channel.assertHealthy(); await assertCurrent(); channel.assertHealthy(); };
  channel.port.onFrame(async frame => {
    const active = pending;
    if (!active) throw unavailable();
    const reply = decodeApplicationLocalMemberUpdateReply(frame, active.request);
    if (!reply) throw unavailable();
    void channel.port.inboundSettled().then(() => active.resolve(reply), () => active.resolve());
  });
  const verifiedUpdate = (workloads: ApplicationLocalRuntimeWorkloadContract, memberId?: string) => {
    if (!isIssuedLocalRuntimeWorkloadContributions(workloads)) return;
    const process = workloads.processes.find(row => row.nodeId === nodeId);
    if (!process || localDevelopmentMemberProcess(workloads, nodeId, process.props.configurationDigest) !== selection) return;
    const selected = localRuntimeMemberUpdates(workloads).filter(update => update.nodeId === nodeId
      && (memberId === undefined || update.memberId === memberId));
    if (selected.length !== 1 || !selected[0]?.callback) return;
    return selected[0];
  };
  const deliver = async (update: ApplicationLocalMemberUpdate, signal: AbortSignal): Promise<ApplicationLocalMemberUpdateResult> => {
      const offer = staged.get(update.memberId);
      if (closed || pending || !offer || signal.aborted || update.workerId !== workerId
        || update.expected.artifactId !== offer.update.expected.artifactId || update.expected.generation !== offer.update.expected.generation
        || update.artifact.artifactId !== offer.update.artifact.artifactId || update.artifact.compatibilityId !== offer.update.artifact.compatibilityId
        || update.artifact.reference !== offer.update.artifact.reference) throw unavailable();
      staged.delete(update.memberId);
      const declined = (detail: string): ApplicationLocalMemberUpdateResult => {
        refusals.set(offer.update, detail);
        return Object.freeze({ ...applicationMemberProcessReplacement, detail });
      };
      const selected = verifiedUpdate(offer.workloads, update.memberId);
      if (!selected?.callback || selected.callback.digest !== update.artifact.artifactId) throw unavailable();
      const frame = JSON.stringify({
        version: 'archimancy.local-member-update/v1', sequence: ++sequence, pid, memberId: update.memberId,
        expectedGeneration: update.expected.generation, expectedArtifactId: update.expected.artifactId,
        compatibilityId: update.artifact.compatibilityId, bindingNames: selected.callback.bindingNames,
        artifact: { digest: selected.callback.digest, module: selected.callback.module },
      });
      const request = decodeApplicationLocalMemberUpdateRequest(frame);
      if (!request) { channel.refuse(); return declined('the update request did not encode'); }
      let resolve!: (reply?: ApplicationLocalMemberUpdateReply) => void;
      const reply = new Promise<ApplicationLocalMemberUpdateReply | undefined>(done => { resolve = done; });
      pending = { request, resolve };
      const refuse = () => { channel.refuse(); resolve(); };
      signal.addEventListener('abort', refuse, { once: true });
      if (signal.aborted) refuse();
      void channel.failed.then(() => resolve());
      const deadline = setTimeout(refuse, 5_000);
      deadline.unref();
      const send = channel.port.send(frame);
      void send.catch(() => resolve());
      try {
        const answer = await reply;
        await send.catch(() => {});
        if (signal.aborted) return declined('the delivery was cancelled');
        if (!answer) return declined('no reply from the worker within 5 s');
        if (answer.outcome === 'restart-required') return declined(answer.reason);
        await current();
        if (signal.aborted) return declined('the delivery was cancelled');
        const served = Object.freeze({ artifactId: selected.callback.digest, generation: answer.generation });
        versions.set(request.memberId, served);
        return { kind: answer.outcome, current: served };
      } finally {
        clearTimeout(deadline); signal.removeEventListener('abort', refuse); pending = undefined;
      }
  };
  const handle: ApplicationLocalMemberUpdateHandle = Object.freeze({
    workerId,
    deliver(update: ApplicationLocalMemberUpdate, signal: AbortSignal) {
      const next = deliveries.then(() => deliver(update, signal));
      deliveries = next.then(() => {}, () => {});
      return next;
    },
  });
  return Object.freeze({
    handle,
    async prepare(workloads: ApplicationLocalRuntimeWorkloadContract, memberId?: string): Promise<ApplicationLocalMemberUpdate | undefined> {
      await current();
      if (closed) throw unavailable();
      const selected = verifiedUpdate(workloads, memberId);
      if (!selected?.callback) return;
      if (staged.has(selected.memberId) || pending?.request.memberId === selected.memberId) throw unavailable();
      const expected = versions.get(selected.memberId) ?? Object.freeze({ artifactId: null, generation: 1 });
      const update = Object.freeze({ workerId, memberId: selected.memberId, expected, artifact: Object.freeze({
        artifactId: selected.callback.digest, compatibilityId: selected.compatibilityId, reference: randomUUID(),
      }) });
      staged.set(update.memberId, { workloads, update });
      return update;
    },
    discard(update: ApplicationLocalMemberUpdate) { if (staged.get(update.memberId)?.update === update) staged.delete(update.memberId); },
    /** The worker's or channel's reason this delivery did not install. */
    declined(update: ApplicationLocalMemberUpdate) { return refusals.get(update); },
    async close() { closed = true; staged.clear(); pending?.resolve(); await channel.close(); await deliveries; },
  });
}

export type ApplicationProcessMemberChannel = ReturnType<typeof bindApplicationProcessMemberUpdates>;
export type LocalDevelopmentMemberProcess = NonNullable<ReturnType<typeof localDevelopmentMemberProcess>>;

/** The Local host facts that decide whether a worker can take the inherited update pipe. */
export interface LocalMemberUpdateHost {
  readonly platform: string;
  readonly execPath: string;
  readonly runtime: 'node' | 'bun' | 'other';
}

export function currentLocalMemberUpdateHost(): LocalMemberUpdateHost {
  const runtime = process.versions.bun !== undefined ? 'bun'
    : process.release.name === 'node' && typeof process.versions.node === 'string' ? 'node' : 'other';
  return Object.freeze({ platform: process.platform, execPath: process.execPath, runtime });
}

/** Why this Local worker cannot take the in-place member channel, or undefined when it can. */
export function localMemberUpdateIneligibility(
  props: Readonly<{ sourceArtifact?: Readonly<{ path: string }>; executable: string; args: readonly string[] }>,
  qualified: boolean, host: LocalMemberUpdateHost = currentLocalMemberUpdateHost(),
): string | undefined {
  if (qualified) return 'the worker has a qualification channel';
  if (host.runtime === 'bun') return 'the Local host runs under Bun';
  if (host.runtime !== 'node') return 'the Local host is not Node';
  if (host.platform === 'win32') return 'Windows Local hosts have no inherited update pipe';
  const source = props.sourceArtifact?.path;
  if (!source?.endsWith('.mjs')) return 'the worker is not a Node .mjs module';
  if (props.executable !== host.execPath) return 'the worker does not run on the host Node executable';
  if (props.args.length !== 1 || props.args[0] !== source) return 'the worker has launch arguments besides its module';
  return undefined;
}

/**
 * The selection policy for one worker launch. An eligible worker keeps its
 * selection. On an ineligible worker, Local development's own default falls
 * back to process replacement (and says why); a profile's explicit choice is
 * refused, as an explicit choice should not silently degrade.
 */
export function admitLocalMemberUpdate(
  selection: LocalDevelopmentMemberProcess | undefined, workerId: string,
  props: Parameters<typeof localMemberUpdateIneligibility>[0], qualified: boolean,
  host: LocalMemberUpdateHost = currentLocalMemberUpdateHost(),
  observe: (outcome: string) => void = outcome => console.info('[LOCAL_DEV_MEMBER_UPDATE]', outcome),
): LocalDevelopmentMemberProcess | undefined {
  if (!selection) return undefined;
  const reason = localMemberUpdateIneligibility(props, qualified, host);
  if (!reason) return selection;
  if (selection.origin === 'default') {
    observe(`process replacement: ${reason} (${workerId.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?')})`);
    return undefined;
  }
  throw new Error('LOCAL_DEV_MEMBER_PROCESS_SELECTION_INVALID');
}
