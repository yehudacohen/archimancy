import { app, applicationGraphFor } from '@archimancy/archimancy';
import { resolveApplicationCallableProviderRuntimeEnvironment } from '@archimancy/core';
import { applicationDeploymentGraphForImplementationPlan, compileApplicationEksProductPlan } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { neutralIdentity, neutralIdentityPlatformOutputs } from '../../deployment-compiler/test/fixtures/eks-product-spec.js';
import { AgenticPlatform, agenticProfilesWith } from '../src/profiles.js';

it('binds the existing internal Gateway and shared services in the product profile', () => {
  const fixture = neutralPlatformOutputs();
  const tenant = { product: 'entries', environment: 'staging' };
  const outputs = { ...fixture, services: { ...fixture.services,
    eventLog: { ...fixture.services.eventLog, tenants: [{
      ...tenant, credentialsPath: '/entries/staging/event-log', inboxPrefix: '_INBOX.entries.staging',
    }] },
    workflowEngine: { ...fixture.services.workflowEngine, tenants: [{ ...tenant, credentialsPath: '/entries/staging/workflow-engine' }] },
  } };
  const { bindings } = compileApplicationEksProductPlan(outputs, {
    ...tenant, databases: [{ id: 'primary' }], uses: { eventLog: 'jetstream', workflowEngine: 'hatchet' },
    objects: { bucket: 'objects-alpha' }, email: { zone: { domain: 'entries.test', hostedZoneId: 'ZNEUTRAL1' }, senderLocalPart: 'letters' },
  });
  const application = app('entries', { namespace: bindings.namespace });
  application.include(agenticProfilesWith({ platform: { bindings } }));
  const plan = application.implementationPlan('aws-platform');
  const provider = (capability: string) => plan.implementations.find(row => row.identity.capability.interface === `${capability}@v1alpha1`);
  expect(provider('HttpExposure')).toMatchObject({ lifecycle: 'external', configuration: { kind: 'gateway', hostnames: [bindings.hostname] } });
  expect(provider('AnalyticalDatabase')).toMatchObject({ configuration: { kind: 'postgres-analytics' } });
  expect(provider('Search')).toMatchObject({ configuration: { kind: 'postgres-search' } });
  expect(provider('EventLog')).toMatchObject({ configuration: { provision: false, authMode: 'credentials', inboxPrefix: '_INBOX.entries.staging' } });
  expect(provider('WorkflowEngine')).toMatchObject({ configuration: { provision: false, kind: 'hatchet' } });
  expect(provider('NotificationDelivery')).toMatchObject({ configuration: { kind: 'ses' } });
  expect(provider('ObjectStorage')).toMatchObject({ configuration: { kind: 's3' } });
  expect(provider('ActorRuntime')).toBeUndefined();
  expect(provider('AI')).toMatchObject({ configuration: { kind: 'ai-disabled' } });
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Expected the authored application graph.');
  const exposure = authored.nodes.find(node => node.kind === 'exposure');
  if (!exposure) throw new Error('Expected the shared web exposure.');
  expect(exposure).toMatchObject({
    service: 'entries-app',
    transport: { kind: 'gateway', listener: 'https', gateway: { name: 'internal' } },
  });
  expect(exposure.generatedResources?.find(({ resource }) => resource?.kind === 'HTTPRoute')?.resource).toMatchObject({
    name: 'web-route',
    namespace: bindings.namespace,
  });
  const selected = applicationDeploymentGraphForImplementationPlan(authored, plan);
  const payment = selected.nodes.find(node => node.kind === 'provider' && node.id === 'provider.payment-provider.v1alpha1.primary');
  if (payment?.kind !== 'provider') throw new Error('Expected the selected payment provider.');
  // No sender address reaches the reviewed plan's runtime bindings.
  expect(JSON.stringify(plan)).not.toContain('ARCHIMANCY_NOTIFICATION_SENDER_EMAIL');
  expect(resolveApplicationCallableProviderRuntimeEnvironment([payment], {
    target: 'kubernetes', namespace: bindings.namespace,
  })).toEqual([{
    providerId: payment.id,
    name: 'ARCHIMANCY_PAYMENT_PROVIDER_KIND',
    source: { kind: 'value', value: 'disabled' },
  }]);
});

it('selects the installed Ory connection and keeps its Kubernetes lifecycle in the product plan', () => {
  const { bindings } = compileApplicationEksProductPlan(neutralIdentityPlatformOutputs(), {
    product: 'guestbook', environment: 'staging', databases: [{ id: 'primary' }], identity: neutralIdentity,
  });
  const application = app('guestbook', { namespace: bindings.namespace });
  application.include(agenticProfilesWith({ platform: { bindings } }));
  const plan = application.implementationPlan('aws-platform');
  const identity = plan.implementations.filter(row => row.identity.capability.interface === 'IdentityProvider@v1alpha1');
  expect(identity).toHaveLength(2);
  for (const implementation of identity) {
    expect(implementation).toMatchObject({
      lifecycle: 'external',
      configuration: { runtimeEnvironment: {
        ARCHIMANCY_ORY_KRATOS_ISSUER: 'https://guestbook.staging.example.test',
        ARCHIMANCY_ORY_KRATOS_PUBLIC_URL: 'http://identity-kratos-public.guestbook-staging.svc.cluster.local:4433',
        ARCHIMANCY_ORY_KRATOS_ADMIN_URL: 'http://identity-kratos-admin.guestbook-staging.svc.cluster.local:4434',
        ARCHIMANCY_ORY_HYDRA_PUBLIC_URL: 'https://guestbook.staging.example.test',
        ARCHIMANCY_ORY_HYDRA_ADMIN_URL: 'http://identity-hydra-admin.guestbook-staging.svc.cluster.local:4445',
      } },
    });
    expect(implementation.deploymentContributor).toBeUndefined();
  }
});

it('binds explicit typed platform DI for Rivet actors and EventLog with zero implicit fallbacks', () => {
  const fixture = neutralPlatformOutputs();
  const tenant = { product: 'entries', environment: 'staging' };
  const outputs = {
    ...fixture,
    services: {
      ...fixture.services,
      eventLog: {
        ...fixture.services.eventLog,
        tenants: [{ ...tenant, credentialsPath: '/entries/staging/event-log', inboxPrefix: '_INBOX.entries.staging' }],
      },
      workflowEngine: {
        ...fixture.services.workflowEngine,
        tenants: [{ ...tenant, credentialsPath: '/entries/staging/workflow-engine' }],
      },
      rivet: {
        namespace: 'platform-rivet',
        service: 'rivet',
        port: 6420,
        pools: ['actors', 'events'],
        credentialsPath: '/example-platform/retained/rivet/admin',
        tenants: [{
          ...tenant,
          namespace: 'entries-staging',
          pools: ['actors', 'events'],
          credentialsPath: '/example-platform/retained/rivet/admin',
        }],
      },
    },
  };

  // 1. Explicit additive coexistence: JetStream EventLog + Rivet ActorRuntime.
  const coexisting = compileApplicationEksProductPlan(outputs, {
    ...tenant, databases: [{ id: 'primary' }], uses: { eventLog: 'jetstream', actorRuntime: 'rivet', workflowEngine: 'hatchet' },
  });
  const appBoth = app('entries', { namespace: coexisting.bindings.namespace });
  appBoth.include(agenticProfilesWith({ platform: { bindings: coexisting.bindings } }));
  const planBoth = appBoth.implementationPlan('aws-platform');
  expect(planBoth.implementations.find(row => row.identity.capability.interface === 'ActorRuntime@v1alpha1')).toMatchObject({
    configuration: {
      kind: 'rivet-actors',
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'entries-staging',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'entries-platform-rivet', namespace: 'entries-staging' }, key: 'token' },
    },
  });
  expect(planBoth.implementations.find(row => row.identity.capability.interface === 'EventLog@v1alpha1')).toMatchObject({
    configuration: { kind: 'nats-jetstream' },
  });

  // 2. No implicit fallback: binding only actorRuntime: 'rivet' NEVER silently binds EventLog.rivet.
  const actorsOnly = compileApplicationEksProductPlan(outputs, {
    ...tenant, databases: [{ id: 'primary' }], uses: { actorRuntime: 'rivet' },
  });
  const appActorsOnly = app('entries', { namespace: actorsOnly.bindings.namespace });
  appActorsOnly.include(agenticProfilesWith({ platform: { bindings: actorsOnly.bindings } }));
  const planActorsOnly = appActorsOnly.implementationPlan('aws-platform');
  expect(planActorsOnly.implementations.find(row => row.identity.capability.interface === 'ActorRuntime@v1alpha1')).toMatchObject({
    configuration: { kind: 'rivet-actors', namespace: 'entries-staging', pool: 'actors' },
  });
  expect(planActorsOnly.implementations.find(row => row.identity.capability.interface === 'EventLog@v1alpha1')).toBeUndefined();

  // 3. Explicit Rivet cutover: EventLog.rivet + ActorRuntime.rivet + Hatchet WorkflowEngine.
  const rivetCutover = compileApplicationEksProductPlan(outputs, {
    ...tenant, databases: [{ id: 'primary' }], uses: { eventLog: 'rivet', actorRuntime: 'rivet', workflowEngine: 'hatchet' },
  });
  const appRivet = app('entries', { namespace: rivetCutover.bindings.namespace });
  appRivet.include(agenticProfilesWith({
    platform: {
      bindings: rivetCutover.bindings,
      actorRuntime: platform => platform.rivetActors(),
      eventLog: platform => platform.rivetEventLog(),
      workflows: platform => platform.workflows(),
    },
  }));
  const planRivet = appRivet.implementationPlan('aws-platform');
  expect(planRivet.implementations.find(row => row.identity.capability.interface === 'ActorRuntime@v1alpha1')).toMatchObject({
    configuration: { kind: 'rivet-actors', namespace: 'entries-staging', pool: 'actors' },
  });
  expect(planRivet.implementations.find(row => row.identity.capability.interface === 'EventLog@v1alpha1')).toMatchObject({
    configuration: { kind: 'rivet-event-log', stream: 'ENTRIES_STAGING', pool: 'events' },
  });
  expect(planRivet.implementations.find(row => row.identity.capability.interface === 'WorkflowEngine@v1alpha1')).toMatchObject({
    configuration: { kind: 'hatchet', provision: false },
  });

  // 4. Explicit AgenticPlatform.context DI helpers fail closed on mismatched or absent bindings.
  const ctx = AgenticPlatform.context(actorsOnly.bindings, { application: 'entries', namespace: actorsOnly.bindings.namespace });
  expect(() => ctx.eventLog()).toThrow('PRODUCT_EVENT_LOG_BINDING_UNRESOLVED');
  expect(() => ctx.jetStreamEventLog()).toThrow('PRODUCT_EVENT_LOG_BINDING_UNRESOLVED');
  expect(() => ctx.rivetEventLog()).toThrow('PRODUCT_EVENT_LOG_BINDING_UNRESOLVED');
  expect(() => ctx.workflows()).toThrow('PRODUCT_WORKFLOW_ENGINE_BINDING_UNRESOLVED');
  expect(() => AgenticPlatform.rivetEventLog(coexisting.bindings)).toThrow('PRODUCT_EVENT_LOG_BINDING_UNRESOLVED');
  expect(() => AgenticPlatform.jetStreamEventLog(rivetCutover.bindings, { application: 'entries', namespace: 'entries-staging' }))
    .toThrow('PRODUCT_EVENT_LOG_BINDING_UNRESOLVED');
  const { actorRuntime: _omitted, ...rivetEventWithoutActors } = rivetCutover.bindings;
  expect(() => AgenticPlatform.rivetEventLog(rivetEventWithoutActors)).toThrow('PRODUCT_EVENT_LOG_ACTOR_RUNTIME_REQUIRED');
});

it('includes the declared CDN domain in HttpExposure gateway hostnames alongside the tenant hostname', () => {
  const { bindings } = compileApplicationEksProductPlan(neutralPlatformOutputs(), {
    product: 'entries',
    environment: 'staging',
    databases: [{ id: 'primary' }],
    cdn: {
      domain: 's1.staging.example.test',
      origin: {
        kind: 'vpc-origin',
        albArn: 'arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/net/internal-gw/0123456789abcdef',
      },
      viewerAccess: { mode: 'ip-allowlist', cidrs: ['203.0.113.10/32'] },
    },
  });
  const application = app('entries', { namespace: bindings.namespace });
  application.include(agenticProfilesWith({ platform: { bindings } }));
  const plan = application.implementationPlan('aws-platform');
  const exposure = plan.implementations.find(row => row.identity.capability.interface === 'HttpExposure@v1alpha1');
  expect(exposure).toMatchObject({
    lifecycle: 'external',
    configuration: { kind: 'gateway', hostnames: [bindings.hostname, 's1.staging.example.test'] },
  });
});
