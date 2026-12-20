import { join } from 'node:path';
import { type ApplicationFixedScheduleHandle, type ApplicationJobRuntime, applicationAdmittedContextDigest, applicationProviderOperationHostPieces, type DeterministicApplicationScheduleRuntime } from '@archimancy/archimancy';
import type { ApplicationPrincipal } from '@archimancy/core';
import type { SatelliteCredentialStore } from './credentials.js';
import { createSatelliteExecutor, type SatelliteExecutor, type SatelliteWorkUnit } from './executor.js';
import type { ModelOperationRuntime } from './operation-runtime.js';
import type { SatelliteInstallIdentity, SatelliteOperationRunner } from './operations.js';
import type { SatelliteMigration, SatellitePgliteAssets } from './pglite-store.js';
import { installSatelliteProviderOperationRuntime, type SatelliteProviderOperation } from './provider-operations.js';
import type { SatelliteRelayResult } from './relay.js';
import type { SatelliteStore } from './store.js';
import type { SatelliteTether } from './tether.js';
import type { SatelliteProcessorRegistration } from './units.js';
import type { SatellitePullOptions } from './pull.js';

/**
 * What the satellite's code actually uses. Stage B's compiler derives this
 * from the satellite's graph; nothing here reads source.
 */
export interface SatelliteUses {
  /** Declares models (and so model operations, receipts and their outbox). */
  readonly models: boolean;
  /**
   * Emits or pulls events. Emitting needs an operation with a record model,
   * so this adds nothing on its own: pulled cursors and leases live on the hub.
   */
  readonly events: boolean;
  /** Starts finite jobs; they run in-process on the store's database. */
  readonly jobs?: boolean;
  /** From `satelliteStreamProcessor(...)`, each typed by its own stream. */
  readonly processors?: readonly SatelliteProcessorRegistration[];
  /** Fixed schedules; they run in-process with state and occurrences in the store. */
  readonly schedules?: readonly ApplicationFixedScheduleHandle<unknown>[];
}

export interface SatelliteRuntimeOptions {
  readonly applicationId: string;
  /**
   * The satellite application as declared (never its deployment
   * composition). With models, operations that in-process code calls
   * (processors, pulled handlers, `invoke`) run on the store through it.
   */
  readonly composition?: object;
  /** The running release; names the local workloads' execution principals. */
  readonly release?: string;
  readonly uses: SatelliteUses;
  /** The install's data directory. Omit only for an in-memory relational store. */
  readonly dataDirectory?: string;
  /** Required with models: the application's migrations, then the framework schema. */
  readonly migrations?: readonly SatelliteMigration[];
  /** Embedded PGlite files, from a compiled satellite binary. */
  readonly pgliteAssets?: SatellitePgliteAssets;
  /** The release's prepared database, from a compiled satellite binary: a new data directory starts from it. */
  readonly pgliteSeed?: Blob;
  /** The tether to the hub. Omit to keep events local. */
  readonly tether?: SatelliteTether;
  /** Pulled subscriptions and the channel they pull over (design 3.6.3). Leases and cursors live on the hub. */
  readonly pull?: SatellitePullOptions;
  /** Sees every relay pass, for the local activity log (design section 4). */
  readonly onRelay?: (result: SatelliteRelayResult) => void;
  /** Who the install is. Required with models: every local operation runs under its fixed trusted context. */
  readonly install?: SatelliteInstallIdentity;
  /** The install's credential store; holds the context-digest secret. Required with models. */
  readonly credentials?: SatelliteCredentialStore;
  /**
   * The call-first provider operations the build bundled, by `<module>#<export>`:
   * installed as the process's provider operation runtime, and the host pieces
   * they declare (a device runtime) are started on the store.
   */
  readonly providerOperations?: Readonly<Record<string, SatelliteProviderOperation>>;
  /** The install configuration's sections, by name; each host piece reads its own. */
  readonly sections?: Readonly<Record<string, object>>;
  /** The clock schedules run on; defaults to the wall clock. */
  readonly now?: () => Date;
  readonly idle?: { readonly minMs?: number; readonly maxMs?: number };
  readonly onError?: (unit: string, error: unknown) => void;
}

export type SatelliteComposedPiece = 'store:none' | 'store:pglite' | 'operations' | 'processors' | 'jobs' | 'schedules' | `host:${string}` | 'outbox-relay' | 'pulled-subscriptions';

export interface SatelliteRuntime {
  readonly store: SatelliteStore;
  /** Present only when the satellite has models. */
  readonly operations?: SatelliteOperationRunner;
  /** Present only when the satellite starts jobs. */
  readonly jobs?: ApplicationJobRuntime;
  /** Present only when the satellite has schedules. */
  readonly schedules?: DeterministicApplicationScheduleRuntime;
  /**
   * Runs local code as `principal`: model operations it calls run on the
   * store under the install's context. A local route or a signed-in register
   * session calls through it. Present only with models and a composition.
   */
  invoke?<TResult>(principal: ApplicationPrincipal, body: () => TResult): TResult;
  readonly executor: SatelliteExecutor;
  /** The pieces this composition loaded, for the plan and for tests. */
  readonly composed: readonly SatelliteComposedPiece[];
  close(): Promise<void>;
}

export class SatelliteCompositionError extends Error {
  constructor(readonly code: 'SATELLITE_MIGRATIONS_REQUIRED' | 'SATELLITE_INSTALL_REQUIRED', message: string) {
    super(`${code}: ${message}`);
    this.name = 'SatelliteCompositionError';
  }
}

/**
 * Composes the satellite's runtime from what it uses (design 3.1). Each
 * piece is imported only when used, so a pure pull-and-call worker never
 * loads PGlite.
 *
 * | Uses                                          | Store  |
 * |-----------------------------------------------|--------|
 * | no models, processors, jobs or schedules      | none   |
 * | models, processors, jobs or schedules         | pglite |
 */
export async function composeSatelliteRuntime(options: SatelliteRuntimeOptions): Promise<SatelliteRuntime> {
  const processors = options.uses.processors ?? [];
  const schedules = options.uses.schedules ?? [];
  // The host pieces the bundled provider operations declare: each keeps its tables in the store.
  const hostPieces = applicationProviderOperationHostPieces(Object.values(options.providerOperations ?? {}));
  const relational = options.uses.models || processors.length > 0 || options.uses.jobs === true || schedules.length > 0 || hostPieces.length > 0;
  const composed: SatelliteComposedPiece[] = [];
  const units: SatelliteWorkUnit[] = [];
  let store: SatelliteStore;
  let operations: SatelliteOperationRunner | undefined;
  let jobs: ApplicationJobRuntime | undefined;
  let scheduleRuntime: DeterministicApplicationScheduleRuntime | undefined;
  const hosted: { close(): Promise<void> }[] = [];
  let operationRuntime: ModelOperationRuntime | undefined;
  let installContextDigest: string | undefined;

  if (relational) {
    if (!options.migrations?.length) throw new SatelliteCompositionError('SATELLITE_MIGRATIONS_REQUIRED', 'A satellite with a store needs its migrations.');
    if (options.uses.models && (!options.install || !options.credentials)) {
      throw new SatelliteCompositionError('SATELLITE_INSTALL_REQUIRED', 'A satellite with models needs its install identity and credential store.');
    }
    // static-import-exception: PGlite loads only for a satellite whose `uses` needs a store (design 3.1).
    const { openPgliteSatelliteStore } = await import('./pglite-store.js');
    const pgliteDirectory = options.dataDirectory ? join(options.dataDirectory, 'pglite') : undefined;
    if (pgliteDirectory) {
      // static-import-exception: crash-interrupted restore recovery loads only for a store on disk.
      const { recoverSatelliteDataDirectory } = await import('./data-directory-recovery.js');
      // A restore a crash interrupted is reversed before the store opens, so it never starts on missing data.
      await recoverSatelliteDataDirectory(pgliteDirectory);
    }
    const relationalStore = await openPgliteSatelliteStore({
      ...(pgliteDirectory ? { dataDirectory: pgliteDirectory } : {}),
      ...(options.pgliteAssets ? { assets: options.pgliteAssets } : {}),
      ...(options.pgliteSeed ? { seed: options.pgliteSeed } : {}),
      migrations: options.migrations,
    });
    store = relationalStore;
    composed.push('store:pglite');
    try {
      if (options.uses.models && options.install && options.credentials) {
        // static-import-exception: the operation kernel loads only with models.
        const { createSatelliteOperationRunner } = await import('./operations.js');
        operations = await createSatelliteOperationRunner(relationalStore, { install: options.install, credentials: options.credentials });
        composed.push('operations');
        if (options.composition) {
          const [{ installModelOperationRuntime }, { satelliteContextDigestSecretReference }] = await Promise.all([
            // static-import-exception: as above. The framework root is imported statically, so a bundle keeps only what it uses.
            import('./operation-runtime.js'), import('./credentials.js'),
          ]);
          const digestSecret = await options.credentials.resolve(satelliteContextDigestSecretReference);
          installContextDigest = applicationAdmittedContextDigest({ values: operations.trustedContext, digestSecret });
          operationRuntime = installModelOperationRuntime({ sql: relationalStore.sql, composition: options.composition, trustedContext: operations.trustedContext, digestSecret });
        }
      }
      if (processors.length > 0) {
        for (const processor of processors) units.push(processor.unit(relationalStore, operationRuntime));
        composed.push('processors');
      }
      if (options.uses.jobs) {
        // static-import-exception: work units load only when a piece needs one.
        const { durableJobsUnit } = await import('./units.js');
        const unit = await durableJobsUnit(relationalStore, { applicationId: options.applicationId, install: options.install?.install ?? 'local' });
        units.push(unit);
        jobs = unit.runtime;
        composed.push('jobs');
      }
      if (schedules.length > 0) {
        // static-import-exception: as above.
        const { durableSchedulesUnit } = await import('./units.js');
        const unit = await durableSchedulesUnit(relationalStore, { applicationId: options.applicationId, install: options.install?.install ?? 'local', schedules, ...(options.now ? { now: options.now } : {}) });
        units.push(unit);
        scheduleRuntime = unit.runtime;
        composed.push('schedules');
      }
      if (hostPieces.length > 0) {
        if (!options.install) throw new SatelliteCompositionError('SATELLITE_INSTALL_REQUIRED', 'A satellite whose provider operations run on host pieces needs its install identity.');
        for (const { piece, parts } of hostPieces) {
          hosted.push(await piece.start({
            sql: relationalStore.sql,
            scope: `${options.install.satellite}/${options.install.install}`,
            configuration: piece.configuration ? options.sections?.[piece.configuration] : undefined,
            ...(options.now ? { now: options.now } : {}),
          }, parts));
          composed.push(`host:${piece.id}`);
        }
      }
    } catch (error) {
      operationRuntime?.uninstall();
      // Everything opened so far closes, even when one piece fails to; the original error stands.
      for (const piece of hosted.splice(0).reverse()) await piece.close().catch(() => undefined);
      await relationalStore.close().catch(() => undefined);
      throw error;
    }
  } else {
    store = Object.freeze({ kind: 'none' as const, async close() {} });
    composed.push('store:none');
  }

  if (options.tether && store.kind !== 'none') {
    // static-import-exception: as above.
    const { outboxRelayUnit } = await import('./units.js');
    units.push(outboxRelayUnit(store.outbox, options.tether, options.onRelay ? { onRelay: options.onRelay } : {}));
    composed.push('outbox-relay');
  }

  if (options.pull && options.pull.subscriptions.length > 0) {
    // static-import-exception: as above.
    const { pulledSubscriptionsUnit } = await import('./pull.js');
    const scope = operationRuntime;
    const install = options.install;
    const digest = installContextDigest;
    if (scope && install && digest) {
      // static-import-exception: as above.
      const { satelliteWorkloadPrincipal } = await import('./processor-admission.js');
      // A pulled handler runs as the install's workload for that subscription, so it can call local operations.
      units.push(pulledSubscriptionsUnit({
        ...options.pull,
        invoke: (subscription, delivery, body) => scope.run({
          principal: satelliteWorkloadPrincipal({
            application: options.applicationId, satellite: install.satellite, release: options.release ?? 'unreleased', install: install.install,
            workload: `pull:${subscription}`, executionId: `${subscription}:${delivery.deliveryId}`, attempt: delivery.attempt, trustedContextDigest: digest,
            ...(options.now ? { now: options.now } : {}),
          }),
        }, body),
      }));
    } else {
      units.push(pulledSubscriptionsUnit(options.pull));
    }
    composed.push('pulled-subscriptions');
  }

  const uninstallProviderOperations = options.providerOperations && Object.keys(options.providerOperations).length > 0
    ? installSatelliteProviderOperationRuntime(options.providerOperations)
    : undefined;
  const executor = createSatelliteExecutor({
    units,
    ...(options.idle ? { idle: options.idle } : {}),
    ...(options.onError ? { onError: options.onError } : {}),
  });
  return Object.freeze({
    store, executor, composed: Object.freeze(composed),
    ...(operations ? { operations } : {}),
    ...(jobs ? { jobs } : {}),
    ...(scheduleRuntime ? { schedules: scheduleRuntime } : {}),
    ...(operationRuntime ? { invoke: <TResult>(principal: ApplicationPrincipal, body: () => TResult) => operationRuntime.run({ principal }, body) } : {}),
    async close() {
      // Each step runs even when an earlier one fails; the failures are thrown together at the end.
      const failures: unknown[] = [];
      const step = async (work: () => unknown) => {
        try { await work(); } catch (error) { failures.push(error); }
      };
      // The executor stops every unit once.
      await step(() => executor.stop());
      await step(() => uninstallProviderOperations?.());
      await step(() => operationRuntime?.uninstall());
      for (const piece of hosted.splice(0).reverse()) await step(() => piece.close());
      await step(() => store.close());
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, 'SATELLITE_RUNTIME_CLOSE_FAILED: more than one piece failed to close.');
    },
  });
}
