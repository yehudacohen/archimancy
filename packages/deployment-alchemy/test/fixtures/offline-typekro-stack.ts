// typecast-file-boundary: offline tests read Alchemy's compiled stack records and TypeKro's encoded execution records.
// The importing test must mock alchemy/AlchemyContext and alchemy/Util/ConfigProvider (see aws-platform-incluster).
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationAwsDeploymentPlan } from '@archimancy/deployment-contract';
import type { ApplicationTypeKroPlatformComposition } from '@archimancy/deployment-typekro';
import { findProviderByType } from 'alchemy/Provider';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import { applicationAwsNativeProviders, materializeApplicationAwsNativeResources } from '../../src/aws-native-resources.js';
import { runApplicationAlchemyEffect } from '../../src/runtime.js';
import { applicationAlchemyState } from '../../src/state.js';

export interface DeclaredResource {
  readonly FQN: string;
  readonly LogicalId: string;
  readonly Type: string;
  readonly RemovalPolicy: string;
  readonly Props: Readonly<Record<string, unknown>>;
}

const roots: string[] = [];
/** Removes every state root compileStack created; call from afterEach. */
export async function removeStackRoots(): Promise<void> { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); }

// Offline only: fake credentials and an endpoint nothing listens on. The
// stack is compiled, never applied, so no AWS or Kubernetes call is made.
export async function compileStack(
  plan: ApplicationAwsDeploymentPlan,
  typeKroCompositions: Readonly<Record<string, ApplicationTypeKroPlatformComposition>>,
  providerTypes: readonly string[] = [],
): Promise<readonly DeclaredResource[]> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-platform-incluster-'));
  roots.push(root);
  const state = applicationAlchemyState({ root });
  const providers = applicationAwsNativeProviders({
    accountId: plan.accountId ?? '000000000000',
    region: plan.region,
    endpoint: 'http://127.0.0.1:9',
    environment: { AWS_ACCESS_KEY_ID: 'offline', AWS_SECRET_ACCESS_KEY: 'offline' },
  });
  const compiled = await runApplicationAlchemyEffect<{ readonly resources: Readonly<Record<string, DeclaredResource>> }>(Effect.gen(function* () {
    return yield* Stack(`offline-${plan.application}`, { providers, state } as never, Effect.gen(function* () {
      yield* materializeApplicationAwsNativeResources(plan, { environment: {}, phase: 'foundation', typeKroCompositions });
      yield* Effect.forEach(providerTypes, (type) => findProviderByType(type), { discard: true });
    }) as never);
  }).pipe(Effect.provideService(Stage, 'aws')) as never, { state, configuration: ConfigProvider.fromUnknown({}) });
  return Object.values(compiled.resources);
}

/** Decode TypeKro's canonical desired object; artifact outputs become `<output://id/name>`. */
export function decode(value: unknown): unknown {
  const node = value as { readonly kind?: string; readonly value?: unknown; readonly entries?: readonly { key: string; value: unknown }[]; readonly items?: readonly unknown[]; readonly requirementId?: string; readonly output?: string };
  if (node.kind === 'omitted') return undefined;
  if (node.kind === 'literal') return node.value;
  if (node.kind === 'object') return Object.fromEntries((node.entries ?? [])
    .map(({ key, value: entry }) => [key, decode(entry)]).filter(([, entry]) => entry !== undefined));
  if (node.kind === 'array') return (node.items ?? []).map(decode);
  if (node.kind === 'artifact-output') return `<output://${node.requirementId}/${node.output}>`;
  throw new Error(`Unexpected TypeKro plan value ${JSON.stringify(value).slice(0, 120)}`);
}

// biome-ignore lint/suspicious/noExplicitAny: decoded manifests are navigated field by field in assertions.
export function rendered(resource: DeclaredResource): Record<string, any> {
  const record = JSON.parse(String(resource.Props.artifactExecutionRecord)) as { readonly artifact: { readonly desired: unknown } };
  // biome-ignore lint/suspicious/noExplicitAny: see above.
  return decode(record.artifact.desired) as Record<string, any>;
}

export function leaves(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(leaves);
  if (value && typeof value === 'object') return Object.values(value).flatMap(leaves);
  return [];
}

