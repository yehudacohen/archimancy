import { isAbsolute, resolve } from 'node:path';
import { isProxy } from 'node:util/types';

/** Preservation DATA from known Alchemy contracts, never a deletion, live-use,
 * provider, lease or filesystem capability. Keep operator-local: resource
 * identities and build-context paths may be private. */
export type ApplicationArtifactKeepReference =
  | Readonly<{ kind: 'build-baseline'; baselineReference: string; artifactReference: string }>
  | Readonly<{ kind: 'local-build-context'; path: string }>
  | Readonly<{ kind: 'container-image'; reference: string }>
  | Readonly<{ kind: 'runtime-source-artifact'; path: string; digest: string }>;
export interface ApplicationArtifactStateKeep {
  readonly fqn: string;
  readonly kind: 'resource' | 'action';
  readonly resourceType: string;
  readonly instanceId?: string;
  readonly status: string;
  readonly references: readonly ApplicationArtifactKeepReference[];
  readonly coverage: 'mapped-artifact' | 'unmapped-resource' | 'incomplete-artifact';
}
export type ApplicationArtifactStateVersion = 'current' | 'previous' | 'last-successful' | 'previous-successful';
/** Serializable preservation fences are operator-private DATA. A consumer
 * must authenticate this producer and implement all descriptor/currentness
 * checks; neither these tuples nor a JSON hash grants effects or live-use proof. */
export interface ApplicationArtifactStateMemberFence {
  readonly path: string;
  readonly identity: readonly string[] | null;
  readonly sha256: string | null;
}
export type ApplicationArtifactKeepSourceFence =
  | Readonly<{ kind: 'filesystem-state'; directory: Readonly<{ path: string; identity: readonly string[] }>;
      members: readonly ApplicationArtifactStateMemberFence[];
      maximumMemberBytes: 4194304; maximumTotalBytes: 33554432 }>
  | Readonly<{ kind: 'owner-operational-journal'; epoch: number;
      records: readonly Readonly<{ key: string; revision: number | null; sha256: string | null }>[];
      ownerReadbackRequired: true }>;
export interface ApplicationAlchemyArtifactKeepManifest {
  readonly schema: 'archimancy.alchemyArtifactKeepSet/v1alpha1';
  readonly scope: Readonly<{ stack: string; stage: string }>;
  readonly snapshotDigest: string;
  readonly stateStorage: 'filesystem' | 'operational-journal';
  readonly sourceFence: ApplicationArtifactKeepSourceFence;
  readonly resources: readonly Readonly<{ fqn: string; version: ApplicationArtifactStateVersion; state: ApplicationArtifactStateKeep }>[];
  readonly missingCurrentResources: readonly string[];
  readonly coverage: 'explicit-resource-keys-only';
  readonly deletionAuthority: false;
  readonly liveUseCovered: false;
  readonly legacyArtifactsCovered: false;
}

function field(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object' || isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return undefined;
  const row = Object.getOwnPropertyDescriptor(value, key);
  return row && Object.hasOwn(row, 'value') ? row.value : undefined;
}
function resourceKind(value: unknown): boolean {
  if (!value || typeof value !== 'object' || isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  const kind = Object.getOwnPropertyDescriptor(value, 'kind');
  // Pinned Alchemy ResourceState.kind is optional; Apply omits it on normal
  // created/updated commits. An accessor/unknown/action discriminator is not
  // equivalent to an absent optional DATA property.
  return !kind || Object.hasOwn(kind, 'value') && (kind.value === undefined || kind.value === 'resource');
}
function resourceArray(value: unknown, strings = false): boolean {
  if (isProxy(value) || !Array.isArray(value)) return false;
  const length = Object.getOwnPropertyDescriptor(value, 'length')?.value;
  if (!Number.isSafeInteger(length) || length < 0 || length > 16384 || Reflect.ownKeys(value).length !== length + 1) return false;
  for (let i = 0; i < length; i++) {
    const row = Object.getOwnPropertyDescriptor(value, String(i));
    if (!row || !Object.hasOwn(row, 'value') || strings && !text(row.value)) return false;
  }
  return true;
}
function resourceShape(value: unknown): boolean {
  const providerVersion = field(value, 'providerVersion'), status = field(value, 'status');
  return resourceKind(value) && text(field(value, 'resourceType')) && text(field(value, 'fqn'))
    && text(field(value, 'logicalId')) && text(field(value, 'instanceId'))
    && typeof providerVersion === 'number' && Number.isSafeInteger(providerVersion) && providerVersion >= 0
    && typeof status === 'string' && ['creating', 'created', 'updating', 'updated', 'deleting', 'replacing', 'replaced'].includes(status)
    && resourceArray(field(value, 'downstream'), true) && resourceArray(field(value, 'bindings'));
}
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
  && value.length <= 32768 && !/[\0\r\n]/u.test(value);
const uuid = (value: unknown): value is string => typeof value === 'string'
  && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);
const immutableImage = (value: unknown): value is string => text(value)
  && /^(?:[^\s@]+@)?sha256:[a-f0-9]{64}$/u.test(value);

/** Read only explicitly owned fields of the existing build, container and native process resources.
 * Unknown resources remain preservation obligations. No recursive string/path
 * guessing, getters, proxy hooks, desired-graph adoption or negative grant. */
export function applicationArtifactStateKeep(value: unknown): ApplicationArtifactStateKeep {
  const fqn = field(value, 'fqn'), resourceType = field(value, 'resourceType'),
    instanceId = field(value, 'instanceId'), status = field(value, 'status');
  if (field(value, 'kind') === 'action' && text(fqn) && text(status) && text(field(value, 'actionType'))) {
    const actionType = field(value, 'actionType');
    if (typeof actionType !== 'string') throw new Error('APPLICATION_ARTIFACT_KEEP_STATE_INVALID');
    return Object.freeze({ kind: 'action', fqn, resourceType: actionType, status, references: Object.freeze([]), coverage: 'unmapped-resource' });
  }
  if (!resourceShape(value) || !text(fqn) || !text(resourceType) || !text(instanceId) || !text(status)) throw new Error('APPLICATION_ARTIFACT_KEEP_STATE_INVALID');
  const references: ApplicationArtifactKeepReference[] = [];
  let coverage: ApplicationArtifactStateKeep['coverage'] = 'unmapped-resource';
  const attr = field(value, 'attr'), props = field(value, 'props');
  if (resourceType === 'Archimancy.Local.ApplicationProcess') {
    const artifact = field(props, 'sourceArtifact'), path = field(artifact, 'path'), digest = field(artifact, 'digest');
    if (text(path) && isAbsolute(path) && resolve(path) === path
      && typeof digest === 'string' && /^sha256:[a-f0-9]{64}$/u.test(digest)) {
      references.push(Object.freeze({ kind: 'runtime-source-artifact', path, digest })); coverage = 'mapped-artifact';
    } else coverage = 'incomplete-artifact';
  } else if (resourceType === 'Archimancy.Build') {
    const baselineReference = field(attr, 'baselineReference'), artifactReference = field(attr, 'artifactReference');
    const artifacts = field(attr, 'artifacts');
    const published: unknown[] = [];
    if (artifacts === undefined) published.push(artifactReference);
    else if (Array.isArray(artifacts) && resourceArray(artifacts)) {
      for (let index = 0; index < artifacts.length; index++) {
        published.push(field(Object.getOwnPropertyDescriptor(artifacts, String(index))?.value, 'reference'));
      }
    }
    if (uuid(baselineReference) && uuid(artifactReference)) {
      const known = new Set([artifactReference, ...published.filter(uuid)]);
      for (const reference of known) references.push(Object.freeze({ kind: 'build-baseline', baselineReference, artifactReference: reference }));
      coverage = published[0] === artifactReference && published.every(uuid) ? 'mapped-artifact' : 'incomplete-artifact';
    } else coverage = 'incomplete-artifact';
  } else if (resourceType === 'Archimancy.ContainerArtifact') {
    const context = field(props, 'context');
    const sourceDigest = field(attr, 'sourceDigest'), deploymentNodeId = field(attr, 'deploymentNodeId');
    const images = [field(attr, 'immutableReference'), field(attr, 'publishedImmutableReference')];
    if (text(context) && isAbsolute(context) && resolve(context) === context) {
      references.push(Object.freeze({ kind: 'local-build-context', path: context }));
    }
    for (const reference of new Set(images)) {
      if (immutableImage(reference)) references.push(Object.freeze({ kind: 'container-image', reference }));
    }
    coverage = text(context) && isAbsolute(context) && resolve(context) === context
      && text(deploymentNodeId) && typeof sourceDigest === 'string' && /^sha256:[a-f0-9]{64}$/u.test(sourceDigest)
      && images.every(immutableImage) ? 'mapped-artifact' : 'incomplete-artifact';
  }
  return Object.freeze({ kind: 'resource', fqn, resourceType, instanceId, status, references: Object.freeze(references), coverage });
}

/** Existing state writer registers successful artifact outputs in its OWN
 * state-version history. Provider reconciliation success is not application
 * Ready, a live image query or permission to release an older artifact. */
export function recognizedApplicationArtifactState(value: unknown): boolean {
  const kind = field(value, 'resourceType');
  return resourceShape(value) && ['Archimancy.Build', 'Archimancy.ContainerArtifact', 'Archimancy.Local.ApplicationProcess'].includes(typeof kind === 'string' ? kind : '');
}
export function successfulApplicationArtifactState(value: unknown): boolean {
  const status = field(value, 'status');
  if (!recognizedApplicationArtifactState(value) || status !== 'created' && status !== 'updated') return false;
  return applicationArtifactStateKeep(value).coverage === 'mapped-artifact';
}


/** Distinct output-reference identity only; status/PID churn must not evict an
 * older fallback reference version. This string is private DATA, not authority. */
export function applicationArtifactReferenceIdentity(value: unknown): string {
  const row = applicationArtifactStateKeep(value);
  return JSON.stringify({ fqn: row.fqn, resourceType: row.resourceType, references: row.references });
}
