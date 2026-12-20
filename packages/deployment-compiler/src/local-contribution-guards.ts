import type { JsonObject, JsonValue } from '@archimancy/core';
import {
  type ApplicationExternalProviderDeploymentNode,
  type ApplicationLocalFixedCapacityBacking,
  digestApplicationDeploymentValue,
  snapshotApplicationLocalFixedCapacityBacking,
} from '@archimancy/deployment-contract';

const PHYSICAL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const LOCAL_CONTEXT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u;
const SHA256_DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/u;

export function isLocalJsonObject(value: JsonValue | undefined): value is JsonObject {
  return value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isLocalPhysicalName(value: unknown): value is string {
  return typeof value === 'string' && PHYSICAL_NAME_PATTERN.test(value);
}

export function isLocalContextName(value: unknown): value is string {
  return typeof value === 'string' && LOCAL_CONTEXT_PATTERN.test(value);
}

export function isLocalSha256Digest(value: unknown): value is string {
  return typeof value === 'string' && SHA256_DIGEST_PATTERN.test(value);
}

export function isLocalPort(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 65_535;
}

export function isLocalPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isLocalArtifactDirectory(
  value: unknown,
  options?: { readonly requireNormalizedSegments?: boolean; readonly disallowComma?: boolean },
): value is string {
  if (typeof value !== 'string' || !value.startsWith('/') || value === '/') return false;
  if (options?.requireNormalizedSegments && value.endsWith('/')) return false;
  const forbidden = options?.disallowComma ? /[\r\n\0:,]/u : /[\r\n\0:]/u;
  if (forbidden.test(value)) return false;
  const segments = value.split('/').slice(1);
  if (options?.requireNormalizedSegments) {
    return segments.every((part) => Boolean(part) && part !== '.' && part !== '..');
  }
  return !segments.some((part) => part === '.' || part === '..');
}

export function readLocalJsonString(value: JsonValue | undefined, errorCode: string): string {
  if (typeof value !== 'string') throw new Error(errorCode);
  return value;
}

export function readLocalJsonNumber(value: JsonValue | undefined, errorCode: string): number {
  if (typeof value !== 'number') throw new Error(errorCode);
  return value;
}

/** Snapshot and validate an optional `fixedCapacityBacking` data property on a Local allocation. */
export function snapshotLocalFixedCapacityAllocation<
  TAllocation extends {
    readonly implementationId: string;
    readonly fixedCapacityBacking?: ApplicationLocalFixedCapacityBacking;
  },
>(allocation: TAllocation, invalidErrorCode: string): Readonly<TAllocation> {
  const descriptor = Object.getOwnPropertyDescriptor(allocation, 'fixedCapacityBacking');
  if ((descriptor && (!Object.hasOwn(descriptor, 'value') || descriptor.get || descriptor.set))
    || (!descriptor && 'fixedCapacityBacking' in allocation)) {
    throw new Error(invalidErrorCode);
  }
  const candidate = descriptor?.value;
  return Object.freeze({
    ...allocation,
    ...(candidate === undefined ? {} : {
      fixedCapacityBacking: snapshotApplicationLocalFixedCapacityBacking(candidate, allocation.implementationId),
    }),
  });
}

export function localDockerScope(context: string): { readonly connectionDigest: string } {
  return { connectionDigest: digestApplicationDeploymentValue({ provider: 'alchemy/Docker', context }) };
}

export function createLocalExternalProviderNodeFactory(options: {
  readonly implementationId: string;
  readonly provider: ApplicationExternalProviderDeploymentNode['provider'];
  readonly scope: { readonly connectionDigest: string };
}) {
  return (
    suffix: string,
    resourceType: string,
    configuration: JsonObject,
    output: 'name' | 'id' | 'ready' = 'name',
    deletion: 'retain' | 'delete' = 'delete',
  ): ApplicationExternalProviderDeploymentNode => ({
    id: `${options.implementationId}.${suffix}`,
    kind: 'externalProvider',
    contractVersion: 1,
    source: {},
    provider: options.provider,
    scope: options.scope,
    capabilities: { strategies: ['direct'], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue(configuration),
    inputs: {},
    outputs: [{ name: output, type: 'string', sensitivity: 'public', persistence: 'state' }],
    lifecycle: { ownership: 'application', deletion, adoption: 'createOnly' },
    spec: {
      resourceType,
      controller: resourceType.startsWith('alchemy/Local/') ? 'alchemy/Local' : 'alchemy/Docker',
      configuration,
    },
  });
}

export function localOutputReference(
  target: ApplicationExternalProviderDeploymentNode,
  output: string,
): { readonly kind: 'output'; readonly nodeId: string; readonly output: string; readonly sensitivity: 'public'; readonly persistence: 'state' } {
  return { kind: 'output', nodeId: target.id, output, sensitivity: 'public', persistence: 'state' };
}
