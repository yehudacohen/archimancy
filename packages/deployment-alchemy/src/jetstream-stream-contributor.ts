import type { ApplicationImplementationPhysicalContributor } from '@archimancy/deployment-compiler/implementation-contributions';
import {
  applicationJetStreamStreamOwnershipId,
  applicationJetStreamStreamResourcePlan,
} from './jetstream-stream.js';

export interface ApplicationJetStreamStreamContributionBinding {
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly servers: readonly string[];
}

/**
 * Reviewed contributor for an application-owned Stream on an injected server.
 * Optional physical bindings may replace only the server connection data; the
 * selected implementation remains the authority for lifecycle and stream shape.
 */
export function applicationJetStreamStreamContributor(
  bindings: readonly ApplicationJetStreamStreamContributionBinding[] = [],
): ApplicationImplementationPhysicalContributor {
  const captured = new Map<string, ApplicationJetStreamStreamContributionBinding>();
  for (const binding of bindings) {
    if (captured.has(binding.implementationId)) {
      throw new Error('JETSTREAM_STREAM_CONNECTION_BINDING_DUPLICATE');
    }
    captured.set(binding.implementationId, structuredClone(binding));
  }
  return {
    id: '@archimancy/deployment-alchemy/providers/jetstream-stream',
    providers: [{
      package: '@archimancy/archimancy',
      export: 'EventLog.jetStream',
      version: '0.1.0',
    }],
    contribute(implementation, dependencies) {
      const config = implementation.configuration;
      const binding = captured.get(implementation.id);
      if (dependencies.length
        || implementation.lifecycle !== 'application'
        || !isObject(config)
        || config.provision !== false
        || config.streamOwnership !== 'application'
        || (binding && binding.configurationDigest !== implementation.identity.configurationDigest)) {
        throw new Error(`JETSTREAM_STREAM_CONTRIBUTION_INVALID: ${implementation.id}`);
      }
      const selectedServers = binding?.servers ?? config.servers;
      if (!Array.isArray(selectedServers)
        || !selectedServers.every(server => typeof server === 'string')) {
        throw new Error(`JETSTREAM_STREAM_CONNECTION_BINDING_INVALID: ${implementation.id}`);
      }
      const stream = typeof config.stream === 'string' ? config.stream : 'ARCHIMANCY_EVENTS';
      const subjectPrefix = typeof config.subjectPrefix === 'string'
        ? config.subjectPrefix
        : 'archimancy';
      return applicationJetStreamStreamResourcePlan({
        implementationId: implementation.id,
        servers: selectedServers,
        stream,
        subjectPrefix,
        retention: config.streamRetentionPolicy === 'delete' ? 'delete' : 'retain',
        ownershipId: applicationJetStreamStreamOwnershipId({
          implementationId: implementation.id,
          stream,
          subjectPrefix,
        }),
      });
    },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
