// typecast-file-boundary: Kubernetes client responses are narrowed through the
// exact Job identity and framework annotations before entering typed receipts.
import { createHash } from 'node:crypto';
import type {
  ApplicationJobReference,
  ApplicationJobRuntime,
} from '@archimancy/archimancy/job';
import {
  createApplicationJobProviderRecoveryLoop,
  createDurableApplicationJobRuntime,
} from '@archimancy/archimancy/job-runtime-durable';
import type {
  ApplicationJobStore,
  ApplicationJobStoredRun,
} from '@archimancy/archimancy/job-store';
import {
  canonicalJsonCompatibleV1Policy,
  canonicalJsonV1String,
} from '@archimancy/core';
import { createPostgresApplicationJobStore } from '@archimancy/runtime-postgres/job-store';
import type {
  BatchV1Api,
  KubeConfig,
  V1CronJob,
  V1EnvVar,
  V1Job,
  V1PodTemplateSpec,
} from '@kubernetes/client-node';

export const kubernetesApplicationJobDispatchProtocol = 'archimancy.kubernetes-job-dispatch/v1alpha1' as const;

const managedBy = 'archimancy-job-runtime';
const runIdAnnotation = 'jobs.archimancy.com/run-id';
const jobIdAnnotation = 'jobs.archimancy.com/job-id';
const inputDigestAnnotation = 'jobs.archimancy.com/input-digest';
const specDigestAnnotation = 'jobs.archimancy.com/spec-digest';

export interface KubernetesApplicationJobDispatcherOptions {
  readonly applicationId: string;
  readonly deploymentId: string;
  readonly namespace: string;
  /** Immutable worker/controller artifact used for every finite Job attempt. */
  readonly image: string;
  readonly serviceAccountName?: string;
  readonly imagePullPolicy?: 'Always' | 'IfNotPresent' | 'Never';
  readonly workerCommand?: readonly string[];
  readonly workerArguments?: readonly string[];
  readonly environment?: readonly V1EnvVar[];
  readonly ttlSecondsAfterFinished?: number;
  readonly terminationGracePeriodSeconds?: number;
  readonly kubeConfig?: KubeConfig;
  /** Explicitly select the pod's projected Kubernetes identity. Never reads ambient kubeconfig. */
  readonly inCluster?: true;
  /** Test/provider seam; ordinary callers supply a KubeConfig or explicitly select in-cluster identity. */
  readonly api?: Pick<BatchV1Api, 'createNamespacedJob' | 'readNamespacedJob' | 'deleteNamespacedJob'>;
}

export type KubernetesApplicationJobCronOverlap = 'skip' | 'allow' | 'replace';

export interface KubernetesApplicationJobCronJobOptions
  extends Pick<
    KubernetesApplicationJobDispatcherOptions,
    | 'applicationId'
    | 'deploymentId'
    | 'namespace'
    | 'image'
    | 'serviceAccountName'
    | 'imagePullPolicy'
    | 'workerCommand'
    | 'workerArguments'
    | 'environment'
    | 'ttlSecondsAfterFinished'
    | 'terminationGracePeriodSeconds'
  > {
  /** Kubernetes CronJob metadata.name (DNS label, max 52 chars). */
  readonly name: string;
  /** Registered finite Job identifier executed on each schedule firing. */
  readonly jobId: string;
  /** Standard 5-field cron schedule expression. */
  readonly schedule: string;
  /** Maps to Kubernetes `concurrencyPolicy`: `skip -> Forbid` (default), `allow -> Allow`, `replace -> Replace`. */
  readonly overlap?: KubernetesApplicationJobCronOverlap;
  /** Optional IANA time zone validated via `Intl.DateTimeFormat`. */
  readonly timeZone?: string;
  /** Optional CronJob suspension flag (defaults to `false`). */
  readonly suspend?: boolean;
  /** Optional `startingDeadlineSeconds` (`1..2_147_483_647`). */
  readonly startingDeadlineSeconds?: number;
  /** Number of successful finished jobs to retain (`0..100`, defaults to `1`). */
  readonly successfulJobsHistoryLimit?: number;
  /** Number of failed finished jobs to retain (`0..100`, defaults to `3`). */
  readonly failedJobsHistoryLimit?: number;
  /** Kubernetes `backoffLimit` (`0..10`, defaults to `0`). */
  readonly backoffLimit?: number;
  /** Optional `activeDeadlineSeconds` (positive safe integer). */
  readonly activeDeadlineSeconds?: number;
  /** Optional bounded `emptyDir.sizeLimit` for writable `/tmp` on hardened CronJob pods (defaults to `'256Mi'`). */
  readonly tmpSizeLimit?: string;
}

export interface KubernetesApplicationJobDispatchReceipt {
  readonly protocol: typeof kubernetesApplicationJobDispatchProtocol;
  readonly run: ApplicationJobReference;
  readonly resource: {
    readonly apiVersion: 'batch/v1';
    readonly kind: 'Job';
    readonly namespace: string;
    readonly name: string;
    readonly uid: string;
  };
  readonly state: 'created' | 'existing';
  readonly specDigest: string;
}

export interface KubernetesApplicationJobCancellationReceipt {
  readonly protocol: typeof kubernetesApplicationJobDispatchProtocol;
  readonly run: ApplicationJobReference;
  readonly state: 'absent' | 'deletionRequested';
  readonly resource: {
    readonly namespace: string;
    readonly name: string;
    readonly uid?: string;
  };
}

export interface KubernetesApplicationJobObservation {
  readonly run: ApplicationJobReference;
  readonly resource: {
    readonly namespace: string;
    readonly name: string;
    readonly uid: string;
  };
  readonly phase: 'pending' | 'running' | 'succeeded' | 'failed' | 'terminating';
  readonly active: number;
  readonly succeeded: number;
  readonly failed: number;
}

export interface KubernetesApplicationJobDispatcher {
  readonly dispatch: (run: ApplicationJobStoredRun) => Promise<KubernetesApplicationJobDispatchReceipt>;
  readonly cancel: (run: ApplicationJobStoredRun) => Promise<KubernetesApplicationJobCancellationReceipt>;
  readonly observe: (run: ApplicationJobStoredRun) => Promise<KubernetesApplicationJobObservation | undefined>;
}

export interface KubernetesApplicationJobRuntimeOptions extends KubernetesApplicationJobDispatcherOptions {
  readonly databaseUrl?: string;
  readonly store?: ApplicationJobStore;
  readonly dispatcher?: KubernetesApplicationJobDispatcher;
  /** Present only inside one provider-created finite worker. */
  readonly workerRunId?: string;
  readonly workerId?: string;
  readonly leaseSeconds?: number;
  readonly pollIntervalMs?: number;
  readonly resultRetentionSeconds?: number;
  readonly progressRetentionSeconds?: number;
}

export interface KubernetesApplicationJobRuntime extends ApplicationJobRuntime {
  readonly close: () => Promise<void>;
}

export class KubernetesApplicationJobDispatchError extends Error {
  readonly code = 'JOB_KUBERNETES_DISPATCH_FAILED' as const;
  readonly run: ApplicationJobReference;
  readonly resource: { readonly namespace: string; readonly name: string };

  constructor(
    message: string,
    run: ApplicationJobReference,
    resource: { readonly namespace: string; readonly name: string },
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'KubernetesApplicationJobDispatchError';
    this.run = run;
    this.resource = resource;
  }
}

/**
 * Assembles the durable provider runtime in either controller mode (admit and
 * converge a Kubernetes Job) or exact-run worker mode (claim and execute one
 * logical run from the same immutable artifact).
 */
export async function createKubernetesApplicationJobRuntime(
  options: KubernetesApplicationJobRuntimeOptions,
): Promise<KubernetesApplicationJobRuntime> {
  const store = options.store ?? createPostgresApplicationJobStore({
    databaseUrl: required(options.databaseUrl, 'Kubernetes Job PostgreSQL state authority'),
    applicationId: options.applicationId,
    deploymentId: options.deploymentId,
  });
  const ownsStore = !options.store;
  const workerMode = options.workerRunId !== undefined;
  const workerRunId = workerMode
    ? required(options.workerRunId, 'Kubernetes Job worker run ID')
    : undefined;
  const dispatcher = workerMode
    ? options.dispatcher
    : options.dispatcher ?? await createKubernetesApplicationJobDispatcher(options);
  const recoveryIntervalMs = positiveInteger(options.pollIntervalMs ?? 250, 'Kubernetes Job pollIntervalMs');
  const dispatch = async (run: ApplicationJobStoredRun) => {
    if (!dispatcher) throw new Error('Kubernetes Job controller dispatcher is unavailable.');
    const receipt = await dispatcher.dispatch(run);
    return { provider: 'kubernetes', identity: receipt.resource.uid };
  };
  const cancelDispatch = async (run: ApplicationJobStoredRun): Promise<void> => {
    if (!dispatcher) throw new Error('Kubernetes Job controller dispatcher is unavailable.');
    await dispatcher.cancel(run);
  };
  const durable = createDurableApplicationJobRuntime({
    store,
    provider: 'kubernetes',
    application: options.applicationId,
    deployment: options.deploymentId,
    executeWorkers: workerMode,
    ...(workerRunId ? { claimRunId: workerRunId } : {}),
    ...(options.workerId ? { workerId: options.workerId } : {}),
    ...(options.leaseSeconds !== undefined ? { leaseSeconds: options.leaseSeconds } : {}),
    ...(options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : {}),
    ...(options.resultRetentionSeconds !== undefined ? { resultRetentionSeconds: options.resultRetentionSeconds } : {}),
    ...(options.progressRetentionSeconds !== undefined ? { progressRetentionSeconds: options.progressRetentionSeconds } : {}),
    ...(!workerMode ? {
      dispatch,
      cancelDispatch,
    } : {}),
  });
  const recovery = !workerMode && dispatcher
    ? createApplicationJobProviderRecoveryLoop({
        provider: 'kubernetes',
        store,
        pollIntervalMs: recoveryIntervalMs,
        ...(options.resultRetentionSeconds !== undefined ? { resultRetentionSeconds: options.resultRetentionSeconds } : {}),
        adapter: {
          async dispatch(run) {
            const receipt = await dispatcher.dispatch(run);
            return { provider: 'kubernetes', identity: receipt.resource.uid };
          },
          async cancel(run) { await dispatcher.cancel(run); },
          async retire(run) { await dispatcher.cancel(run); },
          async observe(run) {
            const observation = await dispatcher.observe(run);
            if (!observation) return { state: 'absent' };
            return {
              state: observation.phase === 'terminating'
                ? 'terminating'
                : observation.phase === 'succeeded' || observation.phase === 'failed'
                  ? 'terminal'
                  : 'active',
              identity: observation.resource.uid,
            };
          },
        },
      })
    : undefined;
  return {
    ...durable,
    async close() {
      await recovery?.close();
      await durable.close();
      if (ownsStore && 'close' in store && typeof store.close === 'function') await store.close();
    },
  };
}

/**
 * Creates the provider-side convergence seam used by the durable Job controller.
 * Runtime-created Jobs are intentionally not TypeKro graph children: their
 * durable run is the owner, and each create/delete is UID- and digest-guarded.
 */
export async function createKubernetesApplicationJobDispatcher(
  options: KubernetesApplicationJobDispatcherOptions,
): Promise<KubernetesApplicationJobDispatcher> {
  validateOptions(options);
  let api = options.api;
  if (!api) {
    // static-import-exception: Kubernetes is loaded only when this provider is selected.
    const kubernetes = await import('@kubernetes/client-node');
    if (options.kubeConfig && options.inCluster) {
      throw new Error(
        'Kubernetes Job dispatcher must select exactly one explicit client source.',
      );
    }
    if (!options.kubeConfig && !options.inCluster) {
      throw new Error(
        'Kubernetes Job dispatcher requires an explicit kubeConfig or inCluster: true; ambient kubeconfig is never adopted.',
      );
    }
    const kubeConfig = options.kubeConfig ?? new kubernetes.KubeConfig();
    if (options.inCluster) kubeConfig.loadFromCluster();
    api = kubeConfig.makeApiClient(kubernetes.BatchV1Api);
  }
  const batch = api;

  const desiredFor = (run: ApplicationJobStoredRun): { readonly body: V1Job; readonly digest: string } => {
    const body = kubernetesJob(options, run);
    const digest = jobSpecDigest(body);
    const annotations = body.metadata?.annotations;
    if (!annotations) throw new Error('Framework-generated Kubernetes Job metadata annotations are missing.');
    annotations[specDigestAnnotation] = digest;
    return { body, digest };
  };

  const readExact = async (run: ApplicationJobStoredRun): Promise<V1Job | undefined> => {
    const name = kubernetesApplicationJobName(options, run.reference.runId);
    try {
      const live = await batch.readNamespacedJob({ namespace: options.namespace, name });
      assertOwnedJob(live, run, options.namespace, name);
      return live;
    } catch (cause) {
      if (kubernetesErrorStatusCode(cause) === 404) return undefined;
      if (cause instanceof KubernetesApplicationJobDispatchError) throw cause;
      throw new KubernetesApplicationJobDispatchError(
        `Could not read Kubernetes Job ${options.namespace}/${name} for run ${run.reference.runId}.`,
        run.reference,
        { namespace: options.namespace, name },
        { cause },
      );
    }
  };

  return {
    async dispatch(run) {
      const { body, digest } = desiredFor(run);
      const name = required(body.metadata?.name, 'Framework-generated Kubernetes Job name');
      let live: V1Job;
      let state: 'created' | 'existing';
      try {
        live = await batch.createNamespacedJob({
          namespace: options.namespace,
          body,
          fieldManager: managedBy,
          fieldValidation: 'Strict',
        });
        state = 'created';
      } catch (cause) {
        if (kubernetesErrorStatusCode(cause) !== 409) {
          throw new KubernetesApplicationJobDispatchError(
            `Could not create Kubernetes Job ${options.namespace}/${name} for run ${run.reference.runId}.`,
            run.reference,
            { namespace: options.namespace, name },
            { cause },
          );
        }
        const existing = await readExact(run);
        if (!existing) {
          throw new KubernetesApplicationJobDispatchError(
            `Kubernetes reported a conflict for Job ${options.namespace}/${name}, but the exact resource could not be read.`,
            run.reference,
            { namespace: options.namespace, name },
            { cause },
          );
        }
        live = existing;
        state = 'existing';
      }
      assertOwnedJob(live, run, options.namespace, name, digest);
      if (live.metadata?.deletionTimestamp) {
        throw new KubernetesApplicationJobDispatchError(
          `Kubernetes Job ${options.namespace}/${name} is terminating; run ${run.reference.runId} remains durable and can be rejoined.`,
          run.reference,
          { namespace: options.namespace, name },
        );
      }
      return {
        protocol: kubernetesApplicationJobDispatchProtocol,
        run: run.reference,
        resource: {
          apiVersion: 'batch/v1',
          kind: 'Job',
          namespace: options.namespace,
          name,
          uid: required(live.metadata?.uid, `Kubernetes Job ${options.namespace}/${name} UID`),
        },
        state,
        specDigest: digest,
      };
    },
    async cancel(run) {
      const name = kubernetesApplicationJobName(options, run.reference.runId);
      const live = await readExact(run);
      if (!live) {
        return {
          protocol: kubernetesApplicationJobDispatchProtocol,
          run: run.reference,
          state: 'absent',
          resource: { namespace: options.namespace, name },
        };
      }
      const uid = required(live.metadata?.uid, `Kubernetes Job ${options.namespace}/${name} UID`);
      if (run.providerExecution?.provider === 'kubernetes'
        && run.providerExecution.identity !== uid) {
        throw new KubernetesApplicationJobDispatchError(
          `Kubernetes Job ${options.namespace}/${name} UID ${uid} does not match persisted provider identity ${run.providerExecution.identity}; refusing to delete a replacement resource.`,
          run.reference,
          { namespace: options.namespace, name },
        );
      }
      try {
        await batch.deleteNamespacedJob({
          namespace: options.namespace,
          name,
          propagationPolicy: 'Background',
          body: {
            apiVersion: 'v1',
            kind: 'DeleteOptions',
            preconditions: { uid },
            propagationPolicy: 'Background',
          },
        });
      } catch (cause) {
        if (kubernetesErrorStatusCode(cause) === 404) {
          return {
            protocol: kubernetesApplicationJobDispatchProtocol,
            run: run.reference,
            state: 'absent',
            resource: { namespace: options.namespace, name },
          };
        }
        throw new KubernetesApplicationJobDispatchError(
          `Could not cancel Kubernetes Job ${options.namespace}/${name} for run ${run.reference.runId}.`,
          run.reference,
          { namespace: options.namespace, name },
          { cause },
        );
      }
      return {
        protocol: kubernetesApplicationJobDispatchProtocol,
        run: run.reference,
        state: 'deletionRequested',
        resource: { namespace: options.namespace, name, uid },
      };
    },
    async observe(run) {
      const name = kubernetesApplicationJobName(options, run.reference.runId);
      const live = await readExact(run);
      if (!live) return undefined;
      const active = live.status?.active ?? 0;
      const succeeded = live.status?.succeeded ?? 0;
      const failed = live.status?.failed ?? 0;
      const complete = live.status?.conditions?.some((condition) =>
        condition.type === 'Complete' && condition.status === 'True') ?? false;
      const terminalFailure = live.status?.conditions?.some((condition) =>
        condition.type === 'Failed' && condition.status === 'True') ?? false;
      return {
        run: run.reference,
        resource: {
          namespace: options.namespace,
          name,
          uid: required(live.metadata?.uid, `Kubernetes Job ${options.namespace}/${name} UID`),
        },
        phase: live.metadata?.deletionTimestamp
          ? 'terminating'
          : complete
            ? 'succeeded'
            : terminalFailure
              ? 'failed'
              : active > 0
                ? 'running'
                : 'pending',
        active,
        succeeded,
        failed,
      };
    },
  };
}

export function kubernetesApplicationJobName(
  options: Pick<KubernetesApplicationJobDispatcherOptions, 'applicationId' | 'deploymentId'>,
  runId: string,
): string {
  const digest = createHash('sha256')
    .update(`${options.applicationId}\0${options.deploymentId}\0${runId}`)
    .digest('hex')
    .slice(0, 24);
  return `archimancy-job-${digest}`;
}

function kubernetesJob(
  options: KubernetesApplicationJobDispatcherOptions,
  run: ApplicationJobStoredRun,
): V1Job {
  const name = kubernetesApplicationJobName(options, run.reference.runId);
  const selectorLabels = {
    'app.kubernetes.io/managed-by': managedBy,
    'jobs.archimancy.com/run': shortDigest(run.reference.runId),
  };
  const deadlineSeconds = run.deadline
    ? Math.max(1, Math.ceil((Date.parse(run.deadline) - Date.parse(run.admittedAt)) / 1_000))
    : undefined;
  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name,
      namespace: options.namespace,
      labels: selectorLabels,
      annotations: {
        [runIdAnnotation]: run.reference.runId,
        [jobIdAnnotation]: run.reference.job,
        [inputDigestAnnotation]: run.inputDigest,
        [specDigestAnnotation]: '',
      },
    },
    spec: {
      // Kubernetes restarts only infrastructure-lost worker Pods. The durable
      // store remains authoritative for logical attempts, leases, fencing,
      // authored failures, and terminal uniqueness. Giving the Job the same
      // bounded retry budget lets a replacement Pod reattach to the exact run
      // after the previous worker lease expires without creating a new run.
      backoffLimit: Math.max(0, run.maximumAttempts - 1),
      ...(deadlineSeconds ? { activeDeadlineSeconds: deadlineSeconds } : {}),
      ...(options.ttlSecondsAfterFinished === undefined
        ? { ttlSecondsAfterFinished: 3_600 }
        : { ttlSecondsAfterFinished: options.ttlSecondsAfterFinished }),
      template: jobPodTemplateSpec(options, selectorLabels, [
        ...(options.workerArguments ?? []),
        '--archimancy-job-run',
        run.reference.runId,
      ], [
        ...(options.environment ?? []),
        { name: 'ARCHIMANCY_JOB_RUN_ID', value: run.reference.runId },
        { name: 'ARCHIMANCY_JOB_ID', value: run.reference.job },
      ], false),
    },
  };
}

function jobPodTemplateSpec(
  options: Pick<
    KubernetesApplicationJobDispatcherOptions,
    | 'image'
    | 'imagePullPolicy'
    | 'workerCommand'
    | 'serviceAccountName'
    | 'terminationGracePeriodSeconds'
  >,
  labels: Readonly<Record<string, string>>,
  args: readonly string[],
  env: readonly V1EnvVar[],
  hardened: boolean,
  tmpSizeLimit = '256Mi',
): V1PodTemplateSpec {
  return {
    metadata: { labels: { ...labels } },
    spec: {
      restartPolicy: 'Never',
      ...(options.serviceAccountName ? { serviceAccountName: options.serviceAccountName } : {}),
      ...(hardened ? {
        automountServiceAccountToken: false,
        securityContext: {
          runAsNonRoot: true,
          seccompProfile: { type: 'RuntimeDefault' },
        },
        volumes: [{
          name: 'tmp',
          emptyDir: { sizeLimit: tmpSizeLimit },
        }],
      } : {}),
      terminationGracePeriodSeconds: options.terminationGracePeriodSeconds ?? 30,
      containers: [{
        name: 'worker',
        image: options.image,
        imagePullPolicy: options.imagePullPolicy ?? 'IfNotPresent',
        ...(options.workerCommand ? { command: [...options.workerCommand] } : {}),
        args: [...args],
        env: [...env],
        ...(hardened ? {
          volumeMounts: [{
            name: 'tmp',
            mountPath: '/tmp',
          }],
          securityContext: {
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ['ALL'] },
          },
        } : {}),
      }],
    },
  };
}

const cronJobNamePattern = /^[a-z0-9](?:[a-z0-9-]{0,50}[a-z0-9])?$/u;
const cronFieldPattern = /^[0-9A-Za-z*,/?#-]+$/u;
const positiveQuantityPattern = /^(?:[1-9][0-9]*|0?\.[0-9]*[1-9][0-9]*|[1-9][0-9]*\.[0-9]+)(?:Ki|Mi|Gi|Ti|Pi|Ei|k|M|G|T|P|E)?$/u;

function resolveCronConcurrencyPolicy(
  overlap: KubernetesApplicationJobCronOverlap | undefined,
): 'Forbid' | 'Allow' | 'Replace' {
  if (overlap === undefined || overlap === 'skip') return 'Forbid';
  if (overlap === 'allow') return 'Allow';
  if (overlap === 'replace') return 'Replace';
  throw new TypeError(`Kubernetes Job CronJob overlap must be 'skip', 'allow', or 'replace'; got ${String(overlap)}.`);
}

function boundedInteger(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new TypeError(`${label} must be an integer between ${minimum} and ${maximum}.`);
  }
  return value;
}

/**
 * Renders a native `batch/v1` `CronJob` manifest for a scheduled finite Job,
 * reusing the shared worker pod template with hardened defaults, bounded
 * history limits, validated cron expression, and optional IANA `timeZone`.
 */
export function kubernetesApplicationJobCronJob(
  options: KubernetesApplicationJobCronJobOptions,
): V1CronJob {
  validateOptions(options);
  const name = required(options.name, 'Kubernetes Job CronJob name');
  if (!cronJobNamePattern.test(name)) {
    throw new TypeError(`Kubernetes Job CronJob name (${JSON.stringify(name)}) must be a lowercase DNS label of at most 52 characters.`);
  }
  const jobId = required(options.jobId, 'Kubernetes Job CronJob jobId');
  const schedule = options.schedule;
  if (typeof schedule !== 'string' || schedule.trim() !== schedule || schedule.length === 0) {
    throw new TypeError('Kubernetes Job CronJob schedule must be a non-empty 5-field cron expression without leading or trailing whitespace.');
  }
  const fields = schedule.split(/\s+/u);
  if (fields.length !== 5 || fields.some((field) => !cronFieldPattern.test(field))) {
    throw new TypeError(`Kubernetes Job CronJob schedule (${JSON.stringify(schedule)}) must contain exactly 5 valid cron fields.`);
  }
  const concurrencyPolicy = resolveCronConcurrencyPolicy(options.overlap);
  let timeZone: string | undefined;
  if (options.timeZone !== undefined) {
    const candidate = options.timeZone.trim();
    if (!candidate) {
      throw new TypeError('Kubernetes Job CronJob timeZone must be a non-empty IANA time zone name.');
    }
    try {
      new Intl.DateTimeFormat(undefined, { timeZone: candidate });
    } catch (cause) {
      throw new TypeError(`Kubernetes Job CronJob timeZone (${JSON.stringify(options.timeZone)}) is not a valid IANA time zone.`, { cause });
    }
    timeZone = candidate;
  }
  const successfulJobsHistoryLimit = boundedInteger(
    options.successfulJobsHistoryLimit ?? 1,
    0,
    100,
    'Kubernetes Job CronJob successfulJobsHistoryLimit',
  );
  const failedJobsHistoryLimit = boundedInteger(
    options.failedJobsHistoryLimit ?? 3,
    0,
    100,
    'Kubernetes Job CronJob failedJobsHistoryLimit',
  );
  const backoffLimit = boundedInteger(
    options.backoffLimit ?? 0,
    0,
    10,
    'Kubernetes Job CronJob backoffLimit',
  );
  const startingDeadlineSeconds = options.startingDeadlineSeconds !== undefined
    ? boundedInteger(options.startingDeadlineSeconds, 1, 2_147_483_647, 'Kubernetes Job CronJob startingDeadlineSeconds')
    : undefined;
  const activeDeadlineSeconds = options.activeDeadlineSeconds !== undefined
    ? positiveInteger(options.activeDeadlineSeconds, 'Kubernetes Job CronJob activeDeadlineSeconds')
    : undefined;
  const tmpSizeLimit = options.tmpSizeLimit ?? '256Mi';
  if (typeof tmpSizeLimit !== 'string' || !positiveQuantityPattern.test(tmpSizeLimit)) {
    throw new TypeError(`Kubernetes Job CronJob tmpSizeLimit (${JSON.stringify(options.tmpSizeLimit)}) must be a positive Kubernetes quantity.`);
  }
  const labels = {
    'app.kubernetes.io/managed-by': managedBy,
    'app.kubernetes.io/component': 'job-cronjob',
    'jobs.archimancy.com/job': shortDigest(jobId),
  };
  return {
    apiVersion: 'batch/v1',
    kind: 'CronJob',
    metadata: {
      name,
      namespace: options.namespace,
      labels,
      annotations: {
        [jobIdAnnotation]: jobId,
      },
    },
    spec: {
      schedule,
      ...(timeZone ? { timeZone } : {}),
      suspend: options.suspend === true,
      concurrencyPolicy,
      successfulJobsHistoryLimit,
      failedJobsHistoryLimit,
      ...(startingDeadlineSeconds !== undefined ? { startingDeadlineSeconds } : {}),
      jobTemplate: {
        metadata: { labels },
        spec: {
          backoffLimit,
          ...(activeDeadlineSeconds !== undefined ? { activeDeadlineSeconds } : {}),
          ttlSecondsAfterFinished: options.ttlSecondsAfterFinished ?? 3_600,
          template: jobPodTemplateSpec(
            options,
            labels,
            [...(options.workerArguments ?? [])],
            [
              ...(options.environment ?? []),
              { name: 'ARCHIMANCY_JOB_ID', value: jobId },
            ],
            true,
            tmpSizeLimit,
          ),
        },
      },
    },
  };
}

function jobSpecDigest(job: V1Job): string {
  return `sha256:${createHash('sha256')
    .update(canonicalJsonV1String({
      apiVersion: job.apiVersion,
      kind: job.kind,
      metadata: {
        name: job.metadata?.name,
        namespace: job.metadata?.namespace,
        labels: job.metadata?.labels,
        annotations: Object.fromEntries(
          Object.entries(job.metadata?.annotations ?? {}).filter(([key]) => key !== specDigestAnnotation),
        ),
      },
      spec: job.spec,
    }, canonicalJsonCompatibleV1Policy))
    .digest('hex')}`;
}

function assertOwnedJob(
  live: V1Job,
  run: ApplicationJobStoredRun,
  namespace: string,
  name: string,
  desiredDigest?: string,
): void {
  const annotations = live.metadata?.annotations ?? {};
  const actualRun = annotations[runIdAnnotation];
  const actualJob = annotations[jobIdAnnotation];
  const actualDigest = annotations[specDigestAnnotation];
  if (actualRun !== run.reference.runId || actualJob !== run.reference.job) {
    throw new KubernetesApplicationJobDispatchError(
      `Kubernetes Job ${namespace}/${name} is not owned by finite run ${run.reference.runId}; refusing to adopt or delete it.`,
      run.reference,
      { namespace, name },
    );
  }
  if (desiredDigest && actualDigest !== desiredDigest) {
    throw new KubernetesApplicationJobDispatchError(
      `Kubernetes Job ${namespace}/${name} has spec digest ${actualDigest ?? '<missing>'}, expected ${desiredDigest}; refusing mutable adoption.`,
      run.reference,
      { namespace, name },
    );
  }
}

function validateOptions(options: KubernetesApplicationJobDispatcherOptions): void {
  required(options.applicationId, 'Kubernetes Job applicationId');
  required(options.deploymentId, 'Kubernetes Job deploymentId');
  required(options.namespace, 'Kubernetes Job namespace');
  if (!/(?:@sha256:|^sha256:)[a-f0-9]{64}$/u.test(options.image)) {
    throw new TypeError('Kubernetes Job image must be pinned to an immutable sha256 digest.');
  }
  for (const variable of options.environment ?? []) {
    if (variable.name === 'ARCHIMANCY_JOB_RUN_ID' || variable.name === 'ARCHIMANCY_JOB_ID') {
      throw new TypeError(`Kubernetes Job environment cannot override framework variable ${variable.name}.`);
    }
  }
  if (options.ttlSecondsAfterFinished !== undefined
    && (!Number.isSafeInteger(options.ttlSecondsAfterFinished) || options.ttlSecondsAfterFinished < 0)) {
    throw new TypeError('Kubernetes Job ttlSecondsAfterFinished must be a non-negative integer.');
  }
}

function kubernetesErrorStatusCode(cause: unknown): number | undefined {
  if (!cause || typeof cause !== 'object') return undefined;
  const direct = Reflect.get(cause, 'statusCode') ?? Reflect.get(cause, 'code');
  if (typeof direct === 'number') return direct;
  const response = Reflect.get(cause, 'response');
  if (response && typeof response === 'object') {
    const nested = Reflect.get(response, 'statusCode') ?? Reflect.get(response, 'status');
    if (typeof nested === 'number') return nested;
  }
  const body = Reflect.get(cause, 'body');
  if (body && typeof body === 'object' && typeof Reflect.get(body, 'code') === 'number') {
    return Reflect.get(body, 'code') as number;
  }
  return undefined;
}

function required(value: string | undefined, label: string): string {
  const normalized = value?.trim();
  if (!normalized) throw new TypeError(`${label} is required.`);
  return normalized;
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${label} must be a positive integer.`);
  return value;
}

function shortDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 20);
}
