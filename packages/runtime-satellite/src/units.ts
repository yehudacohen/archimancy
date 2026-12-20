import {
  type ApplicationFixedScheduleHandle,
  type ApplicationJobRuntime,
  type ApplicationScheduleRuntimeSnapshot,
  type ApplicationStreamBinding,
  createDeterministicApplicationScheduleRuntime,
  type DeterministicApplicationScheduleRuntime,
  installApplicationJobRuntimeResolver,
  installApplicationScheduleRuntimeResolver,
  registerFixedApplicationSchedule,
} from '@archimancy/archimancy';
import { createDurableApplicationJobRuntime } from '@archimancy/archimancy/job-runtime-durable';
import {
  type ApplicationStreamDeliveryAdmitter,
  createPostgresApplicationCatalogStream,
  createPostgresApplicationStream,
  createPostgresApplicationStreamProcessorStore,
  runApplicationStreamProcessor,
} from '@archimancy/archimancy/stream-worker-runtime';
import type { SatelliteWorkUnit } from './executor.js';
import type { ModelOperationRuntime } from './operation-runtime.js';
import { runInSatelliteProviderCallScope } from './provider-operations.js';
import { relaySatelliteOutbox, type SatelliteRelayResult, type SatelliteRelayState } from './relay.js';
import type { SatelliteOutbox, SatelliteRelationalStore } from './store.js';
import type { SatelliteTether } from './tether.js';

type ProcessorRunOptions = Parameters<typeof runApplicationStreamProcessor>[0];

/**
 * One `onEvent` processor of the satellite. These are the same values the
 * compiler's generated processor worker passes to the framework runner; on
 * a satellite the runner reads the store's database in-process instead of a
 * separate worker opening its own connection.
 */
export interface SatelliteStreamProcessor<TPayload extends object = object> {
  readonly name: string;
  readonly stream: ApplicationStreamBinding<TPayload>;
  readonly handle: ProcessorRunOptions['handle'];
  readonly admit: ApplicationStreamDeliveryAdmitter<TPayload>;
  readonly concurrency?: number;
  readonly retry?: ProcessorRunOptions['retry'];
  readonly failure?: ProcessorRunOptions['failure'];
  readonly timeoutMs?: number;
  readonly maxInputBytes?: number;
}

/** A processor of any payload type, bound to its own stream's types. */
export interface SatelliteProcessorRegistration {
  readonly name: string;
  unit(store: SatelliteRelationalStore, operations?: ModelOperationRuntime): SatelliteWorkUnit;
}

/** Declares one in-process processor for `composeSatelliteRuntime`'s `uses.processors`. */
export function satelliteStreamProcessor<TPayload extends object>(processor: SatelliteStreamProcessor<TPayload>): SatelliteProcessorRegistration {
  return Object.freeze({ name: processor.name, unit: (store: SatelliteRelationalStore, operations?: ModelOperationRuntime) => streamProcessorUnit(store, processor, operations) });
}

/**
 * Runs one processor's framework runner against the satellite's own database.
 * With `operations`, model operations the handler calls run on the same store
 * as the delivery's admitted principal, under the delivery's trusted context.
 */
export function streamProcessorUnit<TPayload extends object>(store: SatelliteRelationalStore, processor: SatelliteStreamProcessor<TPayload>, operations?: ModelOperationRuntime): SatelliteWorkUnit {
  // The framework checks an internal consumer's id against its compiler-issued
  // name, exactly as the generated processor worker passes it.
  const principal = { id: `archimancy:processor:${processor.name}` };
  const sourceOptions = { stream: processor.stream, sql: store.sql, principal, includeTrustedContext: true, internalConsumer: { kind: 'processor' as const, name: processor.name } };
  const source = processor.stream.catalog ? createPostgresApplicationCatalogStream(sourceOptions) : createPostgresApplicationStream(sourceOptions);
  const checkpoints = createPostgresApplicationStreamProcessorStore({ sql: store.sql });
  const streamName = `${processor.stream.definition.name}.${processor.stream.definition.version}`;
  return Object.freeze({
    name: `processor:${processor.name}`,
    async tick() {
      const result = await runApplicationStreamProcessor<TPayload>({
        processor: processor.name, streamName, source, store: checkpoints,
        // Provider calls are keyed to the delivered event, so a redelivery makes the same calls with the same ids.
        handle: (event, context) => runInSatelliteProviderCallScope({ declaration: processor.name, execution: `processor:${context.event.id}` }, () => operations
          ? operations.run({ principal: context.admission.principal, trustedContext: context.trustedContext }, () => processor.handle(event, context))
          : processor.handle(event, context)),
        admit: processor.admit,
        concurrency: processor.concurrency ?? 1,
        retry: processor.retry ?? { maxAttempts: 3, initialDelayMs: 50, maxDelayMs: 1_000, factor: 2 },
        failure: processor.failure ?? 'pause',
        timeoutMs: processor.timeoutMs ?? 30_000,
        maxInputBytes: processor.maxInputBytes ?? 1_048_576,
        maxBatches: 1,
      });
      return { active: result.processed + result.deadLettered > 0 || !result.exhausted };
    },
    async stop() {
      await Promise.all([source.close(), checkpoints.close()]);
    },
  });
}

/**
 * Relays the local outbox through the tether and sends the heartbeat when
 * idle. Offline is idle, not an error; `onRelay` sees every pass, so the
 * caller can write rejections and conflicts to the local activity log.
 */
export function outboxRelayUnit(outbox: SatelliteOutbox, tether: SatelliteTether, options: { readonly onRelay?: (result: SatelliteRelayResult) => void } = {}): SatelliteWorkUnit {
  const state: SatelliteRelayState = {};
  return Object.freeze({
    name: 'outbox-relay',
    async tick() {
      const result = await relaySatelliteOutbox(outbox, tether, state);
      options.onRelay?.(result);
      const answered = Object.values(result.outcomes).reduce((total, ids) => total + (ids?.length ?? 0), 0);
      return { active: !result.stoppedBy && answered + result.keptLocal.length + result.oversized.length > 0 };
    },
  });
}

/**
 * Schedules on the satellite store (design 3.1): the framework's in-process
 * schedule runtime as the timer, with desired state in the PostgreSQL schedule
 * state authority and each occurrence admitted by the PostgreSQL occurrence
 * authority, both on the store's own `sql` (G20). The timer's position is
 * kept in the store too, so occurrences missed while the install was down
 * follow their misfire policy after a restart. A redelivered occurrence
 * returns its stored receipt; overlap is fenced in the database.
 */
export async function durableSchedulesUnit(store: SatelliteRelationalStore, options: {
  readonly applicationId: string;
  readonly install: string;
  readonly schedules: readonly ApplicationFixedScheduleHandle<unknown>[];
  /** The Scheduler provider node the schedules name. */
  readonly schedulerNodeId?: string;
  readonly now?: () => Date;
}): Promise<SatelliteWorkUnit & { readonly runtime: DeterministicApplicationScheduleRuntime }> {
  const [{ createPostgresApplicationScheduleStateAuthority }, { executePostgresApplicationScheduleAdmission }] = await Promise.all([
    // static-import-exception: the PostgreSQL schedule authorities load only when the satellite has schedules.
    import('@archimancy/runtime-postgres/schedule-state'),
    // static-import-exception: as above.
    import('@archimancy/runtime-postgres/schedule-occurrence'),
  ]);
  const now = options.now ?? (() => new Date());
  const scope = { applicationId: options.applicationId, environmentId: options.install };
  const stateAuthority = createPostgresApplicationScheduleStateAuthority({ sql: store.sql, ...scope });
  const timer = await openScheduleTimer(store, scope);
  const runtime = createDeterministicApplicationScheduleRuntime({
    ...scope,
    now,
    ...(timer.snapshot ? { snapshot: timer.snapshot } : {}),
    persist: timer.persist,
    stateAuthority,
    occurrenceExecutor: (execution) => executePostgresApplicationScheduleAdmission({ sql: store.sql, ...execution }),
  });
  const schedulerNodeId = options.schedulerNodeId ?? 'provider.scheduler';
  let dispose: (() => void) | undefined;
  return Object.freeze({
    name: 'schedules',
    runtime,
    async start() {
      if (dispose) return;
      dispose = installApplicationScheduleRuntimeResolver(requested => requested === schedulerNodeId ? runtime : undefined);
      try {
        for (const schedule of [...options.schedules].sort((left, right) => left.definition.id.localeCompare(right.definition.id))) {
          await registerFixedApplicationSchedule(runtime, schedule);
        }
      } catch (error) {
        dispose();
        dispose = undefined;
        throw error;
      }
    },
    async tick() {
      if (!dispose) return { active: false };
      return { active: (await runtime.tick(now())).length > 0 };
    },
    async stop() {
      dispose?.();
      dispose = undefined;
      await stateAuthority.close();
    },
  });
}

const scheduleTimerTable = 'archimancy_satellite_schedule_timer';

/** The in-process timer's snapshot, one row per application and install, in the store. */
async function openScheduleTimer(store: SatelliteRelationalStore, scope: { readonly applicationId: string; readonly environmentId: string }) {
  await store.sql.unsafe(`CREATE TABLE IF NOT EXISTS ${scheduleTimerTable} (
    application_id text NOT NULL,
    environment_id text NOT NULL,
    snapshot jsonb NOT NULL,
    PRIMARY KEY (application_id, environment_id)
  )`);
  const [row] = await store.sql.unsafe(
    `SELECT snapshot FROM ${scheduleTimerTable} WHERE application_id = $1 AND environment_id = $2`,
    [scope.applicationId, scope.environmentId],
  );
  return {
    // typecast: the row is written only by `persist` below; the runtime refuses a snapshot for another scope.
    snapshot: row?.snapshot as ApplicationScheduleRuntimeSnapshot | undefined,
    async persist(snapshot: ApplicationScheduleRuntimeSnapshot) {
      await store.sql.unsafe(
        `INSERT INTO ${scheduleTimerTable} (application_id, environment_id, snapshot) VALUES ($1, $2, $3::jsonb)
         ON CONFLICT (application_id, environment_id) DO UPDATE SET snapshot = EXCLUDED.snapshot`,
        [scope.applicationId, scope.environmentId, JSON.stringify(snapshot)],
      );
    },
  };
}

/**
 * Finite jobs on the satellite store (design 3.1): the framework's durable
 * job runtime over the PostgreSQL job store on the store's own `sql` (G20),
 * so runs, leases and lifecycle facts commit in the same embedded database.
 * Every JobRuntime the satellite's code reaches resolves to this in-process
 * executor while the satellite runs.
 */
export async function durableJobsUnit(store: SatelliteRelationalStore, options: { readonly applicationId: string; readonly install: string }): Promise<SatelliteWorkUnit & { readonly runtime: ApplicationJobRuntime }> {
  // static-import-exception: the PostgreSQL job store loads only when the satellite starts jobs.
  const { createPostgresApplicationJobStore } = await import('@archimancy/runtime-postgres/job-store');
  const jobStore = createPostgresApplicationJobStore({ sql: store.sql, applicationId: options.applicationId, deploymentId: options.install });
  const runtime = createDurableApplicationJobRuntime({ store: jobStore, application: options.applicationId, deployment: options.install });
  let dispose: (() => void) | undefined;
  let closed: Promise<void> | undefined;
  return Object.freeze({
    name: 'jobs',
    runtime,
    async start() { dispose ??= installApplicationJobRuntimeResolver(() => runtime); },
    stop() {
      dispose?.();
      dispose = undefined;
      closed ??= runtime.close().then(() => jobStore.close());
      return closed;
    },
  });
}
