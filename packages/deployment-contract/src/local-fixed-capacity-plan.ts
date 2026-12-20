import type { JsonObject } from '@archimancy/core';
import { digestApplicationDeploymentValue, sha256Hex } from './serialization.js';
import type { ApplicationDeploymentEdge, ApplicationDeploymentInput, ApplicationDeploymentPhysicalResourceClaim,
  ApplicationExternalProviderDeploymentNode } from './types.js';

export const applicationLocalFixedCapacityBytes = 1_073_741_824;
export const applicationLocalFixedCapacitySectors = 2_097_152;

/**
 * The host backing that holds a fixed 1GiB filesystem: an APFS sparse disk image attached by hdiutil on macOS, or an
 * ext4 image file attached through a loop device on Linux (which needs mount privilege, as a container's root has).
 * The Local runtime selects the one its host provides; a backing of another kind is refused, never translated.
 */
export type ApplicationLocalFixedCapacityBackingKind = 'darwin-apfs-sparseimage-1gi' | 'linux-ext4-loop-1gi';
const imageFileByKind: Readonly<Record<ApplicationLocalFixedCapacityBackingKind, string>> = Object.freeze({
  'darwin-apfs-sparseimage-1gi': 'data.sparseimage',
  'linux-ext4-loop-1gi': 'data.ext4',
});

/** The backing kind a host platform provides (`process.platform`), or undefined when it provides none. */
export function applicationLocalFixedCapacityHostKind(platform: string): ApplicationLocalFixedCapacityBackingKind | undefined {
  return platform === 'darwin' ? 'darwin-apfs-sparseimage-1gi' : platform === 'linux' ? 'linux-ext4-loop-1gi' : undefined;
}

/** The image file name a backing kind uses inside its private root. */
export function applicationLocalFixedCapacityImageFile(kind: ApplicationLocalFixedCapacityBackingKind): string {
  const file = Object.hasOwn(imageFileByKind, kind) ? imageFileByKind[kind] : undefined;
  if (!file) invalid();
  return file;
}

/**
 * Whether Docker reaches the host's mount of this backing through the named context. The volume is a bind of the
 * host mount path: on macOS only OrbStack shares the host's mounts with its daemon; on Linux the daemon runs on the
 * same host and sees them under any context name.
 */
export function applicationLocalFixedCapacityDockerContextSupported(
  kind: ApplicationLocalFixedCapacityBackingKind, context: string,
): boolean {
  applicationLocalFixedCapacityImageFile(kind);
  return kind === 'darwin-apfs-sparseimage-1gi' ? context === 'orbstack' : typeof context === 'string' && context.length > 0;
}

/** Immutable desired allocation only. This object grants no host or Docker capability. */
export interface ApplicationLocalFixedCapacityBacking {
  readonly kind: ApplicationLocalFixedCapacityBackingKind;
  readonly capacityBytes: typeof applicationLocalFixedCapacityBytes;
  readonly sectors: typeof applicationLocalFixedCapacitySectors;
  readonly rootPath: string;
  readonly imagePath: string;
  readonly mountPath: string;
}

/** Observed backend JSON only; copied data is not an admitted image/mount capability. */
export interface ApplicationLocalFixedCapacityImageIdentity {
  readonly bindingId: string;
  readonly imagePath: string;
  readonly mountPath: string;
  readonly capacityBytes: typeof applicationLocalFixedCapacityBytes;
  readonly deletion: 'retain' | 'delete';
  readonly directoryIdentity: string;
  readonly fileIdentity: string;
  readonly imageUUID: string;
}

/** Source issuer supplies its existing private artifact root and its host's backing kind, not a new caller option. */
export function applicationLocalFixedCapacityBacking(
  sourceIssuedRoot: string, implementationId: string, kind: ApplicationLocalFixedCapacityBackingKind,
): ApplicationLocalFixedCapacityBacking {
  const root = absolutePath(sourceIssuedRoot);
  if (!implementationId.trim()) invalid();
  const file = applicationLocalFixedCapacityImageFile(kind);
  const rootPath = `${root}/fixed-capacity-${sha256Hex(implementationId)}`;
  return Object.freeze({ kind, capacityBytes: applicationLocalFixedCapacityBytes,
    sectors: applicationLocalFixedCapacitySectors, rootPath,
    imagePath: `${rootPath}/${file}`, mountPath: `${rootPath}/mount` });
}

/** Closed own-data decoder. It never reads an accessor or performs a filesystem effect. */
export function snapshotApplicationLocalFixedCapacityBacking(
  value: unknown, implementationId: string,
): ApplicationLocalFixedCapacityBacking {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== 'string')
    || keys.map(String).sort().join(',') !== 'capacityBytes,imagePath,kind,mountPath,rootPath,sectors') invalid();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of keys) {
    const descriptor = descriptors[String(key)];
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || descriptor.get || descriptor.set) invalid();
  }
  const kind = descriptors.kind?.value, capacityBytes = descriptors.capacityBytes?.value;
  const sectors = descriptors.sectors?.value;
  const rootPath = absolutePath(descriptors.rootPath?.value);
  const imagePath = absolutePath(descriptors.imagePath?.value);
  const mountPath = absolutePath(descriptors.mountPath?.value);
  if (typeof kind !== 'string' || !Object.hasOwn(imageFileByKind, kind)) invalid();
  // typecast: own key of the closed kind table, checked just above.
  const knownKind = kind as ApplicationLocalFixedCapacityBackingKind;
  if (capacityBytes !== applicationLocalFixedCapacityBytes
    || sectors !== applicationLocalFixedCapacitySectors || !implementationId.trim()
    || rootPath.slice(rootPath.lastIndexOf('/') + 1) !== `fixed-capacity-${sha256Hex(implementationId)}`
    || imagePath !== `${rootPath}/${applicationLocalFixedCapacityImageFile(knownKind)}` || mountPath !== `${rootPath}/mount`) invalid();
  return Object.freeze({ kind: knownKind, capacityBytes, sectors, rootPath, imagePath, mountPath });
}

/** API admission must call this with its actual source-issued root before effects. */
export function assertApplicationLocalFixedCapacityBackingRoot(
  value: unknown, implementationId: string, sourceIssuedRoot: string,
): ApplicationLocalFixedCapacityBacking {
  const captured = snapshotApplicationLocalFixedCapacityBacking(value, implementationId);
  const expected = applicationLocalFixedCapacityBacking(sourceIssuedRoot, implementationId, captured.kind);
  if (digestApplicationDeploymentValue(captured) !== digestApplicationDeploymentValue(expected)) invalid();
  return captured;
}

/** Bounded route requires the exact authored size; no omitted-size/default interpretation. */
export function assertApplicationLocalFixedCapacitySelection(
  desiredSize: unknown, backing: ApplicationLocalFixedCapacityBacking | undefined,
): void {
  if (desiredSize !== '1Gi' || !backing) throw new Error('LOCAL_FIXED_CAPACITY_SELECTED_BACKING_INVALID');
}

/** Adapter declaration matches the qualified named-volume bind mechanism; this is not API-owned execution qualification. */
export function applicationLocalFixedCapacityDriverOptions(
  backing: ApplicationLocalFixedCapacityBacking,
): Readonly<Record<string, string>> {
  return Object.freeze({ type: 'none', o: 'bind', device: backing.mountPath });
}

/** Pure two-node prefix; the retained image and ephemeral mount have different lifetimes. */
export function applicationLocalFixedCapacityPlan(input: {
  readonly implementationId: string; readonly context: string;
  readonly backing: ApplicationLocalFixedCapacityBacking;
  readonly provider: { readonly interface: 'EventLog' | 'ObjectStorage'; readonly implementation: string; readonly version: '1' };
  readonly deletion: 'retain' | 'delete';
}): {
  readonly nodes: readonly ApplicationExternalProviderDeploymentNode[];
  readonly edges: readonly ApplicationDeploymentEdge[];
  readonly claims: readonly ApplicationDeploymentPhysicalResourceClaim[];
  readonly volumeInputs: Readonly<Record<string, ApplicationDeploymentInput>>;
} {
  const backing = snapshotApplicationLocalFixedCapacityBacking(input.backing, input.implementationId);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(input.context)) invalid();
  const scope = { connectionDigest: digestApplicationDeploymentValue({ provider: 'alchemy/Docker', context: input.context }) };
  const configuration: JsonObject = { ...backing, context: input.context };
  const imageId = `${input.implementationId}.backing-image`, mountId = `${input.implementationId}.backing-mount`;
  const node = (id: string, resourceType: string, output: string, deletion: 'retain' | 'delete', inputs: Readonly<Record<string, ApplicationDeploymentInput>>): ApplicationExternalProviderDeploymentNode => ({
    id, kind: 'externalProvider', contractVersion: 1, source: {}, provider: input.provider,
    scope, capabilities: { strategies: ['direct'], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue(configuration), inputs,
    outputs: [{ name: output, type: output === 'imageIdentity' ? 'json' : 'string', sensitivity: 'public', persistence: 'state' }],
    lifecycle: { ownership: 'application', deletion, adoption: 'createOnly' },
    spec: { resourceType, controller: 'alchemy/Local', configuration },
  });
  const image = node(imageId, 'alchemy/Local/FixedCapacityImage', 'imageIdentity', input.deletion, {});
  const mount = node(mountId, 'alchemy/Local/FixedCapacityMount', 'mountPath', 'delete',
    { imageIdentity: { kind: 'output', nodeId: imageId, output: 'imageIdentity', sensitivity: 'public', persistence: 'state' } });
  return {
    nodes: [image, mount],
    edges: [
      { from: imageId, to: mountId, relationship: 'requiresOutput', output: 'imageIdentity' },
      { from: mountId, to: `${input.implementationId}.data`, relationship: 'requiresOutput', output: 'mountPath' },
    ],
    claims: [
      { nodeId: imageId, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Local/FixedCapacityImage', identity: backing.imagePath },
      { nodeId: mountId, connectionDigest: scope.connectionDigest, resourceType: 'alchemy/Local/FixedCapacityMount', identity: backing.mountPath },
    ],
    volumeInputs: { backingMount: { kind: 'output', nodeId: mountId, output: 'mountPath', sensitivity: 'public', persistence: 'state' } },
  };
}

function absolutePath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value === '/' || value.endsWith('/')
    || /[\r\n\0:,\\]/u.test(value) || value.includes('//')
    || value.split('/').some(part => part === '.' || part === '..')) invalid();
  return value;
}
function invalid(): never { throw new Error('LOCAL_FIXED_CAPACITY_ALLOCATION_INVALID'); }
