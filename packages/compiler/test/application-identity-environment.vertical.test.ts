import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, config, Database, ApplicationHost, EventLog, IdentityProvider, Observability, WorkflowEngine } from '@archimancy/archimancy';
import { applicationDeploymentGraphForImplementationPlan, compileApplicationEksProductPlan } from '@archimancy/deployment-compiler';
import { AgenticDedicated, AgenticStarter, agenticProfilesWith } from '@archimancy/start-agentic';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { neutralIdentity, neutralIdentityPlatformOutputs } from '../../deployment-compiler/test/fixtures/eks-product-spec.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { applicationIdentityEnvironment } from '../src/application-identity-environment.js';

function graph(provision: boolean, issuer?: string) {
  const application = app('identity-connection');
  application.provide(IdentityProvider, IdentityProvider.from(async () => undefined, {
    infrastructure: {
      kind: 'ory', stack: 'platform', provision, deletionPolicy: 'retain',
      spec: {
        name: 'selected-identity', namespace: 'identity-system',
        kratos: { ...(issuer ? { publicBaseUrl: issuer } : {}) },
      },
    },
  }));
  const result = applicationGraphFor(application.composition);
  if (!result) throw new Error('Missing authored graph');
  return result;
}

describe('selected identity connection environment', () => {
  it('projects the EKS identity issuer and both internal admin connections from the selected profile', () => {
    const { bindings } = compileApplicationEksProductPlan(neutralIdentityPlatformOutputs(), {
      product: 'guestbook', environment: 'staging', databases: [{ id: 'primary' }], identity: neutralIdentity,
    });
    const application = app('guestbook', { namespace: bindings.namespace });
    application.include(agenticProfilesWith({ platform: { bindings } }));
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Missing authored identity graph');
    const selected = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('aws-platform'));
    expect(applicationIdentityEnvironment(selected)).toEqual([
      { name: 'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', value: 'http://identity-kratos-public.guestbook-staging.svc.cluster.local:4433' },
      { name: 'ARCHIMANCY_ORY_KRATOS_ADMIN_URL', value: 'http://identity-kratos-admin.guestbook-staging.svc.cluster.local:4434' },
      { name: 'ARCHIMANCY_ORY_KRATOS_ISSUER', value: 'https://guestbook.staging.example.test' },
      { name: 'ARCHIMANCY_ORY_HYDRA_PUBLIC_URL', value: 'https://guestbook.staging.example.test' },
      { name: 'ARCHIMANCY_ORY_HYDRA_ADMIN_URL', value: 'http://identity-hydra-admin.guestbook-staging.svc.cluster.local:4445' },
      { name: 'ARCHIMANCY_IDENTITY_RECOVERY_ENABLED', value: 'false' },
      { name: 'ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED', value: 'false' },
    ]);
  });

  it('projects enabled recovery and verification flags when identity courier SMTP is configured', () => {
    const { bindings } = compileApplicationEksProductPlan(neutralIdentityPlatformOutputs(), {
      product: 'guestbook',
      environment: 'staging',
      databases: [{ id: 'primary' }],
      identity: {
        ...neutralIdentity,
        courier: {
          smtp: { fromAddress: 'no-reply@example.test' },
          verification: false,
        },
      },
    });
    const application = app('guestbook', { namespace: bindings.namespace });
    application.include(agenticProfilesWith({ platform: { bindings } }));
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Missing authored identity graph');
    const selected = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('aws-platform'));
    const env = applicationIdentityEnvironment(selected);
    expect(env).toContainEqual({ name: 'ARCHIMANCY_IDENTITY_RECOVERY_ENABLED', value: 'true' });
    expect(env).toContainEqual({ name: 'ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED', value: 'false' });
  });

  it('projects the producer role for its selected machine client into the selected identity runtime', () => {
    const key = { client: 'registration-tool', revision: 1 };
    const { plan, bindings } = compileApplicationEksProductPlan(neutralIdentityPlatformOutputs(), {
      product: 'guestbook', environment: 'staging', databases: [{ id: 'primary' }], identity: neutralIdentity,
      machineIdentity: {
        grants: [{ ...key, consumer: 'guestbook', role: 'entries-editor', scopes: ['entries:register'] }],
        clients: [{ ...key, producer: 'guestbook' }],
      },
    });
    const application = app('guestbook', { namespace: bindings.namespace });
    application.include(agenticProfilesWith({ platform: { bindings } }));
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Missing authored identity graph');
    const selected = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('aws-platform'));
    expect(applicationIdentityEnvironment(selected)).toContainEqual({
      name: 'ARCHIMANCY_ORY_MACHINE_GRANTS', value: JSON.stringify(bindings.machineIdentity?.grants),
    });
    const statements = plan.resources.find(({ id }) => id === 'product.secrets-reader')?.configuration.statements;
    expect(statements).toHaveLength(2);
    expect(bindings.machineIdentity?.clients[0]?.clientId).toBe(bindings.machineIdentity?.grants[0]?.clientId);
  });

  function externalSelectedIdentity(configuration: Readonly<Record<string, string | undefined>>) {
    const application = app('external-selected-identity');
    const identity = AgenticStarter.identity({ identitySchema: '{"type":"object"}',
      issuer: config.env('NEUTRAL_IDENTITY_ISSUER'), connection: {
        publicUrl: config.env('NEUTRAL_IDENTITY_PUBLIC'), adminUrl: config.env('NEUTRAL_IDENTITY_ADMIN'),
      },
    }, { application: 'external-selected-identity', namespace: 'identity-system' });
    application.include(agenticProfilesWith({ localProviders: {
      database: Database.postgres.local(), events: EventLog.jetStream(), identity,
      workflows: WorkflowEngine.hatchet({ provision: false,
        hostPort: 'workflow.example.test:7070', apiUrl: 'https://workflow.example.test' }),
      host: ApplicationHost.managed({ name: 'external-selected-host', namespace: 'identity-system' }),
    } }));
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Missing authored external identity graph');
    const before = JSON.stringify(authored);
    const plan = application.implementationPlan('local');
    const selected = applicationDeploymentGraphForImplementationPlan(authored, plan, { configuration });
    expect(JSON.stringify(authored)).toBe(before);
    return { authored, selected, plan, identity };
  }

  const externalConfiguration = {
    NEUTRAL_IDENTITY_ISSUER: 'https://issuer.example.test',
    NEUTRAL_IDENTITY_PUBLIC: 'https://public.example.test/kratos',
    NEUTRAL_IDENTITY_ADMIN: 'https://admin.example.test/kratos',
  };

  it('projects the external selected public constructor string sources without retaining a default Ory installation', () => {
    const { authored, selected, plan, identity } = externalSelectedIdentity(externalConfiguration);
    const provider = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
    if (provider?.kind !== 'provider') throw new Error('Missing selected identity provider');
    expect(provider).toMatchObject({ config: { runtimeEnvironment: {
      ARCHIMANCY_ORY_KRATOS_ISSUER: externalConfiguration.NEUTRAL_IDENTITY_ISSUER,
      ARCHIMANCY_ORY_KRATOS_PUBLIC_URL: externalConfiguration.NEUTRAL_IDENTITY_PUBLIC,
      ARCHIMANCY_ORY_KRATOS_ADMIN_URL: externalConfiguration.NEUTRAL_IDENTITY_ADMIN,
    } } });
    expect(provider?.config).not.toHaveProperty('identityInfrastructure');
    expect(provider?.config).not.toHaveProperty('infrastructure');
    expect(identity.infrastructure).toBeUndefined();
    const authoredIdentity = authored.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
    if (authoredIdentity?.kind !== 'provider') throw new Error('Missing authored identity provider');
    expect(authoredIdentity.config).toHaveProperty('identityInfrastructure');
    expect(plan.implementations.find(node => node.identity.provider.export === 'AgenticStart.localIdentity'))
      .toMatchObject({ lifecycle: 'external' });
    expect(applicationIdentityEnvironment(selected)).toEqual([
      { name: 'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', value: externalConfiguration.NEUTRAL_IDENTITY_PUBLIC },
      { name: 'ARCHIMANCY_ORY_KRATOS_ADMIN_URL', value: externalConfiguration.NEUTRAL_IDENTITY_ADMIN },
      { name: 'ARCHIMANCY_ORY_KRATOS_ISSUER', value: externalConfiguration.NEUTRAL_IDENTITY_ISSUER },
    ]);
  });

  it.each([true, false])('refuses conflicting explicit endpoints and owned=%s identity infrastructure', provision => {
    const { selected } = externalSelectedIdentity(externalConfiguration);
    const owned = graph(provision, 'https://owned.example.test');
    const infrastructure = owned.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
    if (infrastructure?.kind !== 'provider' || !infrastructure.config?.identityInfrastructure) {
      throw new Error('Missing authored infrastructure control');
    }
    const selectedInfrastructure = infrastructure.config.identityInfrastructure;
    const ambiguous = { ...selected, nodes: selected.nodes.map(node => node.kind === 'provider'
      && node.interface === 'IdentityProvider' ? { ...node, config: { ...node.config,
        identityInfrastructure: selectedInfrastructure } } : node) };
    expect(() => applicationIdentityEnvironment(ambiguous)).toThrow(/cannot combine.*identity infrastructure/);
  });

  it('refuses missing external selected string inputs without ambient environment or endpoint defaults', () => {
    expect(() => externalSelectedIdentity({ NEUTRAL_IDENTITY_ISSUER: externalConfiguration.NEUTRAL_IDENTITY_ISSUER }))
      .toThrow(/NEUTRAL_IDENTITY_(PUBLIC|ADMIN)/);
    const { authored, plan } = externalSelectedIdentity(externalConfiguration);
    const unresolved = applicationDeploymentGraphForImplementationPlan(authored, plan);
    expect(() => applicationIdentityEnvironment(unresolved)).toThrow(/explicit.*selected typed configuration/);
  });

  it.each(['NEUTRAL_IDENTITY_ISSUER', 'NEUTRAL_IDENTITY_PUBLIC', 'NEUTRAL_IDENTITY_ADMIN'])
    ('rejects unsafe external selected endpoint %s', slot => {
      const { selected } = externalSelectedIdentity({ ...externalConfiguration, [slot]: 'http://foreign.example.test' });
      expect(() => applicationIdentityEnvironment(selected)).toThrow(/HTTPS/);
    });

  it.each([true, false])('uses the selected configuration issuer for owned=%s identity', provision => {
    const application = app('configured-identity');
    const owned = AgenticStarter.identity({
      identitySchema: '{"type":"object"}', issuer: config.env('IDENTITY_ISSUER'),
    }, { application: 'configured-identity', namespace: 'identity-system' });
    if (!owned.infrastructure) throw new Error('Missing owned identity infrastructure');
    const identity = IdentityProvider.from(owned.authenticate, {
      infrastructure: { ...owned.infrastructure, provision },
      ...(owned.handle ? { handle: owned.handle } : {}),
      ...(owned.ready ? { ready: owned.ready } : {}),
      ...(owned.authenticateOptional ? { authenticateOptional: owned.authenticateOptional } : {}),
    });
    application.provide(IdentityProvider, identity);
    application.profile('developer', profile => profile.provide(IdentityProvider, identity));
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Missing authored graph');
    const before = JSON.stringify(authored);
    const plan = application.implementationPlan('developer');
    const selected = applicationDeploymentGraphForImplementationPlan(authored, plan, {
      configuration: { IDENTITY_ISSUER: 'http://localhost:32788' },
    });
    expect(applicationIdentityEnvironment(selected)).toContainEqual({
      name: 'ARCHIMANCY_ORY_KRATOS_ISSUER', value: 'http://localhost:32788',
    });
    expect(selected.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider'))
      .toMatchObject({ config: { identityInfrastructure: { provision, spec: {
        kratos: { publicBaseUrl: 'http://localhost:32788' },
      } } } });
    expect(JSON.stringify(authored)).toBe(before);
    expect(() => applicationDeploymentGraphForImplementationPlan(authored, plan, { configuration: {} }))
      .toThrow(/IDENTITY_ISSUER/);
    const invalid = applicationDeploymentGraphForImplementationPlan(authored, plan, {
      configuration: { IDENTITY_ISSUER: 'http://identity.example.test' },
    });
    expect(() => applicationIdentityEnvironment(invalid)).toThrow(/HTTPS/);
  });

  it('projects the existing Dedicated identity issuer while preserving its Hydra binding', () => {
    const application = app('dedicated-identity');
    const identity = AgenticDedicated.identity({ issuer: 'https://dedicated.example.test' }, {
      application: 'dedicated-identity', namespace: 'identity-system',
    });
    application.provide(IdentityProvider, identity);
    application.profile('developer', profile => profile.provide(IdentityProvider, identity));
    expect(identity.infrastructure).toMatchObject({
      spec: { hydra: { issuerUrl: 'https://dedicated.example.test' }, kratos: { publicBaseUrl: 'https://dedicated.example.test' } },
    });
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Missing authored graph');
    const selected = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('developer'));
    expect(selected.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider'))
      .toMatchObject({ config: { identityInfrastructure: { provision: true, spec: {
        hydra: { issuerUrl: 'https://dedicated.example.test' }, kratos: { publicBaseUrl: 'https://dedicated.example.test' },
      } } } });
    expect(applicationIdentityEnvironment(selected)).toContainEqual({
      name: 'ARCHIMANCY_ORY_KRATOS_ISSUER', value: 'https://dedicated.example.test',
    });
  });

  it.each([true, false])('projects owned=%s typed Ory coordinates without changing lifecycle', provision => {
    const authored = graph(provision, 'https://identity.example.test');
    const before = JSON.stringify(authored);
    expect(applicationIdentityEnvironment(authored)).toEqual([
      { name: 'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', value: 'http://selected-identity-kratos-public.identity-system.svc:4433' },
      { name: 'ARCHIMANCY_ORY_KRATOS_ADMIN_URL', value: 'http://selected-identity-kratos-admin.identity-system.svc:4434' },
      { name: 'ARCHIMANCY_ORY_KRATOS_ISSUER', value: 'https://identity.example.test' },
    ]);
    expect(JSON.stringify(authored)).toBe(before);
  });

  it('diagnoses missing issuer before deployment instead of deriving identity from transport', () => {
    expect(() => applicationIdentityEnvironment(graph(true))).toThrow(/explicit.*issuer/);
  });

  it('uses the typed external issuer dependency before a compatibility literal', () => {
    const application = app('identity-source');
    application.provide(IdentityProvider, IdentityProvider.from(async () => undefined, {
      infrastructure: { kind: 'ory', stack: 'platform', provision: false, deletionPolicy: 'retain',
        spec: { name: 'source-identity', namespace: 'identity-system',
          kratos: { publicBaseUrl: 'https://compatibility.example.test' },
          dependencySources: { kratos: { publicBaseUrl: { url: { mode: 'external', url: 'https://selected.example.test' } } } },
        } },
    }));
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Missing authored graph');
    expect(applicationIdentityEnvironment(authored)).toContainEqual({
      name: 'ARCHIMANCY_ORY_KRATOS_ISSUER', value: 'https://selected.example.test',
    });
  });

  it.each([
    'http://identity.example.test', 'https://user:password@identity.example.test', 'https://identity.example.test?selector=other',
    'http://identity.example.test/${unresolved}', 'https://identity.example.test/${unresolved}',
    '${schema.spec.identity.issuer}/${schema.spec.other.issuer}', 'not-a-url',
  ])('rejects invalid issuer %s', issuer => {
    expect(() => applicationIdentityEnvironment(graph(true, issuer))).toThrow(/issuer/);
  });

  it('preserves a standalone serialized TypeKro issuer reference', () => {
    expect(applicationIdentityEnvironment(graph(true, '__KUBERNETES_REF___schema___spec.identity.issuer__'))).toContainEqual({
      name: 'ARCHIMANCY_ORY_KRATOS_ISSUER', value: '${schema.spec.identity.issuer}',
    });
  });

  it('leaves a provider without an Ory installation untouched', () => {
    const application = app('custom-identity');
    application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Missing authored graph');
    expect(applicationIdentityEnvironment(authored)).toEqual([]);
  });

  // typecast: preserve the two supported execution target literals for the emitter contract.
  it.each(['kubernetes', 'local'] as const)('projects only Kubernetes Ory bindings into the public typed HTTP workload (%s)', async executionTarget => {
    const application = app('identity-http', { namespace: 'identity-system' });
    application.provide(IdentityProvider, IdentityProvider.from(async () => undefined, {
      infrastructure: { kind: 'ory', stack: 'platform', provision: true, deletionPolicy: 'retain',
        spec: { name: 'http-identity', namespace: 'identity-system', kratos: {
          ...(executionTarget === 'kubernetes' ? { publicBaseUrl: 'https://identity.example.test' } : {}),
        } } },
    }));
    application.provide(EventLog, EventLog.jetStream({ name: 'events', namespace: 'identity-system', provision: false, servers: ['nats://events.identity-system.svc:4222'] }));
    application.provide(Observability, Observability.local());
    const rows = pgTable('identity_http_rows', { id: text('id').primaryKey() });
    const database = application.database.postgres('main', { schema: { rows } });
    application.model(rows, { name: 'Rows', database });
    application.http('identity-http').post('echo', '/echo', {
      input: type({ value: 'string' }), output: type({ value: 'string' }),
    }, async ({ input }) => input).public();
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Missing authored graph');
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-identity-http-'));
    try {
      const emitted = await emitGeneratedApplicationHttpServers({
        graph: authored, entrypoint: new URL(import.meta.url).pathname,
        outDir, executionTarget,
      });
      if (executionTarget === 'local') {
        expect(JSON.stringify(emitted[0]?.resources)).not.toContain('ARCHIMANCY_ORY_KRATOS_');
        return;
      }
      expect(emitted[0]?.resources.find(resource => resource.kind === 'Deployment')).toMatchObject({ spec: { template: { spec: {
        containers: [expect.objectContaining({ env: expect.arrayContaining([
          { name: 'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', value: 'http://http-identity-kratos-public.identity-system.svc:4433' },
          { name: 'ARCHIMANCY_ORY_KRATOS_ADMIN_URL', value: 'http://http-identity-kratos-admin.identity-system.svc:4434' },
          { name: 'ARCHIMANCY_ORY_KRATOS_ISSUER', value: 'https://identity.example.test' },
        ]) })],
      } } } });
    } finally { await rm(outDir, { recursive: true, force: true }); }
  });
});
