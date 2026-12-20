// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { V06GitIdentity } from '../../../scripts/v06-evidence.js';
import {
  applicationJobControllerDiagnostics,
  type LiveNamespaceLease,
  type LiveNamespaceOwnershipReceipt,
  type LiveNamespaceReleaseReceipt,
} from './live-e2e-helpers.js';

export interface V09FiniteJobsArtifactCustody {
  readonly containerImageTag?: string;
  readonly containerImageDigest: string;
  readonly containerImageAcquisitionId?: string;
  readonly priorContainerImageDigest?: string;
  readonly dockerContext?: string;
  readonly dockerDaemonIdentityDigest?: string;
  readonly resourceSetDigest: string;
  readonly resourceCount: number;
}

export interface V09FiniteJobsImageLease {
  readonly dockerContext: string;
  readonly daemonIdentity: string;
  readonly acquisitionId: string;
  readonly imageId: string;
}

export interface V09FiniteJobsImageInspection {
  readonly imageId: string;
  readonly acquisitionId?: string;
}

export interface V09FiniteJobsImageAcquisitionCustody {
  readonly dockerContext: string;
  readonly daemonIdentityDigest: string;
  readonly acquisitionId: string;
  readonly buildReference?: string;
  readonly validation: 'failed' | 'validated';
  readonly imageId?: string;
}

export type V09FiniteJobsImageAcquisitionResult =
  | {
      readonly status: 'failed';
      readonly custody: V09FiniteJobsImageAcquisitionCustody;
      readonly cause: unknown;
    }
  | {
      readonly status: 'validated';
      readonly custody: V09FiniteJobsImageAcquisitionCustody & {
        readonly validation: 'validated';
        readonly imageId: string;
      };
      readonly lease: V09FiniteJobsImageLease;
    };

export interface V09FiniteJobsImageCleanupEffects {
  readonly daemonIdentity: (dockerContext: string) => Promise<string>;
  readonly inspectImage: (
    dockerContext: string,
    reference: string,
  ) => Promise<V09FiniteJobsImageInspection | undefined>;
  readonly removeImage: (dockerContext: string, imageId: string) => Promise<void>;
  /** Read-only blocker count; cleanup never removes containers itself. */
  readonly imageContainerCount?: (dockerContext: string, imageId: string) => Promise<number>;
  /** Bounded retries cover asynchronous container teardown after Namespace deletion. */
  readonly maximumRemoveAttempts?: number;
  readonly retryDelayMs?: number;
  readonly wait?: (milliseconds: number) => Promise<void>;
}

export interface V09FiniteJobsPortForwardCustody {
  readonly pid: number;
  readonly localPort?: number;
  readonly remotePort: number;
}

export type V09FiniteJobsCleanupDisposition = Readonly<Record<
  'forward' | 'resources' | 'image' | 'scratch',
  'notCreated' | 'deleted' | 'retainedExisting' | 'retainedUnvalidated' | 'restoredExisting' | 'skippedOwnershipLost' | 'failed'
>>;

export type V09FiniteJobsNamespaceCleanupDisposition = LiveNamespaceReleaseReceipt
  | ({ readonly status: 'failed' } & LiveNamespaceOwnershipReceipt);

export interface V09FiniteJobsFailureEvidenceInput {
  readonly runId: string;
  readonly startedAt: string;
  readonly failedAt: string;
  readonly candidate: V06GitIdentity;
  readonly cause: unknown;
  readonly namespace: LiveNamespaceOwnershipReceipt;
  readonly privateOutputPath: string;
  readonly artifacts?: V09FiniteJobsArtifactCustody;
  readonly imageAcquisition?: V09FiniteJobsImageAcquisitionCustody;
  readonly portForwards?: readonly V09FiniteJobsPortForwardCustody[];
  readonly controllerDiagnostics: readonly string[];
  readonly cleanup: V09FiniteJobsCleanupDisposition & {
    readonly namespace: V09FiniteJobsNamespaceCleanupDisposition;
  };
}

export interface V09FiniteJobsFailureCapture {
  readonly observed: boolean;
  readonly cause: unknown;
}

export interface V09FiniteJobsRuntimeArtifactEvidenceV2 {
  readonly schemaVersion: 2;
  readonly suite: 'v09-finite-jobs';
  readonly runId: string;
  readonly containerImageDigest: string;
  readonly resourceSetDigest: string;
  readonly resourceCount: number;
  readonly custody: {
    readonly namespace: {
      readonly name: string;
      readonly uid: string;
      readonly admittedClientIdentityDigest: string;
    };
    readonly imageAcquisition: V09FiniteJobsImageAcquisitionCustody & {
      readonly validation: 'validated';
      readonly imageId: string;
    };
    readonly portForwards: readonly V09FiniteJobsPortForwardCustody[];
    readonly privateOutputPath: string;
    readonly cleanup: V09FiniteJobsCleanupDisposition & {
      readonly namespace: ReturnType<typeof safeNamespaceReleaseReceipt>;
    };
  };
}

/** Preserves rejection presence independently of the rejection payload. */
export function captureV09FiniteJobsFailure(cause: unknown): V09FiniteJobsFailureCapture {
  return Object.freeze({ observed: true, cause });
}

export function v09FiniteJobsEvidenceFailure(
  failure: V09FiniteJobsFailureCapture | undefined,
  cleanupErrors: readonly unknown[],
): V09FiniteJobsFailureCapture | undefined {
  if (failure?.observed) return failure;
  return cleanupErrors.length > 0
    ? captureV09FiniteJobsFailure(new AggregateError(cleanupErrors, 'Finite Jobs effect cleanup failed.'))
    : undefined;
}

/**
 * Retains exact successful-run custody until the parent receipt writer has
 * consumed it. This is intentionally private evidence: it grants no cleanup
 * authority and records only identities whose owned cleanup already completed.
 */
export function v09FiniteJobsRuntimeArtifactEvidence(input: {
  readonly runId: string;
  readonly namespace: LiveNamespaceOwnershipReceipt;
  readonly privateOutputPath: string;
  readonly artifacts: V09FiniteJobsArtifactCustody;
  readonly imageAcquisition: V09FiniteJobsImageAcquisitionCustody;
  readonly portForwards: readonly V09FiniteJobsPortForwardCustody[];
  readonly cleanup: V09FiniteJobsCleanupDisposition & {
    readonly namespace: V09FiniteJobsNamespaceCleanupDisposition;
  };
}): V09FiniteJobsRuntimeArtifactEvidenceV2 {
  const runId = boundedIdentity(input.runId, 'finite Jobs runtime evidence run ID');
  const privateOutputPath = nonEmpty(input.privateOutputPath, 'finite Jobs private output path');
  if (!/^sha256:[a-f0-9]{64}$/u.test(input.artifacts.containerImageDigest)) {
    throw new Error('Finite Jobs successful runtime evidence has an invalid image digest.');
  }
  if (!/^sha256:[a-f0-9]{64}$/u.test(input.artifacts.resourceSetDigest)) {
    throw new Error('Finite Jobs successful runtime evidence has an invalid resource-set digest.');
  }
  positiveInteger(input.artifacts.resourceCount, 'finite Jobs generated resource count');
  if (
    input.imageAcquisition.validation !== 'validated'
    || !input.imageAcquisition.imageId
    || input.imageAcquisition.imageId !== input.artifacts.containerImageDigest
    || input.imageAcquisition.acquisitionId !== input.artifacts.containerImageAcquisitionId
    || input.imageAcquisition.dockerContext !== input.artifacts.dockerContext
    || input.imageAcquisition.daemonIdentityDigest !== input.artifacts.dockerDaemonIdentityDigest
  ) {
    throw new Error('Finite Jobs successful runtime evidence has inconsistent image custody.');
  }
  if (
    input.cleanup.namespace.status !== 'deleted'
    && input.cleanup.namespace.status !== 'alreadyAbsent'
  ) {
    throw new Error('Finite Jobs successful runtime evidence requires exact Namespace cleanup.');
  }
  if (
    input.cleanup.namespace.name !== input.namespace.name
    || input.cleanup.namespace.uid !== input.namespace.uid
    || input.cleanup.namespace.admittedClientIdentity !== input.namespace.admittedClientIdentity
  ) {
    throw new Error('Finite Jobs successful runtime evidence has inconsistent Namespace custody.');
  }
  if (
    input.cleanup.resources !== 'deleted'
    || input.cleanup.image !== 'deleted'
    || input.cleanup.scratch !== 'deleted'
    || (input.cleanup.forward !== 'deleted' && input.cleanup.forward !== 'notCreated')
  ) {
    throw new Error('Finite Jobs successful runtime evidence requires complete owned cleanup.');
  }
  if ((input.portForwards.length === 0) !== (input.cleanup.forward === 'notCreated')) {
    throw new Error('Finite Jobs successful runtime evidence has inconsistent port-forward custody.');
  }
  for (const forward of input.portForwards) {
    positiveInteger(forward.pid, 'finite Jobs port-forward PID');
    portNumber(forward.remotePort, 'finite Jobs port-forward remote port');
    if (forward.localPort !== undefined) {
      portNumber(forward.localPort, 'finite Jobs port-forward local port');
    }
  }

  return Object.freeze({
    schemaVersion: 2,
    suite: 'v09-finite-jobs',
    runId,
    containerImageDigest: input.artifacts.containerImageDigest,
    resourceSetDigest: input.artifacts.resourceSetDigest,
    resourceCount: input.artifacts.resourceCount,
    custody: Object.freeze({
      namespace: Object.freeze({
        name: input.namespace.name,
        uid: input.namespace.uid,
        admittedClientIdentityDigest: `sha256:${createHash('sha256')
          .update(input.namespace.admittedClientIdentity)
          .digest('hex')}`,
      }),
      imageAcquisition: Object.freeze({
        dockerContext: input.imageAcquisition.dockerContext,
        daemonIdentityDigest: input.imageAcquisition.daemonIdentityDigest,
        acquisitionId: input.imageAcquisition.acquisitionId,
        validation: 'validated',
        imageId: input.imageAcquisition.imageId,
      }) as V09FiniteJobsRuntimeArtifactEvidenceV2['custody']['imageAcquisition'],
      portForwards: Object.freeze(input.portForwards.map(forward => Object.freeze({
        pid: forward.pid,
        ...(forward.localPort === undefined ? {} : { localPort: forward.localPort }),
        remotePort: forward.remotePort,
      }))),
      privateOutputPath,
      cleanup: Object.freeze({
        forward: input.cleanup.forward,
        resources: input.cleanup.resources,
        image: input.cleanup.image,
        scratch: input.cleanup.scratch,
        namespace: safeNamespaceReleaseReceipt(input.cleanup.namespace),
      }),
    }),
  });
}

/**
 * Captures the returned build reference before attempting its first
 * inspection. Once a build has returned, validation failure is data rather
 * than a thrown custody gap; only a fully validated acquisition grants a
 * deletion lease.
 */
export async function acquireV09FiniteJobsImage(
  input: {
    readonly dockerContext: string;
    readonly daemonIdentity: string;
    readonly acquisitionId: string;
  },
  effects: {
    readonly build: () => Promise<string>;
    readonly inspectImage: (
      dockerContext: string,
      reference: string,
    ) => Promise<V09FiniteJobsImageInspection | undefined>;
  },
): Promise<V09FiniteJobsImageAcquisitionResult> {
  const attemptCustody = {
    dockerContext: nonEmpty(input.dockerContext, 'finite Jobs Docker context'),
    daemonIdentityDigest: `sha256:${createHash('sha256').update(input.daemonIdentity).digest('hex')}`,
    acquisitionId: nonEmpty(input.acquisitionId, 'finite Jobs image acquisition ID'),
  } as const;
  let buildReference: string | undefined;
  try {
    buildReference = nonEmpty(await effects.build(), 'finite Jobs image build reference');
    const inspected = await effects.inspectImage(attemptCustody.dockerContext, buildReference);
    if (!inspected) throw new Error(`Docker build result ${buildReference} could not be inspected.`);
    if (!/^sha256:[a-f0-9]{64}$/u.test(inspected.imageId)) {
      throw new Error(`Docker returned an invalid content-addressed image ID: ${inspected.imageId}`);
    }
    if (inspected.acquisitionId !== attemptCustody.acquisitionId) {
      throw new Error('Docker build result does not carry this finite Jobs acquisition lease.');
    }
    const custody = {
      ...attemptCustody,
      buildReference,
      validation: 'validated' as const,
      imageId: inspected.imageId,
    };
    return {
      status: 'validated',
      custody,
      lease: {
        dockerContext: attemptCustody.dockerContext,
        daemonIdentity: input.daemonIdentity,
        acquisitionId: attemptCustody.acquisitionId,
        imageId: inspected.imageId,
      },
    };
  } catch (cause) {
    return {
      status: 'failed',
      custody: {
        ...attemptCustody,
        ...(buildReference ? { buildReference } : {}),
        validation: 'failed',
      },
      cause,
    };
  }
}

/**
 * Cleans one generated image only while the admitted context, daemon, exact
 * image identity, and unguessable acquisition label still match. An immutable
 * image ID alone is not ownership: cache hits and historical images without
 * this lease are retained.
 */
export async function cleanupV09FiniteJobsImage(
  lease: V09FiniteJobsImageLease,
  effects: V09FiniteJobsImageCleanupEffects,
): Promise<V09FiniteJobsCleanupDisposition['image']> {
  const maximumAttempts = positiveInteger(effects.maximumRemoveAttempts ?? 1, 'finite Jobs image cleanup attempts');
  const retryDelayMs = nonnegativeInteger(effects.retryDelayMs ?? 0, 'finite Jobs image cleanup retry delay');
  const wait = effects.wait ?? delay;
  let lastFailure: unknown;

  for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
    if (await effects.daemonIdentity(lease.dockerContext) !== lease.daemonIdentity) {
      return 'skippedOwnershipLost';
    }
    const current = await effects.inspectImage(lease.dockerContext, lease.imageId);
    if (current === undefined) return 'deleted';
    if (current.imageId !== lease.imageId || current.acquisitionId !== lease.acquisitionId) {
      return 'skippedOwnershipLost';
    }
    if (await effects.daemonIdentity(lease.dockerContext) !== lease.daemonIdentity) {
      return 'skippedOwnershipLost';
    }
    const blockerCount = effects.imageContainerCount
      ? nonnegativeInteger(
          await effects.imageContainerCount(lease.dockerContext, lease.imageId),
          'finite Jobs image container count',
        )
      : 0;
    if (blockerCount > 0) {
      lastFailure = new Error(
        `Generated finite Jobs image ${lease.imageId} remains referenced by ${blockerCount} container(s).`,
      );
      if (attempt < maximumAttempts) await wait(retryDelayMs);
      continue;
    }
    try {
      await effects.removeImage(lease.dockerContext, lease.imageId);
      if (await effects.inspectImage(lease.dockerContext, lease.imageId) === undefined) return 'deleted';
      lastFailure = new Error(`Generated finite Jobs image ${lease.imageId} remains after exact-lease cleanup.`);
    } catch (cause) {
      lastFailure = cause;
    }
    if (attempt < maximumAttempts) await wait(retryDelayMs);
  }
  throw lastFailure;
}

/**
 * Retires the exact UID-bound Kubernetes tree before disposing its generated
 * image. A replacement or uncertain Namespace keeps the image intact.
 */
export async function releaseV09FiniteJobsOwnedTreeThenImage(
  namespaceLease: LiveNamespaceLease,
  imageLease: V09FiniteJobsImageLease,
  effects: V09FiniteJobsImageCleanupEffects,
): Promise<{
  readonly namespace: LiveNamespaceReleaseReceipt;
  readonly resources: V09FiniteJobsCleanupDisposition['resources'];
  readonly image: V09FiniteJobsCleanupDisposition['image'];
  readonly imageFailure?: V09FiniteJobsFailureCapture;
}> {
  const released = await releaseV09FiniteJobsOwnedTree(namespaceLease);
  if (released.resources !== 'deleted') {
    return { ...released, image: 'skippedOwnershipLost' };
  }
  try {
    return {
      ...released,
      image: await cleanupV09FiniteJobsImage(imageLease, effects),
    };
  } catch (imageFailure) {
    return {
      ...released,
      image: 'failed',
      imageFailure: captureV09FiniteJobsFailure(imageFailure),
    };
  }
}

/**
 * Persists an immutable failure-only custody record. It intentionally is not a
 * release evidence receipt and cannot satisfy a passing scorecard assertion.
 */
export async function writeV09FiniteJobsFailureEvidence(
  directory: string,
  input: V09FiniteJobsFailureEvidenceInput,
): Promise<string> {
  const runId = boundedIdentity(input.runId, 'finite Jobs failure run ID');
  const sanitizedDiagnostics = applicationJobControllerDiagnostics(
    input.controllerDiagnostics.join('\n'),
  );
  if (sanitizedDiagnostics.length !== input.controllerDiagnostics.length) {
    throw new Error('Finite Jobs failure evidence contains an invalid controller diagnostic.');
  }
  const diagnostics = sanitizedDiagnostics.map((diagnostic) => {
    const value: unknown = JSON.parse(diagnostic);
    return value;
  });
  const receipt = {
    schemaVersion: 1,
    suite: 'v09-finite-jobs',
    outcome: 'failed',
    run: {
      id: runId,
      startedAt: isoTimestamp(input.startedAt, 'finite Jobs failure start'),
      failedAt: isoTimestamp(input.failedAt, 'finite Jobs failure time'),
      recordedAt: new Date().toISOString(),
    },
    candidate: { git: input.candidate },
    failure: safeFailureIdentity(input.cause),
    namespace: {
      name: input.namespace.name,
      uid: input.namespace.uid,
      admittedClientIdentityDigest: `sha256:${createHash('sha256')
        .update(input.namespace.admittedClientIdentity)
        .digest('hex')}`,
    },
    privateOutputPath: input.privateOutputPath,
    ...(input.artifacts ? { artifacts: input.artifacts } : {}),
    ...(input.imageAcquisition ? { imageAcquisition: input.imageAcquisition } : {}),
    ...(input.portForwards ? { portForwards: input.portForwards } : {}),
    controllerDiagnostics: diagnostics,
    cleanup: {
      ...input.cleanup,
      namespace: safeNamespaceReleaseReceipt(input.cleanup.namespace),
    },
  } as const;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `v09-finite-jobs-failure-${runId}.json`);
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(receipt, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
    // A hard link publishes the complete bytes without replacing an earlier
    // receipt if a run identity is ever reused.
    await link(temporary, path);
  } finally {
    await unlink(temporary).catch((cause: unknown) => {
      if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'ENOENT') throw cause;
    });
  }
  return path;
}

/** Child resources are retired only by the UID-bound Namespace lifecycle. */
export function finiteJobsResourceCleanupDisposition(
  namespace: V09FiniteJobsNamespaceCleanupDisposition,
): V09FiniteJobsCleanupDisposition['resources'] {
  if (namespace.status === 'deleted' || namespace.status === 'alreadyAbsent') return 'deleted';
  if (namespace.status === 'replacementObserved') return 'skippedOwnershipLost';
  return 'failed';
}

export async function releaseV09FiniteJobsOwnedTree(
  lease: LiveNamespaceLease,
): Promise<{
  readonly namespace: LiveNamespaceReleaseReceipt;
  readonly resources: V09FiniteJobsCleanupDisposition['resources'];
}> {
  const namespace = await lease.release();
  return {
    namespace,
    resources: finiteJobsResourceCleanupDisposition(namespace),
  };
}

function safeNamespaceReleaseReceipt(receipt: V09FiniteJobsNamespaceCleanupDisposition): object {
  if (receipt.status === 'notOwned') return receipt;
  return {
    status: receipt.status,
    name: receipt.name,
    uid: receipt.uid,
    admittedClientIdentityDigest: `sha256:${createHash('sha256')
      .update(receipt.admittedClientIdentity)
      .digest('hex')}`,
    ...(receipt.status === 'replacementObserved'
      ? { replacementUid: receipt.replacementUid }
      : {}),
  };
}

export function safeFailureIdentity(cause: unknown): {
  readonly name: string;
  readonly code?: string | number;
} {
  const name = safeBoundedProperty(cause, 'name', /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/u) ?? 'Error';
  const rawCode = safeProperty(cause, 'code');
  const code = typeof rawCode === 'number' && Number.isSafeInteger(rawCode)
    ? rawCode
    : typeof rawCode === 'string' && /^(?:[A-Z][A-Z0-9_]{1,127}|[0-9A-Z]{5}|[a-z][a-z0-9_]{0,127})$/u.test(rawCode)
      ? rawCode
      : undefined;
  return { name, ...(code === undefined ? {} : { code }) };
}

function safeBoundedProperty(cause: unknown, key: string, pattern: RegExp): string | undefined {
  const value = safeProperty(cause, key);
  return typeof value === 'string' && pattern.test(value) ? value : undefined;
}

function safeProperty(cause: unknown, key: string): unknown {
  if (!cause || (typeof cause !== 'object' && typeof cause !== 'function')) return undefined;
  try {
    return Reflect.get(cause, key);
  } catch {
    return undefined;
  }
}

function boundedIdentity(value: string, label: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/u.test(value)) {
    throw new Error(`${label} is invalid.`);
  }
  return value;
}

function nonEmpty(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${label} is required.`);
  return normalized;
}

function isoTimestamp(value: string, label: string): string {
  if (!Number.isFinite(Date.parse(value))) throw new Error(`${label} is invalid.`);
  return value;
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${label} must be a positive integer.`);
  return value;
}

function portNumber(value: number, label: string): number {
  positiveInteger(value, label);
  if (value > 65_535) throw new Error(`${label} must be at most 65535.`);
  return value;
}

function nonnegativeInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${label} must be a nonnegative integer.`);
  return value;
}

async function delay(milliseconds: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, milliseconds));
}
