import { createHash } from 'node:crypto';
import type { ApplicationImplementationPlan } from '@archimancy/core';
import { localNatsJetStreamImage, localSeaweedFsImage } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { app, EventLog, IdentityProvider, ObjectStorage, profileFragment, Scheduler } from '@archimancy/archimancy';
import {
  applicationLocalJetStreamContributor,
  applicationLocalObjectStorageContributor,
  compileApplicationImplementationExecutionRequirements,
} from '../../deployment-compiler/src/implementation-contributions.js';
import { defineEnvironments } from '../src/index.js';
import { defineLocalRuntime, deterministicLocalPorts } from '../src/local.js';

const identitySchema = JSON.stringify({ type: 'object', properties: { traits: { type: 'object' } } });

/** What these tests read from an application: the plan each registered profile resolves to. */
interface Planned { implementationPlan(profile: string): ApplicationImplementationPlan }

function implementationsOf(application: Planned, profile: string) {
  return application.implementationPlan(profile).implementations;
}

function configurationOf(application: Planned, profile: string, providerExport: string) {
  const found = implementationsOf(application, profile).find(node => node.identity.provider.export === providerExport);
  if (!found) throw new Error(`profile ${profile} selects no ${providerExport}`);
  // typecast: the tests read Local provider configuration, which is a JSON object.
  return found.configuration as Record<string, unknown>;
}

describe('Local runtime', () => {
  it('names no Docker context unless the environment sets one, so the host resolves its current context', () => {
    const neutral = app('neutral-context', { namespace: 'neutral-system' });
    defineEnvironments(neutral, {
      databases: ['main'],
      local: defineLocalRuntime({ variants: { pinned: { postgres: { context: 'neutral-daemon' } } } }),
    });
    expect(configurationOf(neutral, 'local', 'Database.postgres.local')).not.toHaveProperty('context');
    expect(configurationOf(neutral, 'local-pinned', 'Database.postgres.local')).toMatchObject({ context: 'neutral-daemon' });
  });

  it('keeps hatchet-jetstream on a plain Docker volume so it runs on every Docker context', () => {
    const neutral = app('neutral-jetstream', { namespace: 'neutral-system' });
    defineEnvironments(neutral, { databases: ['main'], local: defineLocalRuntime({ engine: 'hatchet-jetstream' }) });
    const plan = neutral.implementationPlan('local');
    const events = plan.implementations.find(node => node.identity.provider.export === 'EventLog.jetStream');
    if (!events) throw new Error('no event log selected');
    expect(events.configuration).not.toHaveProperty('storageSize');
    const eventsOnly = { ...plan, implementations: [events], dependencies: [],
      bindings: plan.bindings.filter(binding => binding.implementation === events.id) };
    const contributor = applicationLocalJetStreamContributor([{ implementationId: events.id,
      configurationDigest: events.identity.configurationDigest, context: 'neutral-daemon', image: localNatsJetStreamImage,
      containerName: 'neutral-events', volumeName: 'neutral-events-data', port: 28444 }]);
    const nodes = compileApplicationImplementationExecutionRequirements(eventsOnly, [contributor]).artifact.contributions[0]?.contribution.nodes;
    expect(nodes?.find(node => node.spec.resourceType === 'alchemy/Docker/Volume')?.spec.configuration).not.toHaveProperty('driverOpts');
  });

  it('applies ports.app to the application host and refuses port options it cannot honour', () => {
    const neutral = app('neutral-ports', { namespace: 'neutral-system' });
    const environments = defineEnvironments(neutral, {
      databases: ['main'],
      local: defineLocalRuntime({ ports: { app: 4123, postgres: 25432 } }),
    });
    expect(configurationOf(neutral, 'local', 'ApplicationHost.managed')).toMatchObject({ port: 4123 });
    expect(configurationOf(neutral, 'local', 'Database.postgres.local')).toMatchObject({ physical: { port: 25432 } });
    expect(environments.explain('local').formatText()).toContain('(name=neutral-ports-local-host, port=4123;');

    const plain = defineEnvironments(app('neutral-ports-plain', { namespace: 'neutral-system' }), {
      databases: ['main'], local: defineLocalRuntime(),
    }).explain('local');
    expect(plain.defaults.ports).toEqual({ ...deterministicLocalPorts('neutral-ports-plain', 'local'), app: 3000 });
    expect(plain.formatText()).toContain('port=3000 (default)');

    for (const port of ['engine', 's3']) {
      const refused = app(`neutral-ports-${port}`, { namespace: 'neutral-system' });
      expect(() => defineEnvironments(refused, {
        databases: ['main'],
        // typecast: JavaScript callers can still pass a removed option; it must be refused, not ignored.
        local: defineLocalRuntime({ ports: { [port]: 24000 } as never }),
      })).toThrow(`ports.${port}`);
    }
  });

  it('selects owned object storage that the Local object storage contribution accepts', () => {
    const neutral = app('neutral-objects', { namespace: 'neutral-system' });
    const environments = defineEnvironments(neutral, {
      databases: ['main'],
      local: defineLocalRuntime({ s3: { enabled: true, bucket: 'neutral-objects-bucket', prefix: 'uploads/' } }),
    });
    const plan = neutral.implementationPlan('local');
    const objects = plan.implementations.find(node => node.identity.provider.export === 'ObjectStorage.s3');
    if (!objects) throw new Error('no object storage selected');
    const contributor = applicationLocalObjectStorageContributor([{
      implementationId: objects.id, configurationDigest: objects.identity.configurationDigest, context: 'neutral-daemon',
      image: localSeaweedFsImage, containerName: 'neutral-s3', volumeName: 'neutral-s3-data', port: 28333,
      artifactDirectory: '/private/neutral/s3',
    }]);
    const objectsOnly = { ...plan, implementations: [objects], dependencies: [],
      bindings: plan.bindings.filter(binding => binding.implementation === objects.id) };
    const contribution = compileApplicationImplementationExecutionRequirements(objectsOnly, [contributor])
      .artifact.contributions[0]?.contribution;
    expect(contribution?.nodes[1]?.spec.configuration).toMatchObject({ bucket: 'neutral-objects-bucket', prefix: 'uploads/' });
    expect(environments.explain('local').pins.seaweedfs).toBe(localSeaweedFsImage);
  });

  it('lets providers and fragments replace a default binding and explains what the profile actually selects', () => {
    const neutral = app('neutral-swap', { namespace: 'neutral-system' });
    const schedules = profileFragment('neutral-swap.schedules', profile => {
      profile.provide(Scheduler, Scheduler.local());
    });
    const environments = defineEnvironments(neutral, {
      databases: ['main'],
      local: defineLocalRuntime({
        fragments: [schedules],
        providers: profile => {
          profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-swap-events', namespace: 'neutral-system' }));
          profile.provide(ObjectStorage, ObjectStorage.s3({
            name: 'neutral-swap-objects', bucket: 'neutral-swap-objects', region: 'us-east-1', forcePathStyle: true,
            ownership: 'direct-provisioned',
            credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-swap-objects', namespace: 'neutral-system' },
            provisioning: { kind: 'local-s3', enabled: true },
          }));
        },
      }),
    });
    const selected = implementationsOf(neutral, 'local').map(node => node.identity.provider.export);
    expect(selected).toContain('EventLog.jetStream');
    expect(selected).not.toContain('EventLog.rivet');

    const providers = environments.explain('local').providers;
    expect(providers).toContainEqual(expect.objectContaining({ token: 'EventLog', kind: 'EventLog.jetStream' }));
    expect(providers).toContainEqual(expect.objectContaining({ token: 'ObjectStorage', kind: 'ObjectStorage.s3' }));
    expect(providers).toContainEqual(expect.objectContaining({ token: 'Scheduler', kind: 'Scheduler.local' }));
    expect(providers.filter(entry => entry.token === 'EventLog')).toHaveLength(1);
  });

  it('explains the identity Local selects, not the one other environments use', () => {
    const neutral = app('neutral-identity', { namespace: 'neutral-system' });
    const environments = defineEnvironments(neutral, {
      databases: ['main'],
      identity: { schema: identitySchema, provider: 'ory' },
      local: defineLocalRuntime(),
    });
    const explanation = environments.explain('local');
    expect(explanation.identity?.provider).toBe('deterministic');
    expect(explanation.providers).toContainEqual(expect.objectContaining({ token: 'IdentityProvider', kind: 'IdentityProvider.deterministic' }));
    expect(explanation.formatText()).not.toContain('ory');
  });

  it('names the identity constructor an environment provides, without changing implementation identity', () => {
    const build = (identity: ReturnType<typeof IdentityProvider.from> | ReturnType<typeof IdentityProvider.fromEvidence>) => {
      const neutral = app('neutral-identity-ctor', { namespace: 'neutral-system' });
      const environments = defineEnvironments(neutral, {
        databases: ['main'],
        local: defineLocalRuntime({ providers: profile => { profile.provide(IdentityProvider, identity); } }),
      });
      return { neutral, environments };
    };
    const deterministic = build(IdentityProvider.deterministic({ mode: 'starter', application: 'neutral-identity-ctor', subject: 'neutral-subject', catalogRevision: 'catalog-1', authorityRevision: 'authority-1' }));
    // The label is display only: the plan node keeps the shared recorded export and carries no label.
    const node = implementationsOf(deterministic.neutral, 'local').find(candidate => candidate.identity.provider.export === 'IdentityProvider.from');
    expect(node?.identity.provider.export).toBe('IdentityProvider.from');
    expect(JSON.stringify(deterministic.neutral.implementationPlan('local'))).not.toContain('"display"');
    // Pin the Archimancy identity and plan independently of the display label.
    expect(node?.identity.canonical.id).toBe('archimancy://applications/neutral-identity-ctor/providers/25%3AIdentityProvider%40v1alpha1%7C126%3A7%3Abinding%7C25%3AIdentityProvider%40v1alpha1%7C22%3A%40archimancy%2Farchimancy%7C21%3AIdentityProvider.from%7C33%3AIdentityProvider%40v1alpha1%3Adefault');
    expect(createHash('sha256').update(JSON.stringify(deterministic.neutral.implementationPlan('local'))).digest('hex'))
      .toBe('9a5e3a7e96b23c3d0a9407ffdae86b41db6ebc0591ce2bf079c5060183899cbc');
    const providers = deterministic.environments.explain('local').providers;
    expect(providers).toContainEqual({ token: 'IdentityProvider', kind: 'IdentityProvider.deterministic', detail: 'every request is neutral-subject' });
    expect(deterministic.environments.explain('local').formatText()).toContain('IdentityProvider -> IdentityProvider.deterministic');

    const evidence = build(IdentityProvider.fromEvidence(() => undefined));
    expect(evidence.environments.explain('local').providers).toContainEqual(expect.objectContaining({ token: 'IdentityProvider', kind: 'IdentityProvider.fromEvidence' }));

    const handWritten = build(IdentityProvider.from(() => undefined));
    expect(handWritten.environments.explain('local').providers).toContainEqual(expect.objectContaining({ token: 'IdentityProvider', kind: 'IdentityProvider.from' }));

  });

  it('keeps deterministic database ports inside the documented range', () => {
    for (let index = 0; index < 2000; index++) {
      const { postgres } = deterministicLocalPorts(`neutral-${index}`, 'local');
      expect(postgres).toBeGreaterThanOrEqual(21_001);
      expect(postgres).toBeLessThanOrEqual(29_491);
    }
  });
});
