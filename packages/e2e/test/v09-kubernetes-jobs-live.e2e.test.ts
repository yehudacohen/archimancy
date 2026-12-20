// typecast-file-boundary: the live Job fixture narrows Kubernetes responses only after identity and lifecycle assertions.
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  app,
  applicationGraphFor,
  ContainerRegistry,
  Database,
  EventLog,
  FiniteExecutionHost,
  JobResultStore,
  JobRuntime,
  KubernetesCluster,
  Queue,
  Scheduler,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { createApplicationJobBinding } from '@archimancy/archimancy/job';
import { createRemoteApplicationJobRuntime } from '@archimancy/archimancy/job-runtime-remote';
import {
  type ApplicationJobStoredRun,
  createDeterministicApplicationJobStore,
  defaultApplicationJobLifecycleFactContracts,
} from '@archimancy/archimancy/job-store';
import { validateApplicationAdmissionContextV1 } from '@archimancy/core';
import {
  createSignedEnvelopeCodec,
  signedEnvelopeUtf8Key,
  staticSignedEnvelopeKeyProvider,
} from '@archimancy/runtime';
import {
  createKubernetesApplicationJobDispatcher,
  createKubernetesApplicationJobRuntime,
} from '@archimancy/runtime-kubernetes/job-runtime';
import { KubeConfig } from '@kubernetes/client-node';
import { type } from 'arktype';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { collectV06GitIdentity } from '../../../scripts/v06-evidence.js';
import {
  emitGeneratedApplicationJobs,
  type GeneratedApplicationJobResource,
} from '../../compiler/src/application-jobs/index.js';
import {
  applicationJobControllerDiagnostics,
  createLiveNamespaceLease,
  describeLive,
  docker,
  kubectl,
  type LiveOwnedPortForward,
  LivePortForwardStartupError,
  sleep,
  startOwnedPortForward,
} from './live-e2e-helpers.js';
import {
  acquireV09FiniteJobsImage,
  captureV09FiniteJobsFailure,
  releaseV09FiniteJobsOwnedTree,
  releaseV09FiniteJobsOwnedTreeThenImage,
  type V09FiniteJobsArtifactCustody,
  type V09FiniteJobsCleanupDisposition,
  type V09FiniteJobsFailureEvidenceInput,
  type V09FiniteJobsImageAcquisitionCustody,
  type V09FiniteJobsImageLease,
  type V09FiniteJobsNamespaceCleanupDisposition,
  type V09FiniteJobsPortForwardCustody,
  v09FiniteJobsEvidenceFailure,
  v09FiniteJobsRuntimeArtifactEvidence,
  writeV09FiniteJobsFailureEvidence,
} from './v09-finite-jobs-failure-evidence.js';

const image = 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';
const namespace = `archimancy-v09-job-${crypto.randomUUID().slice(0, 8)}`;
const generatedApplicationName = 'v09-generated-job';
const internalOperationSecret = 'v09-generated-job-live-internal-operation-secret-key';
const imageAcquisitionLabel = 'e2e.archimancy.com/image-acquisition';
const runtimeArtifactEvidencePath = join(
  process.cwd(),
  '.archimancy-tmp/evidence/v0.9/v09-finite-jobs-runtime-artifacts.json',
);
const failureEvidenceDirectory = join(
  process.cwd(),
  '.archimancy-tmp/evidence/v0.9/failures',
);
const namespaceLease = createLiveNamespaceLease(namespace);
let pendingFiniteJobsFailure: {
  readonly input: Omit<V09FiniteJobsFailureEvidenceInput, 'cleanup'>;
  readonly cleanup: Omit<V09FiniteJobsCleanupDisposition, 'resources'>;
} | undefined;
let terminalOwnedTreeCleanup: {
  readonly namespace: V09FiniteJobsNamespaceCleanupDisposition;
  readonly resources: V09FiniteJobsCleanupDisposition['resources'];
} | undefined;
let terminalOwnedTreeFailure: unknown;

const generatedJobApplication = app(generatedApplicationName, { namespace });
const generatedCluster = KubernetesCluster.current();
const generatedDatabase = generatedJobApplication.provide(
  TransactionalDatabase,
  Database.postgres({ name: 'job-state', namespace, database: 'postgres' }),
);
const generatedEventLog = generatedJobApplication.provide(EventLog, {
  kind: 'nats-jetstream',
  name: 'job-events',
  namespace,
});
const generatedRegistry = generatedJobApplication.provide(
  ContainerRegistry,
  ContainerRegistry.oci({
    endpoint: ContainerRegistry.origin('https://registry.example.test'),
    repositoryPrefix: generatedApplicationName,
  }),
);
generatedJobApplication.provide(JobRuntime, JobRuntime.kubernetes({
  cluster: generatedCluster,
  namespace,
  maximumConcurrency: 2,
  queue: Queue.jetStream({ eventLog: generatedEventLog }),
  executionHost: FiniteExecutionHost.kubernetes({ cluster: generatedCluster, registry: generatedRegistry }),
  results: JobResultStore.postgres({ database: generatedDatabase }),
  scheduler: Scheduler.postgres({ database: generatedDatabase }),
  events: generatedEventLog,
}));
const GeneratedDouble = generatedJobApplication.job(
  'numbers.double.live.v1',
  {
    input: type({ value: 'number.integer', delayMs: 'number.integer >= 0' }),
    output: type({ doubled: 'number.integer' }),
    progress: type({ completed: 'number.integer' }),
  },
  { retries: 1, timeout: '2m', retention: { result: '1h', progress: '1h' } },
  async function generatedDouble(input, execution) {
    await execution.progress({ completed: 1 });
    if (input.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, input.delayMs));
      execution.throwIfCancelled();
    }
    return { doubled: input.value * 2 };
  },
);

describeLive('v0.9 Kubernetes finite Job provider', () => {
  beforeAll(async () => {
    await namespaceLease.acquire();
  }, 30_000);

  afterAll(async () => {
    let releaseFailure = terminalOwnedTreeFailure;
    if (!terminalOwnedTreeCleanup) {
      const ownership = namespaceLease.ownership();
      try {
        const released = await releaseV09FiniteJobsOwnedTree(namespaceLease);
        terminalOwnedTreeCleanup = released;
      } catch (cause) {
        releaseFailure = cause;
        terminalOwnedTreeCleanup = {
          namespace: ownership
            ? { status: 'failed' as const, ...ownership }
            : { status: 'notOwned' as const, name: namespace },
          resources: 'failed',
        };
      }
    }
    const { namespace: namespaceCleanup, resources: resourcesCleanup } = terminalOwnedTreeCleanup;
    let evidenceFailure: unknown;
    if (pendingFiniteJobsFailure) {
      try {
        const evidencePath = await writeV09FiniteJobsFailureEvidence(
          failureEvidenceDirectory,
          {
            ...pendingFiniteJobsFailure.input,
            cleanup: {
              ...pendingFiniteJobsFailure.cleanup,
              resources: resourcesCleanup,
              namespace: namespaceCleanup,
            },
          },
        );
        console.error(JSON.stringify({
          event: 'archimancy.v09FiniteJobs.failureEvidence',
          path: evidencePath,
        }));
      } catch (cause) {
        evidenceFailure = cause;
      }
    }
    if (releaseFailure || evidenceFailure) {
      throw new AggregateError(
        [releaseFailure, evidenceFailure].filter((cause) => cause !== undefined),
        'Finite Jobs terminal cleanup or failure evidence persistence failed.',
      );
    }
  }, 150_000);

  test('creates, re-converges, observes, and UID-deletes one digest-pinned batch/v1 Job', async () => {
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromDefault();
    kubeConfig.setCurrentContext(process.env.ARCHIMANCY_E2E_CONTEXT ?? 'orbstack');
    const run = liveRun();
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'v09-live',
      deploymentId: 'orbstack',
      namespace,
      image,
      kubeConfig,
      workerCommand: ['sh', '-c'],
      workerArguments: ['test "$ARCHIMANCY_JOB_RUN_ID" = "live-run"'],
      ttlSecondsAfterFinished: 300,
    });
    const created = await dispatcher.dispatch(run);
    expect(created).toMatchObject({ state: 'created', resource: { namespace, uid: expect.any(String) } });
    await expect(dispatcher.dispatch(run)).resolves.toMatchObject({
      state: 'existing',
      resource: { uid: created.resource.uid },
      specDigest: created.specDigest,
    });
    const observed = await waitFor(async () => {
      const value = await dispatcher.observe(run);
      return value?.phase === 'succeeded' ? value : undefined;
    }, 120_000);
    expect(observed).toMatchObject({ phase: 'succeeded', succeeded: 1, resource: { uid: created.resource.uid } });
    await expect(dispatcher.cancel(run)).resolves.toMatchObject({
      state: 'deletionRequested',
      resource: { uid: created.resource.uid },
    });
    await waitFor(async () => await dispatcher.observe(run) === undefined ? true : undefined, 60_000);
  }, 150_000);

  test('replaces an interrupted worker pod within the logical attempt budget', async () => {
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromDefault();
    kubeConfig.setCurrentContext(process.env.ARCHIMANCY_E2E_CONTEXT ?? 'orbstack');
    const run = liveRun({
      runId: 'interrupted-run',
      maximumAttempts: 2,
    });
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'v09-live',
      deploymentId: 'orbstack',
      namespace,
      image,
      kubeConfig,
      workerCommand: ['sh', '-c'],
      workerArguments: ['sleep 300'],
      ttlSecondsAfterFinished: 300,
    });
    const created = await dispatcher.dispatch(run);
    const firstPod = await waitFor(
      () => workerPodFor(created.resource.name),
      60_000,
    );
    await expect(namespaceLease.deletePod(firstPod)).resolves.toMatchObject({
      status: 'deleted',
      name: firstPod.name,
      uid: firstPod.uid,
    });
    const replacement = await waitFor(async () => {
      const pod = await workerPodFor(created.resource.name);
      return pod && pod.uid !== firstPod.uid ? pod : undefined;
    }, 90_000);
    expect(replacement.uid).not.toBe(firstPod.uid);
    await expect(dispatcher.observe(run)).resolves.toMatchObject({
      phase: 'running',
      resource: { uid: created.resource.uid },
    });
    await dispatcher.cancel(run);
    await waitFor(async () => await dispatcher.observe(run) === undefined ? true : undefined, 60_000);
  }, 180_000);

  test('preserves native Job backoff until Kubernetes reports a terminal Failed condition', async () => {
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromDefault();
    kubeConfig.setCurrentContext(process.env.ARCHIMANCY_E2E_CONTEXT ?? 'orbstack');
    const run = liveRun({ runId: 'native-backoff-run', maximumAttempts: 2 });
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'v09-live', deploymentId: 'orbstack', namespace, image, kubeConfig,
      workerCommand: ['sh', '-c'], workerArguments: ['exit 1'], ttlSecondsAfterFinished: 300,
    });
    const created = await dispatcher.dispatch(run);
    try {
      const retrying = await waitFor(async () => {
        const observation = await dispatcher.observe(run);
        return observation?.phase === 'pending' && observation.failed > 0
          ? observation
          : undefined;
      }, 120_000);
      expect(retrying).toMatchObject({
        phase: 'pending', failed: expect.any(Number), resource: { uid: created.resource.uid },
      });
      expect(retrying.failed).toBeGreaterThan(0);
      const terminal = await waitFor(async () => {
        const observation = await dispatcher.observe(run);
        return observation?.phase === 'failed' ? observation : undefined;
      }, 120_000);
      expect(terminal).toMatchObject({
        phase: 'failed', failed: expect.any(Number), resource: { uid: created.resource.uid },
      });
    } finally {
      await dispatcher.cancel(run);
      await waitFor(async () => await dispatcher.observe(run) === undefined ? true : undefined, 60_000);
    }
  }, 180_000);

  test('fences cleanup-before-adoption and replaces the retired physical Job identity', async () => {
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromDefault();
    kubeConfig.setCurrentContext(process.env.ARCHIMANCY_E2E_CONTEXT ?? 'orbstack');
    const run = liveRun({ runId: 'cleanup-before-adoption-run', maximumAttempts: 2 });
    const store = createDeterministicApplicationJobStore();
    await store.admit({
      reference: run.reference, input: run.input, admission: run.admission, events: run.events,
      maximumAttempts: run.maximumAttempts, availableAt: run.availableAt,
      ...(run.deadline ? { deadline: run.deadline } : {}),
    });
    const startedAt = new Date(Date.now() - 5_000).toISOString();
    const inFlight = await store.beginProviderDispatch({
      runId: run.reference.runId, provider: 'kubernetes', attempt: 1,
      owner: 'interrupted-live-dispatch', startedAt, leaseSeconds: 1,
    });
    if (!inFlight.providerDispatch) throw new Error('Expected a live provider dispatch lease.');
    const dispatcher = await createKubernetesApplicationJobDispatcher({
      applicationId: 'v09-live', deploymentId: 'orbstack', namespace, image, kubeConfig,
      workerCommand: ['sh', '-c'], workerArguments: ['sleep 300'], ttlSecondsAfterFinished: 300,
    });
    const stale = await dispatcher.dispatch(inFlight);
    await store.recordProviderCleanup({
      runId: run.reference.runId, provider: 'kubernetes', identity: stale.resource.uid,
      attempt: 1, dispatchedAt: startedAt,
    });
    await expect(store.recordProviderExecution({
      runId: run.reference.runId, provider: 'kubernetes', identity: stale.resource.uid,
      attempt: 1, dispatchedAt: startedAt,
      dispatch: {
        owner: inFlight.providerDispatch.owner,
        epoch: inFlight.providerDispatch.epoch,
      },
    })).rejects.toThrow(/remains under cleanup custody/u);

    const controller = await createKubernetesApplicationJobRuntime({
      applicationId: 'v09-live', deploymentId: 'orbstack', namespace, image,
      store, dispatcher, pollIntervalMs: 100,
    });
    try {
      const replacement = await waitFor(async () => {
        const current = await store.read(run.reference.runId);
        const execution = current?.providerExecution;
        return execution && execution.identity !== stale.resource.uid ? execution : undefined;
      }, 120_000);
      expect(replacement).toMatchObject({ provider: 'kubernetes', attempt: 1 });
      const current = await store.read(run.reference.runId);
      if (!current) throw new Error('Expected the replacement provider execution to remain durable.');
      expect(current.providerCleanups).toBeUndefined();
      expect(await dispatcher.observe({
        ...current,
        providerExecution: replacement,
      })).toMatchObject({ phase: 'running', resource: { uid: replacement.identity } });
    } finally {
      await controller.close();
      const current = await store.read(run.reference.runId);
      if (current?.providerExecution) await dispatcher.cancel(current);
      await waitFor(async () => await dispatcher.observe(run) === undefined ? true : undefined, 60_000);
    }
  }, 180_000);

  test('executes the authored and compiled Job vertical through durable admission, restart, and cancellation', async () => {
    const graph = applicationGraphFor(generatedJobApplication.composition);
    if (!graph) throw new Error('Expected generated finite Job graph.');
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-v09-generated-job-live-'));
    const startedAt = new Date().toISOString();
    const runId = process.env.ARCHIMANCY_V09_EVIDENCE_RUN_ID
      ?? `v09-finite-jobs-${Date.now()}-${crypto.randomUUID()}`;
    const candidate = await collectV06GitIdentity(process.cwd(), {
      exclude: ['.archimancy-tmp/'],
    });
    const namespaceOwnership = namespaceLease.ownership();
    if (!namespaceOwnership) throw new Error('Finite Jobs live Namespace has no ownership receipt.');
    let forward: PortForward | undefined;
    const ownedForwards: LiveOwnedPortForward[] = [];
    const portForwards: V09FiniteJobsPortForwardCustody[] = [];
    let imageAcquisition: V09FiniteJobsImageAcquisitionCustody | undefined;
    let imageLease: V09FiniteJobsImageLease | undefined;
    let artifactCustody: V09FiniteJobsArtifactCustody | undefined;
    let controllerDiagnostics: readonly string[] = [];
    let failure: ReturnType<typeof captureV09FiniteJobsFailure> | undefined;
    const cleanupErrors: unknown[] = [];
    let forwardCleanup: V09FiniteJobsCleanupDisposition['forward'] = 'notCreated';
    let portForwardCleanupFailed = false;
    let imageCleanup: V09FiniteJobsCleanupDisposition['image'] = 'notCreated';
    let scratchCleanup: V09FiniteJobsCleanupDisposition['scratch'] = 'notCreated';
    const acquirePortForward = async (resource: string, remotePort: number): Promise<PortForward> => {
      try {
        const owned = await startOwnedPortForward(namespace, resource, remotePort);
        ownedForwards.push(owned);
        portForwards.push(owned.custody);
        return owned;
      } catch (cause) {
        if (cause instanceof LivePortForwardStartupError) {
          portForwards.push(cause.custody);
          forwardCleanup = cause.cleanup;
          portForwardCleanupFailed ||= cause.cleanup === 'failed';
        }
        throw cause;
      }
    };
    try {
      const [artifact] = await emitGeneratedApplicationJobs({
        graph,
        outDir,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      if (!artifact) throw new Error('Expected generated Kubernetes Job artifact.');
      const dockerContext = requiredDockerContext();
      const dockerDaemonIdentity = await inspectDockerDaemonIdentity(dockerContext);
      const imageAcquisitionId = randomUUID();
      const acquisition = await acquireV09FiniteJobsImage({
        dockerContext,
        daemonIdentity: dockerDaemonIdentity,
        acquisitionId: imageAcquisitionId,
      }, {
        build: async () => {
          const build = await dockerForContext(dockerContext, [
            'build',
            '--quiet',
            '--label',
            `${imageAcquisitionLabel}=${imageAcquisitionId}`,
            '--file',
            artifact.container.dockerfilePath,
            artifact.container.contextPath,
          ]);
          return build.stdout.trim().split('\n').at(-1)?.trim() ?? '';
        },
        inspectImage: inspectDockerImage,
      });
      imageAcquisition = acquisition.custody;
      if (acquisition.status === 'failed') {
        imageCleanup = 'retainedUnvalidated';
        throw acquisition.cause;
      }
      imageLease = acquisition.lease;
      const inspectedImageId = acquisition.custody.imageId;
      const manifestPath = join(outDir, 'live-resources.json');
      const resources = [
        postgresSecret(),
        internalSecret(),
        postgresService(),
        postgresDeployment(),
        ...artifact.resources.map((resource) => jobRuntimeImage(resource, inspectedImageId, inspectedImageId)),
      ];
      const resourceSetDigest = `sha256:${createHash('sha256')
        .update(JSON.stringify(resources))
        .digest('hex')}`;
      artifactCustody = {
        containerImageDigest: inspectedImageId,
        containerImageAcquisitionId: acquisition.custody.acquisitionId,
        dockerContext: acquisition.custody.dockerContext,
        dockerDaemonIdentityDigest: `sha256:${createHash('sha256')
          .update(dockerDaemonIdentity)
          .digest('hex')}`,
        resourceSetDigest,
        resourceCount: resources.length,
      };
      await writeFile(manifestPath, JSON.stringify({
        apiVersion: 'v1',
        kind: 'List',
        items: resources,
      }));
      await kubectl(['apply', '--filename', manifestPath]);
      await kubectl([
        'rollout',
        'status',
        'deployment/v09-job-postgres',
        '--namespace',
        namespace,
        '--timeout=180s',
      ]);
      await kubectl([
        'rollout',
        'status',
        `deployment/${artifact.name}`,
        '--namespace',
        namespace,
        '--timeout=180s',
      ]);
      forward = await acquirePortForward(`service/${artifact.name}`, 8091);
      const remote = createRemoteApplicationJobRuntime({
        endpoint: `${forward.endpoint}/v1/jobs`,
        authorization: internalOperationSecret,
        pollIntervalMs: 100,
        admission: () => admission,
        encodeAdmission: (admission) => admissionCodec().sign(admission, { expiresInMs: 60_000 }),
      });
      const job = createApplicationJobBinding(GeneratedDouble.definition, remote);
      const admission = liveAdmission('numbers.double.live.v1');

      const first = await (async () => {
        try {
          return await job.start(
            { value: 21, delayMs: 3_000 },
            { admission, idempotencyKey: 'double-21' },
          );
        } catch (cause) {
          const logs = await kubectl([
            'logs',
            `deployment/${artifact.name}`,
            '--namespace',
            namespace,
            '--tail=100',
          ]).catch(() => ({ stdout: '', stderr: '' }));
          controllerDiagnostics = applicationJobControllerDiagnostics(
            `${logs.stdout}\n${logs.stderr}`,
          );
          throw new Error(
            `Generated Job controller rejected initial start.${controllerDiagnostics.length > 0 ? ` Safe diagnostics:\n${controllerDiagnostics.join('\n')}` : ' No safe controller diagnostic was emitted.'}`,
            { cause },
          );
        }
      })();
      await waitFor(async () => {
        const progress = await first.progress();
        return progress?.value.completed === 1 ? progress : undefined;
      }, 60_000);
      const duplicate = await job.start(
        { value: 21, delayMs: 3_000 },
        { admission, idempotencyKey: 'double-21' },
      );
      expect(duplicate.reference).toEqual(first.reference);
      await expect(first.result()).resolves.toEqual({ doubled: 42 });

      const rejoinable = await job.start(
        { value: 9, delayMs: 8_000 },
        { admission, idempotencyKey: 'restart-reattach' },
      );
      const controllerPod = await waitFor(async () => {
        const pods = await namespaceLease.pods(`app.kubernetes.io/name=${artifact.name}`);
        return pods.find((pod) => pod.ready && !pod.terminating);
      }, 60_000);
      await expect(namespaceLease.deletePod(controllerPod)).resolves.toMatchObject({
        status: 'deleted',
        name: controllerPod.name,
        uid: controllerPod.uid,
      });
      await waitFor(async () => {
        const pods = await namespaceLease.pods(`app.kubernetes.io/name=${artifact.name}`);
        return pods.find((pod) => pod.uid !== controllerPod.uid && pod.ready && !pod.terminating);
      }, 180_000);
      await closeOwnedPortForward(forward);
      forward = await acquirePortForward(`service/${artifact.name}`, 8091);
      const restartedRuntime = createRemoteApplicationJobRuntime({
        endpoint: `${forward.endpoint}/v1/jobs`,
        authorization: internalOperationSecret,
        pollIntervalMs: 100,
        admission: () => admission,
        encodeAdmission: (value) => admissionCodec().sign(value, { expiresInMs: 60_000 }),
      });
      const restartedJob = createApplicationJobBinding(GeneratedDouble.definition, restartedRuntime);
      const attached = await restartedJob.attach(rejoinable.reference);
      await expect(attached.result()).resolves.toEqual({ doubled: 18 });

      const cancellable = await restartedJob.start(
        { value: 5, delayMs: 30_000 },
        { admission, idempotencyKey: 'cancel-live-run' },
      );
      await waitFor(async () => {
        const progress = await cancellable.progress();
        return progress?.value.completed === 1 ? progress : undefined;
      }, 60_000);
      await expect(cancellable.cancel('live cancellation proof')).resolves.toMatchObject({ status: 'requested' });
      await expect(cancellable.outcome()).resolves.toMatchObject({
        status: 'cancelled',
        reason: 'live cancellation proof',
      });
    } catch (cause) {
      failure = captureV09FiniteJobsFailure(cause);
    } finally {
      if (ownedForwards.length > 0) {
        const forwardErrors: unknown[] = [];
        for (const ownedForward of ownedForwards) {
          try {
            await closeOwnedPortForward(ownedForward);
          } catch (cause) {
            forwardErrors.push(cause);
          }
        }
        if (forwardErrors.length > 0) {
          portForwardCleanupFailed = true;
          forwardCleanup = 'failed';
          cleanupErrors.push(...forwardErrors);
        } else if (!portForwardCleanupFailed) {
          forwardCleanup = 'deleted';
        }
      }
      try {
        if (imageLease) {
          const released = await releaseGeneratedTreeAndImage(imageLease);
          terminalOwnedTreeCleanup = released;
          imageCleanup = released.image;
          if (released.imageFailure?.observed) cleanupErrors.push(released.imageFailure.cause);
          if (released.resources !== 'deleted') {
            cleanupErrors.push(new Error('Finite Jobs image retained because UID-bound Namespace ownership was lost.'));
          }
        } else {
          terminalOwnedTreeCleanup = await releaseV09FiniteJobsOwnedTree(namespaceLease);
        }
      } catch (cause) {
        terminalOwnedTreeFailure = cause;
        terminalOwnedTreeCleanup = {
          namespace: { status: 'failed' as const, ...namespaceOwnership },
          resources: 'failed',
        };
        if (imageLease) imageCleanup = 'retainedExisting';
        cleanupErrors.push(cause);
      }
      try {
        scratchCleanup = await cleanupGeneratedOutput(outDir);
      } catch (cause) {
        scratchCleanup = 'failed';
        cleanupErrors.push(cause);
      }
      if (!failure?.observed && cleanupErrors.length === 0) {
        if (!artifactCustody || !imageAcquisition || !terminalOwnedTreeCleanup) {
          cleanupErrors.push(new Error('Finite Jobs successful runtime custody is incomplete.'));
        } else {
          try {
            await mkdir(join(process.cwd(), '.archimancy-tmp/evidence/v0.9'), { recursive: true });
            await writeFile(runtimeArtifactEvidencePath, `${JSON.stringify(
              v09FiniteJobsRuntimeArtifactEvidence({
                runId,
                namespace: namespaceOwnership,
                privateOutputPath: outDir,
                artifacts: artifactCustody,
                imageAcquisition,
                portForwards,
                cleanup: {
                  forward: forwardCleanup,
                  resources: terminalOwnedTreeCleanup.resources,
                  image: imageCleanup,
                  scratch: scratchCleanup,
                  namespace: terminalOwnedTreeCleanup.namespace,
                },
              }),
              null,
              2,
            )}\n`);
          } catch (cause) {
            cleanupErrors.push(cause);
          }
        }
      }
      const evidenceFailure = v09FiniteJobsEvidenceFailure(failure, cleanupErrors);
      if (evidenceFailure?.observed) {
        pendingFiniteJobsFailure = {
          input: {
            runId,
            startedAt,
            failedAt: new Date().toISOString(),
            candidate,
            cause: evidenceFailure.cause,
            namespace: namespaceOwnership,
            privateOutputPath: outDir,
            ...(artifactCustody ? { artifacts: artifactCustody } : {}),
            ...(imageAcquisition ? { imageAcquisition } : {}),
            ...(portForwards.length > 0 ? { portForwards } : {}),
            controllerDiagnostics,
          },
          cleanup: {
            forward: forwardCleanup,
            image: imageCleanup,
            scratch: scratchCleanup,
          },
        };
      }
    }
    if (failure?.observed && cleanupErrors.length > 0) {
      throw new AggregateError(
        [failure.cause, ...cleanupErrors],
        'Finite Jobs authored vertical and effect cleanup both failed.',
      );
    }
    if (failure?.observed) throw failure.cause;
    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, 'Finite Jobs effect cleanup failed.');
    }
  }, 420_000);
});

type PortForward = LiveOwnedPortForward;

function postgresSecret(): object {
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: 'job-state-app', namespace },
    stringData: { uri: `postgresql://postgres:postgres@v09-job-postgres.${namespace}.svc:5432/postgres` },
  };
}

function internalSecret(): object {
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: `${generatedApplicationName}-internal-operation`, namespace },
    stringData: { key: internalOperationSecret },
  };
}

function postgresService(): object {
  return {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name: 'v09-job-postgres', namespace },
    spec: { selector: { app: 'v09-job-postgres' }, ports: [{ name: 'postgres', port: 5432, targetPort: 5432 }] },
  };
}

function postgresDeployment(): object {
  return {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name: 'v09-job-postgres', namespace },
    spec: {
      replicas: 1,
      selector: { matchLabels: { app: 'v09-job-postgres' } },
      template: {
        metadata: { labels: { app: 'v09-job-postgres' } },
        spec: {
          containers: [{
            name: 'postgres',
            image: 'postgres:17-alpine@sha256:526f86d93c6ea08fd3f1fe5605650cacc781b2c6013169a0ad8f42c7d3d84f32',
            env: [{ name: 'POSTGRES_PASSWORD', value: 'postgres' }],
            ports: [{ containerPort: 5432 }],
            readinessProbe: {
              exec: { command: ['pg_isready', '-U', 'postgres'] },
              periodSeconds: 2,
              timeoutSeconds: 2,
            },
          }],
        },
      },
    },
  };
}

function jobRuntimeImage(
  resource: GeneratedApplicationJobResource,
  controllerImageTag: string,
  imageId: string,
): GeneratedApplicationJobResource {
  if (resource.kind !== 'Deployment') return resource;
  const copy = structuredClone(resource);
  const spec = objectValue(copy.spec, 'generated Job Deployment spec');
  const template = objectValue(spec.template, 'generated Job pod template');
  const podSpec = objectValue(template.spec, 'generated Job pod spec');
  const containers = podSpec.containers;
  if (!Array.isArray(containers)) throw new Error('Generated Job controller Deployment has no containers.');
  const controller = containers[0];
  if (!controller || typeof controller !== 'object') throw new Error('Generated Job controller container is invalid.');
  Reflect.set(controller, 'image', controllerImageTag);
  const environment = Reflect.get(controller, 'env');
  if (!Array.isArray(environment)) throw new Error('Generated Job controller has no environment.');
  const workerImage = environment.find((entry) =>
    entry && typeof entry === 'object' && Reflect.get(entry, 'name') === 'ARCHIMANCY_JOB_IMAGE');
  if (!workerImage || typeof workerImage !== 'object') {
    throw new Error('Generated Job controller does not declare ARCHIMANCY_JOB_IMAGE.');
  }
  Reflect.set(workerImage, 'value', imageId);
  return copy;
}

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  // typecast: the live fixture validates the object boundary immediately above.
  return value as Record<string, unknown>;
}

function liveAdmission(job: string) {
  const admittedAt = new Date().toISOString();
  return {
    apiVersion: 'archimancy.admission/v1' as const,
    principal: {
      id: 'principal:test:v09-generated-job',
      identity: {
        id: 'identity:test:v09-generated-job',
        kind: 'service' as const,
        issuer: 'archimancy://test',
        subject: 'v09-generated-job',
      },
      kind: 'service' as const,
      authenticationMethod: 'test',
      audience: [`archimancy://jobs/${job}/operations/run`],
      trustedContextDigest: 'sha256:v09-generated-job-live',
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
      admittedAt,
      expiresAt: new Date(Date.parse(admittedAt) + 300_000).toISOString(),
    },
    authorityRevision: 'authority-v1',
    trustedContext: { values: {}, digest: 'sha256:v09-generated-job-live' },
    operation: { id: `archimancy://jobs/${job}/operations/run`, transport: 'framework' as const },
    correlationId: crypto.randomUUID(),
    deadline: new Date(Date.parse(admittedAt) + 300_000).toISOString(),
  };
}

function admissionCodec() {
  return createSignedEnvelopeCodec({
    purpose: 'archimancy.job-controller-admission/v1',
    keys: staticSignedEnvelopeKeyProvider({
      current: {
        id: 'application-internal-operation',
        key: signedEnvelopeUtf8Key(internalOperationSecret),
      },
    }),
    validatePayload: validateApplicationAdmissionContextV1,
    maximumEncodedBytes: 32_768,
    maximumLifetimeMs: 60_000,
  });
}

async function closeOwnedPortForward(forward: PortForward): Promise<void> {
  await forward.close();
  if (forward.running()) {
    throw new Error(`Port-forward process ${forward.custody.pid} is still running.`);
  }
}

async function releaseGeneratedTreeAndImage(
  lease: V09FiniteJobsImageLease,
): ReturnType<typeof releaseV09FiniteJobsOwnedTreeThenImage> {
  return releaseV09FiniteJobsOwnedTreeThenImage(namespaceLease, lease, {
    daemonIdentity: inspectDockerDaemonIdentity,
    inspectImage: inspectDockerImage,
    imageContainerCount: generatedImageContainerCount,
    maximumRemoveAttempts: 240,
    retryDelayMs: 250,
    removeImage: async (context, image) => {
      await dockerForContext(context, ['image', 'rm', image]);
    },
  });
}

async function generatedImageContainerCount(context: string, imageId: string): Promise<number> {
  const output = await dockerForContext(context, [
    'container',
    'ls',
    '--all',
    '--filter',
    `ancestor=${imageId}`,
    '--format',
    '{{.ID}}',
  ]);
  return output.stdout.split('\n').filter((line) => line.trim().length > 0).length;
}

async function cleanupGeneratedOutput(
  outDir: string,
): Promise<V09FiniteJobsCleanupDisposition['scratch']> {
  await rm(outDir, { recursive: true, force: true });
  if (await pathExists(outDir)) throw new Error(`Generated finite Jobs output ${outDir} still exists.`);
  return 'deleted';
}

async function inspectDockerImage(
  context: string,
  reference: string,
): Promise<{ readonly imageId: string; readonly acquisitionId?: string } | undefined> {
  try {
    const raw = (await dockerForContext(
      context,
      ['image', 'inspect', reference, '--format', '{{json .}}'],
    )).stdout.trim();
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`Docker returned an invalid image inspection for ${reference}.`);
    }
    const imageId = Reflect.get(value, 'Id');
    if (typeof imageId !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(imageId)) {
      throw new Error(`Docker returned an invalid image identity for ${reference}.`);
    }
    const config = Reflect.get(value, 'Config');
    const labels = config && typeof config === 'object' ? Reflect.get(config, 'Labels') : undefined;
    const acquisitionId = labels && typeof labels === 'object'
      ? Reflect.get(labels, imageAcquisitionLabel)
      : undefined;
    return {
      imageId,
      ...(typeof acquisitionId === 'string' && acquisitionId ? { acquisitionId } : {}),
    };
  } catch (cause) {
    if (cause instanceof Error && /\bNo such (?:image|object):/iu.test(cause.message)) return undefined;
    throw cause;
  }
}

async function inspectDockerDaemonIdentity(context: string): Promise<string> {
  const server = (await dockerForContext(
    context,
    ['info', '--format', '{{.ID}}|{{.DockerRootDir}}'],
  )).stdout.trim();
  if (!server || server === '|') {
    throw new Error(`Docker context ${context} did not expose a stable daemon identity.`);
  }
  return `${context}\0${server}`;
}

function requiredDockerContext(): string {
  const context = process.env.DOCKER_CONTEXT?.trim();
  if (!context) throw new Error('Finite Jobs live qualification requires an explicit DOCKER_CONTEXT.');
  return context;
}

async function dockerForContext(
  context: string,
  args: readonly string[],
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return docker(['--context', context, ...args], process.cwd());
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (cause) {
    if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT') return false;
    throw cause;
  }
}

function liveRun(options: {
  readonly runId?: string;
  readonly maximumAttempts?: number;
} = {}): ApplicationJobStoredRun {
  const admittedAt = new Date().toISOString();
  const runId = options.runId ?? 'live-run';
  return {
    reference: {
      protocol: 'archimancy.jobRuntime/v1alpha1',
      job: 'live.echo.v1',
      runId,
      admittedAt,
    },
    input: { message: 'live' },
    inputDigest: `sha256:${'d'.repeat(64)}`,
    admission: {
      apiVersion: 'archimancy.admission/v1',
      principal: {
        id: 'principal:test:v09-job-live',
        identity: {
          id: 'identity:test:v09-job-live',
          kind: 'service',
          issuer: 'archimancy://test',
          subject: 'v09-job-live',
        },
        kind: 'service',
        authenticationMethod: 'test',
        audience: ['archimancy://jobs/live.echo.v1/operations/run'],
        trustedContextDigest: 'sha256:v09-job-live',
        catalogRevision: 'catalog-v1',
        authorityRevision: 'authority-v1',
        admittedAt,
        expiresAt: new Date(Date.parse(admittedAt) + 300_000).toISOString(),
      },
      authorityRevision: 'authority-v1',
      trustedContext: { values: {}, digest: 'sha256:v09-job-live' },
      operation: { id: 'archimancy://jobs/live.echo.v1/operations/run', transport: 'framework' },
      correlationId: 'v09-job-live',
      deadline: new Date(Date.parse(admittedAt) + 300_000).toISOString(),
    },
    events: defaultApplicationJobLifecycleFactContracts('live.echo.v1'),
    phase: 'queued',
    attempt: 0,
    maximumAttempts: options.maximumAttempts ?? 1,
    admittedAt,
    availableAt: admittedAt,
    deadline: new Date(Date.parse(admittedAt) + 120_000).toISOString(),
  };
}

async function workerPodFor(jobName: string): Promise<{
  readonly name: string;
  readonly uid: string;
} | undefined> {
  const pods = await namespaceLease.pods(`job-name=${jobName}`);
  return pods.find((pod) => !pod.terminating);
}

async function waitFor<T>(read: () => Promise<T | undefined>, timeoutMs: number): Promise<T> {
  const started = Date.now();
  let last: T | undefined;
  while (Date.now() - started < timeoutMs) {
    last = await read();
    if (last !== undefined) return last;
    await sleep(1_000);
  }
  throw new Error(`Timed out waiting for Kubernetes finite Job state; last value: ${JSON.stringify(last)}.`);
}
