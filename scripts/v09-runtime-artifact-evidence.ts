import { readFile } from 'node:fs/promises';

export interface V09RuntimeArtifactEvidenceV1 {
  readonly schemaVersion: 1;
  readonly suite: string;
  readonly containerImageDigest: string;
  readonly resourceSetDigest: string;
  readonly resourceCount: number;
}

export interface V09RuntimeArtifactEvidenceV2 {
  readonly schemaVersion: 2;
  readonly suite: string;
  readonly containerImageDigest: string;
  readonly resourceSetDigest: string;
  readonly resourceCount: number;
  readonly runId: string;
  readonly custody: {
    readonly namespace: {
      readonly name: string;
      readonly uid: string;
      readonly admittedClientIdentityDigest: string;
    };
    readonly imageAcquisition: {
      readonly dockerContext: string;
      readonly daemonIdentityDigest: string;
      readonly acquisitionId: string;
      readonly validation: 'validated';
      readonly imageId: string;
    };
    readonly portForwards: readonly {
      readonly pid: number;
      readonly localPort?: number;
      readonly remotePort: number;
    }[];
    readonly privateOutputPath: string;
    readonly cleanup: {
      readonly forward: 'deleted' | 'notCreated';
      readonly resources: 'deleted';
      readonly image: 'deleted';
      readonly scratch: 'deleted';
      readonly namespace: {
        readonly status: 'deleted' | 'alreadyAbsent';
        readonly name: string;
        readonly uid: string;
        readonly admittedClientIdentityDigest: string;
      };
    };
  };
}

export type V09RuntimeArtifactEvidence = V09RuntimeArtifactEvidenceV1 | V09RuntimeArtifactEvidenceV2;

export interface V09RuntimeArtifactEvidenceReadOptions {
  /** Historical audit only. New successful commands must always emit schema 2. */
  readonly allowLegacySchema1?: boolean;
}

export async function readV09RuntimeArtifactEvidence(
  path: string,
  expectedSuite: string,
  expectedRunId: string,
  options: V09RuntimeArtifactEvidenceReadOptions = {},
): Promise<V09RuntimeArtifactEvidence> {
  const value: unknown = JSON.parse(await readFile(path, 'utf8'));
  return decodeV09RuntimeArtifactEvidence(value, expectedSuite, expectedRunId, options);
}

/**
 * Decodes untrusted child evidence into an exact allowlisted value. The
 * aggregate verifier calls this same boundary so receipt admission cannot be
 * weaker than the parent command's evidence reader.
 */
export function decodeV09RuntimeArtifactEvidence(
  value: unknown,
  expectedSuite: string,
  expectedRunId: string,
  options: V09RuntimeArtifactEvidenceReadOptions = {},
): V09RuntimeArtifactEvidence {
  const record = exactRecord(value, 'runtime artifact evidence');
  const schemaVersion = Reflect.get(record, 'schemaVersion');
  const suiteName = Reflect.get(record, 'suite');
  const containerImageDigest = Reflect.get(record, 'containerImageDigest');
  const resourceSetDigest = Reflect.get(record, 'resourceSetDigest');
  const resourceCount = Reflect.get(record, 'resourceCount');
  if ((schemaVersion !== 1 && schemaVersion !== 2) || suiteName !== expectedSuite) {
    throw new Error(`${expectedSuite} runtime artifact evidence has an incompatible identity.`);
  }
  if (typeof containerImageDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(containerImageDigest)) {
    throw new Error(`${expectedSuite} runtime artifact evidence has an invalid container image digest.`);
  }
  if (typeof resourceSetDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(resourceSetDigest)) {
    throw new Error(`${expectedSuite} runtime artifact evidence has an invalid resource-set digest.`);
  }
  if (!Number.isSafeInteger(resourceCount) || Number(resourceCount) < 1) {
    throw new Error(`${expectedSuite} runtime artifact evidence has an invalid resource count.`);
  }
  if (schemaVersion === 1) {
    assertExactKeys(record, ['schemaVersion', 'suite', 'containerImageDigest', 'resourceSetDigest', 'resourceCount'], expectedSuite);
    if (!options.allowLegacySchema1) {
      throw new Error(`${expectedSuite} runtime artifact evidence must use correlated custody schema 2.`);
    }
    return {
      schemaVersion: 1,
      suite: expectedSuite,
      containerImageDigest,
      resourceSetDigest,
      resourceCount: Number(resourceCount),
    };
  }

  assertExactKeys(
    record,
    ['schemaVersion', 'suite', 'runId', 'containerImageDigest', 'resourceSetDigest', 'resourceCount', 'custody'],
    expectedSuite,
  );
  const runId = boundedString(Reflect.get(record, 'runId'), `${expectedSuite} runtime artifact run ID`, 256);
  if (runId !== expectedRunId) {
    throw new Error(`${expectedSuite} runtime artifact evidence has an invalid run correlation.`);
  }
  const custody = decodeFiniteJobsRuntimeCustody(
    Reflect.get(record, 'custody'),
    expectedSuite,
    containerImageDigest,
  );
  return {
    schemaVersion: 2,
    suite: expectedSuite,
    runId,
    containerImageDigest,
    resourceSetDigest,
    resourceCount: Number(resourceCount),
    custody,
  };
}

function decodeFiniteJobsRuntimeCustody(
  value: unknown,
  suite: string,
  containerImageDigest: string,
): V09RuntimeArtifactEvidenceV2['custody'] {
  const custody = exactRecord(value, `${suite} runtime artifact custody`);
  assertExactKeys(custody, ['namespace', 'imageAcquisition', 'portForwards', 'privateOutputPath', 'cleanup'], suite);
  const namespace = exactRecord(Reflect.get(custody, 'namespace'), `${suite} runtime artifact Namespace custody`);
  assertExactKeys(namespace, ['name', 'uid', 'admittedClientIdentityDigest'], suite);
  const namespaceValue = {
    name: boundedString(Reflect.get(namespace, 'name'), `${suite} runtime artifact Namespace name`, 253),
    uid: boundedString(Reflect.get(namespace, 'uid'), `${suite} runtime artifact Namespace UID`, 256),
    admittedClientIdentityDigest: digest(
      Reflect.get(namespace, 'admittedClientIdentityDigest'),
      `${suite} runtime artifact admitted client identity`,
    ),
  };

  const acquisition = exactRecord(Reflect.get(custody, 'imageAcquisition'), `${suite} runtime artifact image custody`);
  assertExactKeys(
    acquisition,
    ['dockerContext', 'daemonIdentityDigest', 'acquisitionId', 'validation', 'imageId'],
    suite,
  );
  const imageId = digest(Reflect.get(acquisition, 'imageId'), `${suite} runtime artifact image ID`);
  if (Reflect.get(acquisition, 'validation') !== 'validated' || imageId !== containerImageDigest) {
    throw new Error(`${suite} runtime artifact image custody is incomplete.`);
  }
  const acquisitionValue = {
    dockerContext: boundedString(Reflect.get(acquisition, 'dockerContext'), `${suite} runtime artifact Docker context`, 256),
    daemonIdentityDigest: digest(
      Reflect.get(acquisition, 'daemonIdentityDigest'),
      `${suite} runtime artifact daemon identity`,
    ),
    acquisitionId: boundedString(
      Reflect.get(acquisition, 'acquisitionId'),
      `${suite} runtime artifact acquisition ID`,
      256,
    ),
    validation: 'validated' as const,
    imageId,
  };

  const rawPortForwards = Reflect.get(custody, 'portForwards');
  if (!Array.isArray(rawPortForwards) || rawPortForwards.length > 32) {
    throw new Error(`${suite} runtime artifact port-forward custody is incomplete.`);
  }
  const portForwards = rawPortForwards.map((value, index) => {
    const forward = exactRecord(value, `${suite} runtime artifact port-forward custody`);
    assertExactKeys(forward, ['pid', 'localPort', 'remotePort'], `${suite} port-forward ${index}`);
    const pid = Reflect.get(forward, 'pid');
    const localPort = Reflect.get(forward, 'localPort');
    const remotePort = Reflect.get(forward, 'remotePort');
    if (!isPositiveInteger(pid) || !isPortNumber(remotePort) || (localPort !== undefined && !isPortNumber(localPort))) {
      throw new Error(`${suite} runtime artifact port-forward custody is incomplete.`);
    }
    return { pid, ...(localPort === undefined ? {} : { localPort }), remotePort };
  });

  const privateOutputPath = boundedString(
    Reflect.get(custody, 'privateOutputPath'),
    `${suite} runtime artifact scratch custody`,
    4_096,
  );
  const cleanup = exactRecord(Reflect.get(custody, 'cleanup'), `${suite} runtime artifact cleanup custody`);
  assertExactKeys(cleanup, ['forward', 'resources', 'image', 'scratch', 'namespace'], suite);
  const namespaceCleanup = exactRecord(
    Reflect.get(cleanup, 'namespace'),
    `${suite} runtime artifact cleanup Namespace custody`,
  );
  assertExactKeys(namespaceCleanup, ['status', 'name', 'uid', 'admittedClientIdentityDigest'], suite);
  const cleanupStatus = Reflect.get(namespaceCleanup, 'status');
  const cleanupForward = Reflect.get(cleanup, 'forward');
  const cleanupNamespaceValue = {
    status: cleanupStatus,
    name: Reflect.get(namespaceCleanup, 'name'),
    uid: Reflect.get(namespaceCleanup, 'uid'),
    admittedClientIdentityDigest: Reflect.get(namespaceCleanup, 'admittedClientIdentityDigest'),
  };
  if (
    (cleanupForward !== 'deleted' && cleanupForward !== 'notCreated')
    || Reflect.get(cleanup, 'resources') !== 'deleted'
    || Reflect.get(cleanup, 'image') !== 'deleted'
    || Reflect.get(cleanup, 'scratch') !== 'deleted'
    || (cleanupStatus !== 'deleted' && cleanupStatus !== 'alreadyAbsent')
    || cleanupNamespaceValue.name !== namespaceValue.name
    || cleanupNamespaceValue.uid !== namespaceValue.uid
    || cleanupNamespaceValue.admittedClientIdentityDigest !== namespaceValue.admittedClientIdentityDigest
  ) {
    throw new Error(`${suite} runtime artifact cleanup custody is incomplete.`);
  }
  if ((portForwards.length === 0) !== (cleanupForward === 'notCreated')) {
    throw new Error(`${suite} runtime artifact port-forward cleanup is inconsistent.`);
  }
  return {
    namespace: namespaceValue,
    imageAcquisition: acquisitionValue,
    portForwards,
    privateOutputPath,
    cleanup: {
      forward: cleanupForward,
      resources: 'deleted',
      image: 'deleted',
      scratch: 'deleted',
      // typecast: the cleanup namespace was validated against the evidence schema.
      namespace: cleanupNamespaceValue as V09RuntimeArtifactEvidenceV2['custody']['cleanup']['namespace'],
    },
  };
}

function exactRecord(value: unknown, label: string): Readonly<Record<string, unknown>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  // typecast: the guard established a plain object.
  return value as Readonly<Record<string, unknown>>;
}

function assertExactKeys(record: Readonly<Record<string, unknown>>, allowed: readonly string[], label: string): void {
  const allowedSet = new Set(allowed);
  const unexpected = Object.keys(record).filter(key => !allowedSet.has(key));
  if (unexpected.length > 0) {
    throw new Error(`${label} runtime artifact evidence contains unsupported fields: ${unexpected.join(', ')}.`);
  }
}

function boundedString(value: unknown, label: string, maximumLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximumLength) {
    throw new Error(`${label} is incomplete.`);
  }
  return value;
}

function digest(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(value)) {
    throw new Error(`${label} digest is incomplete.`);
  }
  return value;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isPortNumber(value: unknown): value is number {
  return isPositiveInteger(value) && value <= 65_535;
}
