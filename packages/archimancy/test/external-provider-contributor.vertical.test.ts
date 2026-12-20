import { AI, AIBackend } from '@archimancy/ai';
import { describe, expect, it } from 'vitest';
import { app, Database, EventLog, IndexStore, type KubernetesApplicationBuilder, TransactionalDatabase } from '../src/index.js';

const versions = { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' };
const models = { assistant: { fallback: 'disabled' as const, backends: [AIBackend.openAICompatible('hosted', { endpoint: 'https://models.example/v1', model: 'm' })] } };
const servers = ['nats://events.example:4222'];

/** The one implementation each neutral probe profile selects. */
function only(application: KubernetesApplicationBuilder) {
  const [implementation] = application.implementationPlan('probe').implementations;
  if (!implementation) throw new Error('Missing selected implementation');
  return implementation;
}

const external = {
  'EventLog.jetStream': () => {
    const application = app('external-contributor-proof');
    application.profile('probe', profile => profile.provide(EventLog, EventLog.jetStream({ name: 'events', provision: false, servers })));
    return only(application);
  },
  'IndexStore.valkey': () => {
    const application = app('external-contributor-proof');
    application.profile('probe', profile => profile.provide(IndexStore, IndexStore.valkey({ provision: false })));
    return only(application);
  },
  'Database.postgres': () => {
    const application = app('external-contributor-proof');
    application.profile('probe', profile => profile.provide(TransactionalDatabase.named('primary'), Database.postgres({ name: 'primary', database: 'application', provision: false })));
    return only(application);
  },
  'AI.envoy': () => {
    const application = app('external-contributor-proof');
    application.profile('probe', profile => profile.provide(AI, AI.envoy({ provision: false, versions, models })));
    return only(application);
  },
};

describe('external members are readiness-only', () => {
  it.each(Object.entries(external))('%s declares lifecycle external with no deployment contributor', (_name, select) => {
    const implementation = select();
    expect(implementation.lifecycle).toBe('external');
    expect(implementation.deploymentContributor).toBeUndefined();
  });

  it('keeps the provisioned and stream-owning forms deployable by their contributors', () => {
    const provisioned = app('external-contributor-proof');
    provisioned.profile('probe', profile => profile.provide(EventLog, EventLog.jetStream({ name: 'events', provision: true })));
    expect(only(provisioned)).toMatchObject({ lifecycle: 'application', deploymentContributor: '@archimancy/deployment-compiler/providers/nats-jetstream' });
    const owning = app('external-contributor-proof');
    owning.profile('probe', profile => profile.provide(EventLog, EventLog.jetStream({ name: 'events', provision: false, streamOwnership: 'application', servers })));
    expect(only(owning)).toMatchObject({ lifecycle: 'application', deploymentContributor: '@archimancy/deployment-alchemy/providers/jetstream-stream' });
  });
});
