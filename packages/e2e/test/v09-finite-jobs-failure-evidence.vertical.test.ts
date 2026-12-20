// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { createLiveNamespaceLease } from './live-e2e-helpers.js';
import {
  acquireV09FiniteJobsImage,
  captureV09FiniteJobsFailure,
  cleanupV09FiniteJobsImage,
  finiteJobsResourceCleanupDisposition,
  releaseV09FiniteJobsOwnedTreeThenImage,
  safeFailureIdentity,
  v09FiniteJobsEvidenceFailure,
  v09FiniteJobsRuntimeArtifactEvidence,
  writeV09FiniteJobsFailureEvidence,
} from './v09-finite-jobs-failure-evidence.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('v0.9 finite Jobs failure custody', () => {
  test('retains build custody and grants no deletion lease when first inspection fails', async () => {
    const inspectionFailure = new Error('transient image inspection failure');
    const acquisition = await acquireV09FiniteJobsImage({
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack\0daemon-owned',
      acquisitionId: 'acquisition-owned',
    }, {
      build: async () => `sha256:${'a'.repeat(64)}`,
      inspectImage: async (context, reference) => {
        expect(context).toBe('orbstack');
        expect(reference).toBe(`sha256:${'a'.repeat(64)}`);
        throw inspectionFailure;
      },
    });

    expect(acquisition).toMatchObject({
      status: 'failed',
      cause: inspectionFailure,
      custody: {
        dockerContext: 'orbstack',
        daemonIdentityDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
        acquisitionId: 'acquisition-owned',
        buildReference: `sha256:${'a'.repeat(64)}`,
        validation: 'failed',
      },
    });
    expect(acquisition.custody).not.toHaveProperty('imageId');
    expect(acquisition).not.toHaveProperty('lease');
  });

  test.each([
    {
      name: 'build transport rejects after possible creation',
      build: async () => { throw new Error('build transport disconnected'); },
      expectedCause: /build transport disconnected/u,
    },
    {
      name: 'successful build returns no reference',
      build: async () => '',
      expectedCause: /build reference is required/u,
    },
  ])('retains non-deletable attempt custody when $name', async ({ build, expectedCause }) => {
    let inspections = 0;
    const acquisition = await acquireV09FiniteJobsImage({
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack\0daemon-owned',
      acquisitionId: 'acquisition-attempted',
    }, {
      build,
      inspectImage: async () => {
        inspections += 1;
        throw new Error('inspection must not run without a build reference');
      },
    });

    expect(acquisition.status).toBe('failed');
    expect(acquisition.custody).toEqual({
      dockerContext: 'orbstack',
      daemonIdentityDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
      acquisitionId: 'acquisition-attempted',
      validation: 'failed',
    });
    expect(acquisition).not.toHaveProperty('lease');
    expect(inspections).toBe(0);
    if (acquisition.status !== 'failed') throw new Error('Expected failed image acquisition.');
    expect(acquisition.cause).toBeInstanceOf(Error);
    expect((acquisition.cause as Error).message).toMatch(expectedCause);
  });

  test('writes failed acquisition custody without claiming validated artifacts or image cleanup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-v09-job-acquisition-failure-'));
    roots.push(root);
    const path = await writeV09FiniteJobsFailureEvidence(root, {
      runId: 'v09-finite-jobs-acquisition-failure',
      startedAt: '2026-10-03T00:00:00.000Z',
      failedAt: '2026-10-03T00:00:01.000Z',
      candidate: {
        commit: 'a'.repeat(40),
        dirty: false,
        workingTreeDigest: `sha256:${'b'.repeat(64)}`,
      },
      cause: new Error('inspection failed'),
      namespace: {
        name: 'archimancy-v09-job-test',
        uid: 'namespace-uid',
        admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
      },
      privateOutputPath: '/private/tmp/generated-job',
      imageAcquisition: {
        dockerContext: 'orbstack',
        daemonIdentityDigest: `sha256:${'c'.repeat(64)}`,
        acquisitionId: 'acquisition-owned',
        validation: 'failed',
      },
      controllerDiagnostics: [],
      cleanup: {
        forward: 'notCreated',
        resources: 'deleted',
        image: 'retainedUnvalidated',
        scratch: 'deleted',
        namespace: {
          status: 'deleted',
          name: 'archimancy-v09-job-test',
          uid: 'namespace-uid',
          admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
        },
      },
    });

    const receipt = JSON.parse(await readFile(path, 'utf8'));
    expect(receipt).not.toHaveProperty('artifacts');
    expect(receipt.imageAcquisition).toMatchObject({
      dockerContext: 'orbstack',
      acquisitionId: 'acquisition-owned',
      validation: 'failed',
    });
    expect(receipt.imageAcquisition).not.toHaveProperty('buildReference');
    expect(receipt.cleanup.image).toBe('retainedUnvalidated');
  });

  test.each([undefined, null, false, 0, ''])('preserves falsy rejection payload %#', (cause) => {
    const capture = captureV09FiniteJobsFailure(cause);
    expect(capture.observed).toBe(true);
    expect(capture.cause).toBe(cause);
  });

  test('promotes cleanup-only failure into honest failed custody', () => {
    const cleanupFailure = new Error('cleanup failed');
    const capture = v09FiniteJobsEvidenceFailure(undefined, [cleanupFailure]);
    expect(capture?.observed).toBe(true);
    expect(capture?.cause).toBeInstanceOf(AggregateError);
    expect((capture?.cause as AggregateError).errors).toEqual([cleanupFailure]);
    expect(v09FiniteJobsEvidenceFailure(undefined, [])).toBeUndefined();
  });

  test('retains exact successful Namespace, image, process, and scratch custody', () => {
    const imageId = `sha256:${'a'.repeat(64)}`;
    const imageAcquisition = {
      dockerContext: 'orbstack',
      daemonIdentityDigest: `sha256:${'b'.repeat(64)}`,
      acquisitionId: 'acquisition-success',
      buildReference: imageId,
      validation: 'validated' as const,
      imageId,
      credentials: { password: 'inert-secret-marker' },
    };
    const cleanup = {
      forward: 'deleted' as const,
      resources: 'deleted' as const,
      image: 'deleted' as const,
      scratch: 'deleted' as const,
      authorization: 'Bearer inert-secret-marker',
      namespace: {
        status: 'deleted' as const,
        name: 'archimancy-v09-job-success',
        uid: 'namespace-uid',
        admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
      },
    };
    const evidence = v09FiniteJobsRuntimeArtifactEvidence({
      runId: 'v09-finite-jobs-success',
      namespace: {
        name: 'archimancy-v09-job-success',
        uid: 'namespace-uid',
        admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
      },
      privateOutputPath: '/private/tmp/archimancy-v09-generated-job-success',
      artifacts: {
        containerImageDigest: imageId,
        containerImageAcquisitionId: 'acquisition-success',
        dockerContext: 'orbstack',
        dockerDaemonIdentityDigest: `sha256:${'b'.repeat(64)}`,
        resourceSetDigest: `sha256:${'c'.repeat(64)}`,
        resourceCount: 10,
      },
      imageAcquisition,
      portForwards: [
        { pid: 1234, localPort: 43210, remotePort: 8091 },
        { pid: 1235, localPort: 43211, remotePort: 8091 },
      ],
      cleanup,
    });

    expect(evidence).toMatchObject({
      schemaVersion: 2,
      suite: 'v09-finite-jobs',
      runId: 'v09-finite-jobs-success',
      containerImageDigest: imageId,
      resourceCount: 10,
      custody: {
        namespace: {
          name: 'archimancy-v09-job-success',
          uid: 'namespace-uid',
          admittedClientIdentityDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
        },
        imageAcquisition: {
          acquisitionId: 'acquisition-success',
          imageId,
          validation: 'validated',
        },
        portForwards: [
          { pid: 1234, localPort: 43210, remotePort: 8091 },
          { pid: 1235, localPort: 43211, remotePort: 8091 },
        ],
        privateOutputPath: '/private/tmp/archimancy-v09-generated-job-success',
        cleanup: {
          forward: 'deleted',
          resources: 'deleted',
          image: 'deleted',
          scratch: 'deleted',
          namespace: { status: 'deleted', name: 'archimancy-v09-job-success', uid: 'namespace-uid' },
        },
      },
    });
    expect(evidence.custody.namespace).not.toHaveProperty('admittedClientIdentity');
    expect(evidence.custody.cleanup.namespace).toMatchObject({
      admittedClientIdentityDigest: evidence.custody.namespace.admittedClientIdentityDigest,
    });
    expect(evidence.custody.imageAcquisition).not.toHaveProperty('buildReference');
    expect(evidence.custody.imageAcquisition).not.toHaveProperty('credentials');
    expect(evidence.custody.cleanup).not.toHaveProperty('authorization');
  });

  test('rejects a successful custody record before exact owned cleanup', () => {
    const imageId = `sha256:${'a'.repeat(64)}`;
    expect(() => v09FiniteJobsRuntimeArtifactEvidence({
      runId: 'v09-finite-jobs-incomplete',
      namespace: {
        name: 'archimancy-v09-job-incomplete',
        uid: 'namespace-uid',
        admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
      },
      privateOutputPath: '/private/tmp/archimancy-v09-generated-job-incomplete',
      artifacts: {
        containerImageDigest: imageId,
        containerImageAcquisitionId: 'acquisition-incomplete',
        dockerContext: 'orbstack',
        dockerDaemonIdentityDigest: `sha256:${'b'.repeat(64)}`,
        resourceSetDigest: `sha256:${'c'.repeat(64)}`,
        resourceCount: 10,
      },
      imageAcquisition: {
        dockerContext: 'orbstack',
        daemonIdentityDigest: `sha256:${'b'.repeat(64)}`,
        acquisitionId: 'acquisition-incomplete',
        validation: 'validated',
        imageId,
      },
      portForwards: [{ pid: 1234, localPort: 43210, remotePort: 8091 }],
      cleanup: {
        forward: 'failed',
        resources: 'deleted',
        image: 'deleted',
        scratch: 'deleted',
        namespace: {
          status: 'deleted',
          name: 'archimancy-v09-job-incomplete',
          uid: 'namespace-uid',
          admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
        },
      },
    })).toThrow(/complete owned cleanup/u);
  });

  test('rejects successful cleanup from a different admitted client', () => {
    const imageId = `sha256:${'a'.repeat(64)}`;
    expect(() => v09FiniteJobsRuntimeArtifactEvidence({
      runId: 'v09-finite-jobs-foreign-client',
      namespace: {
        name: 'archimancy-v09-job-foreign-client',
        uid: 'namespace-uid',
        admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
      },
      privateOutputPath: '/private/tmp/archimancy-v09-generated-job-foreign-client',
      artifacts: {
        containerImageDigest: imageId,
        containerImageAcquisitionId: 'acquisition-foreign-client',
        dockerContext: 'orbstack',
        dockerDaemonIdentityDigest: `sha256:${'b'.repeat(64)}`,
        resourceSetDigest: `sha256:${'c'.repeat(64)}`,
        resourceCount: 10,
      },
      imageAcquisition: {
        dockerContext: 'orbstack',
        daemonIdentityDigest: `sha256:${'b'.repeat(64)}`,
        acquisitionId: 'acquisition-foreign-client',
        validation: 'validated',
        imageId,
      },
      portForwards: [],
      cleanup: {
        forward: 'notCreated',
        resources: 'deleted',
        image: 'deleted',
        scratch: 'deleted',
        namespace: {
          status: 'deleted',
          name: 'archimancy-v09-job-foreign-client',
          uid: 'namespace-uid',
          admittedClientIdentity: 'other-context\0https://127.0.0.1:26443',
        },
      },
    })).toThrow(/inconsistent Namespace custody/u);
  });

  test('rejects successful custody without a private scratch identity', () => {
    const imageId = `sha256:${'a'.repeat(64)}`;
    expect(() => v09FiniteJobsRuntimeArtifactEvidence({
      runId: 'v09-finite-jobs-invalid-artifact',
      namespace: {
        name: 'archimancy-v09-job-invalid-artifact',
        uid: 'namespace-uid',
        admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
      },
      privateOutputPath: '   ',
      artifacts: {
        containerImageDigest: imageId,
        containerImageAcquisitionId: 'acquisition-invalid-artifact',
        dockerContext: 'orbstack',
        dockerDaemonIdentityDigest: `sha256:${'b'.repeat(64)}`,
        resourceSetDigest: 'not-a-digest',
        resourceCount: 10,
      },
      imageAcquisition: {
        dockerContext: 'orbstack',
        daemonIdentityDigest: `sha256:${'b'.repeat(64)}`,
        acquisitionId: 'acquisition-invalid-artifact',
        validation: 'validated',
        imageId,
      },
      portForwards: [],
      cleanup: {
        forward: 'notCreated',
        resources: 'deleted',
        image: 'deleted',
        scratch: 'deleted',
        namespace: {
          status: 'deleted',
          name: 'archimancy-v09-job-invalid-artifact',
          uid: 'namespace-uid',
          admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
        },
      },
    })).toThrow(/private output path/u);
  });

  test('protects a cached or historical image without this acquisition lease', async () => {
    const mutations: string[] = [];
    const contexts: string[] = [];
    const disposition = await cleanupV09FiniteJobsImage({
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack-daemon',
      acquisitionId: 'lease-current',
      imageId: `sha256:${'a'.repeat(64)}`,
    }, {
      daemonIdentity: async context => { contexts.push(context); return 'orbstack-daemon'; },
      inspectImage: async context => {
        contexts.push(context);
        return { imageId: `sha256:${'a'.repeat(64)}`, acquisitionId: 'lease-historical' };
      },
      removeImage: async (context, image) => { contexts.push(context); mutations.push(`remove:${image}`); },
    });
    expect(disposition).toBe('skippedOwnershipLost');
    expect(mutations).toEqual([]);
    expect(contexts).toEqual(['orbstack', 'orbstack']);
  });

  test('deletes only the exact untagged generated Docker image on the admitted daemon', async () => {
    const owned = `sha256:${'a'.repeat(64)}`;
    let current: { imageId: string; acquisitionId: string } | undefined = {
      imageId: owned,
      acquisitionId: 'lease-current',
    };
    const mutations: string[] = [];
    const disposition = await cleanupV09FiniteJobsImage({
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack-daemon',
      acquisitionId: 'lease-current',
      imageId: owned,
    }, {
      daemonIdentity: async () => 'orbstack-daemon',
      inspectImage: async () => current,
      removeImage: async (_context, image) => { mutations.push(`remove:${image}`); current = undefined; },
    });
    expect(disposition).toBe('deleted');
    expect(mutations).toEqual([`remove:${owned}`]);
  });

  test('revalidates the exact lease while boundedly waiting for container release', async () => {
    const owned = `sha256:${'a'.repeat(64)}`;
    let current: { imageId: string; acquisitionId: string } | undefined = {
      imageId: owned,
      acquisitionId: 'lease-current',
    };
    let attempts = 0;
    const waits: number[] = [];
    const disposition = await cleanupV09FiniteJobsImage({
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack-daemon',
      acquisitionId: 'lease-current',
      imageId: owned,
    }, {
      daemonIdentity: async () => 'orbstack-daemon',
      inspectImage: async () => current,
      maximumRemoveAttempts: 3,
      retryDelayMs: 25,
      wait: async milliseconds => { waits.push(milliseconds); },
      removeImage: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error('image is still used by the terminating owned container');
        current = undefined;
      },
    });
    expect(disposition).toBe('deleted');
    expect(attempts).toBe(3);
    expect(waits).toEqual([25, 25]);
  });

  test('waits for stopped container references to disappear before one exact image removal', async () => {
    const owned = `sha256:${'a'.repeat(64)}`;
    let current: { imageId: string; acquisitionId: string } | undefined = {
      imageId: owned,
      acquisitionId: 'lease-current',
    };
    const blockerCounts = [...Array.from({ length: 61 }, () => 1), 0];
    const waits: number[] = [];
    let removals = 0;
    const disposition = await cleanupV09FiniteJobsImage({
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack-daemon',
      acquisitionId: 'lease-current',
      imageId: owned,
    }, {
      daemonIdentity: async () => 'orbstack-daemon',
      inspectImage: async () => current,
      imageContainerCount: async () => blockerCounts.shift() ?? 0,
      maximumRemoveAttempts: 62,
      retryDelayMs: 250,
      wait: async milliseconds => { waits.push(milliseconds); },
      removeImage: async () => { removals += 1; current = undefined; },
    });
    expect(disposition).toBe('deleted');
    expect(removals).toBe(1);
    expect(waits).toHaveLength(61);
    expect(waits.every(milliseconds => milliseconds === 250)).toBe(true);
  });

  test('retains an image while stopped container references outlive the bounded wait', async () => {
    const owned = `sha256:${'a'.repeat(64)}`;
    let removals = 0;
    await expect(cleanupV09FiniteJobsImage({
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack-daemon',
      acquisitionId: 'lease-current',
      imageId: owned,
    }, {
      daemonIdentity: async () => 'orbstack-daemon',
      inspectImage: async () => ({ imageId: owned, acquisitionId: 'lease-current' }),
      imageContainerCount: async () => 1,
      maximumRemoveAttempts: 3,
      retryDelayMs: 0,
      wait: async () => undefined,
      removeImage: async () => { removals += 1; },
    })).rejects.toThrow('remains referenced by 1 container(s)');
    expect(removals).toBe(0);
  });

  test('does not touch a tag after Docker daemon identity drift', async () => {
    const mutations: string[] = [];
    const disposition = await cleanupV09FiniteJobsImage({
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack-daemon',
      acquisitionId: 'lease-current',
      imageId: `sha256:${'a'.repeat(64)}`,
    }, {
      daemonIdentity: async () => 'foreign-daemon',
      inspectImage: async () => ({ imageId: `sha256:${'a'.repeat(64)}`, acquisitionId: 'lease-current' }),
      removeImage: async (_context, image) => { mutations.push(`remove:${image}`); },
    });
    expect(disposition).toBe('skippedOwnershipLost');
    expect(mutations).toEqual([]);
  });

  test('pins every cleanup effect to the admitted Docker context', async () => {
    const owned = `sha256:${'a'.repeat(64)}`;
    let current: { imageId: string; acquisitionId: string } | undefined = {
      imageId: owned,
      acquisitionId: 'lease-current',
    };
    const contexts: string[] = [];
    const disposition = await cleanupV09FiniteJobsImage({
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack-daemon',
      acquisitionId: 'lease-current',
      imageId: owned,
    }, {
      daemonIdentity: async context => { contexts.push(context); return 'orbstack-daemon'; },
      inspectImage: async context => { contexts.push(context); return current; },
      removeImage: async (context, image) => {
        contexts.push(context);
        expect(image).toBe(owned);
        current = undefined;
      },
    });
    expect(disposition).toBe('deleted');
    expect(contexts).toEqual(['orbstack', 'orbstack', 'orbstack', 'orbstack', 'orbstack']);
  });

  test('records exact effect identities without turning failure into passing evidence', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-v09-job-failure-'));
    roots.push(root);
    const secret = 'postgresql://operator:secret-password@database/application';
    const cause = Object.assign(new Error(secret), {
      name: 'KubernetesApplicationJobDispatchError',
      code: 'JOB_KUBERNETES_DISPATCH_FAILED',
    });
    const path = await writeV09FiniteJobsFailureEvidence(root, {
      runId: 'v09-finite-jobs-test-run',
      startedAt: '2026-10-03T00:00:00.000Z',
      failedAt: '2026-10-03T00:00:01.000Z',
      candidate: {
        commit: 'a'.repeat(40),
        dirty: false,
        workingTreeDigest: `sha256:${'b'.repeat(64)}`,
      },
      cause,
      namespace: {
        name: 'archimancy-v09-job-test',
        uid: 'namespace-uid',
        admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
      },
      privateOutputPath: '/private/tmp/generated-job',
      artifacts: {
        containerImageTag: 'archimancy/v09-job:sha-test',
        containerImageDigest: `sha256:${'c'.repeat(64)}`,
        resourceSetDigest: `sha256:${'d'.repeat(64)}`,
        resourceCount: 9,
      },
      portForwards: [{ pid: 123, localPort: 31_234, remotePort: 8091 }],
      controllerDiagnostics: [JSON.stringify({
        event: 'archimancy.jobController.requestFailed',
        code: 'request_failed',
        causeName: 'KubernetesApplicationJobDispatchError',
        causeCode: 'JOB_KUBERNETES_DISPATCH_FAILED',
        credential: secret,
      })],
      cleanup: {
        forward: 'deleted',
        resources: 'deleted',
        image: 'deleted',
        scratch: 'deleted',
        namespace: {
          status: 'deleted',
          name: 'archimancy-v09-job-test',
          uid: 'namespace-uid',
          admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
        },
      },
    });

    const text = await readFile(path, 'utf8');
    const receipt = JSON.parse(text);
    expect(receipt).toMatchObject({
      schemaVersion: 1,
      suite: 'v09-finite-jobs',
      outcome: 'failed',
      failure: {
        name: 'KubernetesApplicationJobDispatchError',
        code: 'JOB_KUBERNETES_DISPATCH_FAILED',
      },
      namespace: {
        name: 'archimancy-v09-job-test',
        uid: 'namespace-uid',
        admittedClientIdentityDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
      },
      cleanup: { image: 'deleted', namespace: { status: 'deleted' } },
    });
    expect(text).not.toContain(secret);
    expect(text).not.toContain('127.0.0.1:26443');
    expect(text).not.toContain('assertions');
    await expect(writeV09FiniteJobsFailureEvidence(root, {
      runId: 'v09-finite-jobs-test-run',
      startedAt: '2026-10-03T00:00:00.000Z',
      failedAt: '2026-10-03T00:00:01.000Z',
      candidate: {
        commit: 'a'.repeat(40),
        dirty: false,
        workingTreeDigest: `sha256:${'b'.repeat(64)}`,
      },
      cause,
      namespace: {
        name: 'archimancy-v09-job-test',
        uid: 'namespace-uid',
        admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
      },
      privateOutputPath: '/private/tmp/generated-job',
      artifacts: {
        containerImageTag: 'archimancy/v09-job:sha-test',
        containerImageDigest: `sha256:${'c'.repeat(64)}`,
        resourceSetDigest: `sha256:${'d'.repeat(64)}`,
        resourceCount: 9,
      },
      controllerDiagnostics: [],
      cleanup: {
        forward: 'deleted',
        resources: 'deleted',
        image: 'deleted',
        scratch: 'deleted',
        namespace: {
          status: 'deleted',
          name: 'archimancy-v09-job-test',
          uid: 'namespace-uid',
          admittedClientIdentity: 'orbstack\0https://127.0.0.1:26443',
        },
      },
    })).rejects.toMatchObject({ code: 'EEXIST' });
  });

  test('reads hostile failure properties once and never records their messages', () => {
    let nameReads = 0;
    const cause = new Error('secret-password');
    Object.defineProperties(cause, {
      name: {
        get() {
          nameReads += 1;
          return nameReads === 1 ? 'PostgresError' : 'secret-password';
        },
      },
      code: {
        get() {
          throw new Error('secret-password');
        },
      },
    });

    expect(safeFailureIdentity(cause)).toEqual({ name: 'PostgresError' });
    expect(nameReads).toBe(1);
  });

  test('derives child cleanup only from the UID-bound Namespace disposition', () => {
    expect(finiteJobsResourceCleanupDisposition({
      status: 'deleted',
      name: 'owned',
      uid: 'owned-uid',
      admittedClientIdentity: 'orbstack',
    })).toBe('deleted');
    expect(finiteJobsResourceCleanupDisposition({
      status: 'replacementObserved',
      name: 'owned',
      uid: 'owned-uid',
      admittedClientIdentity: 'orbstack',
      replacementUid: 'foreign-uid',
    })).toBe('skippedOwnershipLost');
    expect(finiteJobsResourceCleanupDisposition({
      status: 'failed',
      name: 'owned',
      uid: 'owned-uid',
      admittedClientIdentity: 'orbstack',
    })).toBe('failed');
    expect(finiteJobsResourceCleanupDisposition({
      status: 'notOwned',
      name: 'unadmitted',
    })).toBe('failed');
  });

  test('full-tree teardown never deletes children or images after same-name Namespace replacement', async () => {
    const operations: string[] = [];
    let currentUid = 'owned-uid';
    const lease = createLiveNamespaceLease('owned', {
      admitClient: async () => ({
        identity: 'orbstack\0https://orbstack.invalid',
        async create(name) {
          operations.push(`create:${name}`);
          return { uid: 'owned-uid' };
        },
        async read(name) {
          operations.push(`read:${name}:${currentUid}`);
          return { uid: currentUid };
        },
        async delete(name, uid) {
          operations.push(`delete:${name}:${uid}`);
        },
      }),
      sleep: async () => undefined,
    });

    await lease.acquire();
    // There is deliberately no per-test child deletion. Kubernetes child
    // retirement is exclusively a consequence of the UID-bound Namespace.
    currentUid = 'replacement-uid';
    await expect(releaseV09FiniteJobsOwnedTreeThenImage(lease, {
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack-daemon',
      acquisitionId: 'lease-current',
      imageId: `sha256:${'a'.repeat(64)}`,
    }, {
      daemonIdentity: async () => { operations.push('image:daemon'); return 'orbstack-daemon'; },
      inspectImage: async () => {
        operations.push('image:inspect');
        return { imageId: `sha256:${'a'.repeat(64)}`, acquisitionId: 'lease-current' };
      },
      removeImage: async () => { operations.push('image:remove'); },
    })).resolves.toEqual({
      namespace: {
        status: 'replacementObserved',
        name: 'owned',
        uid: 'owned-uid',
        admittedClientIdentity: 'orbstack\0https://orbstack.invalid',
        replacementUid: 'replacement-uid',
      },
      resources: 'skippedOwnershipLost',
      image: 'skippedOwnershipLost',
    });
    expect(operations).toEqual([
      'create:owned',
      'read:owned:replacement-uid',
    ]);
  });

  test('a failed UID-bound tree release never reaches image disposal', async () => {
    const operations: string[] = [];
    let reads = 0;
    const lease = createLiveNamespaceLease('owned', {
      admitClient: async () => ({
        identity: 'orbstack\0https://orbstack.invalid',
        async create(name) {
          operations.push(`create:${name}`);
          return { uid: 'owned-uid' };
        },
        async read(name) {
          reads += 1;
          operations.push(`read:${name}:${reads}`);
          throw new Error('namespace observation failed');
        },
        async delete(name, uid) {
          operations.push(`delete:${name}:${uid}`);
        },
      }),
      sleep: async () => undefined,
    });
    await lease.acquire();
    await expect(releaseV09FiniteJobsOwnedTreeThenImage(lease, {
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack-daemon',
      acquisitionId: 'lease-current',
      imageId: `sha256:${'a'.repeat(64)}`,
    }, {
      daemonIdentity: async () => { operations.push('image:daemon'); return 'orbstack-daemon'; },
      inspectImage: async () => {
        operations.push('image:inspect');
        return { imageId: `sha256:${'a'.repeat(64)}`, acquisitionId: 'lease-current' };
      },
      removeImage: async () => { operations.push('image:remove'); },
    })).rejects.toThrow('namespace observation failed');
    expect(operations).toEqual(['create:owned', 'read:owned:1']);
  });

  test('the maintained cleanup caller observes UID-bound tree retirement before image disposal', async () => {
    const operations: string[] = [];
    let currentUid: string | undefined = 'owned-uid';
    let imagePresent = true;
    const lease = createLiveNamespaceLease('owned', {
      admitClient: async () => ({
        identity: 'orbstack\0https://orbstack.invalid',
        async create(name) {
          operations.push(`create:${name}`);
          return { uid: 'owned-uid' };
        },
        async read(name) {
          operations.push(`read:${name}:${currentUid ?? 'absent'}`);
          return currentUid ? { uid: currentUid } : undefined;
        },
        async delete(name, uid) {
          operations.push(`delete:${name}:${uid}`);
          currentUid = undefined;
        },
      }),
      sleep: async () => undefined,
    });
    await lease.acquire();
    const cleanup = await releaseV09FiniteJobsOwnedTreeThenImage(lease, {
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack-daemon',
      acquisitionId: 'lease-current',
      imageId: `sha256:${'a'.repeat(64)}`,
    }, {
      daemonIdentity: async () => {
        operations.push('image:daemon');
        return 'orbstack-daemon';
      },
      inspectImage: async () => {
        operations.push(`image:inspect:${imagePresent ? 'present' : 'absent'}`);
        return imagePresent
          ? { imageId: `sha256:${'a'.repeat(64)}`, acquisitionId: 'lease-current' }
          : undefined;
      },
      removeImage: async () => {
        operations.push('image:remove');
        imagePresent = false;
      },
    });
    expect(cleanup).toMatchObject({
      namespace: { status: 'deleted', uid: 'owned-uid' },
      resources: 'deleted',
      image: 'deleted',
    });
    expect(operations.indexOf('read:owned:absent')).toBeLessThan(operations.indexOf('image:daemon'));
    expect(operations.indexOf('delete:owned:owned-uid')).toBeLessThan(operations.indexOf('image:remove'));
  });

  test.each([undefined, null, false, 0, ''])('preserves falsy image-cleanup rejection payload %# after owned tree retirement', async cause => {
    let currentUid: string | undefined = 'owned-uid';
    const lease = createLiveNamespaceLease('owned', {
      admitClient: async () => ({
        identity: 'orbstack\0https://orbstack.invalid',
        async create() { return { uid: 'owned-uid' }; },
        async read() { return currentUid ? { uid: currentUid } : undefined; },
        async delete() { currentUid = undefined; },
      }),
      sleep: async () => undefined,
    });
    await lease.acquire();
    const cleanup = await releaseV09FiniteJobsOwnedTreeThenImage(lease, {
      dockerContext: 'orbstack',
      daemonIdentity: 'orbstack-daemon',
      acquisitionId: 'lease-current',
      imageId: `sha256:${'a'.repeat(64)}`,
    }, {
      daemonIdentity: async () => 'orbstack-daemon',
      inspectImage: async () => ({
        imageId: `sha256:${'a'.repeat(64)}`,
        acquisitionId: 'lease-current',
      }),
      removeImage: async () => Promise.reject(cause),
    });
    expect(cleanup.image).toBe('failed');
    expect(cleanup.imageFailure).toEqual({ observed: true, cause });
    const cleanupErrors: unknown[] = [];
    if (cleanup.imageFailure?.observed) cleanupErrors.push(cleanup.imageFailure.cause);
    const failure = v09FiniteJobsEvidenceFailure(undefined, cleanupErrors);
    expect(failure?.observed).toBe(true);
    expect((failure?.cause as AggregateError).errors).toEqual([cause]);
  });
});
