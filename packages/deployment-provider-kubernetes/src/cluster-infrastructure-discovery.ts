// typecast-file-boundary: Kubernetes API responses and persisted migration records are untyped JSON; each decoder checks the fields it reads.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  type ApplicationClusterInfrastructureAuthorizedTransition,
  type ApplicationClusterInfrastructureAuthorizedTransitionResource,
  type ApplicationClusterInfrastructureDiscoveryReceipt,
  type ApplicationClusterInfrastructureDiscoveryRequest,
  type ApplicationClusterInfrastructureExpectedTransition,
  type ApplicationClusterInfrastructureMigration,
  type ApplicationClusterInfrastructureMigrationAuthorityObservation,
  type ApplicationClusterInfrastructureResourceObservation,
  type ApplicationDeploymentInfrastructureSemantics,
  digestApplicationDeploymentValue,
} from '@archimancy/deployment-contract';
import { KubeConfig, KubernetesObjectApi } from '@kubernetes/client-node';

const capabilityBrand: unique symbol = Symbol('archimancy.kubernetesInfrastructureSafetyCapability');
const issuedCapabilities = new WeakSet<object>();
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const compatibilityAnnotation = 'archimancy.io/cluster-infrastructure-compatibility-digest';
const providerBindingAnnotation = 'archimancy.io/provider-binding-digest';
const infrastructureIdentityAnnotation = 'archimancy.io/cluster-infrastructure-identity';
const infrastructureStateAnnotation = 'archimancy.io/infrastructure-state-identity';
const infrastructureClassLabel = 'archimancy.io/infrastructure-class';
const pvcBindingAnnotations = new Set([
  'pv.kubernetes.io/bind-completed',
  'pv.kubernetes.io/bound-by-controller',
  'volume.beta.kubernetes.io/storage-provisioner',
  'volume.kubernetes.io/selected-node',
  'volume.kubernetes.io/storage-provisioner',
]);

interface KubernetesInfrastructureReadClient {
  read(resource: KubernetesResourceHeader): Promise<Readonly<Record<string, unknown>>>;
  list(resource: KubernetesResourceListQuery): Promise<readonly Readonly<Record<string, unknown>>[]>;
  create?(resource: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, unknown>>>;
  replace?(resource: Readonly<Record<string, unknown>>): Promise<Readonly<Record<string, unknown>>>;
  delete?(resource: KubernetesResourceHeader, preconditions: { readonly uid: string; readonly resourceVersion: string }): Promise<void>;
}

interface KubernetesResourceHeader {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
}

interface KubernetesResourceListQuery {
  readonly apiVersion: string;
  readonly kind: string;
  readonly namespace?: string;
}

export interface ApplicationKubernetesInfrastructureSafetyCapability {
  readonly [capabilityBrand]: true;
  readonly clusterIdentity: string;
  readonly providerBindingIdentity: string;
  readonly providerBindingDigest: string;
  readonly connectionDigest: string;
  discover(request: ApplicationClusterInfrastructureDiscoveryRequest): Promise<ApplicationClusterInfrastructureDiscoveryReceipt>;
  /**
   * Consume one receipt, authenticate and re-read all provider observations,
   * then return a fresh single-use receipt for the next immediate effect gate.
   */
  authorize(
    request: ApplicationClusterInfrastructureDiscoveryRequest,
    receipt: ApplicationClusterInfrastructureDiscoveryReceipt,
    expectedTransition?: ApplicationClusterInfrastructureExpectedTransition,
  ): Promise<ApplicationClusterInfrastructureDiscoveryReceipt>;
  /**
   * Re-observe under the caller's existing operation lease after a long effect.
   * An expired receipt is authenticated and compared as evidence only; renewal
   * returns no mutation transition and must be followed by authorize before an effect.
   */
  renew(
    request: ApplicationClusterInfrastructureDiscoveryRequest,
    receipt: ApplicationClusterInfrastructureDiscoveryReceipt,
  ): Promise<ApplicationClusterInfrastructureDiscoveryReceipt>;
  issueMigrationAuthority(
    request: ApplicationClusterInfrastructureDiscoveryRequest,
    migration: Omit<ApplicationClusterInfrastructureMigration, 'approvedBy'>,
  ): Promise<ApplicationClusterInfrastructureMigrationAuthorityObservation>;
  revokeMigrationAuthority(
    request: ApplicationClusterInfrastructureDiscoveryRequest,
  ): Promise<void>;
}

export interface ApplicationKubernetesInfrastructureSafetyCapabilityOptions {
  readonly kubeConfig: KubeConfig;
  readonly connectionDigest: string;
  readonly ttlMs?: number;
}

/** Public operation-host constructor. It accepts only a concrete client-node KubeConfig. */
export async function createApplicationKubernetesInfrastructureSafetyCapability(
  options: ApplicationKubernetesInfrastructureSafetyCapabilityOptions,
): Promise<ApplicationKubernetesInfrastructureSafetyCapability> {
  if (!(options.kubeConfig instanceof KubeConfig) || !digestPattern.test(options.connectionDigest)) {
    throw new Error('Kubernetes infrastructure safety requires a concrete authenticated KubeConfig and connection digest.');
  }
  const cluster = options.kubeConfig.getCurrentCluster();
  const user = options.kubeConfig.getCurrentUser();
  if (!cluster?.server || !user) {
    throw new Error('Kubernetes infrastructure safety requires a current authenticated cluster and user.');
  }
  const client = createKubernetesInfrastructureReadClient(options.kubeConfig);
  const nativeCluster = await client.read({
    apiVersion: 'v1',
    kind: 'Namespace',
    metadata: { name: 'kube-system' },
  });
  const nativeUid = requiredString(record(nativeCluster.metadata)?.uid, 'kube-system namespace UID');
  const binding = await kubeConfigBinding(options.kubeConfig, nativeUid);
  const clusterIdentity = `kubernetes-cluster/${nativeUid}`;
  const providerBindingIdentity = `kubernetes-api/${createHash('sha256').update(cluster.server).digest('hex')}/${nativeUid}`;
  const providerBindingDigest = digestApplicationDeploymentValue({
    connectionDigest: options.connectionDigest,
    clusterIdentity,
    fingerprint: binding.fingerprint,
  });
  return issueCapability({
    client,
    clusterIdentity,
    providerBindingIdentity,
    providerBindingDigest,
    connectionDigest: options.connectionDigest,
    ...(binding.migrationIssuerKey ? { migrationIssuerKey: binding.migrationIssuerKey } : {}),
    ...(options.ttlMs !== undefined ? { ttlMs: options.ttlMs } : {}),
    revalidateProvenance: async () => {
      const current = await client.read({ apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'kube-system' } });
      const currentUid = requiredString(record(current.metadata)?.uid, 'kube-system namespace UID');
      if (currentUid !== nativeUid || (await kubeConfigBinding(options.kubeConfig, currentUid)).fingerprint !== binding.fingerprint) {
        throw new Error('Kubernetes context was retargeted after infrastructure authority was issued.');
      }
    },
  });
}

/** Runtime nominal check used by every public TypeKro and Alchemy boundary. */
export function assertApplicationKubernetesInfrastructureSafetyCapability(
  value: unknown,
): asserts value is ApplicationKubernetesInfrastructureSafetyCapability {
  if (!value || (typeof value !== 'object' && typeof value !== 'function') || !issuedCapabilities.has(value as object)) {
    throw new Error('A provider-issued Kubernetes infrastructure safety capability is required.');
  }
}

/** Stamp only redaction-safe ownership, class, state and compatibility evidence. */
export function bindKubernetesInfrastructureDiscoveryMetadata(
  resource: Readonly<Record<string, unknown>>,
  request: Pick<ApplicationClusterInfrastructureDiscoveryRequest, 'claim' | 'compatibilityDigest' | 'node'>,
  capability: ApplicationKubernetesInfrastructureSafetyCapability,
): Readonly<Record<string, unknown>> {
  assertApplicationKubernetesInfrastructureSafetyCapability(capability);
  const metadata = record(resource.metadata);
  const labels = stringRecord(metadata?.labels);
  const annotations = stringRecord(metadata?.annotations);
  return {
    ...resource,
    metadata: {
      ...metadata,
      labels: {
        ...labels,
        'app.kubernetes.io/managed-by': 'archimancy',
        'archimancy.io/infrastructure-owner': request.claim.ownership,
        [infrastructureClassLabel]: requiredInfrastructureClass(request.node),
      },
      annotations: {
        ...annotations,
        [infrastructureIdentityAnnotation]: request.claim.identity,
        [infrastructureStateAnnotation]: targetStateIdentity(capability.clusterIdentity, request.node.id, request.claim.identity),
        [compatibilityAnnotation]: request.compatibilityDigest,
        [providerBindingAnnotation]: capability.providerBindingDigest,
      },
    },
  };
}

interface IssueCapabilityOptions {
  readonly client: KubernetesInfrastructureReadClient;
  readonly clusterIdentity: string;
  readonly providerBindingIdentity: string;
  readonly providerBindingDigest: string;
  readonly connectionDigest: string;
  readonly ttlMs?: number;
  readonly now?: () => Date;
  readonly revalidateProvenance?: () => Promise<void>;
  readonly migrationIssuerKey?: Uint8Array;
}

function issueCapability(options: IssueCapabilityOptions): ApplicationKubernetesInfrastructureSafetyCapability {
  if (!options.clusterIdentity.trim() || !options.providerBindingIdentity.trim()
    || !digestPattern.test(options.providerBindingDigest) || !digestPattern.test(options.connectionDigest)) {
    throw new Error('Kubernetes infrastructure safety requires exact cluster, connection and provider-binding identities.');
  }
  const key = randomBytes(32);
  const consumedNonces = new Set<string>();
  const createdHelmReleases = new Map<string, ApplicationClusterInfrastructureAuthorizedTransitionResource>();
  const now = options.now ?? (() => new Date());
  const ttlMs = options.ttlMs ?? 5_000;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 30_000) {
    throw new Error('Kubernetes infrastructure receipt TTL must be 1–30 seconds.');
  }

  const discover = async (
    request: ApplicationClusterInfrastructureDiscoveryRequest,
  ): Promise<ApplicationClusterInfrastructureDiscoveryReceipt> => {
    assertRequestBinding(request, options);
    await options.revalidateProvenance?.();
    const desired: ApplicationClusterInfrastructureResourceObservation[] = [];
    for (const resource of request.resources) {
      desired.push({ ...(await observeResource(options.client, resource, key)), relationship: 'desired', infrastructureClass: requiredInfrastructureClass(request.node) });
    }
    const coexisting = await observeCoexistingInfrastructure(options.client, request, key);
    const presentDesired = desired.filter(({ presence }) => presence === 'present');
    const allDesiredAbsent = presentDesired.length === 0;
    const allDesiredPresent = presentDesired.length === desired.length;
    const exactDesired = presentDesired.length > 0 && presentDesired.every((resource) =>
      resource.providerInfrastructureIdentity === request.identity
      && resource.compatibilityDigest === request.compatibilityDigest
      && resource.providerBindingDigest === options.providerBindingDigest
      && resource.stateIdentity === targetStateIdentity(options.clusterIdentity, request.node.id, request.identity)
      && resource.ownership === request.claim.ownership);
    const exactOwnedHelmReleases = exactDesired
      ? presentDesired.filter((resource) => resource.apiVersion === 'helm.toolkit.fluxcd.io/v2' && resource.kind === 'HelmRelease')
      : [];
    const unexpectedCoexisting: ApplicationClusterInfrastructureResourceObservation[] = [];
    for (const candidate of coexisting) {
      let ownedByExactHelmRelease = false;
      for (const release of exactOwnedHelmReleases) {
        if (await isVerifiedHelmReleaseChild(candidate, release, options.client, key)) {
          ownedByExactHelmRelease = true;
          break;
        }
      }
      if (!ownedByExactHelmRelease) unexpectedCoexisting.push(candidate);
    }
    const incumbents = [...presentDesired, ...coexisting];
    const exact = unexpectedCoexisting.length === 0 && exactDesired;
    const authority = !exact && incumbents.length > 0 && (allDesiredAbsent || allDesiredPresent)
      ? await readMigrationAuthority(options.client, request, options)
      : undefined;
    const migration = authority?.migration;
    const migrationMatches = migration !== undefined
      && (allDesiredAbsent || allDesiredPresent)
      && migration.targetIdentity === request.identity
      && migration.targetCompatibilityDigest === request.compatibilityDigest
      && migration.targetStateIdentity === targetStateIdentity(options.clusterIdentity, request.node.id, request.identity)
      && incumbents.every((resource) =>
        resource.providerInfrastructureIdentity === migration.sourceIdentity
        && resource.compatibilityDigest === migration.sourceCompatibilityDigest
        && resource.stateIdentity === migration.sourceStateIdentity);
    const clean = allDesiredAbsent && coexisting.length === 0;
    const adoption: ApplicationClusterInfrastructureDiscoveryReceipt['adoption'] = clean ? 'none'
      : exact ? 'exact'
      : migrationMatches ? 'retained-state-migration'
      : 'none';
    const verdict: ApplicationClusterInfrastructureDiscoveryReceipt['verdict'] =
      clean || exact || migrationMatches ? 'allowed' : 'blocked';
    const observedAt = now();
    const unsigned = {
      apiVersion: 'archimancy.clusterInfrastructureDiscovery/v1alpha1' as const,
      nodeId: request.node.id,
      claimDigest: claimDigest(request),
      clusterIdentity: options.clusterIdentity,
      providerBindingIdentity: options.providerBindingIdentity,
      providerBindingDigest: options.providerBindingDigest,
      desiredCompatibilityDigest: request.compatibilityDigest,
      resources: [...desired, ...coexisting].sort(resourceOrder),
      adoption,
      verdict,
      observedAt: observedAt.toISOString(),
      expiresAt: new Date(observedAt.getTime() + ttlMs).toISOString(),
      nonce: randomBytes(18).toString('base64url'),
      ...(migrationMatches && migration && authority
        ? { migration, migrationAuthority: authority.observation }
        : {}),
    };
    return Object.freeze({ ...unsigned, authorityProof: sign(key, unsigned) });
  };

  const verifyAndRefresh = async (
    request: ApplicationClusterInfrastructureDiscoveryRequest,
    receipt: ApplicationClusterInfrastructureDiscoveryReceipt,
    expectedTransition: ApplicationClusterInfrastructureExpectedTransition | undefined,
    renewal: boolean,
  ): Promise<ApplicationClusterInfrastructureDiscoveryReceipt> => {
      assertRequestBinding(request, options);
      await options.revalidateProvenance?.();
      const { authorityProof, ...unsigned } = receipt;
      if (!safeEqual(authorityProof, sign(key, unsigned))) {
        throw new Error('Kubernetes infrastructure receipt authority proof is invalid.');
      }
      if (consumedNonces.has(receipt.nonce)) {
        throw new Error(`Kubernetes infrastructure ${request.node.id} receipt was already consumed.`);
      }
      if (receipt.claimDigest !== claimDigest(request)
        || receipt.clusterIdentity !== options.clusterIdentity
        || receipt.providerBindingIdentity !== options.providerBindingIdentity
        || receipt.providerBindingDigest !== options.providerBindingDigest
        || receipt.desiredCompatibilityDigest !== request.compatibilityDigest) {
        throw new Error('Kubernetes infrastructure receipt is bound to a different claim, cluster, or provider binding.');
      }
      if (!renewal && Date.parse(receipt.expiresAt) <= now().getTime()) {
        throw new Error('Kubernetes infrastructure receipt is stale.');
      }
      consumedNonces.add(receipt.nonce);
      const current = await discover(request);
      const observationChanged = !observationsEquivalent(receipt, current);
      const acceptedIncidentalBinding = observationChanged && observationsAdmissible(receipt, current, key);
      const acceptedTransition = observationChanged
        && await expectedTransitionMatches(receipt.expectedTransition, receipt, current, request, options, options.client, key);
      if (acceptedTransition && receipt.expectedTransition) {
        for (const resource of receipt.expectedTransition.resources) {
          if (resource.apiVersion === 'helm.toolkit.fluxcd.io/v2'
            && resource.kind === 'HelmRelease'
            && resource.priorPresence === 'absent'
            && resource.expectedPresence === 'present') {
            createdHelmReleases.set(`${request.node.id}:${resource.namespace ?? ''}/${resource.name}`, resource);
          }
        }
      }
      const acceptedAsyncHelmChildren = observationChanged
        && !acceptedIncidentalBinding
        && !acceptedTransition
        && !receipt.expectedTransition
        && await asyncCreatedHelmChildrenMatch(receipt, current, request.node.id, createdHelmReleases, options.client, key);
      const pendingPvcDelete = receipt.expectedTransition?.resources.some(resource =>
        resource.kind === 'PersistentVolumeClaim'
        && resource.expectedPresence === 'absent'
        && resource.priorPresence === 'present');
      if (pendingPvcDelete && !await expectedTransitionMatches(receipt.expectedTransition, receipt, current, request, options, options.client, key)) {
        throw new Error(`Kubernetes infrastructure ${request.node.id} PVC deletion has no verified completion or in-flight progress.`);
      }
      if (observationChanged && !acceptedIncidentalBinding && !acceptedTransition && !acceptedAsyncHelmChildren) {
        const transition = receipt.expectedTransition?.resources.map(resource =>
          `${resource.kind}/${resource.namespace ?? ''}/${resource.name}:${resource.priorPresence}->${resource.expectedPresence}`,
        ).join(',') ?? 'none';
        throw new Error(`Kubernetes infrastructure ${request.node.id} changed after discovery (${observationDeltaFields(receipt, current)}); signed transition: ${transition}; provider effects are fenced.`);
      }
      if (receipt.verdict !== 'allowed') {
        throw new Error('Kubernetes infrastructure discovery did not admit provider effects.');
      }
      // A prior authorized write may leave a multi-resource installation in a
      // partial state. Its unchanged signed observation remains admitted while
      // the next individual resource receives fresh, single-use authority.
      const pendingDeletions = continuingDeletions(receipt, current);
      const admittedCurrent = acceptedTransition || acceptedIncidentalBinding || acceptedAsyncHelmChildren || current.verdict !== 'allowed' || pendingDeletions.length > 0
        ? refreshReceipt(current, { adoption: receipt.adoption, verdict: 'allowed' }, key, pendingDeletions)
        : current;
      if (!expectedTransition) return admittedCurrent;
      assertExpectedTransition(expectedTransition, request);
      const pendingIdentities = new Set(pendingDeletions.map(resourceIdentityFromTransition));
      if (expectedTransition.resources.some(resource => pendingIdentities.has(resourceIdentity({
        apiVersion: resource.apiVersion,
        kind: resource.kind,
        metadata: { name: resource.name, ...(resource.namespace ? { namespace: resource.namespace } : {}) },
      })))) {
        throw new Error(`Kubernetes infrastructure ${request.node.id} pending deletion cannot authorize another effect on the same resource.`);
      }
      const authorizedTransition = bindExpectedTransition(expectedTransition, admittedCurrent);
      const { authorityProof: _proof, ...currentUnsigned } = admittedCurrent;
      const transitioned = {
        ...currentUnsigned,
        expectedTransition: authorizedTransition,
        nonce: randomBytes(18).toString('base64url'),
      };
      return Object.freeze({ ...transitioned, authorityProof: sign(key, transitioned) });
  };

  const capability: ApplicationKubernetesInfrastructureSafetyCapability = Object.freeze({
    [capabilityBrand]: true as const,
    clusterIdentity: options.clusterIdentity,
    providerBindingIdentity: options.providerBindingIdentity,
    providerBindingDigest: options.providerBindingDigest,
    connectionDigest: options.connectionDigest,
    discover,
    authorize(
      request: ApplicationClusterInfrastructureDiscoveryRequest,
      receipt: ApplicationClusterInfrastructureDiscoveryReceipt,
      expectedTransition?: ApplicationClusterInfrastructureExpectedTransition,
    ) {
      return verifyAndRefresh(request, receipt, expectedTransition, false);
    },
    renew(
      request: ApplicationClusterInfrastructureDiscoveryRequest,
      receipt: ApplicationClusterInfrastructureDiscoveryReceipt,
    ) {
      return verifyAndRefresh(request, receipt, undefined, true);
    },
    async issueMigrationAuthority(
      request: ApplicationClusterInfrastructureDiscoveryRequest,
      proposed: Omit<ApplicationClusterInfrastructureMigration, 'approvedBy'>,
    ) {
      assertRequestBinding(request, options);
      await options.revalidateProvenance?.();
      if (!options.migrationIssuerKey || !options.client.create || !options.client.replace) {
        throw new Error('Kubernetes migration issuer authority is unavailable for this authenticated binding.');
      }
      const migration: ApplicationClusterInfrastructureMigration = {
        ...proposed,
        approvedBy: options.providerBindingIdentity,
      };
      assertMigrationTargetsRequest(migration, request, options);
      const header = migrationAuthorityHeader(request);
      let created: Readonly<Record<string, unknown>>;
      try {
        created = await options.client.create({
          ...header,
          metadata: {
            ...header.metadata,
            labels: {
              'app.kubernetes.io/managed-by': 'archimancy',
              'archimancy.io/infrastructure-migration-authority': 'issuing',
            },
            annotations: { [providerBindingAnnotation]: options.providerBindingDigest },
          },
          data: {},
        });
      } catch (error) {
        if (statusCode(error) !== 409) throw error;
        const existing = await readMigrationAuthority(options.client, request, options);
        if (!existing) throw new Error('Kubernetes migration authority conflicted but disappeared before readback.');
        if (digestApplicationDeploymentValue(existing.migration) !== digestApplicationDeploymentValue(migration)) {
          throw new Error('Kubernetes migration authority already exists for a different record.');
        }
        return existing.observation;
      }
      const metadata = record(created.metadata);
      const uid = requiredString(metadata?.uid, 'migration authority UID');
      const resourceVersion = requiredString(metadata?.resourceVersion, 'migration authority resourceVersion');
      const issuedAt = now().toISOString();
      const unsignedEnvelope = {
        apiVersion: 'archimancy.infrastructureMigrationAuthority/v1alpha1' as const,
        issuerIdentity: options.providerBindingIdentity,
        issuedAt,
        nonce: randomBytes(18).toString('base64url'),
        resourceUid: uid,
        migration,
      };
      const envelope = {
        ...unsignedEnvelope,
        issuerProof: sign(options.migrationIssuerKey, unsignedEnvelope),
      };
      await options.client.replace({
        ...header,
        metadata: {
          ...header.metadata,
          uid,
          resourceVersion,
          labels: {
            'app.kubernetes.io/managed-by': 'archimancy',
            'archimancy.io/infrastructure-migration-authority': 'accepted',
          },
          annotations: { [providerBindingAnnotation]: options.providerBindingDigest },
        },
        data: { envelope: JSON.stringify(envelope) },
      });
      const issued = await readMigrationAuthority(options.client, request, options);
      if (!issued) throw new Error('Kubernetes migration authority disappeared before issued readback.');
      return issued.observation;
    },
    async revokeMigrationAuthority(request: ApplicationClusterInfrastructureDiscoveryRequest) {
      assertRequestBinding(request, options);
      await options.revalidateProvenance?.();
      if (!options.migrationIssuerKey || !options.client.delete) {
        throw new Error('Kubernetes migration issuer authority is unavailable for this authenticated binding.');
      }
      const authority = await readMigrationAuthority(options.client, request, options);
      if (!authority) throw new Error('Kubernetes migration authority is absent.');
      await options.client.delete(migrationAuthorityHeader(request), {
        uid: authority.observation.uid,
        resourceVersion: authority.observation.resourceVersion,
      });
      try {
        await options.client.read(migrationAuthorityHeader(request));
      } catch (error) {
        if (statusCode(error) === 404) return;
        throw error;
      }
      throw new Error('Kubernetes migration authority revocation did not remove the exact issued record.');
    },
  });
  issuedCapabilities.add(capability);
  return capability;
}

async function withTransientKubernetesReadRetry<T>(operation: () => Promise<T>): Promise<T> {
  const maxAttempts = 8;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const code = statusCode(error);
      if ((code !== 429 && code !== 503) || attempt + 1 >= maxAttempts) throw error;
      const delayMs = Math.min(4_000, 1_000 * (attempt + 1));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

function createKubernetesInfrastructureReadClient(kubeConfig: KubeConfig): KubernetesInfrastructureReadClient {
  const api = KubernetesObjectApi.makeApiClient(kubeConfig);
  return Object.freeze({
    async read(resource: KubernetesResourceHeader): Promise<Readonly<Record<string, unknown>>> {
      return await withTransientKubernetesReadRetry(
        () => api.read(resource as never) as unknown as Promise<Readonly<Record<string, unknown>>>,
      );
    },
    async list(resource: KubernetesResourceListQuery): Promise<readonly Readonly<Record<string, unknown>>[]> {
      const response = await withTransientKubernetesReadRetry(
        () => api.list(resource.apiVersion, resource.kind, resource.namespace),
      );
      return response.items as unknown as readonly Readonly<Record<string, unknown>>[];
    },
    async create(resource: Readonly<Record<string, unknown>>) {
      return await api.create(resource as never) as unknown as Readonly<Record<string, unknown>>;
    },
    async replace(resource: Readonly<Record<string, unknown>>) {
      return await api.replace(resource as never) as unknown as Readonly<Record<string, unknown>>;
    },
    async delete(
      resource: KubernetesResourceHeader,
      preconditions: { readonly uid: string; readonly resourceVersion: string },
    ) {
      await api.delete(resource as never, undefined, undefined, undefined, undefined, undefined, {
        apiVersion: 'v1', kind: 'DeleteOptions', preconditions,
      });
    },
  });
}

async function observeCoexistingInfrastructure(
  client: KubernetesInfrastructureReadClient,
  request: ApplicationClusterInfrastructureDiscoveryRequest,
  key: Uint8Array,
): Promise<ApplicationClusterInfrastructureResourceObservation[]> {
  const desiredKeys = new Set(request.resources.map(resourceIdentity));
  const queries = new Map<string, KubernetesResourceListQuery>();
  for (const resource of request.resources) {
    const metadata = record(resource.metadata);
    const namespace = optionalString(metadata?.namespace);
    const query: KubernetesResourceListQuery = {
      apiVersion: requiredString(resource.apiVersion, 'resource apiVersion'),
      kind: requiredString(resource.kind, 'resource kind'),
      ...(namespace ? { namespace } : {}),
    };
    queries.set(JSON.stringify(query), query);
  }
  const infrastructureClass = requiredInfrastructureClass(request.node);
  for (const query of infrastructureClassInventory(infrastructureClass)) {
    queries.set(JSON.stringify(query), query);
  }
  const found = new Map<string, ApplicationClusterInfrastructureResourceObservation>();
  for (const query of queries.values()) {
    let liveResources: readonly Readonly<Record<string, unknown>>[];
    try {
      liveResources = await client.list(query);
    } catch (error) {
      // A fresh cluster cannot list instances of a custom resource whose API
      // the same plan has not installed yet. There can be no incumbent of an
      // unserved kind; keep other discovery errors fail closed.
      if (isUnservedOrAbsentKind(error)) continue;
      throw error;
    }
    for (const live of liveResources) {
      const header = liveResourceHeader(live, query);
      if (desiredKeys.has(resourceIdentity(header)) || !isConsequentialIncumbent(live, infrastructureClass, request, header.kind)) continue;
      const observation = await observeLiveResource(client, live, header, key);
      if (observation.uid) {
        found.set(observation.uid, { ...observation, relationship: 'coexisting', infrastructureClass });
      }
    }
  }
  return [...found.values()];
}

function isConsequentialIncumbent(
  live: Readonly<Record<string, unknown>>,
  infrastructureClass: ApplicationDeploymentInfrastructureSemantics['class'],
  request: ApplicationClusterInfrastructureDiscoveryRequest,
  kind: string,
): boolean {
  // Application-owned installations are independent by provider identity. An
  // existing object at the desired native identity is checked above; another
  // application's resources are not an incumbent of this claim.
  if (request.claim.ownership === 'application') return false;
  const metadata = record(live.metadata);
  const labels = stringRecord(metadata?.labels);
  const applicationMarkers = [labels['app.kubernetes.io/name'], labels['k8s-app'], labels.app].filter(Boolean);
  const isWorkload = ['Deployment', 'StatefulSet', 'DaemonSet'].includes(kind);
  // Registry dependencies may carry the installation's name (for example an
  // object-store gateway). Prefer their declared application and image family;
  // an unlabelled Namespace name alone does not identify an installed registry.
  const registryPodSpec = record(record(record(live.spec)?.template)?.spec) ?? record(live.spec);
  const registryImages = infrastructureClass === 'registry'
    ? [registryPodSpec?.containers, registryPodSpec?.initContainers]
      .flatMap(containers => Array.isArray(containers)
        ? containers.map(container => optionalString(record(container)?.image)).filter(Boolean)
        : [])
    : [];
  const releaseSpec = infrastructureClass === 'registry' && kind === 'HelmRelease' ? record(live.spec) : undefined;
  const marker = [
    ...(infrastructureClass !== 'registry' || (kind !== 'Namespace' && (!isWorkload || applicationMarkers.length === 0))
      ? [optionalString(metadata?.name)] : []),
    ...applicationMarkers,
    ...registryImages,
    optionalString(releaseSpec?.releaseName),
    optionalString(record(record(releaseSpec?.chart)?.spec)?.chart),
  ].filter(Boolean).join('/').toLowerCase();
  if (infrastructureClass !== 'network') {
    const family = request.claim.provider.implementation.toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter(token => token.length >= 4 && ![
        'archimancy', 'provider', 'operator', 'controller', 'runtime',
        'installation', 'bootstrap', 'cluster', 'managed', 'external',
        'kubernetes',
      ].includes(token));
    if (family.length === 0 || !family.some(token => marker.includes(token))) return false;
  }
  if (labels[infrastructureClassLabel] === infrastructureClass) return true;
  const classMarkers: Partial<Record<ApplicationDeploymentInfrastructureSemantics['class'], readonly string[]>> = {
    network: ['cilium', 'calico', 'flannel', 'antrea', 'canal', 'weave'],
    controller: ['operator', 'controller', 'webhook'],
    ingress: ['envoy', 'nginx', 'traefik', 'gateway', 'istio'],
    storage: ['rook', 'ceph', 'minio', 'csi', 'longhorn', 'openebs'],
    registry: ['harbor', 'registry'],
    identity: ['ory', 'keycloak', 'dex', 'authentik'],
    database: ['postgres', 'mysql', 'mariadb', 'cockroach', 'mongodb'],
    queue: ['nats', 'rabbitmq', 'kafka', 'redpanda'],
    cache: ['redis', 'valkey', 'memcached'],
    observability: ['opensearch', 'clickhouse', 'prometheus', 'grafana', 'loki'],
  };
  return (classMarkers[infrastructureClass] ?? []).some((name) => marker.includes(name));
}

function infrastructureClassInventory(
  infrastructureClass: ApplicationDeploymentInfrastructureSemantics['class'],
): readonly KubernetesResourceListQuery[] {
  const applicationKinds: readonly KubernetesResourceListQuery[] = [
    { apiVersion: 'apps/v1', kind: 'Deployment' },
    { apiVersion: 'apps/v1', kind: 'StatefulSet' },
    { apiVersion: 'apps/v1', kind: 'DaemonSet' },
  ];
  switch (infrastructureClass) {
    case 'controller':
      return [
        ...applicationKinds,
        { apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition' },
        { apiVersion: 'admissionregistration.k8s.io/v1', kind: 'MutatingWebhookConfiguration' },
        { apiVersion: 'admissionregistration.k8s.io/v1', kind: 'ValidatingWebhookConfiguration' },
      ];
    case 'ingress':
      return [
        ...applicationKinds,
        { apiVersion: 'networking.k8s.io/v1', kind: 'IngressClass' },
        { apiVersion: 'gateway.networking.k8s.io/v1', kind: 'GatewayClass' },
        { apiVersion: 'gateway.networking.k8s.io/v1', kind: 'Gateway' },
      ];
    case 'storage':
      return [
        ...applicationKinds,
        { apiVersion: 'storage.k8s.io/v1', kind: 'StorageClass' },
        { apiVersion: 'storage.k8s.io/v1', kind: 'CSIDriver' },
      ];
    case 'network':
    case 'registry':
    case 'identity':
    case 'database':
    case 'queue':
    case 'cache':
    case 'observability':
      return applicationKinds;
    case 'api-prerequisite':
      return [{ apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition' }];
    case 'namespace':
      return [{ apiVersion: 'v1', kind: 'Namespace' }];
    case 'application':
      return applicationKinds;
  }
}

async function observeResource(
  client: KubernetesInfrastructureReadClient,
  desired: Readonly<Record<string, unknown>>,
  key: Uint8Array,
): Promise<ApplicationClusterInfrastructureResourceObservation> {
  const header = desiredResourceHeader(desired);
  try {
    return observeLiveResource(client, await client.read(header), header, key);
  } catch (error) {
    if (isUnservedOrAbsentKind(error)) {
      return { apiVersion: header.apiVersion, kind: header.kind, name: header.metadata.name, ...(header.metadata.namespace ? { namespace: header.metadata.namespace } : {}), presence: 'absent' };
    }
    throw error;
  }
}

async function observeLiveResource(
  client: KubernetesInfrastructureReadClient,
  live: Readonly<Record<string, unknown>>,
  header: KubernetesResourceHeader,
  key: Uint8Array,
): Promise<ApplicationClusterInfrastructureResourceObservation> {
  const metadata = record(live.metadata);
  const uid = requiredString(metadata?.uid, 'live resource metadata.uid');
  const resourceVersion = requiredString(metadata?.resourceVersion, 'live resource metadata.resourceVersion');
  const labels = stringRecord(metadata?.labels);
  const annotations = stringRecord(metadata?.annotations);
  const owner = labels['archimancy.io/infrastructure-owner'];
  const ownership = labels['app.kubernetes.io/managed-by'] === 'archimancy'
    && (owner === 'application' || owner === 'shared' || owner === 'external') ? owner : 'external';
  const pvcSpec = header.kind === 'PersistentVolumeClaim' ? record(live.spec) : undefined;
  const pvcFinalizers = pvcSpec ? metadata?.finalizers : undefined;
  if (pvcSpec && pvcFinalizers !== undefined
    && (!Array.isArray(pvcFinalizers) || !pvcFinalizers.every((value) => typeof value === 'string'))) {
    throw new Error('Kubernetes PVC has invalid finalizer metadata.');
  }
  const pvcVolumeName = optionalString(pvcSpec?.volumeName);
  let pvcVolumeUid: string | undefined;
  if (pvcVolumeName) {
    const volume = await client.read({ apiVersion: 'v1', kind: 'PersistentVolume', metadata: { name: pvcVolumeName } });
    const claimRef = record(record(volume.spec)?.claimRef);
    if (claimRef?.uid !== uid || claimRef?.name !== header.metadata.name
      || claimRef?.namespace !== header.metadata.namespace
      || (claimRef.apiVersion !== undefined && claimRef.apiVersion !== 'v1')
      || (claimRef.kind !== undefined && claimRef.kind !== 'PersistentVolumeClaim')
      || record(volume.spec)?.storageClassName !== pvcSpec?.storageClassName) {
      throw new Error('Kubernetes PVC binding does not have an exact matching PV claim reference and storage class.');
    }
    pvcVolumeUid = requiredString(record(volume.metadata)?.uid, 'bound PV metadata.uid');
  }
  const rawFinalizers = Array.isArray(metadata?.finalizers)
    && metadata.finalizers.every((value): value is string => typeof value === 'string')
    ? [...metadata.finalizers].sort()
    : [];
  if (!pvcSpec) {
    recordFinalizedDeletionMetadata(key, {
      uid,
      resourceVersion,
      stableDigest: protectedContentDigest(live, header, key, false, true),
      finalizers: rawFinalizers,
      deletionStarted: Boolean(metadata?.deletionTimestamp),
    });
  }
  return {
    apiVersion: header.apiVersion,
    kind: header.kind,
    name: header.metadata.name,
    ...(header.metadata.namespace ? { namespace: header.metadata.namespace } : {}),
    presence: 'present',
    uid,
    resourceVersion,
    protectedContentDigest: protectedContentDigest(live, header, key),
    ...(pvcSpec ? { pvcStableContentDigest: protectedContentDigest(live, header, key, true) } : {}),
    ...(pvcSpec ? { pvcDeletionStableContentDigest: protectedContentDigest(live, header, key, true, true),
      pvcFinalizers: [...(pvcFinalizers as string[] | undefined ?? [])].sort(),
      ...(metadata?.deletionTimestamp ? { deletionStarted: true as const } : {}),
    } : {}),
    ...(pvcSpec ? { pvcBindingAnnotations: Object.fromEntries(Object.entries(annotations)
      .filter(([name]) => pvcBindingAnnotations.has(name))) } : {}),
    ...(pvcVolumeName && pvcVolumeUid ? { pvcVolumeName, pvcVolumeUid } : {}),
    ownership,
    ...(optionalString(annotations[infrastructureIdentityAnnotation])
      ? { providerInfrastructureIdentity: annotations[infrastructureIdentityAnnotation] }
      : {}),
    ...(optionalString(annotations[infrastructureStateAnnotation])
      ? { stateIdentity: annotations[infrastructureStateAnnotation] }
      : {}),
    ...(digestPattern.test(annotations[compatibilityAnnotation] ?? '')
      && digestPattern.test(annotations[providerBindingAnnotation] ?? '')
      ? { compatibilityDigest: annotations[compatibilityAnnotation], providerBindingDigest: annotations[providerBindingAnnotation] }
      : {}),
  };
}

async function readMigrationAuthority(
  client: KubernetesInfrastructureReadClient,
  request: ApplicationClusterInfrastructureDiscoveryRequest,
  options: Pick<IssueCapabilityOptions, 'clusterIdentity' | 'providerBindingDigest' | 'providerBindingIdentity' | 'migrationIssuerKey'>,
): Promise<{ readonly migration: ApplicationClusterInfrastructureMigration; readonly observation: ApplicationClusterInfrastructureMigrationAuthorityObservation } | undefined> {
  const header = migrationAuthorityHeader(request);
  const { name } = header.metadata;
  const namespace = requiredString(header.metadata.namespace, 'migration authority namespace');
  let live: Readonly<Record<string, unknown>>;
  try {
    live = await client.read(header);
  } catch (error) {
    if (statusCode(error) === 404) return undefined;
    throw error;
  }
  const metadata = record(live.metadata);
  const labels = stringRecord(metadata?.labels);
  const annotations = stringRecord(metadata?.annotations);
  const data = stringRecord(live.data);
  if (labels['app.kubernetes.io/managed-by'] !== 'archimancy'
    || labels['archimancy.io/infrastructure-migration-authority'] !== 'accepted'
    || annotations[providerBindingAnnotation] !== options.providerBindingDigest
    || !data.envelope
    || !options.migrationIssuerKey) {
    throw new Error('Kubernetes retained-state migration authority is not provider-owned or binding-scoped.');
  }
  const uid = requiredString(metadata?.uid, 'migration authority UID');
  const resourceVersion = requiredString(metadata?.resourceVersion, 'migration authority resourceVersion');
  const envelope = decodeMigrationAuthorityEnvelope(data.envelope);
  const { issuerProof, ...unsignedEnvelope } = envelope;
  if (envelope.resourceUid !== uid
    || envelope.issuerIdentity !== options.providerBindingIdentity
    || !safeEqual(issuerProof, sign(options.migrationIssuerKey, unsignedEnvelope))) {
    throw new Error('Kubernetes retained-state migration authority issuer proof is invalid.');
  }
  const migration = envelope.migration;
  assertMigrationTargetsRequest(migration, request, options);
  return {
    migration,
    observation: {
      namespace,
      name,
      uid,
      resourceVersion,
      recordDigest: digestApplicationDeploymentValue(migration),
      issuerIdentity: envelope.issuerIdentity,
      issuedAt: envelope.issuedAt,
      nonce: envelope.nonce,
    },
  };
}

function decodeMigration(source: unknown): ApplicationClusterInfrastructureMigration {
  const candidate = record(source);
  const fields = ['recordId', 'sourceIdentity', 'targetIdentity', 'sourceCompatibilityDigest', 'targetCompatibilityDigest', 'sourceStateIdentity', 'targetStateIdentity', 'approvedBy'] as const;
  if (!candidate || Object.keys(candidate).sort().join(',') !== [...fields].sort().join(',')
    || fields.some((field) => typeof candidate[field] !== 'string' || !(candidate[field] as string).trim())
    || !digestPattern.test(String(candidate.sourceCompatibilityDigest))
    || !digestPattern.test(String(candidate.targetCompatibilityDigest))) {
    throw new Error('Kubernetes retained-state migration authority record is invalid.');
  }
  return candidate as unknown as ApplicationClusterInfrastructureMigration;
}

function decodeMigrationAuthorityEnvelope(source: string): {
  readonly apiVersion: 'archimancy.infrastructureMigrationAuthority/v1alpha1';
  readonly issuerIdentity: string;
  readonly issuedAt: string;
  readonly nonce: string;
  readonly resourceUid: string;
  readonly migration: ApplicationClusterInfrastructureMigration;
  readonly issuerProof: string;
} {
  const candidate = record(JSON.parse(source));
  const fields = ['apiVersion', 'issuerIdentity', 'issuedAt', 'nonce', 'resourceUid', 'migration', 'issuerProof'] as const;
  if (!candidate || Object.keys(candidate).sort().join(',') !== [...fields].sort().join(',')
    || candidate.apiVersion !== 'archimancy.infrastructureMigrationAuthority/v1alpha1'
    || ['issuerIdentity', 'issuedAt', 'nonce', 'resourceUid', 'issuerProof'].some((field) => typeof candidate[field] !== 'string' || !(candidate[field] as string).trim())
    || !Number.isFinite(Date.parse(String(candidate.issuedAt)))) {
    throw new Error('Kubernetes retained-state migration authority envelope is invalid.');
  }
  return { ...candidate, migration: decodeMigration(candidate.migration) } as never;
}

function assertRequestBinding(request: ApplicationClusterInfrastructureDiscoveryRequest, options: Pick<IssueCapabilityOptions, 'connectionDigest'>): void {
  if (request.node.id !== request.claim.id
    || request.node.scope.connectionDigest !== request.graphIdentity.connection.digest
    || request.graphIdentity.connection.digest !== options.connectionDigest
    || request.compatibilityDigest !== request.claim.compatibilityDigest
    || request.node.provider.interface !== request.claim.provider.interface
    || request.node.provider.implementation !== request.claim.provider.implementation
    || request.node.provider.version !== request.claim.provider.version
    || request.node.infrastructure?.scope !== 'cluster'
    || request.claim.scope !== 'cluster'
    || request.resources.length === 0
    || new Set(request.resources.map(resourceIdentity)).size !== request.resources.length) {
    throw new Error('Kubernetes infrastructure request does not match the concrete graph and operation-host binding.');
  }
}

function migrationAuthorityHeader(request: ApplicationClusterInfrastructureDiscoveryRequest): KubernetesResourceHeader {
  return {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: {
      namespace: request.graphIdentity.controlPlaneNamespace,
      name: `archimancy-infrastructure-migration-${createHash('sha256').update(request.node.id).digest('hex').slice(0, 20)}`,
    },
  };
}

function assertMigrationTargetsRequest(
  migration: ApplicationClusterInfrastructureMigration,
  request: ApplicationClusterInfrastructureDiscoveryRequest,
  options: Pick<IssueCapabilityOptions, 'clusterIdentity' | 'providerBindingIdentity'>,
): void {
  if (migration.approvedBy !== options.providerBindingIdentity
    || migration.targetIdentity !== request.identity
    || migration.targetCompatibilityDigest !== request.compatibilityDigest
    || migration.targetStateIdentity !== targetStateIdentity(options.clusterIdentity, request.node.id, request.identity)
    || migration.sourceIdentity === migration.targetIdentity
    || migration.sourceStateIdentity === migration.targetStateIdentity) {
    throw new Error('Kubernetes retained-state migration authority targets different provider identity, state, or binding.');
  }
}

function assertExpectedTransition(
  transition: ApplicationClusterInfrastructureExpectedTransition,
  request: ApplicationClusterInfrastructureDiscoveryRequest,
): void {
  if (transition.resources.length === 0) {
    throw new Error('Kubernetes infrastructure expected transition must name at least one resource.');
  }
  const desired = new Set(request.resources.map(resourceIdentity));
  const actual = transition.resources.map((resource) => resourceIdentity({
    apiVersion: resource.apiVersion,
    kind: resource.kind,
    metadata: { name: resource.name, ...(resource.namespace ? { namespace: resource.namespace } : {}) },
  }));
  if (new Set(actual).size !== actual.length || actual.some((identity) => !desired.has(identity))) {
    throw new Error('Kubernetes infrastructure expected transition is not a unique subset of the claimed resources.');
  }
}

function bindExpectedTransition(
  requested: ApplicationClusterInfrastructureExpectedTransition,
  receipt: ApplicationClusterInfrastructureDiscoveryReceipt,
): ApplicationClusterInfrastructureAuthorizedTransition {
  const desired = new Map(
    receipt.resources
      .filter(({ relationship }) => relationship === 'desired')
      .map((resource) => [resourceIdentityFromObservation(resource), resource]),
  );
  return {
    resources: requested.resources.map((resource) => {
      const identity = resourceIdentity({
        apiVersion: resource.apiVersion,
        kind: resource.kind,
        metadata: {
          name: resource.name,
          ...(resource.namespace ? { namespace: resource.namespace } : {}),
        },
      });
      const prior = desired.get(identity);
      if (!prior) {
        throw new Error('Kubernetes infrastructure expected transition has no desired pre-effect observation.');
      }
      if (prior.presence === 'absent') return { ...resource, priorPresence: 'absent' };
      const priorUid = prior.uid;
      const priorResourceVersion = prior.resourceVersion;
      if (!priorUid || !priorResourceVersion) {
        throw new Error('Kubernetes infrastructure incumbent lacks UID/resourceVersion preconditions.');
      }
      return { ...resource, priorPresence: 'present', priorUid, priorResourceVersion };
    }),
  };
}

async function expectedTransitionMatches(
  transition: ApplicationClusterInfrastructureAuthorizedTransition | undefined,
  before: ApplicationClusterInfrastructureDiscoveryReceipt,
  after: ApplicationClusterInfrastructureDiscoveryReceipt,
  request: ApplicationClusterInfrastructureDiscoveryRequest,
  options: Pick<IssueCapabilityOptions, 'clusterIdentity' | 'providerBindingDigest'>,
  client: KubernetesInfrastructureReadClient,
  key: Uint8Array,
): Promise<boolean> {
  if (!transition) return false;
  try {
    assertExpectedTransition(transition, request);
  } catch {
    return false;
  }
  const expected = new Map(transition.resources.map((resource) => [resourceIdentity({
    apiVersion: resource.apiVersion,
    kind: resource.kind,
    metadata: { name: resource.name, ...(resource.namespace ? { namespace: resource.namespace } : {}) },
  }), resource]));
  const beforeByKey = new Map(before.resources.map((resource) => [observationIdentity(resource), resource]));
  const afterByKey = new Map(after.resources.map((resource) => [observationIdentity(resource), resource]));
  if ([...beforeByKey.keys()].some((identity) => !afterByKey.has(identity))) return false;
  for (const [identity, current] of afterByKey) {
    if (beforeByKey.has(identity)) continue;
    if (!await authorizedHelmChild(current, transition, afterByKey, client, key)) return false;
  }
  for (const [identityKey, prior] of beforeByKey) {
    const current = afterByKey.get(identityKey);
    if (!current) return false;
    const authorized = prior.relationship === 'desired' ? expected.get(resourceIdentityFromObservation(prior)) : undefined;
    if (!authorized) {
      const pending = before.pendingDeletions?.find(resource =>
        resourceIdentityFromTransition(resource) === resourceIdentityFromObservation(prior));
      if (!resourceObservationsAdmissible(prior, current)
        && (!pending || !pendingDeletionProgressAdmissible(pending, prior, current, key))) return false;
      continue;
    }
    if (authorized.priorPresence !== prior.presence
      || (prior.presence === 'present'
        && (authorized.priorUid !== prior.uid
          || authorized.priorResourceVersion !== prior.resourceVersion))
      || (prior.presence === 'absent'
        && (authorized.priorUid !== undefined || authorized.priorResourceVersion !== undefined))) return false;
    if (current.presence !== authorized.expectedPresence) {
      if (authorized.expectedPresence === 'absent'
        && authorized.priorPresence === 'present'
        && (pvcDeletionProgressAdmissible(prior, current)
          || finalizedDeletionProgressAdmissible(prior, current, key))) continue;
      return false;
    }
    if (authorized.expectedPresence === 'present'
      && (current.providerInfrastructureIdentity !== request.identity
        || current.compatibilityDigest !== request.compatibilityDigest
        || current.providerBindingDigest !== options.providerBindingDigest
        || current.stateIdentity !== targetStateIdentity(options.clusterIdentity, request.node.id, request.identity)
        || current.ownership !== request.claim.ownership
        || (authorized.priorPresence === 'present' && current.uid !== authorized.priorUid))) return false;
  }
  return true;
}

async function asyncCreatedHelmChildrenMatch(
  before: ApplicationClusterInfrastructureDiscoveryReceipt,
  after: ApplicationClusterInfrastructureDiscoveryReceipt,
  nodeId: string,
  createdHelmReleases: ReadonlyMap<string, ApplicationClusterInfrastructureAuthorizedTransitionResource>,
  client: KubernetesInfrastructureReadClient,
  key: Uint8Array,
): Promise<boolean> {
  const releases = [...createdHelmReleases.entries()]
    .filter(([entryKey]) => entryKey.startsWith(`${nodeId}:`))
    .map(([, resource]) => resource);
  if (releases.length === 0) return false;
  if (JSON.stringify(before.migration) !== JSON.stringify(after.migration)
    || JSON.stringify(before.migrationAuthority) !== JSON.stringify(after.migrationAuthority)) {
    return false;
  }
  const beforeByKey = new Map(before.resources.map((resource) => [observationIdentity(resource), resource]));
  const afterByKey = new Map(after.resources.map((resource) => [observationIdentity(resource), resource]));
  if ([...beforeByKey.keys()].some((identity) => !afterByKey.has(identity))) return false;
  for (const [identity, prior] of beforeByKey) {
    const current = afterByKey.get(identity);
    if (!current || !resourceObservationsAdmissible(prior, current)) return false;
  }
  const transition: ApplicationClusterInfrastructureAuthorizedTransition = { resources: releases };
  let added = 0;
  for (const [identity, current] of afterByKey) {
    if (beforeByKey.has(identity)) continue;
    if (!await authorizedHelmChild(current, transition, afterByKey, client, key)) return false;
    added += 1;
  }
  return added > 0;
}

async function authorizedHelmChild(
  child: ApplicationClusterInfrastructureResourceObservation,
  transition: ApplicationClusterInfrastructureAuthorizedTransition,
  afterByKey: ReadonlyMap<string, ApplicationClusterInfrastructureResourceObservation>,
  client: KubernetesInfrastructureReadClient,
  key: Uint8Array,
): Promise<boolean> {
  if (child.relationship !== 'coexisting' || child.presence !== 'present') return false;
  for (const authorized of transition.resources) {
    if (authorized.apiVersion !== 'helm.toolkit.fluxcd.io/v2'
      || authorized.kind !== 'HelmRelease' || authorized.priorPresence !== 'absent'
      || authorized.expectedPresence !== 'present') continue;
    const release = afterByKey.get(JSON.stringify([
      'desired', authorized.apiVersion, authorized.kind, authorized.namespace ?? '', authorized.name,
    ]));
    if (release && await isVerifiedHelmReleaseChild(child, release, client, key)) return true;
  }
  return false;
}

async function isVerifiedHelmReleaseChild(
  child: ApplicationClusterInfrastructureResourceObservation,
  release: ApplicationClusterInfrastructureResourceObservation,
  client: KubernetesInfrastructureReadClient,
  key: Uint8Array,
): Promise<boolean> {
  if (child.relationship !== 'coexisting' || child.presence !== 'present') return false;
  if (release.apiVersion !== 'helm.toolkit.fluxcd.io/v2' || release.kind !== 'HelmRelease'
    || release.presence !== 'present' || !release.uid || !release.protectedContentDigest) {
    return false;
  }
  const group = child.apiVersion.includes('/') ? child.apiVersion.split('/')[0] : '';
  const version = child.apiVersion.includes('/') ? child.apiVersion.split('/')[1] : child.apiVersion;
  const inventoryId = `${child.namespace ?? ''}_${child.name}_${group}_${child.kind}`;
  const header: KubernetesResourceHeader = { apiVersion: release.apiVersion, kind: release.kind,
    metadata: { name: release.name, ...(release.namespace ? { namespace: release.namespace } : {}) } };
  const liveRelease = await client.read(header);
  const checkedRelease = await observeLiveResource(client, liveRelease, header, key);
  if (checkedRelease.uid !== release.uid
    || checkedRelease.protectedContentDigest !== release.protectedContentDigest) return false;
  const metadata = record(liveRelease.metadata);
  const spec = record(liveRelease.spec);
  const status = record(liveRelease.status);
  const targetNamespace = optionalString(spec?.targetNamespace) ?? optionalString(metadata?.namespace);
  const releaseName = optionalString(spec?.releaseName) ?? optionalString(metadata?.name);
  const conditions = Array.isArray(status?.conditions) ? status.conditions : [];
  const ready = conditions.some((condition) => {
    const value = record(condition);
    return value?.type === 'Ready' && value.status === 'True'
      && value.observedGeneration === metadata?.generation;
  });
  const inventory = record(status?.inventory);
  const hasInventory = inventory !== undefined;
  const entries = Array.isArray(inventory?.entries) ? inventory.entries : [];
  const inInventory = entries.some((entry) => {
    const value = record(entry);
    return value?.id === inventoryId && value.v === version;
  });
  const history = Array.isArray(status?.history) ? status.history : [];
  const hasReleaseHistory = history.some((entry) => {
    const value = record(entry);
    return optionalString(value?.name) === releaseName && optionalString(value?.namespace) === targetNamespace;
  });
  const reconciling = conditions.some((condition) => {
    const value = record(condition);
    return value?.type === 'Reconciling' && value.status === 'True';
  });
  // When Flux populates status.inventory, require the exact entry + Ready status.
  // Flux v2 helm-controller may omit status.inventory (recording status.history and stamping
  // helm.toolkit.fluxcd.io/{name,namespace} on installed chart CRDs and objects); verify
  // the release is Ready, recorded in history, or actively reconciling the current generation.
  if (hasInventory) {
    if (!ready || status?.observedGeneration !== metadata?.generation || !inInventory) return false;
  } else if (!(ready || hasReleaseHistory || reconciling)) {
    return false;
  }
  const childHeader: KubernetesResourceHeader = { apiVersion: child.apiVersion, kind: child.kind,
    metadata: { name: child.name, ...(child.namespace ? { namespace: child.namespace } : {}) } };
  const liveChild = await client.read(childHeader);
  const childMetadata = record(liveChild.metadata);
  const labels = stringRecord(childMetadata?.labels);
  const annotations = stringRecord(childMetadata?.annotations);
  const checkedChild = await observeLiveResource(client, liveChild, childHeader, key);
  const matchesHelmAnnotations = labels['app.kubernetes.io/managed-by'] === 'Helm'
    && annotations['meta.helm.sh/release-name'] === releaseName
    && annotations['meta.helm.sh/release-namespace'] === targetNamespace;
  const matchesFluxLabels = labels['helm.toolkit.fluxcd.io/name'] === optionalString(metadata?.name)
    && labels['helm.toolkit.fluxcd.io/namespace'] === optionalString(metadata?.namespace);
  return (matchesHelmAnnotations || matchesFluxLabels)
    && checkedChild.uid === child.uid
    && checkedChild.protectedContentDigest === child.protectedContentDigest;
}

function refreshReceipt(
  receipt: ApplicationClusterInfrastructureDiscoveryReceipt,
  overrides: Pick<ApplicationClusterInfrastructureDiscoveryReceipt, 'adoption' | 'verdict'>,
  key: Uint8Array,
  pendingDeletions: readonly ApplicationClusterInfrastructureAuthorizedTransitionResource[] = [],
): ApplicationClusterInfrastructureDiscoveryReceipt {
  const { authorityProof: _proof, expectedTransition: _transition, ...unsignedReceipt } = receipt;
  const unsigned = { ...unsignedReceipt, ...overrides,
    ...(pendingDeletions.length > 0 ? { pendingDeletions } : {}),
    nonce: randomBytes(18).toString('base64url') };
  return Object.freeze({ ...unsigned, authorityProof: sign(key, unsigned) });
}

function resourceIdentityFromTransition(resource: ApplicationClusterInfrastructureAuthorizedTransitionResource): string {
  return resourceIdentity({
    apiVersion: resource.apiVersion,
    kind: resource.kind,
    metadata: { name: resource.name, ...(resource.namespace ? { namespace: resource.namespace } : {}) },
  });
}

function continuingDeletions(
  before: ApplicationClusterInfrastructureDiscoveryReceipt,
  after: ApplicationClusterInfrastructureDiscoveryReceipt,
): readonly ApplicationClusterInfrastructureAuthorizedTransitionResource[] {
  const previous = before.pendingDeletions ?? [];
  const newlyAuthorized = before.expectedTransition?.resources.filter(resource =>
    resource.expectedPresence === 'absent'
    && resource.priorPresence === 'present') ?? [];
  const current = new Map(after.resources.map(resource => [resourceIdentityFromObservation(resource), resource]));
  const pending = new Map<string, ApplicationClusterInfrastructureAuthorizedTransitionResource>();
  for (const transition of [...previous, ...newlyAuthorized]) {
    const identity = resourceIdentityFromTransition(transition);
    if (current.get(identity)?.presence === 'present') pending.set(identity, transition);
  }
  return [...pending.values()];
}

interface FinalizedDeletionMetadata {
  readonly uid: string;
  readonly resourceVersion: string;
  readonly stableDigest: string;
  readonly finalizers: readonly string[];
  readonly deletionStarted: boolean;
}

const deletionMetadataBySession = new WeakMap<Uint8Array, Map<string, FinalizedDeletionMetadata>>();

function recordFinalizedDeletionMetadata(key: Uint8Array, entry: FinalizedDeletionMetadata): void {
  let sessionMap = deletionMetadataBySession.get(key);
  if (!sessionMap) {
    sessionMap = new Map();
    deletionMetadataBySession.set(key, sessionMap);
  }
  sessionMap.set(`${entry.uid}:${entry.resourceVersion}`, entry);
}

function pendingDeletionProgressAdmissible(
  transition: ApplicationClusterInfrastructureAuthorizedTransitionResource,
  before: ApplicationClusterInfrastructureResourceObservation,
  after: ApplicationClusterInfrastructureResourceObservation,
  key: Uint8Array,
): boolean {
  if (transition.expectedPresence !== 'absent'
    || transition.priorPresence !== 'present'
    || before.presence !== 'present'
    || before.uid !== transition.priorUid) return false;
  if (after.presence === 'absent') return true;
  return transition.kind === 'PersistentVolumeClaim'
    ? pvcDeletionProgressAdmissible(before, after)
    : finalizedDeletionProgressAdmissible(before, after, key);
}

function finalizedDeletionProgressAdmissible(
  before: ApplicationClusterInfrastructureResourceObservation,
  after: ApplicationClusterInfrastructureResourceObservation,
  key: Uint8Array,
): boolean {
  if (before.kind === 'PersistentVolumeClaim' || after.kind === 'PersistentVolumeClaim'
    || before.presence !== 'present' || after.presence !== 'present'
    || !before.uid || before.uid !== after.uid
    || !before.resourceVersion || !after.resourceVersion) return false;
  const sessionMap = deletionMetadataBySession.get(key);
  const beforeMeta = sessionMap?.get(`${before.uid}:${before.resourceVersion}`);
  const afterMeta = sessionMap?.get(`${after.uid}:${after.resourceVersion}`);
  if (!beforeMeta || !afterMeta || afterMeta.deletionStarted !== true
    || beforeMeta.stableDigest !== afterMeta.stableDigest) return false;
  if (afterMeta.finalizers.some(finalizer => !beforeMeta.finalizers.includes(finalizer))) return false;
  const { resourceVersion: _beforeVersion, protectedContentDigest: _beforeContent, ...prior } = before;
  const { resourceVersion: _afterVersion, protectedContentDigest: _afterContent, ...current } = after;
  return JSON.stringify(prior) === JSON.stringify(current);
}

function pvcDeletionProgressAdmissible(
  before: ApplicationClusterInfrastructureResourceObservation,
  after: ApplicationClusterInfrastructureResourceObservation,
): boolean {
  if (before.kind !== 'PersistentVolumeClaim' || after.kind !== 'PersistentVolumeClaim'
    || before.presence !== 'present' || after.presence !== 'present'
    || after.deletionStarted !== true || !before.uid || before.uid !== after.uid
    || !before.pvcDeletionStableContentDigest
    || before.pvcDeletionStableContentDigest !== after.pvcDeletionStableContentDigest) return false;
  const oldFinalizers = before.pvcFinalizers ?? [];
  const newFinalizers = after.pvcFinalizers ?? [];
  if (newFinalizers.some(finalizer => !oldFinalizers.includes(finalizer))
    || oldFinalizers.some(finalizer => !newFinalizers.includes(finalizer)
      && finalizer !== 'kubernetes.io/pvc-protection')) return false;
  const { resourceVersion: _beforeVersion, protectedContentDigest: _beforeContent,
    pvcStableContentDigest: _beforeStable, pvcDeletionStableContentDigest: _beforeDeletionStable,
    pvcFinalizers: _beforeFinalizers, deletionStarted: _beforeDeleting, ...prior } = before;
  const { resourceVersion: _afterVersion, protectedContentDigest: _afterContent,
    pvcStableContentDigest: _afterStable, pvcDeletionStableContentDigest: _afterDeletionStable,
    pvcFinalizers: _afterFinalizers, deletionStarted: _afterDeleting, ...current } = after;
  return JSON.stringify(prior) === JSON.stringify(current);
}

function observationIdentity(resource: ApplicationClusterInfrastructureResourceObservation): string {
  return JSON.stringify([resource.relationship ?? '', resource.apiVersion, resource.kind, resource.namespace ?? '', resource.name]);
}

function resourceIdentityFromObservation(resource: ApplicationClusterInfrastructureResourceObservation): string {
  return JSON.stringify([resource.apiVersion, resource.kind, resource.namespace ?? '', resource.name]);
}

async function kubeConfigBinding(kubeConfig: KubeConfig, nativeUid: string): Promise<{
  readonly fingerprint: string;
  readonly migrationIssuerKey?: Uint8Array;
}> {
  const cluster = kubeConfig.getCurrentCluster();
  const user = kubeConfig.getCurrentUser();
  const context = kubeConfig.getContextObject(kubeConfig.getCurrentContext());
  if (!cluster?.server || !user || !context) throw new Error('Kubernetes configuration lost its current context, cluster, or user.');
  const [caFile, certFile, keyFile] = await Promise.all([
    readKubeconfigFile(cluster.caFile, 'certificate authority'),
    readKubeconfigFile(user.certFile, 'client certificate'),
    readKubeconfigFile(user.keyFile, 'client key'),
  ]);
  const fingerprint = digestApplicationDeploymentValue({
    nativeUid,
    currentContextDigest: secretDigest(kubeConfig.getCurrentContext()),
    contextClusterDigest: secretDigest(context.cluster),
    contextUserDigest: secretDigest(context.user),
    contextNamespaceDigest: secretDigest(context.namespace ?? ''),
    clusterNameDigest: secretDigest(cluster.name),
    server: cluster.server,
    caDataDigest: secretDigest(cluster.caData ?? ''),
    caFileContentDigest: secretDigest(caFile),
    tlsServerNameDigest: secretDigest(cluster.tlsServerName ?? ''),
    proxyUrlDigest: secretDigest(cluster.proxyUrl ?? ''),
    skipTlsVerify: cluster.skipTLSVerify === true,
    userNameDigest: secretDigest(user.name),
    tokenDigest: secretDigest(user.token ?? ''),
    certDataDigest: secretDigest(user.certData ?? ''),
    certFileContentDigest: secretDigest(certFile),
    keyDataDigest: secretDigest(user.keyData ?? ''),
    keyFileContentDigest: secretDigest(keyFile),
    usernameDigest: secretDigest(user.username ?? ''),
    passwordDigest: secretDigest(user.password ?? ''),
    impersonateUserDigest: secretDigest(user.impersonateUser ?? ''),
    authProviderDigest: digestApplicationDeploymentValue(user.authProvider ?? {}),
    execDigest: digestApplicationDeploymentValue(user.exec ?? {}),
  });
  const issuerMaterial = [user.token, user.password, user.keyData, keyFile]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join('\u0000');
  return {
    fingerprint,
    ...(issuerMaterial ? {
      migrationIssuerKey: createHash('sha256')
        .update('archimancy.infrastructure-migration-issuer\u0000')
        .update(nativeUid)
        .update('\u0000')
        .update(cluster.server)
        .update('\u0000')
        .update(issuerMaterial)
        .digest(),
    } : {}),
  };
}

async function readKubeconfigFile(path: string | undefined, label: string): Promise<string> {
  if (!path) return '';
  try {
    return await readFile(path, 'utf8');
  } catch (cause) {
    throw new Error(`Kubernetes ${label} file cannot be read for binding identity.`, { cause });
  }
}

/** @internal Canonical redacted binding fixture; intentionally absent from package exports. */
export async function kubeConfigFingerprintForTest(kubeConfig: KubeConfig, nativeUid: string): Promise<string> {
  return (await kubeConfigBinding(kubeConfig, nativeUid)).fingerprint;
}

function secretDigest(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function protectedContentDigest(live: Readonly<Record<string, unknown>>, header: KubernetesResourceHeader, key: Uint8Array, pvcStable = false, deletionStable = false): string {
  const metadata = record(live.metadata);
  const {
    resourceVersion: _resourceVersion,
    managedFields: _managedFields,
    creationTimestamp: _creationTimestamp,
    ...protectedMetadata
  } = metadata ?? {};
  const { status: _status, metadata: _metadata, apiVersion: _apiVersion, kind: _kind, ...body } = live;
  const operatorManagedFinalizers = header.kind === 'GatewayClass'
    ? new Set(['gateway-exists-finalizer.gateway.networking.k8s.io'])
    : header.kind === 'ClickHouseInstallation' && header.apiVersion === 'clickhouse.altinity.com/v1'
      ? new Set(['finalizer.clickhouseinstallation.altinity.com'])
      : undefined;
  const filteredMetadata = operatorManagedFinalizers && Array.isArray(protectedMetadata.finalizers)
    ? (() => {
        const remaining = protectedMetadata.finalizers.filter((value) => !operatorManagedFinalizers.has(String(value)));
        const { finalizers: _operatorFinalizers, ...rest } = protectedMetadata;
        return remaining.length > 0 ? { ...rest, finalizers: remaining } : rest;
      })()
    : protectedMetadata;
  const annotations = stringRecord(filteredMetadata.annotations);
  const gatewayDerivedAnnotations = header.kind === 'Gateway' && header.apiVersion === 'gateway.networking.k8s.io/v1'
    ? new Set(['aigateway.envoyproxy.io/gateway-config-hash'])
    : undefined;
  const metadataProjection = pvcStable || gatewayDerivedAnnotations ? {
    ...filteredMetadata,
    annotations: Object.fromEntries(Object.entries(annotations)
      .filter(([name]) => (!pvcStable || !pvcBindingAnnotations.has(name)) && !gatewayDerivedAnnotations?.has(name))),
  } : filteredMetadata;
  const { deletionTimestamp: _deletionTimestamp,
    deletionGracePeriodSeconds: _deletionGracePeriodSeconds,
    finalizers: _finalizers,
    generation: _generation, ...stableMetadata } = metadataProjection;
  const spec = record(body.spec);
  const bodyProjection = pvcStable && spec ? (() => {
    const { volumeName: _volumeName, ...stableSpec } = spec;
    return { ...body, spec: stableSpec };
  })() : body;
  // A keyed digest keeps Secret bodies and low-entropy values out of receipts.
  // client-node returns model instances for nested API fields; serialize them
  // through their public JSON representation before canonical hashing.
  return sign(key, digestApplicationDeploymentValue(JSON.parse(JSON.stringify({
    apiVersion: header.apiVersion,
    kind: header.kind,
    metadata: deletionStable ? stableMetadata : metadataProjection,
    ...bodyProjection,
  }))));
}

function resourceObservationsEquivalent(
  before: ApplicationClusterInfrastructureResourceObservation,
  after: ApplicationClusterInfrastructureResourceObservation,
): boolean {
  if (before.presence === 'present' || after.presence === 'present') {
    if (before.presence !== 'present' || after.presence !== 'present'
      || !before.protectedContentDigest || !after.protectedContentDigest) return false;
  }
  const { resourceVersion: _beforeVersion, ...prior } = before;
  const { resourceVersion: _afterVersion, ...current } = after;
  return JSON.stringify(prior) === JSON.stringify(current);
}

function resourceObservationsAdmissible(
  before: ApplicationClusterInfrastructureResourceObservation,
  after: ApplicationClusterInfrastructureResourceObservation,
): boolean {
  if (resourceObservationsEquivalent(before, after)) return true;
  if (before.kind !== 'PersistentVolumeClaim' || after.kind !== 'PersistentVolumeClaim'
    || before.presence !== 'present' || after.presence !== 'present'
    || !before.pvcStableContentDigest || before.pvcStableContentDigest !== after.pvcStableContentDigest
    || (after.pvcVolumeName === undefined) !== (after.pvcVolumeUid === undefined)
    || (after.pvcVolumeName === undefined
      && Object.keys(after.pvcBindingAnnotations ?? {}).some(name => name.startsWith('pv.kubernetes.io/')))
    || (before.pvcVolumeName !== undefined && before.pvcVolumeName !== after.pvcVolumeName)
    || (before.pvcVolumeUid !== undefined && before.pvcVolumeUid !== after.pvcVolumeUid)
    || !pvcBindingAnnotationsProgress(before.pvcBindingAnnotations, after.pvcBindingAnnotations)) return false;
  const { resourceVersion: _beforeVersion, protectedContentDigest: _beforeContent,
    pvcVolumeName: _beforeVolume, pvcVolumeUid: _beforeVolumeUid,
    pvcBindingAnnotations: _beforeAnnotations, ...prior } = before;
  const { resourceVersion: _afterVersion, protectedContentDigest: _afterContent,
    pvcVolumeName: _afterVolume, pvcVolumeUid: _afterVolumeUid,
    pvcBindingAnnotations: _afterAnnotations, ...current } = after;
  return JSON.stringify(prior) === JSON.stringify(current);
}

function pvcBindingAnnotationsProgress(
  before: Readonly<Record<string, string>> | undefined,
  after: Readonly<Record<string, string>> | undefined,
): boolean {
  const prior = before ?? {};
  const current = after ?? {};
  return Object.entries(prior).every(([name, value]) => current[name] === value)
    && Object.entries(current).every(([name, value]) =>
      pvcBindingAnnotations.has(name)
      && (prior[name] !== undefined || (name.startsWith('pv.kubernetes.io/') ? value === 'yes' : value.length > 0)));
}

function observationsEquivalent(
  before: ApplicationClusterInfrastructureDiscoveryReceipt,
  after: ApplicationClusterInfrastructureDiscoveryReceipt,
): boolean {
  return before.resources.length === after.resources.length
    && before.resources.every((resource, index) => {
      const current = after.resources[index];
      return current !== undefined && resourceObservationsEquivalent(resource, current);
    })
    && JSON.stringify(before.migration) === JSON.stringify(after.migration)
    && JSON.stringify(before.migrationAuthority) === JSON.stringify(after.migrationAuthority);
}

function observationsAdmissible(
  before: ApplicationClusterInfrastructureDiscoveryReceipt,
  after: ApplicationClusterInfrastructureDiscoveryReceipt,
  key: Uint8Array,
): boolean {
  return before.resources.length === after.resources.length
    && before.resources.every((resource, index) => {
      const current = after.resources[index];
      if (!current) return false;
      if (resourceObservationsAdmissible(resource, current)) return true;
      const pending = before.pendingDeletions?.find(transition =>
        resourceIdentityFromTransition(transition) === resourceIdentityFromObservation(resource));
      return pending !== undefined && pendingDeletionProgressAdmissible(pending, resource, current, key);
    })
    && JSON.stringify(before.migration) === JSON.stringify(after.migration)
    && JSON.stringify(before.migrationAuthority) === JSON.stringify(after.migrationAuthority);
}

function observationDeltaFields(
  before: ApplicationClusterInfrastructureDiscoveryReceipt,
  after: ApplicationClusterInfrastructureDiscoveryReceipt,
): string {
  const prior = new Map(before.resources.map(resource => [observationIdentity(resource), resource]));
  const current = new Map(after.resources.map(resource => [observationIdentity(resource), resource]));
  const changes = [...new Set([...prior.keys(), ...current.keys()])].sort().flatMap(identity => {
    const left = prior.get(identity);
    const right = current.get(identity);
    if (!left || !right) return [`${identity}: presence`];
    const fields = [...new Set([...Object.keys(left), ...Object.keys(right)])]
      .filter(field => JSON.stringify(left[field as keyof typeof left]) !== JSON.stringify(right[field as keyof typeof right]));
    if (fields.includes('pvcBindingAnnotations')) {
      const beforeAnnotations = left.pvcBindingAnnotations ?? {};
      const afterAnnotations = right.pvcBindingAnnotations ?? {};
      const changedNames = [...new Set([...Object.keys(beforeAnnotations), ...Object.keys(afterAnnotations)])]
        .filter(name => beforeAnnotations[name] !== afterAnnotations[name]).sort()
        .map(name => `${name}:${beforeAnnotations[name] === undefined ? 'added'
          : afterAnnotations[name] === undefined ? 'removed' : 'modified'}`);
      fields[fields.indexOf('pvcBindingAnnotations')] = `pvcBindingAnnotations(${changedNames.join(',')})`;
    }
    return fields.length ? [`${identity}: ${fields.join(',')}`] : [];
  });
  if (JSON.stringify(before.migration) !== JSON.stringify(after.migration)) changes.push('migration');
  if (JSON.stringify(before.migrationAuthority) !== JSON.stringify(after.migrationAuthority)) changes.push('migrationAuthority');
  return changes.slice(0, 4).join('; ') || 'signed observation';
}

function targetStateIdentity(clusterIdentity: string, nodeId: string, identity: string): string {
  return `${clusterIdentity}/state/${encodeURIComponent(nodeId)}/${encodeURIComponent(identity)}`;
}

function desiredResourceHeader(resource: Readonly<Record<string, unknown>>): KubernetesResourceHeader {
  const metadata = record(resource.metadata);
  const namespace = optionalString(metadata?.namespace);
  return {
    apiVersion: requiredString(resource.apiVersion, 'resource apiVersion'),
    kind: requiredString(resource.kind, 'resource kind'),
    metadata: {
      name: requiredString(metadata?.name, 'resource metadata.name'),
      ...(namespace ? { namespace } : {}),
    },
  };
}

function liveResourceHeader(
  resource: Readonly<Record<string, unknown>>,
  query: KubernetesResourceListQuery,
): KubernetesResourceHeader {
  const apiVersion = optionalString(resource.apiVersion);
  const kind = optionalString(resource.kind);
  const metadata = record(resource.metadata);
  const namespace = optionalString(metadata?.namespace);
  if ((apiVersion && apiVersion !== query.apiVersion)
    || (kind && kind !== query.kind)
    || (query.namespace && namespace && namespace !== query.namespace)) {
    throw new Error(`Kubernetes list item differs from queried ${query.apiVersion}/${query.kind} identity.`);
  }
  return desiredResourceHeader({
    ...resource,
    apiVersion: query.apiVersion,
    kind: query.kind,
    metadata: {
      ...metadata,
      ...(query.namespace && !namespace ? { namespace: query.namespace } : {}),
    },
  });
}

function resourceIdentity(resource: Readonly<Record<string, unknown>> | KubernetesResourceHeader): string {
  const metadata = record(resource.metadata);
  return JSON.stringify([resource.apiVersion, resource.kind, metadata?.namespace ?? '', metadata?.name]);
}

function requiredInfrastructureClass(node: ApplicationClusterInfrastructureDiscoveryRequest['node']): ApplicationDeploymentInfrastructureSemantics['class'] {
  if (node.infrastructure?.scope !== 'cluster') throw new Error('Kubernetes infrastructure node lacks typed cluster semantics.');
  return node.infrastructure.class;
}

function claimDigest(request: ApplicationClusterInfrastructureDiscoveryRequest): string {
  const { discovery: _discovery, ...claim } = request.claim;
  return digestApplicationDeploymentValue({ graphIdentity: request.graphIdentity, claim });
}

function sign(key: Uint8Array, value: unknown): string {
  return `sha256:${createHmac('sha256', key).update(JSON.stringify(value)).digest('hex')}`;
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function resourceOrder(left: ApplicationClusterInfrastructureResourceObservation, right: ApplicationClusterInfrastructureResourceObservation): number {
  return JSON.stringify([left.relationship ?? '', left.apiVersion, left.kind, left.namespace ?? '', left.name])
    .localeCompare(JSON.stringify([right.relationship ?? '', right.apiVersion, right.kind, right.namespace ?? '', right.name]));
}

function record(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : undefined;
}

function stringRecord(value: unknown): Readonly<Record<string, string>> {
  const candidate = record(value);
  return candidate && Object.values(candidate).every((item) => typeof item === 'string')
    ? candidate as Readonly<Record<string, string>>
    : {};
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be a non-empty string.`);
  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function isUnservedOrAbsentKind(error: unknown): boolean {
  if (statusCode(error) === 404) return true;
  const message = error instanceof Error ? error.message : optionalString(record(error)?.message);
  return typeof message === 'string' && /^Unrecognized API version and kind:/u.test(message);
}

function statusCode(error: unknown): number | undefined {
  const value = record(error);
  const response = record(value?.response);
  const body = record(value?.body);
  if (typeof value?.statusCode === 'number') return value.statusCode;
  if (typeof response?.statusCode === 'number') return response.statusCode;
  if (typeof body?.code === 'number') return body.code;
  if (typeof value?.message === 'string') {
    const match = /HTTP-Code:\s*(\d{3})/u.exec(value.message);
    if (match) return Number(match[1]);
  }
  return undefined;
}

/** @internal Exact read/list fixture constructor; intentionally absent from package exports. */
export function createApplicationKubernetesInfrastructureSafetyCapabilityForTest(
  options: IssueCapabilityOptions,
): ApplicationKubernetesInfrastructureSafetyCapability {
  return issueCapability(options);
}
