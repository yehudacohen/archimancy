import { digestApplicationDeploymentValue } from './serialization.js';
import type { ApplicationDeploymentEdge, ApplicationDeploymentPhysicalResourceClaim,
  ApplicationExternalProviderDeploymentNode } from './types.js';

/** Official multi-platform NATS 2.15.3-alpine manifest (2.15-alpine), resolved from Docker Hub on 2026-11-19. */
export const localNatsJetStreamImage = 'docker.io/library/nats:2.15-alpine@sha256:558394a23dd3c36f2d3a64b51865fd09908010e80a542cea5e75c2af543ed62a';

/** Literal NATS subject prefix, never a wildcard subscription. */
export function applicationJetStreamSubjectPrefixIsValid(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
    && value.split('.').every(token => token.length > 0 && !/[*>\s\0]/u.test(token));
}

/** Portable desired stream identity; carrying it does not authorize an effect. */
export interface ApplicationJetStreamDeploymentInput {
  readonly implementationId: string;
  readonly servers: readonly string[];
  readonly stream: string;
  readonly subjectPrefix: string;
  readonly retention: 'retain' | 'delete';
  readonly ownershipId: string;
}

export function applicationJetStreamDeploymentOwnershipId(input: {
  readonly implementationId: string; readonly stream: string; readonly subjectPrefix: string;
}): string {
  return `archimancy:${digestApplicationDeploymentValue(input).slice('sha256:'.length)}`;
}

/** Common structural plan for managed and injected servers; lifecycle remains with Alchemy. */
export function applicationJetStreamDeploymentPlan(input: ApplicationJetStreamDeploymentInput): {
  readonly nodes: readonly ApplicationExternalProviderDeploymentNode[];
  readonly edges: readonly ApplicationDeploymentEdge[];
  readonly physicalClaims: readonly ApplicationDeploymentPhysicalResourceClaim[];
  readonly compositionFragments: readonly [];
} {
  if (!input.implementationId.trim() || !input.ownershipId.trim()
    || !['retain', 'delete'].includes(input.retention)
    || !/^[A-Za-z0-9_-]+$/u.test(input.stream)
    || !applicationJetStreamSubjectPrefixIsValid(input.subjectPrefix)
    || !input.servers.length) throw new TypeError('JetStream deployment requires an explicit stream identity.');
  for (const server of input.servers) {
    const parsed = new URL(server);
    if (server.includes('${') || server.includes('__KUBERNETES_REF___')
      || parsed.protocol !== 'nats:' || parsed.username || parsed.password || !parsed.hostname || !parsed.port) {
      throw new TypeError('JetStream deployment requires concrete credential-free nats:// host:port endpoints.');
    }
  }
  const configuration = { servers: [...input.servers], stream: input.stream,
    subjectPrefix: input.subjectPrefix, ownershipId: input.ownershipId };
  const connectionDigest = digestApplicationDeploymentValue({ provider: 'nats-jetstream', servers: input.servers });
  const node: ApplicationExternalProviderDeploymentNode = {
    id: `${input.implementationId}.stream`, kind: 'externalProvider', contractVersion: 1, source: {},
    provider: { interface: 'EventLog', implementation: 'alchemy-jetstream-stream', version: '1' },
    scope: { connectionDigest }, capabilities: { strategies: ['direct'], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue(configuration), inputs: {},
    outputs: [{ name: 'stream', type: 'string', sensitivity: 'public', persistence: 'state' }],
    lifecycle: { ownership: 'application', deletion: input.retention, adoption: 'createOnly' },
    spec: { resourceType: 'alchemy/JetStream/Stream', controller: 'alchemy/JetStream', configuration },
  };
  return { nodes: [node], edges: [], compositionFragments: [], physicalClaims: [{
    nodeId: node.id, connectionDigest, resourceType: 'alchemy/JetStream/Stream', identity: input.stream,
  }] };
}
