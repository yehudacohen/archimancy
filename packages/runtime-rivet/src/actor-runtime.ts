import { runApplicationEventLoopWork } from '@archimancy/archimancy/event-loop-health-probe';
import {
  type ApplicationActorDueAlarm,
  type ApplicationCapabilityReadiness,
  ApplicationActorLeaseLostError,
  type ApplicationActorOutboxEffect,
  type ApplicationActorOutboxEvent,
  type ApplicationActorOutboxWorkflowStart,
  type ApplicationActorRuntime,
  type ApplicationActorTurnStore,
  applicationActorAlarmId,
  executeApplicationActorTurn,
  isApplicationActorOutboxWorkflowStart,
} from '@archimancy/archimancy/actor-runtime';
import { boundRivetActorKey } from './actor-key.js';
import {
  type RivetActorAlarmOccurrence,
  type RivetActorAlarmRecord,
  type RivetActorBegin,
  rivetActorLeaseLost,
} from './actor-store-actor.js';
import { directActorCacheKey, invokeDirectActor } from './direct-actor-handle.js';
import { attachRivetEngine, rivetCapabilityFailure } from './engine-attachment.js';
import { acquireRivetClient, acquireRivetHost, type RivetClient, type RivetEngineConnection, type RivetHostLease, type RivetHostOptions } from './host.js';

export interface RivetApplicationActorRuntimeOptions extends RivetEngineConnection, RivetHostOptions {
  /**
   * Runs one due alarm through the application's actor entry point, normally
   * `executeApplicationActorAlarm` after the workload's own admission checks.
   * Rivet calls it in whichever workload process hosts the actor key. A
   * workload without it joins as a client only and hosts no actors.
   */
  readonly deliverAlarm?: (alarm: ApplicationActorDueAlarm) => Promise<unknown>;
  /** Publishes a committed event effect under its stable effect id. */
  readonly deliverEvent?: (effect: ApplicationActorOutboxEvent) => void | Promise<void>;
  /** Dispatches a committed transactional workflow or task start under its stable idempotency key. */
  readonly deliverWorkflowStart?: (effect: ApplicationActorOutboxWorkflowStart) => void | Promise<void>;
  /** Turn lease. A worker that stops renewing loses the key after this long. Defaults to 30 seconds. */
  readonly leaseMs?: number;
  /** How long a busy key may delay admission. Defaults to 30 seconds. */
  readonly admissionTimeoutMs?: number;
  /** Background engine attachment backoff; tests shorten it. */
  readonly attachment?: { readonly initialDelayMs?: number; readonly maxDelayMs?: number };
}

export interface RivetApplicationActorRuntime extends ApplicationActorRuntime {
  /**
   * Whether this workload hosts its actors yet. Hosting attaches in the
   * background; a workload that only calls actors is ready at once.
   */
  readiness(): ApplicationCapabilityReadiness;
  /** Stops routing alarms here and releases this process's engine node. */
  close(): Promise<void>;
}

const maximumAlarmRetryMs = 60_000;

/**
 * `ActorRuntime.rivet`: one Rivet actor per Archimancy actor key holds state,
 * receipts, alarms and the outbox in its SQLite database. Turns run here, in
 * the workload, through the shared Archimancy turn executor under a renewed,
 * fenced lease, so a lost worker can never commit after another took over.
 *
 * The runtime is returned at once. A hosting workload (one with
 * `deliverAlarm`) joins the engine in the background and keeps retrying with
 * backoff; until the engine can place and answer a turn, calls fail with a
 * typed retryable `ApplicationCapabilityUnavailableError`, never a process exit.
 */
export async function createRivetApplicationActorRuntime(options: RivetApplicationActorRuntimeOptions): Promise<RivetApplicationActorRuntime> {
  const leaseMs = options.leaseMs ?? 30_000;
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 300) throw new Error('Rivet actor leaseMs must be an integer of at least 300.');
  const deliverAlarm = options.deliverAlarm;
  // Turns go through a client; hosting (and alarm routing) is a separate, background attachment.
  const host = acquireRivetClient(options);
  let stopAlarms: () => void = () => undefined;
  const node = deliverAlarm
    ? attachRivetEngine<RivetHostLease>({
      capability: 'actors',
      ...(options.attachment ?? {}),
      attach: async () => {
        const lease = await acquireRivetHost(options, 'actors', {
          ...(options.hostId ? { hostId: options.hostId } : {}),
          ...(options.sleepTimeoutMs ? { sleepTimeoutMs: options.sleepTimeoutMs } : {}),
          ...(options.inspector ? { inspector: options.inspector } : {}),
          ...(options.maxIncomingMessageSize !== undefined ? { maxIncomingMessageSize: options.maxIncomingMessageSize } : {}),
        });
        stopAlarms = routeAlarms(lease, deliverAlarm);
        return lease;
      },
      release: async (lease) => {
        stopAlarms();
        await lease.release();
      },
    })
    : undefined;
  const startedAt = new Date().toISOString();
  let closed = false;
  // A closed runtime holds no lease: in-flight turns stop renewing and cannot commit.
  const store = (actor: string, key: string) => {
    if (closed) throw new Error('The Rivet actor runtime is closed.');
    const boundKey = boundRivetActorKey([actor, key]);
    const cacheKey = directActorCacheKey('applicationActorStore', boundKey);
    const call = <TResult>(
      invoke: (handle: ReturnType<RivetClient['applicationActorStore']['getOrCreate']>) => Promise<TResult>,
    ): Promise<TResult> => invokeDirectActor({
      client: host.client,
      accessor: host.client.applicationActorStore,
      key: boundKey,
      cacheKey,
      invoke,
    });
    return {
      begin: (request: RivetActorBegin) => call((handle) => handle.begin(request)),
      renew: (request: { readonly lease: string; readonly leaseMs: number }) => call((handle) => handle.renew(request)),
      abort: (request: { readonly lease: string }) => call((handle) => handle.abort(request)),
      commit: (turn: Parameters<ReturnType<RivetClient['applicationActorStore']['getOrCreate']>['commit']>[0]) => call((handle) => handle.commit(turn)),
      acknowledgeEffects: (request: { readonly effectIds: readonly string[] }) => call((handle) => handle.acknowledgeEffects(request)),
      scheduleAlarm: (alarm: RivetActorAlarmRecord) => call((handle) => handle.scheduleAlarm(alarm)),
      cancelAlarm: (request: { readonly alarmId: string }) => call((handle) => handle.cancelAlarm(request)),
      completeAlarm: (occurrence: RivetActorAlarmOccurrence) => call((handle) => handle.completeAlarm(occurrence)),
      retryAlarm: (request: RivetActorAlarmOccurrence & { readonly retryAt: number }) => call((handle) => handle.retryAlarm(request)),
    };
  };
  const leaseLost = (actor: string, member: string) => (cause: unknown): never => {
    if (cause && typeof cause === 'object' && Reflect.get(cause, 'group') === 'user' && Reflect.get(cause, 'code') === rivetActorLeaseLost) {
      throw new ApplicationActorLeaseLostError(actor, member, { cause });
    }
    throw cause;
  };
  const turns: ApplicationActorTurnStore = {
    begin: async (request) => store(request.actor, request.key).begin({ member: request.member, operationId: request.operationId, fingerprint: request.fingerprint, leaseMs }),
    renew: async (turn) => store(turn.actor, turn.key).renew({ lease: turn.lease, leaseMs }).catch(leaseLost(turn.actor, 'turn')),
    commit: async (turn) => store(turn.actor, turn.key).commit(turn).catch(leaseLost(turn.actor, turn.member)),
    abort: async (turn) => store(turn.actor, turn.key).abort({ lease: turn.lease }),
  };
  const deliverEffects = async (actor: string, key: string, effects: readonly ApplicationActorOutboxEffect[]): Promise<void> => {
    if (effects.length === 0) return;
    for (const effect of effects) {
      if (isApplicationActorOutboxWorkflowStart(effect)) {
        if (!options.deliverWorkflowStart) {
          throw new Error('Rivet actor turn committed workflow-start effects but no WorkflowGateway delivery boundary is installed.');
        }
        await options.deliverWorkflowStart(effect);
      } else {
        if (!options.deliverEvent) {
          throw new Error('Rivet actor turn committed event effects but no EventLog delivery boundary is installed.');
        }
        await options.deliverEvent(effect);
      }
    }
    await store(actor, key).acknowledgeEffects({ effectIds: effects.map(({ effectId }) => effectId) });
  };
  function routeAlarms(lease: RivetHostLease, deliver: NonNullable<RivetApplicationActorRuntimeOptions['deliverAlarm']>): () => void {
    return lease.handleAlarms(async (identity, alarm) => {
      const occurrence = { alarmId: alarm.alarmId, scheduledAt: alarm.scheduledAt };
      try {
        await deliver(alarm);
      } catch {
        const retryAt = Date.now() + Math.min(maximumAlarmRetryMs, 1_000 * 2 ** Math.min(alarm.attempt - 1, 16));
        await store(identity.actor, identity.key).retryAlarm({ ...occurrence, retryAt });
        return;
      }
      await store(identity.actor, identity.key).completeAlarm(occurrence);
    });
  }
  // A hosting workload admits turns only once it hosts: the engine places its actors here.
  const admit = async () => { await node?.require(); };
  const unavailable = (cause: unknown): never => rivetCapabilityFailure('actors', cause);
  return {
    readiness() {
      return node?.readiness() ?? { capability: 'actors', state: closed ? 'closed' : 'ready', attempts: 0, since: startedAt };
    },
    async invoke(request) {
      await admit();
      // Retrying a refused turn with the same idempotency key returns its stored receipt; it never runs twice.
      const committed = await runApplicationEventLoopWork(`actor ${request.definition.id}.${request.member}`, () => executeApplicationActorTurn(turns, request, {
        provider: 'rivet',
        admissionTimeoutMs: options.admissionTimeoutMs ?? 30_000,
        retryDelayMs: 100,
        renewIntervalMs: Math.floor(leaseMs / 3),
      })).catch(unavailable);
      await deliverEffects(request.definition.id, request.key, committed.effects ?? []);
      return { ...(committed.result ? { result: committed.result } : {}), receipt: committed.receipt };
    },
    async scheduleAlarm(request) {
      await admit();
      const alarmId = applicationActorAlarmId(request.definition.id, request.member, request.key);
      await store(request.definition.id, request.key).scheduleAlarm({
        alarmId,
        member: request.member,
        input: request.input,
        scheduledAt: request.scheduledAt,
        ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
        ...(request.authority ? { authority: request.authority } : {}),
        ...(request.telemetry ? { telemetry: request.telemetry } : {}),
      }).catch(unavailable);
      return { alarmId, actor: request.definition.id, key: request.key, member: request.member, scheduledAt: request.scheduledAt, state: 'scheduled' };
    },
    async cancelAlarm(actor, member, key) {
      await admit();
      const alarmId = applicationActorAlarmId(actor, member, key);
      const scheduledAt = await store(actor, key).cancelAlarm({ alarmId }).catch(unavailable);
      return { alarmId, actor, key, member, scheduledAt: scheduledAt ?? new Date(0).toISOString(), state: 'cancelled' };
    },
    async close() {
      if (closed) return;
      closed = true;
      await node?.close();
      await host.release();
    },
  };
}
