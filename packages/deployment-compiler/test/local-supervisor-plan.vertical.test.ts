// typecast-file-boundary: Literal graph fixtures exercise the public local-target compiler contract.

import { app, applicationGraphFor, IndexStore } from '@archimancy/archimancy';
import { type ApplicationGraph, applicationScheduleControlIdentity } from '@archimancy/core';
import { applicationRuntimeEndpointEnvironmentName, serializeLocalSupervisorPlan, sha256Hex, validateLocalSupervisorPlan } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { applicationDeploymentGraphForImplementationPlan } from '../src/implementation-plan-graph.js';
import { compileLocalSupervisorPlan as compileLocalSupervisorPlanBase } from '../src/index.js';

type LocalPlanRequest = Parameters<typeof compileLocalSupervisorPlanBase>[0];
function compileLocalSupervisorPlan(
  request: Omit<LocalPlanRequest, 'applicationHostFrameworkCredentials'>
    & Partial<Pick<LocalPlanRequest, 'applicationHostFrameworkCredentials'>>,
) {
  return compileLocalSupervisorPlanBase({
    applicationHostFrameworkCredentials: [],
    // Plan-only fixtures: admit MiniStack's real database and cache data planes.
    allowDockerSocket: true,
    ...request,
  });
}

describe('local supervisor plan compiler', () => {
  it.each([false, true])('projects each public named external cache regardless of order=%s', reverse => {
    const application = app('qualified-local-caches');
    application.profile('local', profile => {
      for (const name of reverse ? ['second', 'first'] : ['first', 'second']) profile.provide(IndexStore.named(name),
        IndexStore.valkey({ provision: false, host: `${name}.example.test`, port: name === 'first' ? 6381 : 6382,
          authentication: { mode: 'password', secret: { apiVersion: 'v1', kind: 'Secret', name: `${name}-auth`, namespace: 'application' } } }));
    });
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected authored graph');
    const selected = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('local'));
    const providers = selected.nodes.filter(node => node.kind === 'provider' && node.interface === 'IndexStore');
    const base = applicationGraph();
    const graph = { ...base, nodes: [...base.nodes.filter(node => node.id === 'server.web' || node.id === identityProvider.id), ...providers],
      edges: providers.map(provider => ({ from: { nodeId: provider.id }, to: { nodeId: 'server.web' }, relationship: 'provides' })) } as ApplicationGraph;
    const generatedSecrets = ['first', 'second'].map(name => ({ id: `${name}-auth`, name: `${name}-auth`, namespace: 'application',
      consumers: providers.map(provider => provider.id), referenceMode: 'staticIdentity' as const,
      values: { password: { kind: 'hostEnvironment' as const, name: `${name.toUpperCase()}_PASSWORD` } } }));
    const request = { graph, target: 'aws-local', profile: 'local', projectDigest: 'sha256:project', generatedSecrets } as const;
    const plan = compileLocalSupervisorPlan(request);
    expect(plan.diagnostics).toEqual([]);
    const web = plan.resources.find(resource => resource.id === 'process:server.web');
    if (web?.kind !== 'process') throw new Error('Expected web');
    for (const provider of providers) {
      const config = provider.kind === 'provider' ? provider.config?.indexStore : undefined;
      if (!config || typeof config !== 'object' || Array.isArray(config) || !('host' in config) || !('port' in config)) throw new Error('Expected selected config');
      const suffix = sha256Hex(provider.id).slice(0, 12).toUpperCase();
      expect(web.environment).toContainEqual({ name: `ARCHIMANCY_VALKEY_HOST_${suffix}`, binding: `literal:${config.host}` });
      expect(web.environment).toContainEqual({ name: `ARCHIMANCY_VALKEY_PORT_${suffix}`, binding: `literal:${config.port}` });
      const name = config.host === 'first.example.test' ? 'FIRST_PASSWORD' : 'SECOND_PASSWORD';
      const password = plan.bindings.find(binding => binding.kind === 'hostEnvironment' && binding.sourceEnvironment === name);
      if (!password) throw new Error('Expected exact password source');
      expect(web.environment).toContainEqual({ name: `ARCHIMANCY_VALKEY_PASSWORD_${suffix}`, binding: password.id });
    }
    expect(web.environment.some(entry => entry.name === 'ARCHIMANCY_VALKEY_HOST')).toBe(false);
    expect(validateLocalSupervisorPlan(plan).valid).toBe(true);
    const missing = compileLocalSupervisorPlan({ ...request, generatedSecrets: generatedSecrets.slice(0, 1) });
    expect(missing.diagnostics).toContainEqual(expect.objectContaining({ code: 'LOCAL_PROVIDER_UNRESOLVED', message: expect.stringContaining('declared host Secret') }));
  });

  it('projects external password authority from its existing host Secret and rejects missing or conflicting sources', () => {
    const base = applicationGraph();
    const provider = { id: 'provider.index', kind: 'provider', name: 'IndexStore', stability: 'stable',
      interface: 'IndexStore', implementation: 'valkey', config: { indexStore: { kind: 'valkey', provision: false,
        host: 'selected-cache.example.test', authentication: { mode: 'password', secret: { name: 'cache-auth', namespace: 'application' }, key: 'password' } } } } as const;
    const graph = { ...base, nodes: [...base.nodes, provider], edges: [...base.edges,
      { from: { nodeId: provider.id }, to: { nodeId: 'server.web' }, relationship: 'provides' }] } as ApplicationGraph;
    const request = { graph, target: 'aws-local', profile: 'starter', projectDigest: 'sha256:project' } as const;
    const missing = compileLocalSupervisorPlan(request);
    expect(missing.diagnostics).toContainEqual(expect.objectContaining({ code: 'LOCAL_PROVIDER_UNRESOLVED', message: expect.stringContaining('declared host Secret') }));
    const generatedSecrets = [{ id: 'cache-auth', name: 'cache-auth', namespace: 'application', consumers: [provider.id],
      referenceMode: 'staticIdentity' as const, values: { password: { kind: 'hostEnvironment' as const, name: 'SELECTED_CACHE_PASSWORD' } } }];
    const plan = compileLocalSupervisorPlan({ ...request, generatedSecrets });
    expect(plan.diagnostics).toEqual([]);
    const credential = plan.bindings.find(binding => binding.kind === 'hostEnvironment');
    const web = plan.resources.find(resource => resource.id === 'process:server.web');
    if (!credential || web?.kind !== 'process') throw new Error('Expected host credential and web');
    expect(web.environment).toContainEqual({ name: 'ARCHIMANCY_VALKEY_PASSWORD', binding: credential.id });
    expect(web.environment).toContainEqual({ name: 'ARCHIMANCY_REBUILD_VALKEY_PASSWORD', binding: credential.id });
    expect(web.environment).toContainEqual({ name: 'ARCHIMANCY_VALKEY_PORT', binding: 'literal:6379' });
    expect(web.environment).toContainEqual({ name: `ARCHIMANCY_VALKEY_PASSWORD_${sha256Hex(provider.id).slice(0, 12).toUpperCase()}`, binding: credential.id });
    expect(JSON.stringify(plan)).not.toContain('credential:provider.index');
    expect(validateLocalSupervisorPlan(plan).valid).toBe(true);
    const conflict = compileLocalSupervisorPlan({ ...request, generatedSecrets, graph: { ...graph, providerBindings: [{
      requirement: 'cache', provider: { interface: 'IndexStore', nodeId: provider.id }, generatedResources: [], runtime: { env: { ARCHIMANCY_VALKEY_HOST: 'foreign-cache.example.test' } },
    }] } });
    expect(conflict.diagnostics).toContainEqual(expect.objectContaining({ code: 'LOCAL_PROVIDER_UNRESOLVED', message: expect.stringContaining('conflicts with its selected binding') }));
  });

  it('replaces cluster workflow projections with the selected local engine authority', () => {
    const base = applicationGraph();
    const graph = { ...base, nodes: [
      ...base.nodes.map(node => node.id === 'provider.database' && node.kind === 'provider' ? { ...node, interface: 'WorkflowEngine', implementation: 'hatchet', config: {} } : node),
      { id: 'workflow-worker.local', kind: 'workflowWorker', name: 'local', stability: 'stable', handlers: [], workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.database' } },
    ], providerBindings: [{ requirement: 'requirement.workflow', provider: { interface: 'WorkflowEngine', nodeId: 'provider.database' }, generatedResources: [], runtime: { env: {
      HATCHET_CLIENT_API_URL: 'http://hatchet-api.namespace.svc:8080',
      HATCHET_CLIENT_HOST_PORT: 'hatchet-engine.namespace.svc:7070',
      HATCHET_CLIENT_TLS_STRATEGY: 'tls', HATCHET_CLIENT_TOKEN: 'stale-token-canary',
      CUSTOM_WORKFLOW_SETTING: 'preserved',
    } } }] } as unknown as ApplicationGraph;
    const plan = compileLocalSupervisorPlan({ graph, target: 'aws-local', profile: 'starter', projectDigest: 'sha256:project', runtimeArtifacts: [
      { nodeId: 'workflow-worker.local', name: 'local', role: 'workflow', source: '/workspace/workflow.mjs', digest: `sha256:${'a'.repeat(64)}` },
    ] });
    const worker = plan.resources.find(({ id }) => id === 'runtime:workflow:workflow-worker.local');
    if (worker?.kind !== 'process') throw new Error('Missing workflow worker');
    for (const [name, binding] of Object.entries({
      HATCHET_CLIENT_API_URL: 'endpoint:provider.database:api',
      HATCHET_CLIENT_HOST_PORT: 'endpoint:provider.database:grpc',
      HATCHET_CLIENT_TOKEN: 'workflow:provider.database:worker-token',
      HATCHET_CLIENT_TLS_STRATEGY: 'literal:none',
      CUSTOM_WORKFLOW_SETTING: 'literal:preserved',
    })) expect(worker.environment.filter(entry => entry.name === name)).toEqual([{ name, binding }]);
    expect(JSON.stringify(worker)).not.toContain('namespace.svc');
    expect(JSON.stringify(worker)).not.toContain('stale-token-canary');
  });

  it.each([false, true])('binds schedule management only to declared consumers, missing control=%s', (missingControl) => {
    const base = applicationGraph();
    const controlId = applicationScheduleControlIdentity(base.metadata.name).nodeId;
    const graph = { ...base, nodes: [...base.nodes, {
      id: 'processor.schedules', kind: 'streamProcessor', name: 'schedules', source: { nodeId: 'stream.events' },
      applicationScheduleBindings: [{ identifier: 'Cleanup', schedule: { nodeId: 'schedule.cleanup' }, scheduler: { nodeId: 'provider.scheduler', interface: 'Scheduler' } }],
    }] } as unknown as ApplicationGraph;
    const plan = compileLocalSupervisorPlan({ graph, target: 'aws-local', profile: 'starter', projectDigest: 'sha256:project', runtimeArtifacts: [
      { nodeId: 'processor.schedules', name: 'schedules', role: 'processor', source: '/workspace/schedules.mjs', digest: `sha256:${'a'.repeat(64)}` },
      { nodeId: 'processor.unrelated', name: 'unrelated', role: 'processor', source: '/workspace/unrelated.mjs', digest: `sha256:${'b'.repeat(64)}` },
      ...(!missingControl ? [{ nodeId: controlId, name: 'control', role: 'processor' as const, source: '/workspace/control.mjs', digest: `sha256:${'c'.repeat(64)}` as const }] : []),
    ] });
    if (missingControl) {
      expect(plan.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ severity: 'error', subjectId: 'processor.schedules', message: expect.stringContaining('schedule-control runtime endpoint') })]));
      expect(validateLocalSupervisorPlan(plan).valid).toBe(false);
      return;
    }
    expect(plan.diagnostics.filter(({ severity }) => severity === 'error')).toEqual([]);
    expect(plan.resources.find(({ id }) => id === 'process:server.web')).toMatchObject({ environment: expect.arrayContaining([
      { name: 'ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT', binding: `endpoint:runtime:processor:${controlId}:http` },
    ]) });
    expect(plan.resources.find(({ id }) => id === 'runtime:processor:processor.schedules')).toMatchObject({
      environment: expect.arrayContaining([{ name: 'ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT', binding: `endpoint:runtime:processor:${controlId}:http` }]),
      dependsOn: expect.arrayContaining([`runtime:processor:${controlId}`]),
    });
    const unrelated = plan.resources.find(({ id }) => id === 'runtime:processor:processor.unrelated');
    expect(JSON.stringify(unrelated)).not.toContain('ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT');
  });

  it('rejects assigning the same workflow caller identity to separate processes', () => {
    const plan = compileLocalSupervisorPlan({
      graph: applicationGraph(), target: 'aws-local', profile: 'starter', projectDigest: 'sha256:project', localResourceAuthorityModule: '/workspace/resource-authority.mjs',
      runtimeArtifacts: [
        { nodeId: 'workflow-worker.test', name: 'workflow', role: 'workflow', source: '/workspace/workflow.mjs', digest: `sha256:${'a'.repeat(64)}`, workflowGateway: {
          endpoint: 'http://workflow:8081', namespace: 'default', callers: [
            { nodeId: 'server.web', identity: 'system:serviceaccount:default:shared' },
            { nodeId: 'processor.events', identity: 'system:serviceaccount:default:shared' },
          ],
        } },
        { nodeId: 'processor.events', name: 'events', role: 'processor', source: '/workspace/events.mjs', digest: `sha256:${'b'.repeat(64)}` },
      ],
    });
    expect(validateLocalSupervisorPlan(plan).valid).toBe(false);
    expect(plan.diagnostics.some(({ message }) => message.includes('cannot be shared by different local processes'))).toBe(true);
  });
  it('binds workflow caller credentials and endpoints only to their exact processes', () => {
    const plan = compileLocalSupervisorPlan({
      graph: applicationGraph(), target: 'aws-local', profile: 'starter', projectDigest: 'sha256:project',
      localResourceAuthorityModule: '/workspace/resource-authority.mjs',
      runtimeArtifacts: [
        { nodeId: 'workflow-worker.test', name: 'workflow', role: 'workflow', source: '/workspace/workflow.mjs', digest: `sha256:${'a'.repeat(64)}`, workflowGateway: {
          endpoint: 'http://workflow:8081', namespace: 'default', callers: [{ nodeId: 'server.web', identity: 'system:serviceaccount:default:web' }],
        } },
        { nodeId: 'processor.events', name: 'events', role: 'processor', source: '/workspace/events.mjs', digest: `sha256:${'b'.repeat(64)}` },
      ],
    });
    expect(validateLocalSupervisorPlan(plan)).toMatchObject({ valid: true });
    const caller = plan.resources.find(({ id }) => id === 'process:server.web');
    const worker = plan.resources.find(({ id }) => id === 'runtime:workflow:workflow-worker.test');
    const unrelated = plan.resources.find(({ id }) => id === 'runtime:processor:processor.events');
    if (caller?.kind !== 'process' || worker?.kind !== 'process' || unrelated?.kind !== 'process') throw new Error('Missing fixture process');
    const token = caller.environment.find(({ name }) => name === 'ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN');
    if (!token || !('binding' in token)) throw new Error('Missing caller credential binding');
    expect(token).toMatchObject({ binding: expect.stringMatching(/^credential:workflow-caller:/) });
    expect(worker.environment).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'ARCHIMANCY_LOCAL_WORKFLOW_CALLERS', template: expect.arrayContaining([expect.objectContaining({ kind: 'binding', binding: token.binding })]) }),
      { name: 'ARCHIMANCY_WORKFLOW_GATEWAY_PORT', binding: 'port:runtime:workflow:workflow-worker.test:workflow-gateway' },
    ]));
    expect(caller.environment.some(({ name }) => name === 'ARCHIMANCY_LOCAL_WORKFLOW_CALLERS')).toBe(false);
    expect(unrelated.environment.some(({ name }) => name.startsWith('ARCHIMANCY_LOCAL_WORKFLOW_'))).toBe(false);
    expect(plan.resources.find(({ id }) => id === 'runtime:local-resource-authority')).toMatchObject({ health: { kind: 'tcp' } });
  });
  it('projects an HTTP callable provider binding without following unrelated metadata', () => {
    const base = applicationGraph();
    const graph = {
      ...base,
      nodes: base.nodes.map(node => node.id === 'server.web' ? {
        ...node,
        routes: [{ functionNative: {
          providerBindings: [{ provider: { nodeId: 'provider.observability' } }],
          diagnosticMetadata: { nodeId: 'provider.database' },
        } }],
      } : node),
      edges: [],
      providerBindings: [
        { requirement: 'declared', provider: { interface: 'Observability', nodeId: 'provider.observability' },
          generatedResources: [], runtime: { env: { DECLARED_PROVIDER_SETTING: 'declared-test-value' } } },
        { requirement: 'unrelated', provider: { interface: 'TransactionalDatabase', nodeId: 'provider.database' },
          generatedResources: [], runtime: { env: { UNRELATED_CREDENTIAL_CANARY: 'unrelated-test-value' } } },
      ],
    } as unknown as ApplicationGraph;
    const plan = compileLocalSupervisorPlan({ graph, target: 'aws-local', profile: 'starter', projectDigest: 'sha256:project',
      runtimeArtifacts: [{ nodeId: 'server.web', name: 'web', role: 'http', source: '/workspace/http.mjs', digest: `sha256:${'a'.repeat(64)}` }],
    });
    expect(validateLocalSupervisorPlan(plan)).toEqual({ valid: true, diagnostics: [] });
    const worker = plan.resources.find(({ id }) => id === 'runtime:http:server.web');
    if (worker?.kind !== 'process') throw new Error('Expected the typed HTTP worker');
    expect(worker.environment).toContainEqual({ name: 'DECLARED_PROVIDER_SETTING', binding: 'literal:declared-test-value' });
    expect(JSON.stringify(worker.environment)).not.toContain('UNRELATED_CREDENTIAL_CANARY');
    expect(JSON.stringify(worker.environment)).not.toContain('credential:provider.database');
  });

  it('lowers Hatchet to a bounded local engine, database, and short-lived worker credential', () => {
    const graph = applicationGraph();
    const plan = compileLocalSupervisorPlan({
      graph: { ...graph, nodes: graph.nodes.map((node) => node.id === 'provider.database' && node.kind === 'provider' ? { ...node, interface: 'WorkflowEngine', implementation: 'hatchet', config: {} } : node) },
      target: 'aws-local',
      profile: 'starter',
      projectDigest: 'sha256:project',
    });
    expect(validateLocalSupervisorPlan(plan)).toEqual({ valid: true, diagnostics: [] });
    expect(plan.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'provider:provider.database.database', image: 'postgres:17-alpine' }),
      expect.objectContaining({
        id: 'provider:provider.database',
        image: 'ghcr.io/hatchet-dev/hatchet/hatchet-lite:v0.94.10',
        dependsOn: ['provider:provider.database.database'],
        health: { kind: 'http', path: '/api/ready', portBinding: 'endpoint:provider.database:api', timeoutMs: 120_000 },
        readyOutputs: [expect.objectContaining({ binding: 'workflow:provider.database:worker-token', command: expect.arrayContaining(['--expiresIn', '24h']) })],
      }),
    ]));
    expect(serializeLocalSupervisorPlan(plan)).not.toContain('HATCHET_CLIENT_TOKEN=');
  });

  it('treats typed HTTP servers as runtime endpoints behind one managed application host', () => {
    const base = applicationGraph();
    const secondServer = {
      ...base.nodes.find((node) => node.id === 'server.web')!,
      id: 'server.billing',
      name: 'billing',
    };
    const graph: ApplicationGraph = {
      ...base,
      nodes: [
        ...base.nodes,
        secondServer,
        {
          id: 'provider.ApplicationHost',
          kind: 'provider',
          name: 'ApplicationHost',
          stability: 'stable',
          interface: 'ApplicationHost',
          implementation: 'managed-application-host',
          config: { kind: 'managed-application-host', port: 3000 },
        },
      ],
    };

    const plan = compileLocalSupervisorPlan({
      graph,
      target: 'aws-local',
      profile: 'starter',
      projectDigest: 'sha256:project',
    });

    expect(plan.diagnostics.filter(({ severity }) => severity === 'error')).toEqual([]);
    expect(plan.resources.filter(({ kind }) => kind === 'process')).toEqual([
      expect.objectContaining({ id: 'process:provider.ApplicationHost' }),
    ]);
  });

  it('binds the managed Node host explicitly to loopback', () => {
    const base = applicationGraph();
    const hostId = 'provider.ApplicationHost';
    const graph: ApplicationGraph = {
      ...base,
      nodes: [...base.nodes.filter(node => node.id === 'server.web' || node.id === 'provider.observability'), {
        id: hostId, kind: 'provider', name: 'ApplicationHost', stability: 'stable',
        interface: 'ApplicationHost', implementation: 'managed-application-host',
        config: { kind: 'managed-application-host', port: 3000 },
      }],
      edges: [{ from: { nodeId: 'provider.observability' }, to: { nodeId: hostId }, relationship: 'provides' }],
      providerBindings: [{ requirement: 'observability', provider: { interface: 'Observability', nodeId: 'provider.observability' },
        generatedResources: [], runtime: { env: { HOST: '0.0.0.0', RETAINED_PROVIDER_SETTING: 'test-setting' } } }],
    };
    const plan = compileLocalSupervisorPlan({ graph, target: 'aws-local', profile: 'starter', projectDigest: 'sha256:project',
      webCommand: { command: 'node', args: ['/workspace/application-host.mjs'] },
    });
    expect(validateLocalSupervisorPlan(plan)).toEqual({ valid: true, diagnostics: [] });
    const host = plan.resources.find(({ id }) => id === `process:${hostId}`);
    if (host?.kind !== 'process') throw new Error('Expected the managed Node host');
    expect(host.command).toBe('node');
    expect(host.environment.filter(({ name }) => name === 'HOST')).toEqual([
      { name: 'HOST', binding: 'literal:127.0.0.1' },
    ]);
    expect(host.environment).toContainEqual({ name: 'PORT', binding: `port:${hostId}:http` });
    expect(host.environment).toContainEqual({ name: 'RETAINED_PROVIDER_SETTING', binding: 'literal:test-setting' });
  });

  it('runs CRD dispatchers behind one persistent local resource authority and wires the web host to it', () => {
    const graph = applicationGraph();
    const plan = compileLocalSupervisorPlan({
      graph,
      target: 'aws-local',
      profile: 'starter',
      projectDigest: 'sha256:project',
      projectDirectory: '/workspace/app',
      localResourceAuthorityModule: '/workspace/node_modules/@archimancy/server/dist/local-resource-authority-process.js',
      runtimeArtifacts: [{
        nodeId: 'operator.guestbook', name: 'guestbook', role: 'operator',
        source: '/workspace/app/.archimancy/operators/handler.js',
        manifest: '/workspace/app/.archimancy/operators/operator-manifest.json',
        digest: `sha256:${'a'.repeat(64)}`,
      }],
    });
    expect(validateLocalSupervisorPlan(plan)).toEqual({ valid: true, diagnostics: [] });
    expect(plan.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'runtime:local-resource-authority', kind: 'process',
        environment: expect.arrayContaining([
          { name: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN', binding: 'credential:framework:local-resource' },
          expect.objectContaining({ name: 'ARCHIMANCY_LOCAL_OPERATOR_ARTIFACTS' }),
        ]),
      }),
      expect.objectContaining({
        id: 'process:server.web',
        dependsOn: expect.arrayContaining(['runtime:local-resource-authority']),
        environment: expect.arrayContaining([
          { name: 'ARCHIMANCY_LOCAL_RESOURCE_URL', binding: 'endpoint:runtime:local-resource-authority:http' },
          { name: 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN', binding: 'credential:framework:local-resource' },
        ]),
      }),
    ]));
    expect(plan.resources.some((resource) => resource.id === 'runtime:operator:operator.guestbook')).toBe(false);
  });

  it('projects only declared host-environment credentials into the exact provider consumer', () => {
    const base = applicationGraph();
    const paymentProvider = {
      id: 'provider.payments', kind: 'provider', name: 'payments', stability: 'stable',
      interface: 'PaymentProvider', implementation: 'stripe',
    } as const;
    const graph = {
      ...base,
      nodes: [...base.nodes, paymentProvider],
      edges: [
        ...base.edges,
        { from: { nodeId: 'server.web' }, to: { nodeId: paymentProvider.id }, relationship: 'dependsOn' },
      ],
      providerRequirements: [{
        id: 'requirement.payments', interface: 'PaymentProvider', consumer: { nodeId: 'server.web' },
        provider: { interface: 'PaymentProvider', nodeId: paymentProvider.id }, required: true,
        purpose: 'payments', diagnostics: { missing: 'missing', ambiguous: 'ambiguous' },
      }],
      providerBindings: [{
        requirement: 'requirement.payments',
        provider: { interface: 'PaymentProvider', nodeId: paymentProvider.id },
        generatedResources: [],
        runtime: {
          env: { ARCHIMANCY_PAYMENT_PROVIDER_KIND: 'stripe' },
          secretEnv: {
            ARCHIMANCY_PAYMENT_API_KEY: {
              secret: { apiVersion: 'v1', kind: 'Secret', name: 'demo-payments', namespace: 'demo-system' },
              key: 'apiKey',
            },
          },
        },
      }],
    } as unknown as ApplicationGraph;
    const plan = compileLocalSupervisorPlan({
      graph,
      target: 'aws-local',
      profile: 'starter',
      projectDigest: 'sha256:project',
      installationSpec: {
        name: 'demo', profile: 'developer', providers: {
          payments: {
            secretName: 'demo-payments',
            credentialSource: { kind: 'hostEnvironment', apiKeyVariable: 'DECLARED_STRIPE_KEY' },
          },
        },
      },
      generatedSecrets: [{
        id: 'agentic-managed.payments',
        namespace: 'demo-system',
        name: 'demo-payments',
        values: {
          apiKey: { kind: 'hostEnvironment', name: 'DECLARED_STRIPE_KEY' },
        },
        consumers: [paymentProvider.id, 'server.web'],
        referenceMode: 'staticIdentity',
      }],
      runtimeArtifacts: [{ nodeId: 'processor.events', name: 'events', role: 'processor', source: '/workspace/processor.mjs', digest: `sha256:${'a'.repeat(64)}` }],
    });

    expect(validateLocalSupervisorPlan(plan)).toEqual({ valid: true, diagnostics: [] });
    const hostBinding = plan.bindings.find(({ kind }) => kind === 'hostEnvironment');
    expect(hostBinding).toMatchObject({
      owner: 'authority:host-environment',
      sensitivity: 'sensitive',
      sourceEnvironment: 'DECLARED_STRIPE_KEY',
    });
    expect(hostBinding).not.toHaveProperty('value');
    const host = plan.resources.find(({ id }) => id === 'process:server.web');
    const processor = plan.resources.find(({ id }) => id === 'runtime:processor:processor.events');
    const serializedPlan = serializeLocalSupervisorPlan(plan);
    expect(host).toMatchObject({
      kind: 'process',
      environment: expect.arrayContaining([
        { name: 'ARCHIMANCY_PAYMENT_PROVIDER_KIND', binding: 'literal:stripe' },
        { name: 'ARCHIMANCY_PAYMENT_API_KEY', binding: hostBinding?.id },
      ]),
    });
    expect(JSON.stringify(processor)).not.toContain('ARCHIMANCY_PAYMENT_API_KEY');
    expect(serializedPlan).not.toContain('a-secret-value');
  });

  it('hydrates only declared generated-runtime endpoints and orders the caller after its receiver', () => {
    const graph = applicationGraph();
    const endpointEnvironmentName = applicationRuntimeEndpointEnvironmentName('gateway.internal');
    const plan = compileLocalSupervisorPlan({
      graph,
      target: 'aws-local',
      profile: 'starter',
      projectDigest: 'sha256:project',
      runtimeArtifacts: [
        {
          nodeId: 'processor.events', name: 'events', role: 'processor', source: '/workspace/processor.mjs', digest: `sha256:${'a'.repeat(64)}`,
          runtimeEndpoints: [{ nodeId: 'gateway.internal', environmentName: endpointEnvironmentName }],
        },
        { nodeId: 'gateway.internal', name: 'internal', role: 'reactive', source: '/workspace/gateway.mjs', digest: `sha256:${'b'.repeat(64)}` },
        { nodeId: 'gateway.unrelated', name: 'unrelated', role: 'reactive', source: '/workspace/unrelated.mjs', digest: `sha256:${'c'.repeat(64)}` },
      ],
    });
    expect(validateLocalSupervisorPlan(plan)).toEqual({ valid: true, diagnostics: [] });
    const caller = plan.resources.find(({ id }) => id === 'runtime:processor:processor.events');
    expect(caller).toMatchObject({
      kind: 'process',
      dependsOn: expect.arrayContaining(['runtime:reactive:gateway.internal']),
      environment: expect.arrayContaining([{
        name: endpointEnvironmentName,
        binding: 'endpoint:runtime:reactive:gateway.internal:http',
      }]),
    });
    expect(JSON.stringify(caller)).not.toContain(applicationRuntimeEndpointEnvironmentName('gateway.unrelated'));
  });

  it('projects exact framework credentials to their declaring runtime and denies sibling credentials', () => {
    const plan = compileLocalSupervisorPlan({
      graph: applicationGraph(),
      target: 'aws-local',
      profile: 'starter',
      projectDigest: 'sha256:project',
      applicationHostFrameworkCredentials: [
        { kind: 'cursor', environmentName: 'ARCHIMANCY_CURSOR_SECRET' },
        { kind: 'context', environmentName: 'ARCHIMANCY_CONTEXT_SECRET' },
      ],
      runtimeArtifacts: [
        {
          nodeId: 'agent.writer', name: 'writer', role: 'agent', source: '/workspace/agent.mjs', digest: `sha256:${'a'.repeat(64)}`,
          frameworkCredentials: [
            { kind: 'agent-query-context', environmentName: 'ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET' },
            { kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' },
          ],
        },
        {
          nodeId: 'server.api', name: 'api', role: 'http', source: '/workspace/http.mjs', digest: `sha256:${'b'.repeat(64)}`,
          frameworkCredentials: [
            { kind: 'http-context', environmentName: 'ARCHIMANCY_HTTP_CONTEXT_SECRET' },
            { kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' },
          ],
        },
      ],
    });
    expect(validateLocalSupervisorPlan(plan)).toEqual({ valid: true, diagnostics: [] });
    const agent = plan.resources.find(({ id }) => id === 'runtime:agent:agent.writer');
    const http = plan.resources.find(({ id }) => id === 'runtime:http:server.api');
    const host = plan.resources.find(({ id }) => id === 'process:server.web');
    const serializedPlan = serializeLocalSupervisorPlan(plan);
    expect(agent).toMatchObject({
      kind: 'process',
      environment: expect.arrayContaining([
        { name: 'ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET', binding: 'credential:framework:agent-query-context' },
        { name: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET', binding: 'credential:framework:internal-operation' },
      ]),
    });
    expect(http).toMatchObject({
      kind: 'process',
      environment: expect.arrayContaining([
        { name: 'ARCHIMANCY_HTTP_CONTEXT_SECRET', binding: 'credential:framework:context' },
        { name: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET', binding: 'credential:framework:internal-operation' },
      ]),
    });
    expect(JSON.stringify(agent)).not.toContain('ARCHIMANCY_HTTP_CONTEXT_SECRET');
    expect(JSON.stringify(http)).not.toContain('ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET');
    expect(host).toMatchObject({
      kind: 'process',
      environment: expect.arrayContaining([
        { name: 'ARCHIMANCY_CURSOR_SECRET', binding: 'credential:framework:cursor' },
      ]),
    });
    expect(host).toMatchObject({ environment: expect.arrayContaining([
      { name: 'ARCHIMANCY_CONTEXT_SECRET', binding: 'credential:framework:context' },
    ]) });
    expect(plan.bindings.filter(({ id }) => id === 'credential:framework:context')).toHaveLength(1);
    expect(plan.bindings.some(({ id }) => id === 'credential:framework:http-context')).toBe(false);
    expect(JSON.stringify(host)).not.toContain('ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET');
    expect(JSON.stringify(host)).not.toContain('ARCHIMANCY_HTTP_CONTEXT_SECRET');
    expect(serializedPlan).not.toContain('task-query-context');
    expect(serializedPlan).not.toContain('task-operation-context');
  });

  it('keeps AWS-local target outputs scoped to the workload that declared the provider', () => {
    const server = applicationGraph().nodes.find((node) => node.id === 'server.web')!;
    const graph: ApplicationGraph = {
      ...applicationGraph(),
      nodes: [
        server,
        identityProvider,
        { id: 'provider.documents', kind: 'provider', name: 'documents', stability: 'stable', interface: 'ObjectStorage', implementation: 's3', config: { prefix: 'documents/' } },
        { id: 'provider.unrelated', kind: 'provider', name: 'unrelated', stability: 'stable', interface: 'ObjectStorage', implementation: 's3', config: { prefix: 'unrelated/' } },
      ],
      edges: [{ from: { nodeId: 'server.web' }, to: { nodeId: 'provider.documents' }, relationship: 'writes' }],
    };
    const plan = compileLocalSupervisorPlan({
      graph,
      target: 'aws-local',
      profile: 'starter',
      projectDigest: 'sha256:project',
    });
    expect(validateLocalSupervisorPlan(plan)).toEqual({ valid: true, diagnostics: [] });
    const host = plan.resources.find(({ id }) => id === 'process:server.web');
    expect(host?.kind).toBe('process');
    expect(plan.diagnostics).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'AWS_RUNTIME_ACCESS_UNRESOLVED' }),
    ]));
    const serialized = JSON.stringify(host);
    expect(serialized).toContain('ARCHIMANCY_OBJECT_STORAGE_BUCKET');
    expect(serialized).toContain('aws-output:provider.provider.documents:bucketName');
    expect(serialized).not.toContain('aws-output:provider.provider.unrelated:bucketName');
    expect(serialized).not.toContain('ARCHIMANCY_PROVIDER_UNRELATED_BUCKET_NAME');
  });
});

// Typed HTTP servers bind the one selected unqualified IdentityProvider.
const identityProvider = { id: 'provider.identity-provider', kind: 'provider', name: 'IdentityProvider', stability: 'stable',
  interface: 'IdentityProvider', implementation: 'identity-provider' } as const;

function applicationGraph(): ApplicationGraph {
  return {
    apiVersion: 'archimancy.appGraph/v1alpha1',
    kind: 'ApplicationGraph',
    metadata: { name: 'local-demo' },
    nodes: [
      {
        id: 'provider.database', kind: 'provider', name: 'database', stability: 'stable', interface: 'TransactionalDatabase', implementation: 'application-provider-selection',
        config: { profile: { branches: [{ variant: 'starter', implementation: 'postgres/local', config: { ignoredSecret: 'password-value' } }] } },
      },
      { id: 'provider.events', kind: 'provider', name: 'events', stability: 'stable', interface: 'EventLog', implementation: 'nats-jetstream', config: { ignoredSecret: 'secret-value' } },
      { id: 'provider.observability', kind: 'provider', name: 'observability', stability: 'stable', interface: 'Observability', implementation: 'local-otel' },
      identityProvider,
      {
        id: 'processor.events', kind: 'processor', name: 'events', stability: 'stable', handlers: [], runtime: 'node',
        deployment: { replicas: 1, concurrency: 1, maxAckPending: 16, resources: { requests: { cpu: '100m', memory: '128Mi' }, limits: { cpu: '500m', memory: '512Mi' } }, disruption: { maxUnavailable: 1 } },
        inference: 'generated', lifecycle: 'longLived', eventLog: { interface: 'EventLog', nodeId: 'provider.events' },
      },
      {
        id: 'server.web', kind: 'server', name: 'web', stability: 'stable', routes: [], resources: [], indexes: [],
        observability: {
          health: { mode: 'http', readinessPath: '/-/healthz', livenessPath: '/-/healthz' },
          logs: { format: 'json', component: 'web', failureEvents: [] },
          metrics: { mode: 'none', names: [] },
          events: [], sourceMaps: 'required', replayArtifacts: [],
          diagnosticsArtifact: { kind: 'routeDiagnostics', path: 'diagnostics.json' },
        },
      },
    ],
    edges: [
      { from: { nodeId: 'provider.events' }, to: { nodeId: 'processor.events' }, relationship: 'provides' },
      { from: { nodeId: 'provider.observability' }, to: { nodeId: 'server.web' }, relationship: 'provides' },
    ], providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
  };
}
