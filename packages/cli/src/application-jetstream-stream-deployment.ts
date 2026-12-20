import { discoverApplicationGraphWithExports } from '@archimancy/compiler';
import {
  type ApplicationJetStreamStreamConnectionBinding,
  createApplicationJetStreamStreamDeployment,
  prepareApplicationJetStreamStreamDeployment,
} from '@archimancy/deployment-alchemy/jetstream-stream';

/**
 * CLI-owned selected implementation executor. The application/runtime receives
 * only the ready stream connection; it never creates or adopts the Stream.
 */
export async function createSelectedApplicationJetStreamStreamDeployment(input: {
  readonly entrypoint: string;
  readonly compositionName?: string;
  readonly profile: string;
  readonly configuration?: Readonly<Record<string, string | undefined>>;
  readonly implementationId?: string;
  readonly connection: Omit<
    ApplicationJetStreamStreamConnectionBinding,
    'implementationId' | 'configurationDigest'
  >;
  readonly stateRoot: string;
  readonly owner?: string;
}) {
  const discovered = await discoverApplicationGraphWithExports(
    input.entrypoint,
    input.compositionName,
    {
      profile: input.profile,
      ...(input.configuration ? { configuration: input.configuration } : {}),
    },
  );
  if (!discovered.ok) {
    throw new Error(`JETSTREAM_STREAM_COMPILER_DISCOVERY_INVALID: ${discovered.error.message}`);
  }
  const plan = discovered.value.selectedImplementationPlan;
  const candidates = plan?.implementations.filter(implementation =>
    implementation.identity.provider.package === '@archimancy/archimancy'
    && implementation.identity.provider.export === 'EventLog.jetStream'
    && implementation.deploymentContributor === '@archimancy/deployment-alchemy/providers/jetstream-stream'
    && (input.implementationId === undefined || implementation.id === input.implementationId)) ?? [];
  const implementation = candidates.length === 1 ? candidates[0] : undefined;
  if (!plan || !implementation) {
    throw new Error(`JETSTREAM_STREAM_SELECTED_IMPLEMENTATION_INVALID: expected one selected application-owned Stream, found ${candidates.length}.`);
  }
  const prepared = prepareApplicationJetStreamStreamDeployment({
    discovered: discovered.value,
    implementationId: implementation.id,
    connection: {
      ...input.connection,
      implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest,
    },
  });
  return createApplicationJetStreamStreamDeployment({
    prepared,
    stateRoot: input.stateRoot,
    ...(input.owner ? { owner: input.owner } : {}),
  });
}
