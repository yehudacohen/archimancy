import { types } from 'node:util';

/** Observed command outcomes only: never a lease, absence proof or cleanup grant. */
export type ApplicationContainerArtifactBuildCleanupObservation =
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{
      status: 'observed';
      registrySession: 'not-returned' | 'completed' | 'uncertain';
      metadataFiles: 'completed' | 'uncertain';
      builder?: Readonly<{
        name: string;
        nodeName: string;
        driver: 'docker-container';
        creation: 'completed' | 'uncertain';
        identity: 'observed' | 'incomplete';
        dockerContext?: string;
        daemonId?: string;
        container?: Readonly<{ id: string; name: string; stateVolumeName: string }>;
        stateVolume?: Readonly<{ name: string; driver: string; scope: string; createdAt: string }>;
        removal: 'command-succeeded' | 'uncertain' | 'not-attempted';
        removalIssue?: 'creation-unconfirmed' | 'daemon-changed' | 'daemon-unavailable' | 'command-failed';
      }>;
    }>;

const unavailable: ApplicationContainerArtifactBuildCleanupObservation = Object.freeze({ status: 'unavailable' });

function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)) throw new Error('shape');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new Error('shape');
  const result: Record<string, unknown> = {};
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length > keys.length) throw new Error('shape');
  for (const key of ownKeys) {
    if (typeof key !== 'string' || !keys.includes(key)) throw new Error('shape');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) throw new Error('shape');
    result[key] = descriptor.value;
  }
  return result;
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,255}$/u.test(value)) throw new Error('shape');
  return value;
}

/** Docker's observed name includes its leading slash. This exception belongs
 * only to this exact producer field, never to generic identifiers or paths. */
function dockerContainerName(value: unknown, nodeName: string): string {
  if (typeof value !== 'string' || value !== `/buildx_buildkit_${nodeName}`) throw new Error('shape');
  return value;
}

function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  for (const item of choices) if (value === item) return item;
  throw new Error('shape');
}

function builder(value: unknown) {
  const item = record(value, ['name', 'nodeName', 'driver', 'creation', 'identity',
    'dockerContext', 'daemonId', 'container', 'stateVolume', 'removal', 'removalIssue']);
  const nodeName = identifier(item.nodeName);
  const container = item.container === undefined ? undefined : record(item.container, ['id', 'name', 'stateVolumeName']);
  const volume = item.stateVolume === undefined ? undefined : record(item.stateVolume, ['name', 'driver', 'scope', 'createdAt']);
  if (container && (typeof container.id !== 'string' || !/^[a-f0-9]{64}$/u.test(container.id))) throw new Error('shape');
  if (volume && (typeof volume.createdAt !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u.test(volume.createdAt)
    || !Number.isFinite(Date.parse(volume.createdAt)))) throw new Error('shape');
  const identity = choice(item.identity, ['observed', 'incomplete']);
  if (container && volume && container.stateVolumeName !== volume.name) throw new Error('shape');
  if (identity === 'observed' && (item.daemonId === undefined || !container || !volume)) throw new Error('shape');
  return Object.freeze({
    name: identifier(item.name),
    nodeName,
    driver: choice(item.driver, ['docker-container']),
    creation: choice(item.creation, ['completed', 'uncertain']),
    identity,
    ...(item.dockerContext === undefined ? {} : { dockerContext: identifier(item.dockerContext) }),
    ...(item.daemonId === undefined ? {} : { daemonId: identifier(item.daemonId) }),
    ...(container ? { container: Object.freeze({ id: String(container.id),
      name: dockerContainerName(container.name, nodeName), stateVolumeName: identifier(container.stateVolumeName) }) } : {}),
    ...(volume ? { stateVolume: Object.freeze({ name: identifier(volume.name),
      driver: identifier(volume.driver), scope: identifier(volume.scope), createdAt: String(volume.createdAt) }) } : {}),
    removal: choice(item.removal, ['command-succeeded', 'uncertain', 'not-attempted']),
    ...(item.removalIssue === undefined ? {} : { removalIssue: choice(item.removalIssue,
      ['creation-unconfirmed', 'daemon-changed', 'daemon-unavailable', 'command-failed']) }),
  });
}

/** Missing legacy metadata stays absent. Unknown future/malformed metadata is
 * explicitly unavailable; it cannot fail an otherwise successful image build.
 * Accessors, proxies, raw diagnostics, environment/configuration and unknown
 * fields are never read or copied into the retained observation. */
function cleanup(result: unknown): ApplicationContainerArtifactBuildCleanupObservation | undefined {
  try {
    if (!result || typeof result !== 'object' || types.isProxy(result)) return unavailable;
    const descriptor = Object.getOwnPropertyDescriptor(result, 'cleanup');
    if (!descriptor) return undefined;
    if (!('value' in descriptor)) return unavailable;
    if (descriptor.value === undefined) return undefined;
    const item = record(descriptor.value, ['builder', 'registrySession', 'metadataFiles']);
    return Object.freeze({
      status: 'observed',
      registrySession: choice(item.registrySession, ['not-returned', 'completed', 'uncertain']),
      metadataFiles: choice(item.metadataFiles, ['completed', 'uncertain']),
      ...(item.builder === undefined ? {} : { builder: builder(item.builder) }),
    });
  } catch {
    return unavailable;
  }
}

/** The ordinary TypeKro-success mapper. No TypeKro module, Docker, registry,
 * application graph or cleanup operation is loaded by this pure projection. */
export function mapApplicationContainerArtifactBuildResult(
  identity: { readonly deploymentNodeId: string; readonly sourceDigest: string },
  built: {
    readonly imageUri: string;
    readonly taggedImageUri: string;
    readonly repository: string;
    readonly tag: string;
    readonly digest?: string;
    readonly pushed: boolean;
    readonly platforms: readonly string[];
  },
) {
  const buildCleanup = cleanup(built);
  return {
    deploymentNodeId: identity.deploymentNodeId,
    sourceDigest: identity.sourceDigest,
    immutableReference: built.imageUri,
    taggedReference: built.taggedImageUri,
    repository: built.repository,
    tag: built.tag,
    ...(built.digest ? { digest: built.digest } : {}),
    pushed: built.pushed,
    platforms: built.platforms,
    ...(buildCleanup ? { buildCleanup } : {}),
  };
}
