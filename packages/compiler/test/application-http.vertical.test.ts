// typecast-file-boundary: compiler tests inspect emitted JSON manifests and
// Kubernetes resources after checking their artifact and kind discriminants.

import { generatedProgramSource } from './fixtures/generated-program-source.js';
import { createHash } from 'node:crypto';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import {
  app,
  applicationGraphFor,
  EventLog,
  IdentityProvider,
  ObjectStorage,
  Observability,
  WorkflowEngine,
  WorkflowGateway,
  workflow,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { ApplicationCommandAdmissionConflictError, ApplicationTaskOperationAuthorityError, ApplicationTaskOperationFailedError, ApplicationTaskOperationRejectedError, createApplicationTaskOperationRuntime, isApplicationTaskOperationAuthorityError, isApplicationTaskOperationFailedError } from '@archimancy/archimancy/task-operation-runtime';
import {
  type ApplicationGraph,
  canonicalJsonV1String,
  deriveApplicationGraphFoundation,
  ApplicationRequestError,
  applicationRequestErrorResponse,
  isApplicationWebhookResponseHeaderValue,
} from '@archimancy/core';
import { ApplicationAuthenticationRejectedError, isApplicationAuthenticationRejectedError } from '@archimancy/core/admission';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, it } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationProviderConsumerWorkloads } from '../src/application-deployment-graph.js';
import {
  applicationHttpProfileEnvironment,
  applicationHttpQueryGateways,
  emitGeneratedApplicationHttpServers,
} from '../src/application-http/index.js';
import { applicationGraphJsonStringArray } from '../src/application-installation-values.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { applicationServerNamespace } from '../src/application-server-namespace.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

const directories: string[] = [];
const compilerTestEntrypoint = new URL('./application-http.vertical.test.ts', import.meta.url).pathname;

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })),
  );
});

describe('generated function-native HTTP worker', () => {
  it('keeps identical generated HTTP code across output roots while binding the declared application identity', async () => {
    const graphFor = (name: string) => {
      const application = app(name, { namespace: 'neutral-output-reuse' });
      application.provide(IdentityProvider, IdentityProvider.deterministic({
        mode: 'starter', application: name, subject: 'reader', audience: [name],
        catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
      }));
      const rows = pgTable('neutral_echo_rows', { id: text('id').primaryKey() });
      const database = application.database.postgres('main', { schema: { rows } });
      application.model(rows, { name: 'EchoRow', database });
      application.http('echo').post('echo', '/echo', {
        input: type({ value: 'string' }), output: type({ value: 'string' }),
      }, async ({ input }) => input).public();
      const graph = applicationGraphFor(application.composition);
      if (!graph) throw new Error('Expected a neutral HTTP graph.');
      return graph;
    };
    const root = await mkdtemp(join(tmpdir(), 'neutral-http-output-reuse-'));
    directories.push(root);
    const emit = async (graph: ApplicationGraph, runDirectory: string) => {
      const artifacts = await emitGeneratedApplicationHttpServers({
        graph, outDir: join(root, runDirectory), entrypoint: compilerTestEntrypoint, executionTarget: 'local',
      });
      expect(artifacts).toHaveLength(1);
      const artifact = artifacts[0];
      if (!artifact) throw new Error('Expected one generated HTTP artifact.');
      return { artifact, bytes: await readFile(artifact.sourcePath) };
    };
    const graph = graphFor('neutral-stable-app');
    const first = await emit(graph, 'run-one');
    const second = await emit(graph, 'run-two');
    const renamed = await emit(graphFor('neutral-renamed-app'), 'run-three');

    expect(first.artifact.sourcePath).not.toBe(second.artifact.sourcePath);
    expect(first.artifact.digest).toBe(second.artifact.digest);
    expect(first.bytes.equals(second.bytes)).toBe(true);
    expect(first.artifact.digest).not.toBe(renamed.artifact.digest);
  });

  it('bundles declared native queries with scoped gateway admission and local endpoint metadata', async () => {
    const application = app('http-query', { namespace: 'http-query' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'http-query', subject: 'reader', audience: ['http-query'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    const entries = pgTable('http_query_entries', { id: text('id').primaryKey() });
    const database = application.database.postgres('main', { schema: { entries } });
    const Entry = application.model(entries, { name: 'Entry', database });
    const Read = Entry.query({ input: type({ id: 'string' }), output: Entry.schema.select.array(), database,
      authorize: ({ principal }) => principal.id === 'reader', budgets: { maxRows: 1 },
    }, function readEntry(input, context) {
      return context.select(Entry).where(entry => entry.id.eq(input.id)).orderBy(entry => entry.id.asc());
    });
    application.gateway('public', { queries: [Read], deployment: {
      namespace: 'http-query', cursorSecret: { name: 'http-query-cursor', key: 'secret' },
    } });
    const PrivateRead = Entry.query({ input: type({ id: 'string' }), output: Entry.schema.select.array(), database,
      authorize: ({ principal }) => principal.id === 'reader', budgets: { maxRows: 1 },
    }, function privateEntry(input, context) {
      return context.select(Entry).where(entry => entry.id.eq(input.id)).orderBy(entry => entry.id.asc());
    });
    const api = application.http('reader');
    api.post('read', '/entry', {
      input: type({ id: 'string' }), output: type({ found: 'boolean' }),
      __generatedBindings: { Read, PrivateRead },
    }, async ({ input }) => ({ found: (await Read(input)).length > 0 && (await PrivateRead(input)).length > 0 })).public();
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('No application graph');
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-http-query-'));
    directories.push(directory);
    const callbackReceiver = graph.nodes.find((node) =>
      node.kind === 'gateway' && node.id === 'gateway.reader-http-query-receiver');
    if (callbackReceiver?.kind !== 'gateway') throw new Error('Missing inferred callback receiver');
    const publicGateway = graph.nodes.find((node) => node.kind === 'gateway' && node.id === 'gateway.public');
    if (publicGateway?.kind !== 'gateway') throw new Error('Missing published query gateway');
    const readQueryId = publicGateway.queries[0]?.nodeId;
    if (!readQueryId) throw new Error('Missing published Read query');
    // An explicitly exported query can be present on both the browser
    // publication gateway and the compiler-owned callback receiver. The
    // function-native route must retain the latter as its worker authority.
    const clonedGraph = structuredClone(graph) as ApplicationGraph;
    const callbackGraph: ApplicationGraph = {
      ...clonedGraph,
      nodes: clonedGraph.nodes.map((node) => node.kind === 'gateway' && node.id === callbackReceiver.id
        ? { ...node, queries: [...node.queries, { nodeId: readQueryId }] }
        : node),
      edges: [...clonedGraph.edges, {
        from: { nodeId: callbackReceiver.id },
        to: { nodeId: readQueryId },
        relationship: 'exposes' as const,
      }],
    };
    expect(applicationHttpQueryGateways(callbackGraph, readQueryId)).toEqual([
      expect.objectContaining({ id: callbackReceiver.id }),
    ]);
    const selectedReceiver = callbackGraph.nodes.find(node => node.id === callbackReceiver.id);
    if (selectedReceiver?.kind !== 'gateway') throw new Error('Missing augmented callback receiver');
    const competingReceiver = { ...selectedReceiver, id: 'gateway.competing-http-query-receiver', name: 'competing' };
    const ambiguousInternal: ApplicationGraph = { ...callbackGraph,
      nodes: [...callbackGraph.nodes, competingReceiver] };
    expect(applicationHttpQueryGateways(ambiguousInternal, readQueryId)).toHaveLength(2);
    const competingPublic = { ...publicGateway, id: 'gateway.competing-public', name: 'competing-public' };
    const ambiguousPublic: ApplicationGraph = { ...callbackGraph,
      nodes: [...callbackGraph.nodes.filter(node => node.id !== callbackReceiver.id), competingPublic] };
    expect(applicationHttpQueryGateways(ambiguousPublic, readQueryId)).toHaveLength(2);
    const artifacts = await emitGeneratedApplicationHttpServers({ graph, outDir: directory,
      entrypoint: compilerTestEntrypoint, executionTarget: 'local' });
    expect(artifacts[0]?.databaseConsumerNodeIds).toEqual([graph.nodes.find(node => node.kind === 'model')?.id]);
    expect(artifacts[0]?.runtimeEndpoints).toContainEqual({
      nodeId: 'gateway.public', environmentName: expect.stringContaining('ARCHIMANCY_'),
    });
    expect(artifacts[0]?.frameworkCredentials).toContainEqual({ kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' });
    expect(artifacts[0]?.runtimeEndpoints).toContainEqual({
      nodeId: 'gateway.reader-http-query-receiver', environmentName: expect.stringContaining('ARCHIMANCY_'),
    });
    const source = await readFile(join(directory, 'reader', 'http.generated.ts'), 'utf8');
    expect(source).toContain('canonicalJsonV1Value(requestValue)');
    expect(source).toContain('input: nativeSubmittedInput');
    expect(source).toContain('snapshotQuery(operation, queryInput)');
    expect(source).toContain('route.queryRuntime.snapshot(operation.id');
    expect(source).toContain('createApplicationQueryOperation(');
    expect(source).toContain('"Entry.readEntry"');
    const reactive = await emitGeneratedApplicationReactive({ graph, outDir: join(directory, 'reactive'),
      entrypoint: compilerTestEntrypoint, executionTarget: 'local' });
    expect(reactive.length).toBeGreaterThan(0);
    // The bundle honors esbuild's lineLimit, which may split a long string
    // literal with a JavaScript line continuation; compare the joined text.
    const gatewaySource = (await readFile(reactive[0]!.sourcePath, 'utf8')).replace(/\\\r?\n/gu, '');
    expect(gatewaySource).toContain('verifyApplicationHttpQueryAdmission');
    expect(gatewaySource).toContain('archimancy://http/reader/operations/read');
    const privateArtifact = reactive.find(artifact => artifact.nodeId === 'gateway.reader-http-query-receiver');
    if (!privateArtifact) throw new Error('Missing inferred private query artifact');
    const privateSource = await readFile(join(dirname(privateArtifact.sourcePath), 'gateway.generated.ts'), 'utf8');
    expect(privateSource).toContain('Internal query gateway requires signed workload admission.');
    const admissionStart = privateSource.indexOf('async function admitQuery(');
    const admissionEnd = privateSource.indexOf('const gateway =', admissionStart);
    expect(admissionStart).toBeGreaterThan(0);
    expect(admissionEnd).toBeGreaterThan(admissionStart);
    expect(privateSource.slice(admissionStart, admissionEnd)).not.toContain('return admitRequest(request);');
    let publicAdmissions = 0;
    const privateAdmission = runInNewContext(`${privateSource.slice(admissionStart, admissionEnd)}; admitQuery`, {
      requiredEnv: () => 'test-internal-admission-key',
      verifyApplicationHttpQueryAdmission: async () => undefined,
      admitRequest: async () => { publicAdmissions++; return { principal: { id: 'reader' } }; },
    });
    await expect(privateAdmission(new Request('http://private/queries/Entry.privateEntry/snapshot'),
      { id: 'Entry.privateEntry' }, { id: 'one' })).rejects.toThrow('requires signed workload admission');
    expect(publicAdmissions).toBe(0);
    expect(privateArtifact?.frameworkCredentials).toContainEqual({
      kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
    });
  });

  it('uses the generated workload namespace as the private caller identity', () => {
    const server = {
      id: 'server.generated-caller',
      kind: 'server' as const,
      name: 'generated-caller',
      stability: 'stable' as const,
      routes: [],
      resources: [],
      indexes: [],
      observability: {
        health: {
          mode: 'http' as const,
          readinessPath: '/readyz',
          livenessPath: '/healthz',
        },
        logs: {
          format: 'json' as const,
          component: 'generated-caller',
          failureEvents: [],
        },
        metrics: { mode: 'none' as const, names: [] },
        events: [],
        sourceMaps: 'required' as const,
        replayArtifacts: [],
        diagnosticsArtifact: {
          kind: 'routeDiagnostics' as const,
          name: 'generated-caller-diagnostics',
        },
      },
      generatedResources: [{
        role: 'workload' as const,
        graphNode: { nodeId: 'generated.server.generated-caller' },
        resource: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'generated-caller',
          namespace: 'generated-caller-system',
        },
        artifact: {
          kind: 'kubernetesManifest' as const,
          name: 'generated-caller',
        },
      }],
    };
    const graph = {
      apiVersion: 'archimancy.appGraph/v1alpha1' as const,
      kind: 'ApplicationGraph' as const,
      metadata: { name: 'generated-caller' },
      nodes: [server],
      edges: [],
      providerRequirements: [],
      providerBindings: [],
      compatibility: {
        stablePublicApis: [],
        documentedInternalContracts: [],
        experimentalSurfaces: [],
        postV3Surfaces: [],
        labels: [],
      },
    };

    expect(applicationServerNamespace(graph, server)).toBe(
      'generated-caller-system',
    );
  });

  it('lowers profile selectors into live TypeKro workload values', () => {
    expect(
      applicationHttpProfileEnvironment({
        authenticationProfile: {
          selector: 'schema.spec.profile',
        },
      }),
    ).toEqual([
      {
        name: 'ARCHIMANCY_PROFILE_VARIANT',
        value: '${schema.spec.profile}',
      },
    ]);
    expect(applicationHttpProfileEnvironment({
      authenticationProfile: { selector: 'schema.spec.profile' },
    }, '${schema.spec.profile}', 'starter')).toEqual([
      { name: 'ARCHIMANCY_PROFILE_VARIANT', value: 'starter' },
    ]);
    expect(() =>
      applicationHttpProfileEnvironment({
        authenticationProfile: {
          selector: 'unsafe(profile)',
        },
      }),
    ).toThrow(/cannot be lowered/);
  });

  it('emits bounded typed admission classification for generated HTTP workers', async () => {
    const application = app('admission-classifier', { namespace: 'admission-classifier' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'admission-classifier', subject: 'reader', audience: ['admission-classifier'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    application.provide(EventLog, {
      kind: 'nats-jetstream', name: 'events', namespace: 'admission-classifier', provision: false,
      servers: ['nats://events.admission-classifier.svc:4222'],
    });
    application.provide(Observability, Observability.local());
    const entries = pgTable('admission_classifier_entries', { id: text('id').primaryKey() });
    const database = application.database.postgres('main', { schema: { entries } });
    const Entry = application.model(entries, { name: 'Entry', database });
    Entry.create.public();
    const api = application.http('public-api');
    api.post('echo', '/echo', {
      input: type({ value: 'string' }),
      output: type({ value: 'string' }),
      __generatedBindings: { 'Entry.create': Entry.create },
    },
      async ({ input }) => input).public();
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected an application graph.');
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-http-admission-classifier-'));
    directories.push(outDir);
    const artifacts = await emitGeneratedApplicationHttpServers({
      entrypoint: compilerTestEntrypoint, graph, outDir, executionTarget: 'local',
    });
    expect(artifacts).toHaveLength(1);
    const source = await readFile(join(outDir, 'public-api', 'http.generated.ts'), 'utf8');
    expect(source).toContain('function applicationAdmissionHttpRejection(error)');
    expect(source).not.toContain('isApplicationAuthenticationRejectedError(current)');
    expect(source).toContain('cause');
    expect(source).not.toContain("Reflect.get(error, 'status') === 401");
    expect(source).not.toContain("code.endsWith('_ACCESS_DENIED')");
    const capabilityStart = source.indexOf('function applicationCapabilityUnavailable(');
    const capabilityEnd = source.indexOf('\n}\n', capabilityStart) + 3;
    const rejectionStart = source.indexOf('function applicationAdmissionHttpRejection(');
    const rejectionEnd = source.indexOf('\n}\n', rejectionStart) + 3;
    const classificationStart = source.indexOf('    const admissionConflict =');
    const classificationEnd = source.indexOf('    if (status >= 500)', classificationStart);
    const classify = new Function(
      'isApplicationAuthenticationRejectedError',
      'isApplicationTaskOperationAuthorityError',
      'isApplicationTaskOperationFailedError',
      'ApplicationCommandAdmissionConflictError',
      'ApplicationTaskOperationRejectedError',
      'HttpFailure',
      'applicationRequestErrorResponse',
      'error',
      source.slice(capabilityStart, capabilityEnd) + source.slice(rejectionStart, rejectionEnd) + source.slice(classificationStart, classificationEnd) + 'return { status, code };');
    class BoundaryError extends Error {}
    const deepCause = Array.from({ length: 10 }).reduce<Error>((cause) => Object.assign(new Error('wrapped'), { cause }), new Error('deep'));
    const cyclicCause = new Error('cyclic');
    Object.defineProperty(cyclicCause, 'cause', { configurable: true, value: cyclicCause });
    for (const error of [new ApplicationAuthenticationRejectedError(),
      Object.assign(new Error('wrapped'), { cause: new ApplicationAuthenticationRejectedError() }),
    ]) expect(classify(
      isApplicationAuthenticationRejectedError,
      isApplicationTaskOperationAuthorityError,
      isApplicationTaskOperationFailedError,
      ApplicationCommandAdmissionConflictError,
      ApplicationTaskOperationRejectedError,
      BoundaryError,
      applicationRequestErrorResponse,
      error,
    )).toEqual({ status: 500, code: 'request_failed' });
    for (const error of [
      Object.assign(new Error('attacker supplied error'), { code: 'AUTHORIZATION_ATTACKER_CONTROLLED' }),
      Object.assign(new Error('attacker supplied error'), { code: 'ARCHIMANCY_ATTACKER_ACCESS_DENIED' }),
      Object.assign(new Error('copied authentication identity'), { name: 'ApplicationAuthenticationRejectedError', code: 'ARCHIMANCY_AUTHENTICATION_REJECTED', status: 401 }),
      Object.assign(new Error('copied authority identity'), { name: 'ApplicationTaskOperationAuthorityError', code: 'AUTHORIZATION_NO_GRANT', status: 403 }),
      Object.assign(new Error('copied failure identity'), { name: 'ApplicationTaskOperationFailedError', failure: 'authorization_denied', status: 403 }),
      Object.create(ApplicationAuthenticationRejectedError.prototype),
      Object.setPrototypeOf(new Error('forged authentication'), ApplicationAuthenticationRejectedError.prototype),
      Object.assign(Object.create(ApplicationTaskOperationAuthorityError.prototype), { code: 'AUTHORIZATION_ATTACKER' }),
      Object.assign(Object.create(ApplicationTaskOperationFailedError.prototype), { failure: 'authorization_denied' }),
      Object.assign(new Error('forged wrapper'), { cause: { code: 'ARCHIMANCY_AUTHENTICATION_REJECTED' } }),
      new Proxy(new Error('proxy provider failure'), { get(target, property, receiver) {
        if (property === 'cause') throw new Error('cause getter failed');
        return Reflect.get(target, property, receiver);
      } }),
      deepCause,
      cyclicCause,
    ]) expect(classify(
      isApplicationAuthenticationRejectedError,
      isApplicationTaskOperationAuthorityError,
      isApplicationTaskOperationFailedError,
      ApplicationCommandAdmissionConflictError,
      ApplicationTaskOperationRejectedError,
      BoundaryError,
      applicationRequestErrorResponse,
      error,
    )).toEqual({ status: 500, code: 'request_failed' });
    for (const error of [
      new ApplicationTaskOperationAuthorityError('AUTHORIZATION_NO_GRANT', 'operation', 'private detail'),
      new ApplicationTaskOperationFailedError('command', 'authorization_denied'),
      new ApplicationTaskOperationFailedError('command', 'processing_failed'),
    ]) expect(classify(
      isApplicationAuthenticationRejectedError,
      isApplicationTaskOperationAuthorityError,
      isApplicationTaskOperationFailedError,
      ApplicationCommandAdmissionConflictError,
      ApplicationTaskOperationRejectedError,
      BoundaryError,
      applicationRequestErrorResponse,
      error,
    )).toEqual({ status: 500, code: 'request_failed' });

    const runtime = createApplicationTaskOperationRuntime({
      cursorSecret: 'neutral-command-runtime-test-secret',
      commands: [{ id: 'Record.create.v1', bindingId: 'Record.create', model: 'Record', inputSchema: { type: 'object' },
        databaseUrl: 'postgres://unused', key: () => 'record', sql: {
          async unsafe(statement) {
            expect(statement).toContain('FROM archimancy_command_results');
            return [{ error: { name: 'internalFailure', payload: { code: 'processing_failed', privateDetail: 'neutral-private-detail' } } }];
          },
          async begin() { throw new Error('Unexpected transaction in fixture'); },
          async end() {},
        } }],
      eventLogPublisher: {
        async publish(message) { return { stream: 'neutral', sequence: 1, duplicate: false, subject: 'command', messageId: message.id }; },
        async drain() {},
      },
    });
    try {
      const operations = runtime.bind({ create: 'Record.create.v1' }, testApplicationPrincipal('worker'), {
        invocationId: 'neutral', idempotencyKey: 'neutral', signal: new AbortController().signal,
      });
      const create = operations.create;
      if (!create) throw new Error('Missing neutral command binding');
      const result = await create({}).catch((cause: unknown) => cause);
      expect(isApplicationTaskOperationFailedError(result)).toBe(true);
      expect(classify(isApplicationAuthenticationRejectedError, isApplicationTaskOperationAuthorityError,
        isApplicationTaskOperationFailedError, ApplicationCommandAdmissionConflictError,
        ApplicationTaskOperationRejectedError, BoundaryError, applicationRequestErrorResponse, result)).toEqual({ status: 500, code: 'processing_failed' });
    } finally { await runtime.close(); }
  });

  it('bundles authentication, authority, idempotency, and direct model operations', async () => {
    const posts = pgTable('generated_http_posts', {
      id: text('id').primaryKey(),
      body: text('body').notNull(),
      revision: text('revision').notNull().default(''),
    });
    const application = app('generated-http', {
      namespace: 'generated-http',
    });
    // The current compiler requires an explicit gateway for authored workflow calls.
    application.profile('kubernetes', profile => profile.provide(WorkflowGateway, WorkflowGateway.kubernetes()));
    application.provide(
      IdentityProvider,
      IdentityProvider.deterministic({
        mode: 'starter',
        application: 'generated-http',
        subject: 'alice',
        audience: ['generated-http'],
        catalogRevision: 'catalog-v1',
        authorityRevision: 'authority-v1',
      }),
    );
    application.provide(
      EventLog,
      {
        kind: 'nats-jetstream',
        name: 'events',
        namespace: 'generated-http',
        provision: false,
        servers: ['nats://events.generated-http.svc:4222'],
      },
    );
    application.provide(
      WorkflowEngine,
      WorkflowEngine.hatchet({
        namespace: 'generated-http',
        workerTokenSecret: {
          apiVersion: 'v1',
          kind: 'Secret',
          name: 'generated-http-workflow-token',
          namespace: 'generated-http',
        },
      }),
    );
    application.provide(Observability, Observability.local());
    application.provide(
      ObjectStorage,
      ObjectStorage.s3({
        name: 'http-objects',
        bucket: 'generated-http-objects',
        region: 'us-east-1',
        endpoint: 'http://object-store.generated-http.svc:9000',
        credentialsSecret: {
          apiVersion: 'v1',
          kind: 'Secret',
          name: 'generated-http-object-credentials',
          namespace: 'generated-http',
        },
      }),
    );
    const Database = application.database.postgres('main', {
      schema: { posts },
    });
    const Post = application.model(posts, { name: 'Post', database: Database });
    const Artifacts = application.objectStore('artifacts', {
      mode: 'immutable',
      maxObjectBytes: 4_096,
      contentTypes: ['text/plain'],
      deletion: 'retained',
    });
    Post.create.public();
    const api = application.http('public-api', { replicas: 2 });
    const Provision = workflow('tenant.provision.v1', {
      input: type({ tenantId: 'string' }),
      output: type({ accepted: 'boolean' }),
    });
    const provision = application.workflow(
      Provision,
      { retries: 1 },
      async () => ({ accepted: true }),
    );
    const provisionRoute = api.post(
      'provision-tenant',
      '/tenants/provision',
      {
        input: type({ tenantId: 'string' }),
        output: type({ accepted: 'boolean' }),
        __generatedCalls: [provision],
        __generatedBindings: { provision },
      },
      async ({ input }) =>
        provision.run(input, { idempotencyKey: input.tenantId }),
    );
    provisionRoute.public();
    api.post('lookup-provision', '/tenants/provision/status', {
      input: type({ tenantId: 'string', requestKey: 'string' }), output: type({ state: 'string' }),
      workflowOrigins: { submission: provisionRoute },
    }, async ({ input }, context) => {
      const { lookupWorkflowStart } = context;
      const observed = await lookupWorkflowStart(provision, { tenantId: input.tenantId }, {
        alias: 'submission', requestIdempotencyKey: input.requestKey, workflowIdempotencyKey: input.tenantId,
      });
      return { state: observed.state };
    }).public();
    api.post('recover-provision', '/tenants/provision/recover', {
      input: type({ tenantId: 'string', requestKey: 'string', recoveryRequestId: 'string' }),
      output: type({ accepted: 'boolean' }),
      workflowOrigins: { submission: provisionRoute },
    }, async ({ input }, context) => {
      const recoverOriginal = context.recoverOriginalWorkflow;
      return recoverOriginal(
        provision,
        { tenantId: input.tenantId },
        {
          alias: 'submission',
          requestIdempotencyKey: input.requestKey,
          workflowIdempotencyKey: input.tenantId,
        },
        { expectedAttempt: 1, recoveryRequestId: input.recoveryRequestId },
      );
    }).public();
    const createPost = api.post(
      'create-post',
      '/posts',
      {
        input: type({ id: 'string', body: 'string' }),
        output: type({
          identity: 'string',
          value: {
            id: 'string',
            body: 'string',
            revision: 'string',
          },
          'revision?': 'string',
        }),
        authorize: (_request, context) => context.principal.id === 'alice',
        // Compiler-equivalent metadata; authored source never supplies it.
        __generatedBindings: { 'Post.create': Post.create },
      },
      async ({ input }) => Post.create(input),
    );
    createPost.public();
    const listPosts = api.post(
      'list-posts',
      '/posts/list',
      {
        input: type({}),
        output: type({ count: 'number' }),
        authorize: (_request, context) => context.principal.id === 'alice',
        // Compiler-equivalent transitive helper metadata.
        __generatedBindings: { 'Post.find': Post.find },
      },
      async () => ({ count: (await Post.find({ limit: 10 })).length }),
    );
    listPosts.public();
    const Catalog = Post;
    const listCatalogPosts = api.post(
      'list-catalog-posts',
      '/catalog/posts',
      {
        input: type({}),
        output: type({ count: 'number' }),
        authorize: (_request, context) => context.principal.id === 'alice',
        // A helper may capture the model object and select its operation at
        // runtime; the generated worker must hydrate the complete handle.
        __generatedBindings: { Catalog },
      },
      async () => ({ count: (await Catalog.find({ limit: 10 })).length }),
    );
    listCatalogPosts.public();
    const Billing = { Subscription: Post };
    const listNestedSubscriptions = api.post(
      'list-nested-subscriptions',
      '/billing/subscriptions',
      {
        input: type({}),
        output: type({ count: 'number' }),
        authorize: (_request, context) => context.principal.id === 'alice',
        // Compiler-equivalent metadata for a model reached through a module
        // namespace. The emitted runtime must preserve this complete path.
        __generatedBindings: {
          'Billing.Subscription.find': Post.find,
        },
      },
      async () => ({
        count: (await Billing.Subscription.find({ limit: 10 })).length,
      }),
    );
    listNestedSubscriptions.public();
    api.post(
      'write-artifact',
      '/artifacts',
      {
        input: type({ key: 'string > 0', value: 'string' }),
        output: type({ key: 'string > 0' }),
        __generatedBindings: { Artifacts },
      },
      async ({ input }) => ({
        key: (await Artifacts.put({
          key: input.key,
          body: input.value,
          contentType: 'text/plain',
        })).key,
      }),
    ).public();
    api.webhook(
      'receive-provider-event',
      '/webhooks/provider',
      {
        event: type({ id: 'string > 0', state: "'ready' | 'failed'" }),
        output: type({ received: 'true', id: 'string > 0' }),
        authenticate: async request => {
          if (request.headers['x-provider-signature'] !== 'accepted') {
            throw new Error('invalid provider signature');
          }
          return {
            id: new TextDecoder().decode(request.body),
            state: 'ready' as const,
          };
        },
      },
      async ({ input }) => ({ received: true as const, id: input.id }),
    );
    const previewGraph = applicationGraphFor(application);
    expect(
      previewGraph?.nodes.find(
        (node) => node.kind === 'server' && node.name === 'public-api',
      ),
    ).toMatchObject({
      kind: 'server',
      routes: expect.arrayContaining([
        expect.objectContaining({ id: 'create-post' }),
      ]),
    });
    const authored = applicationGraphFor(application.composition);
    if (!authored) throw new Error('Expected an application graph.');
    const graph = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('kubernetes'));
    const selectedEventLogServer = {
      expression:
        'schema.spec.profile == "external" ? schema.spec.providers.events.server : "nats://events.generated-http.svc:4222"',
    };
    const graphWithSelectedEventLog = {
      ...graph,
      nodes: graph.nodes.map((node) =>
        node.kind === 'provider' && node.interface === 'EventLog'
          ? {
              ...node,
              config: {
                ...node.config,
                servers: [selectedEventLogServer],
              },
            }
          : node),
    };
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-http-worker-'));
    directories.push(outDir);

    const artifacts = await emitGeneratedApplicationHttpServers({
      entrypoint: compilerTestEntrypoint,
      graph: graphWithSelectedEventLog,
      operationCatalog: compileApplicationOperationCatalog(
        graphWithSelectedEventLog,
      ),
      outDir,
    });

    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({
      name: 'public-api',
      serverId: 'server.public-api',
      sizeBytes: expect.any(Number),
    });
    // The managed worker now carries the selected OpenTelemetry SDK and OTLP
    // exporters in its OCI image. Keep an explicit ceiling so provider/runtime
    // growth remains visible while the v0.8 optimization lane establishes a
    // durable per-family baseline.
    expect(artifacts[0]?.sizeBytes).toBeLessThan(10_000_000);
    expect(artifacts[0]!.resources.map((resource) => resource.kind)).toEqual([
      'ServiceAccount',
      'Service',
      'Deployment',
      'PodDisruptionBudget',
      'HorizontalPodAutoscaler',
    ]);
    const source = (await generatedProgramSource(artifacts[0]!))
      .replaceAll('\\\n', '');
    expect(source).not.toContain('startWorkerThreadService');
    expect(source).not.toContain('esbuildCommandAndArgs');
    const repeatedOutDir = await mkdtemp(
      join(tmpdir(), 'archimancy-http-worker-repeat-'),
    );
    directories.push(repeatedOutDir);
    const repeatedArtifacts = await emitGeneratedApplicationHttpServers({
      entrypoint: compilerTestEntrypoint,
      graph: graphWithSelectedEventLog,
      operationCatalog: compileApplicationOperationCatalog(
        graphWithSelectedEventLog,
      ),
      outDir: repeatedOutDir,
    });
    expect(
      await readFile(repeatedArtifacts[0]!.sourcePath, 'utf8'),
    ).toBe(await readFile(artifacts[0]!.sourcePath, 'utf8'));
    expect(repeatedArtifacts[0]!.container.image).toBe(
      artifacts[0]!.container.image,
    );
    const metafile = JSON.parse(
      await readFile(artifacts[0]!.metafilePath, 'utf8'),
    ) as { readonly inputs?: Readonly<Record<string, unknown>> };
    expect(source).toContain('idempotency_key_required');
    expect(source).toContain('authorization_denied');
    expect(source).toContain('archimancy.runtime/v1alpha1');
    expect(source).toContain('invalid_runtime_envelope');
    expect(source).toContain('provider-signed-webhook');
    expect(source).toContain('archimancy.admission-observation/v1');
    expect(source).toContain('archimancy-http-admission');
    expect(source).toContain('createApplicationAdmissionObservationV1');
    expect(source).toContain('applicationAdmissionRejectionCodeV1');
    expect(source).toContain('transport:"webhook"');
    expect(source).toContain('webhook_authentication_failed');
    expect(source).toContain('webhook_event_unsupported');
    expect(source).toContain('webhook_payload_invalid');
    expect(source).toContain('archimancy-webhook-failure');
    expect(source).toContain('webhook-failure:');
    expect(source).toContain('x-provider-signature');
    expect(source).toContain('provider-event:');
    expect(source).not.toMatch(
      /archimancy-http-admission[^\n]*(?:body|headers|principal|trustedContext|signature|message)/u,
    );
    expect(
      Object.keys(metafile.inputs ?? {}).some((path) =>
        path.endsWith('/task-operation-runtime.ts')),
    ).toBe(true);
    expect(
      Object.keys(metafile.inputs ?? {}).some((path) =>
        path.endsWith('/runtime-hatchet/src/index.ts')),
    ).toBe(false);
    expect(
      Object.keys(metafile.inputs ?? {}).some((path) =>
        path.endsWith('/runtime/src/signed-envelope.ts')),
    ).toBe(true);
    expect(source).toContain('archimancy://models/Post/operations/create');
    expect(source).toContain('Post.create');
    expect(source).toContain('applicationPostgresModelReadClients');
    expect(source).toContain('withApplicationNativeModelReadClients');
    expect(source).toContain('trustedContext:{values:');
    expect(source).toMatch(/requestOrigin(?::|\b)/u);
    expect(source).toMatch(/headers\s*\.\s*get\(\s*"origin"\s*\)/);
    expect(source).toMatch(/pathname\s*!==\s*"\/"/);
    expect(source).toMatch(
      /digest:[A-Za-z_$][\w$]*\.trustedContextDigest/u,
    );
    expect(source).not.toContain('__generatedBindings');
    const generatedEntrypoint = await readFile(
      join(outDir, 'public-api', 'http.generated.ts'),
      'utf8',
    );
    const generatedOriginLookup = await readFile(
      join(outDir, 'public-api', 'route-1.generated.ts'),
      'utf8',
    );
    const generatedOriginalRun = await readFile(
      join(outDir, 'public-api', 'route-0.generated.ts'),
      'utf8',
    );
    const generatedOriginRecovery = await readFile(
      join(outDir, 'public-api', 'route-2.generated.ts'),
      'utf8',
    );
    expect(generatedOriginLookup).toContain(
      'const provision = __archimancyBindings["provision"]',
    );
    expect(generatedOriginLookup).not.toContain(
      "import { provision }",
    );
    expect(generatedOriginalRun).toContain('provision.run(');
    expect(generatedOriginRecovery).toContain(
      'context.recoverOriginalWorkflow',
    );
    expect(generatedEntrypoint).not.toContain('isApplicationAuthenticationRejectedError(error)');
    expect(generatedEntrypoint).toContain("new HttpFailure(401, 'authentication_failed')");
    expect(generatedEntrypoint).toContain('error instanceof ApplicationCommandAdmissionConflictError');
    expect(generatedEntrypoint).toContain("error instanceof ApplicationTaskOperationRejectedError && error.rejection.name === 'targetExists'");
    // A typed database refusal answers 409, or 500 for a permission refusal (97edd68e).
    expect(generatedEntrypoint).toContain("admissionConflict || targetConflict ? 409 : databaseRefusal ? (databaseRefusal.reason === 'permission_denied' ? 500 : 409)");
    expect(generatedEntrypoint).toContain('const admittedContextDigest = applicationAdmittedContextDigest({');
    expect(generatedEntrypoint).toContain('return admitApplicationProviderIdentityEvidence(');
    expect(generatedEntrypoint).toContain(': await admitApplicationIdentity(request)');
    expect(generatedEntrypoint).toContain('applicationAdmissionHttpRejection(error)');
    expect(generatedEntrypoint).not.toContain("Reflect.get(error, 'status') === 401");
    expect(generatedEntrypoint).toContain('principal: await operationAuthority.admitPrincipal({');
    expect(generatedEntrypoint).toContain('}, principal.trustedContextDigest)');
    const identityAdmissionStart = generatedEntrypoint.indexOf(
      'async function admitApplicationIdentity(request)',
    );
    const identityAdmissionEnd = generatedEntrypoint.indexOf(
      '\n}\n',
      identityAdmissionStart,
    ) + 3;
    const rejectionStart = generatedEntrypoint.indexOf('function applicationAdmissionHttpRejection(');
    const rejectionEnd = generatedEntrypoint.indexOf('\n}\n', rejectionStart) + 3;
    expect(identityAdmissionStart).toBeGreaterThan(-1);
    expect(identityAdmissionEnd).toBeGreaterThan(identityAdmissionStart);
    expect(rejectionStart).toBeGreaterThan(0);
    expect(rejectionEnd).toBeGreaterThan(rejectionStart);
    const identityCalls: object[] = [];
    let callbackAdmission: unknown = {
      principal: {
        id: 'local-operator',
        identity: { id: 'identity:local-operator', kind: 'human', issuer: 'fixture', subject: 'local-operator' },
        kind: 'human',
        authenticationMethod: 'fixture',
        audience: ['generated-http'],
        roles: ['authenticated', 'application-operator'],
        trustedContextDigest: 'sha256:trusted',
      },
      trustedContext: { principalScope: 'local-operator' },
    };
    const canonicalPrincipal = {
      id: 'local-operator',
      identity: { id: 'identity:local-operator', kind: 'human', issuer: 'fixture', subject: 'local-operator' },
      kind: 'human',
      authenticationMethod: 'fixture',
      audience: ['generated-http'],
      roles: ['application-operator', 'authenticated'],
      trustedContextDigest: 'sha256:trusted',
      catalogRevision: 'catalog-current',
      authorityRevision: 'authority-current',
      admittedAt: '2026-09-09T00:00:00.000Z',
    };
    let canonicalResult = canonicalPrincipal;
    const admitIdentity = new Function(
      'authenticate', 'applicationAdmittedContextDigest', 'contextSecret',
      'admitApplicationProviderIdentityEvidence', 'operationAuthority', 'HttpFailure',
      'isApplicationAuthenticationRejectedError',
      generatedEntrypoint.slice(rejectionStart, rejectionEnd)
        + generatedEntrypoint.slice(identityAdmissionStart, identityAdmissionEnd)
        + '\nreturn admitApplicationIdentity;',
    )(
      async () => {
        if (callbackAdmission instanceof Error) throw callbackAdmission;
        return callbackAdmission;
      },
      () => 'sha256:provider',
      'fixture-secret',
      async (value: unknown) => value,
      {
        admitPrincipal: async (value: object, digest: string) => {
          identityCalls.push({ value, digest });
          return canonicalResult;
        },
      },
      class extends Error {
        constructor(readonly status: number, readonly code: string) { super(code); }
      },
      isApplicationAuthenticationRejectedError,
    );
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(admitIdentity(new Request('http://generated.test/')))
        .resolves.toEqual({
          ...(callbackAdmission as object),
          principal: canonicalPrincipal,
        });
    }
    expect(identityCalls).toHaveLength(2);
    expect(identityCalls[0]).toMatchObject({
      value: {
        id: 'local-operator',
        roles: ['authenticated', 'application-operator'],
      },
      digest: 'sha256:trusted',
    });
    canonicalResult = {
      ...canonicalPrincipal,
      roles: ['authenticated'],
    };
    await expect(admitIdentity(new Request('http://generated.test/')))
      .resolves.toMatchObject({
        principal: { roles: ['authenticated'] },
      });
    callbackAdmission = { trustedContext: {} };
    await expect(admitIdentity(new Request('http://generated.test/')))
      .resolves.toEqual({ trustedContext: {} });
    callbackAdmission = Object.assign(new Error('signed out'), { status: 401 });
    await expect(admitIdentity(new Request('http://generated.test/')))
      .rejects.toMatchObject({ message: 'signed out' });
    callbackAdmission = new ApplicationAuthenticationRejectedError();
    await expect(admitIdentity(new Request('http://generated.test/')))
      .rejects.toMatchObject({ message: 'Authentication is required.' });
    callbackAdmission = Object.assign(new Error('copied denial'), { code: 'ARCHIMANCY_AUTHENTICATION_REQUIRED', status: 401 });
    await expect(admitIdentity(new Request('http://generated.test/')))
      .rejects.toMatchObject({ message: 'copied denial' });
    expect(generatedEntrypoint).toMatch(
      /const authorizationContext = Object\.freeze\(\{[\s\S]*?idempotencyKey,/u,
    );
    expect(generatedEntrypoint).toContain(
      "from '@archimancy/runtime-nats/event-log'",
    );
    expect(generatedEntrypoint).toContain(
      'validateApplicationAdmissionContextV1WithoutReceipt',
    );
    expect(generatedEntrypoint).toContain(
      'validateApplicationAdmissionContextV1({',
    );
    expect(generatedEntrypoint).toContain(
      "transport: webhookEvent ? 'webhook' : 'http'",
    );
    expect(generatedEntrypoint).toContain(
      'admission: applicationAdmissionInvocationView(baseAdmission)',
    );
    expect(generatedEntrypoint).toContain(
      '.update(canonicalJsonV1String(input))',
    );
    expect(generatedEntrypoint).not.toContain('.update(JSON.stringify(input))');
    expect(generatedEntrypoint).not.toContain(
      "from '@archimancy/runtime-aws/kinesis'",
    );
    expect(generatedEntrypoint).toMatch(
      /"Billing":\s*\{\s*"Subscription":\s*\{\s*"find":\s*modelHandle\("Post"\)\["find"\]/u,
    );
    expect(generatedEntrypoint).toContain('"Catalog": modelHandle("Post")');
    expect(generatedEntrypoint).toContain(
      '"provision": workflowHandle("workflow", "tenant.provision.v1"',
    );
    expect(generatedEntrypoint).toContain('directWorkflowScope.run');
    expect(generatedEntrypoint).toContain('"submission":{"routeId":"provision-tenant","workflows":["tenant.provision.v1"]}');
    const identityFunctions = ['httpInvocationIdentity', 'workflowDispatchIdentity'].map(name => {
      const begin = generatedEntrypoint.indexOf('function ' + name + '(');
      expect(begin).toBeGreaterThan(-1);
      return generatedEntrypoint.slice(begin, generatedEntrypoint.indexOf('\n}\n', begin) + 3);
    }).join('\n');
    const identities = new Function('createHash', 'canonicalJsonV1String', 'contract',
      identityFunctions + '\nreturn { httpInvocationIdentity, workflowDispatchIdentity };')(
      createHash, canonicalJsonV1String, { application: 'generated-http', serverId: 'server.public-api' },
    );
    const originalPrincipal = { id: 'alice', trustedContextDigest: 'scope-one' };
    const originalInvocation = identities.httpInvocationIdentity('start-review', originalPrincipal, 'original-http-request');
    // This namespace must survive refactors: retained leases already use it.
    expect(originalInvocation).toBe('http_f8c5e3919f1dbc7b4861c348aae655f51e3145dc9dca7d01694a2c483fb8e1d4');
    expect(identities.httpInvocationIdentity('start-review', { ...originalPrincipal, roles: ['renewed'], authorityRevision: 'new' }, 'original-http-request'))
      .toBe(originalInvocation);
    for (const [route, principal, key] of [
      ['lookup-review', originalPrincipal, 'original-http-request'],
      ['start-review', { ...originalPrincipal, id: 'bob' }, 'original-http-request'],
      ['start-review', { ...originalPrincipal, trustedContextDigest: 'scope-two' }, 'original-http-request'],
      ['start-review', originalPrincipal, 'different-request'],
    ]) expect(identities.httpInvocationIdentity(route, principal, key)).not.toBe(originalInvocation);
    const dispatch = identities.workflowDispatchIdentity(originalInvocation, 'review.v1', { id: 'record-one' }, 'original-workflow-key', 1);
    expect(dispatch).toBe(originalInvocation + ':review.v1:original-workflow-key');
    expect(identities.workflowDispatchIdentity(originalInvocation, 'review.v1', { id: 'record-one' }, 'original-workflow-key', 2)).toBe(dispatch);
    expect(identities.workflowDispatchIdentity(originalInvocation, 'review.v1', { id: 'record-one' }, undefined, 1))
      .not.toBe(identities.workflowDispatchIdentity(originalInvocation, 'review.v1', { id: 'record-one' }, undefined, 2));
    const attachStart = generatedEntrypoint.indexOf('function attachWorkflowGatewayRun(');
    const handleStart = generatedEntrypoint.indexOf('function workflowHandle(', attachStart);
    const handleEnd = generatedEntrypoint.indexOf('\n}\n', handleStart) + 3;
    expect(attachStart).toBeGreaterThan(-1);
    expect(handleEnd).toBeGreaterThan(handleStart);
    const currentAdmission = { principal: { id: 'current-user', trustedContextDigest: 'scope-one' } };
    const calls: { path: string; options: Record<string, unknown> }[] = [];
    let allowed = true;
    let inScope = true;
    const bindings = {
      workflowLookupBindings: new WeakMap(),
      directWorkflowScope: { getStore: () => inScope ? { admission: currentAdmission } : undefined },
      validate: (_schema: unknown, value: object) => value,
      workflowGatewayRequest: async (_endpoint: string, path: string, options: Record<string, unknown>) => {
        calls.push({ path, options });
        if (!allowed) throw new Error('workflow-reference-not-authorized');
        return { phase: 'Succeeded', admittedAt: '2026-09-06T00:00:00Z', result: { accepted: true } };
      },
      workflowGatewayObservation: (value: object, reference: object) => ({ ...value, reference }),
    };
    const makeHandle = new Function(...Object.keys(bindings),
      `${generatedEntrypoint.slice(attachStart, handleEnd)}; return workflowHandle;`,
    )(...Object.values(bindings));
    const attachedWorkflow = makeHandle('workflow', 'tenant.provision.v1', 'v1', {}, {}, {}, 'http://gateway');
    const generatedWorkflowBinding = { run: attachedWorkflow };
    const retainedReference = { provider: 'workflow', workflow: 'tenant.provision.v1', run: 'retained-sealed-reference' };
    const attached = await attachedWorkflow.attach(retainedReference, '2026-09-06T00:00:00Z');
    expect(attached.reference).toEqual(retainedReference);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.options.admission).toBe(currentAdmission);
    expect(calls[0]?.path).toContain('/runs/retained-sealed-reference');
    await attached.observe();
    expect(calls[1]?.options.admission).toBe(currentAdmission);
    await attached.cancel();
    expect(calls[2]?.options.method).toBe('DELETE');
    expect(calls[2]?.options.admission).toBe(currentAdmission);
    allowed = false;
    await expect(attachedWorkflow.attach(retainedReference, '2026-09-06T00:00:00Z')).rejects.toThrow('not-authorized');
    allowed = true;
    await expect(attachedWorkflow.attach(retainedReference, '2026-09-07T00:00:00Z')).rejects.toThrow('does not match');
    await expect(attachedWorkflow.attach({ ...retainedReference, workflow: 'other' }, '2026-09-06T00:00:00Z')).rejects.toThrow('retained reference');
    inScope = false;
    await expect(attachedWorkflow.attach(retainedReference, '2026-09-06T00:00:00Z')).rejects.toThrow('authenticated request scope');
    // Exercise the emitted response classifier with real operation runtime errors.
    // Invalid runtime wiring and arbitrary errors must not be disguised as denials.
    const classificationStart = generatedEntrypoint.indexOf('    const admissionConflict =');
    const classificationEnd = generatedEntrypoint.indexOf('    if (status >= 500)', classificationStart);
    expect(classificationStart).toBeGreaterThan(0);
    expect(classificationEnd).toBeGreaterThan(classificationStart);
    class OtherBoundaryError extends Error {}
    const errorTypes = { ApplicationTaskOperationAuthorityError, ApplicationTaskOperationFailedError,
      ApplicationTaskOperationRejectedError, ApplicationCommandAdmissionConflictError,
      isApplicationAuthenticationRejectedError, isApplicationTaskOperationAuthorityError,
      isApplicationTaskOperationFailedError,
      ApplicationHttpQueryRejectedError: OtherBoundaryError,
      ApplicationJobControllerRequestError: OtherBoundaryError, HttpFailure: OtherBoundaryError,
      applicationRequestErrorResponse };
    const capabilityStart = generatedEntrypoint.indexOf('function applicationCapabilityUnavailable(');
    const capabilityEnd = generatedEntrypoint.indexOf('\n}\n', capabilityStart) + 3;
    const classify = new Function(...Object.keys(errorTypes), 'error',
      generatedEntrypoint.slice(capabilityStart, capabilityEnd) + generatedEntrypoint.slice(rejectionStart, rejectionEnd) + generatedEntrypoint.slice(classificationStart, classificationEnd) + 'return { status, code };');
    let deepCause: Error = new Error('deep provider failure');
    for (let depth = 0; depth < 10; depth += 1) deepCause = Object.assign(new Error('wrapped provider failure'), { cause: deepCause });
    const cyclicCause = new Error('cyclic provider failure');
    Object.defineProperty(cyclicCause, 'cause', { configurable: true, value: cyclicCause });
    for (const error of [new ApplicationAuthenticationRejectedError(),
      Object.assign(new Error('wrapped'), { cause: new ApplicationAuthenticationRejectedError() }),
    ]) expect(classify(...Object.values(errorTypes), error)).toEqual({ status: 500, code: 'request_failed' });
    for (const error of [
      Object.assign(new Error('copied'), { code: 'ARCHIMANCY_AUTHENTICATION_REJECTED' }),
      Object.assign(new Error('foreign bundle'), { code: 'ARCHIMANCY_AUTHENTICATION_REQUIRED' }),
      Object.assign(new Error('forged wrapper'), { cause: { code: 'ARCHIMANCY_AUTHENTICATION_REJECTED' } }),
      Object.assign(new Error('attacker supplied error'), { code: 'AUTHORIZATION_ATTACKER_CONTROLLED' }),
      Object.assign(new Error('attacker supplied error'), { code: 'ARCHIMANCY_ATTACKER_ACCESS_DENIED' }),
      Object.assign(new Error('copied authentication identity'), { name: 'ApplicationAuthenticationRejectedError', code: 'ARCHIMANCY_AUTHENTICATION_REJECTED', status: 401 }),
      Object.assign(new Error('copied authority identity'), { name: 'ApplicationTaskOperationAuthorityError', code: 'AUTHORIZATION_NO_GRANT', status: 403 }),
      Object.assign(new Error('copied failure identity'), { name: 'ApplicationTaskOperationFailedError', failure: 'authorization_denied', status: 403 }),
      Object.create(ApplicationAuthenticationRejectedError.prototype),
      Object.setPrototypeOf(new Error('forged authentication'), ApplicationAuthenticationRejectedError.prototype),
      Object.assign(Object.create(ApplicationTaskOperationAuthorityError.prototype), { code: 'AUTHORIZATION_ATTACKER' }),
      Object.assign(Object.create(ApplicationTaskOperationFailedError.prototype), { failure: 'authorization_denied' }),
      Object.assign(new Error('forged authority wrapper'), {
        cause: Object.assign(Object.create(ApplicationTaskOperationAuthorityError.prototype), { code: 'AUTHORIZATION_ATTACKER' }),
      }),
      Object.assign(new Error('forged failure wrapper'), {
        cause: Object.assign(Object.create(ApplicationTaskOperationFailedError.prototype), { failure: 'authorization_denied' }),
      }),
      new Proxy(new Error('proxy provider failure'), { get(target, property, receiver) {
        if (property === 'cause') throw new Error('cause getter failed');
        return Reflect.get(target, property, receiver);
      } }),
      deepCause,
      cyclicCause,
    ]) expect(classify(...Object.values(errorTypes), error)).toEqual({ status: 500, code: 'request_failed' });
    for (const error of [
      new ApplicationTaskOperationAuthorityError('AUTHORIZATION_NO_GRANT', 'operation', 'private principal detail'),
      new ApplicationTaskOperationAuthorityError('AUTHORIZATION_GRANT_REVOKED', 'operation', 'revoked'),
      new ApplicationTaskOperationFailedError('command', 'authorization_denied'),
    ]) expect(classify(...Object.values(errorTypes), error)).toEqual({ status: 500, code: 'request_failed' });
    for (const error of [new Error('AUTHORIZATION_NO_GRANT'),
      Object.assign(new Error('copied authority denial'), { code: 'AUTHORIZATION_NO_GRANT' }),
      Object.assign(new Error('copied access denial'), { code: 'ARCHIMANCY_WORKSPACE_ACCESS_DENIED' }),
      new ApplicationTaskOperationAuthorityError('AUTHORITY_EXECUTION_BINDING_MISSING', 'operation', 'wiring'),
      new ApplicationTaskOperationFailedError('command', 'processing_failed')]) {
      expect(classify(...Object.values(errorTypes), error)).toEqual({ status: 500, code: 'request_failed' });
    }
    expect(classify(...Object.values(errorTypes), new ApplicationRequestError(410, 'neutral.cursor_restart_required', 'private detail')))
      .toEqual({ status: 410, code: 'neutral.cursor_restart_required' });
    expect(classify(...Object.values(errorTypes), Object.assign(new Error('private detail'), { status: 410, code: 'neutral.cursor_restart_required' })))
      .toEqual({ status: 500, code: 'request_failed' });

    const requestStart = generatedEntrypoint.indexOf('async function workflowGatewayRequest(');
    const requestEnd = generatedEntrypoint.indexOf('\n}\n', requestStart) + 3;
    const errorStart = generatedEntrypoint.indexOf('class HttpFailure extends Error');
    const errorEnd = generatedEntrypoint.indexOf('\n}\n', errorStart) + 3;
    const lookupStart = generatedEntrypoint.indexOf('async function lookupOriginalHttpWorkflow(');
    const lookupEnd = generatedEntrypoint.indexOf('\n}\n', lookupStart) + 3;
    let lookupResponse: object = { state: 'unobserved' };
    const lookupRequests: { path: string; options: { idempotencyKey: string; body: object } }[] = [];
    const lookupBindingStart = generatedEntrypoint.indexOf('function workflowLookupBinding(');
    const lookupBindingEnd = generatedEntrypoint.indexOf('\n}\n', lookupBindingStart) + 3;
    const lookup = new Function('workflowLookupBindings', 'validate', 'httpInvocationIdentity', 'workflowDispatchIdentity', 'workflowGatewayAdmission', 'workflowGatewayRequest',
      generatedEntrypoint.slice(errorStart, errorEnd) + '\n' + generatedEntrypoint.slice(lookupBindingStart, lookupBindingEnd) + '\n' + generatedEntrypoint.slice(lookupStart, lookupEnd) + '\nreturn lookupOriginalHttpWorkflow;')(
      bindings.workflowLookupBindings, (_schema: unknown, input: object) => input,
      identities.httpInvocationIdentity, identities.workflowDispatchIdentity,
      { sign: async (admission: object) => { expect(admission).toBe(currentAdmission); return 'fresh-admission'; } },
      async (_endpoint: string, path: string, options: { idempotencyKey: string; body: object }) => {
        lookupRequests.push({ path, options }); return lookupResponse;
      },
    );
    const lookupContext = { admission: currentAdmission };
    const origins = { submission: { routeId: 'provision-tenant', workflows: ['tenant.provision.v1'] } };
    const lookupOrigin = { alias: 'submission', requestIdempotencyKey: 'original-http-key', workflowIdempotencyKey: 'original-workflow-key' };
    const lookupInput = { tenantId: 'retained-tenant' };
    expect(await lookup(lookupContext, origins, generatedWorkflowBinding, lookupInput, lookupOrigin)).toEqual({ state: 'unobserved' });
    const expectedKey = identities.workflowDispatchIdentity(identities.httpInvocationIdentity('provision-tenant', currentAdmission.principal, 'original-http-key'), 'tenant.provision.v1', lookupInput, 'original-workflow-key', 1);
    expect(lookupRequests[0]?.options.idempotencyKey).toBe(expectedKey);
    expect(lookupRequests[0]?.path).toBe('/v1/workflows/tenant.provision.v1/runs/lookup');
    expect(lookupRequests[0]?.options.body).toEqual({ input: lookupInput, admission: 'fresh-admission' });
    lookupResponse = { state: 'admitted', admittedAt: '2026-09-06T00:00:00Z', observedAt: '2026-09-06T00:01:00Z', observation: { state: 'unavailable', reason: 'providerUnavailable' }, status: { phase: 'Succeeded' }, result: 'private', run: 'private' };
    const unavailable = await lookup(lookupContext, origins, attachedWorkflow, lookupInput, lookupOrigin);
    expect(unavailable.observation.state).toBe('unavailable');
    expect(unavailable).not.toHaveProperty('status');
    expect(JSON.stringify(unavailable)).not.toContain('private');
    for (const invalid of [
      { ...lookupOrigin, alias: 'unregistered' }, { ...lookupOrigin, occurrence: 1 },
      { ...lookupOrigin, requestIdempotencyKey: '' }, { alias: 'submission', requestIdempotencyKey: 'original', occurrence: 0 },
    ]) await expect(lookup(lookupContext, origins, attachedWorkflow, lookupInput, invalid)).rejects.toThrow();
    await expect(lookup(lookupContext, origins, {}, lookupInput, lookupOrigin)).rejects.toThrow('origin_invalid');
    expect(lookupRequests).toHaveLength(2);
    expect(await lookup(lookupContext, origins, attachedWorkflow, lookupInput, lookupOrigin, true))
      .toMatchObject({ state: 'not-ready', lookup: { observation: { state: 'unavailable' } } });
    expect(lookupRequests.at(-1)?.path).toBe('/v1/workflows/tenant.provision.v1/runs/result-lookup');
    lookupResponse = { state: 'admitted', admittedAt: '2026-09-06T00:00:00Z', observedAt: '2026-09-06T00:01:00Z', observation: { state: 'available' }, status: { phase: 'Succeeded' }, result: { prepared: 'private-result' }, run: 'private-run' };
    const completed = await lookup(lookupContext, origins, attachedWorkflow, lookupInput, lookupOrigin, true);
    expect(completed).toMatchObject({ state: 'ready', result: { prepared: 'private-result' } });
    expect(JSON.stringify(completed)).not.toContain('private-run');
    expect(await lookup(lookupContext, origins, attachedWorkflow, lookupInput, lookupOrigin)).not.toHaveProperty('result');
    lookupResponse = { ...lookupResponse, status: { phase: 'Running' } };
    const unfinished = await lookup(lookupContext, origins, attachedWorkflow, lookupInput, lookupOrigin, true);
    expect(unfinished.state).toBe('not-ready');
    expect(JSON.stringify(unfinished)).not.toContain('private-result');
    lookupResponse = { state: 'admitted', admittedAt: '2026-09-06T00:00:00Z', observedAt: '2026-09-06T00:01:00Z', observation: { state: 'available' }, status: { phase: 'Succeeded' } };
    await expect(lookup(lookupContext, origins, attachedWorkflow, lookupInput, lookupOrigin, true)).rejects.toThrow('result is missing');

    const emittedHandlerFactory = (source: string) => new Function(
      source.replace('export function createHandler', 'function createHandler')
        + '\nreturn createHandler;',
    )() as (bindings?: Record<string, unknown>) => (...args: unknown[]) => Promise<unknown>;
    const ordinaryRuns: object[] = [];
    const ordinaryHandler = emittedHandlerFactory(generatedOriginalRun)({
      provision: {
        run: async (input: object, metadata: object) => {
          ordinaryRuns.push({ input, metadata });
          return { accepted: true };
        },
      },
    });
    expect(await ordinaryHandler({ input: { tenantId: 'retained-tenant' } })).toEqual({ accepted: true });
    expect(ordinaryRuns).toEqual([{
      input: { tenantId: 'retained-tenant' },
      metadata: { idempotencyKey: 'retained-tenant' },
    }]);

    lookupRequests.length = 0;
    lookupResponse = { state: 'unobserved' };
    const emittedLookupHandler = emittedHandlerFactory(generatedOriginLookup)({
      provision: generatedWorkflowBinding,
    });
    expect(await emittedLookupHandler(
      { input: { tenantId: 'retained-tenant', requestKey: 'original-http-key' } },
      {
        lookupWorkflowStart: (workflow: unknown, input: object, origin: object) =>
          lookup(lookupContext, origins, workflow, input, origin),
      },
    )).toEqual({ state: 'unobserved' });
    expect(lookupRequests).toHaveLength(1);

    const recoveryStart = generatedEntrypoint.indexOf('async function recoverOriginalHttpWorkflow(');
    const recoveryEnd = generatedEntrypoint.indexOf('\n}\n', recoveryStart) + 3;
    const recoveryRequests: { path: string; options: { idempotencyKey: string; body: Record<string, unknown> } }[] = [];
    let recoveryCandidateResponse: object = { state: 'eligible', expectedRun: 'sealed-original-run', expectedAttempt: 1, phase: 'Failed' };
    const recover = new Function('workflowLookupBindings', 'validate', 'httpInvocationIdentity', 'workflowDispatchIdentity', 'workflowGatewayAdmission', 'workflowGatewayRequest', 'attachWorkflowGatewayRun',
      generatedEntrypoint.slice(errorStart, errorEnd) + '\n' + generatedEntrypoint.slice(lookupBindingStart, lookupBindingEnd) + '\n' + generatedEntrypoint.slice(recoveryStart, recoveryEnd) + '\nreturn recoverOriginalHttpWorkflow;')(
      bindings.workflowLookupBindings, (_schema: unknown, input: object) => input,
      identities.httpInvocationIdentity, identities.workflowDispatchIdentity,
      { sign: async (admission: object) => { expect(admission).toBe(currentAdmission); return 'fresh-recovery-admission'; } },
      async (_endpoint: string, path: string, options: { idempotencyKey: string; body: Record<string, unknown> }) => {
        recoveryRequests.push({ path, options });
        return path.endsWith('/recovery-candidate')
          ? recoveryCandidateResponse
          : { id: 'sealed-recovery-run', admittedAt: '2026-09-09T03:45:00Z' };
      },
      (_endpoint: string, _contract: string, runId: string) => ({
        id: runId, result: async () => ({ prepared: 'recovered-result' }),
      }),
    );
    expect(await recover(lookupContext, origins, generatedWorkflowBinding, lookupInput, lookupOrigin,
      { expectedAttempt: 1, recoveryRequestId: 'operator-recovery-one' }))
      .toEqual({ prepared: 'recovered-result' });
    expect(recoveryRequests.map(({ path }) => path)).toEqual([
      '/v1/workflows/tenant.provision.v1/runs/recovery-candidate',
      '/v1/workflows/tenant.provision.v1/runs/recover',
    ]);
    expect(recoveryRequests[0]?.options.idempotencyKey).toBe(expectedKey);
    expect(recoveryRequests[0]?.options.body).toEqual({
      input: lookupInput,
      admission: 'fresh-recovery-admission',
      recovery: { expectedAttempt: 1, recoveryRequestId: 'operator-recovery-one' },
    });
    expect(recoveryRequests[1]?.options.body).toEqual({
      input: lookupInput,
      admission: 'fresh-recovery-admission',
      recovery: { expectedRun: 'sealed-original-run', expectedAttempt: 1, recoveryRequestId: 'operator-recovery-one' },
    });
    recoveryRequests.length = 0;
    recoveryCandidateResponse = { state: 'reserved', expectedRun: 'sealed-original-run', expectedAttempt: 1 };
    expect(await recover(lookupContext, origins, attachedWorkflow, lookupInput, lookupOrigin,
      { expectedAttempt: 1, recoveryRequestId: 'operator-recovery-one' }))
      .toEqual({ prepared: 'recovered-result' });
    expect(recoveryRequests.map(({ path }) => path)).toEqual([
      '/v1/workflows/tenant.provision.v1/runs/recovery-candidate',
      '/v1/workflows/tenant.provision.v1/runs/recover',
    ]);
    recoveryRequests.length = 0;
    recoveryCandidateResponse = { state: 'recovered', id: 'sealed-retained-successor', admittedAt: '2026-09-09T03:45:00Z', attempt: 2 };
    expect(await recover(lookupContext, origins, attachedWorkflow, lookupInput, lookupOrigin,
      { expectedAttempt: 1, recoveryRequestId: 'operator-recovery-one' }))
      .toEqual({ prepared: 'recovered-result' });
    expect(recoveryRequests.map(({ path }) => path)).toEqual([
      '/v1/workflows/tenant.provision.v1/runs/recovery-candidate',
    ]);
    await expect(recover(lookupContext, origins, attachedWorkflow, lookupInput, lookupOrigin,
      { expectedAttempt: 1, recoveryRequestId: '' })).rejects.toThrow('workflow_recovery_request_invalid');

    recoveryRequests.length = 0;
    recoveryCandidateResponse = { state: 'eligible', expectedRun: 'sealed-original-run', expectedAttempt: 1, phase: 'Failed' };
    const emittedRecoveryHandler = emittedHandlerFactory(generatedOriginRecovery)({
      provision: generatedWorkflowBinding,
    });
    expect(await emittedRecoveryHandler(
      {
        input: {
          tenantId: 'retained-tenant',
          requestKey: 'original-http-key',
          recoveryRequestId: 'operator-recovery-one',
        },
      },
      {
        recoverOriginalWorkflow: (
          workflow: unknown,
          input: object,
          origin: object,
          recovery: object,
        ) => recover(lookupContext, origins, workflow, input, origin, recovery),
      },
    )).toEqual({ prepared: 'recovered-result' });
    expect(recoveryRequests.map(({ path }) => path)).toEqual([
      '/v1/workflows/tenant.provision.v1/runs/recovery-candidate',
      '/v1/workflows/tenant.provision.v1/runs/recover',
    ]);
    const emittedUnboundRecoveryHandler = emittedHandlerFactory(generatedOriginRecovery)({
      provision: { run: async () => ({ accepted: true }) },
    });
    await expect(emittedUnboundRecoveryHandler(
      {
        input: {
          tenantId: 'retained-tenant',
          requestKey: 'original-http-key',
          recoveryRequestId: 'operator-recovery-one',
        },
      },
      {
        recoverOriginalWorkflow: (
          workflow: unknown,
          input: object,
          origin: object,
          recovery: object,
        ) => recover(lookupContext, origins, workflow, input, origin, recovery),
      },
    )).rejects.toThrow('workflow_recovery_origin_invalid');

    const requestBindings = {
      process: { env: { ARCHIMANCY_DEPLOYMENT_TARGET: 'kubernetes' } }, AbortSignal,
      workflowGatewayToken: async () => 'workload-token',
      workflowGatewayAdmission: { sign: async (admission: object) => {
        expect(admission).toBe(currentAdmission); return 'signed-current-admission';
      } },
      fetch: async (_url: string, options: { headers: Record<string, string> }) => {
        expect(options.headers['x-archimancy-workflow-admission']).toBe('signed-current-admission');
        return { ok: false, status: 403, json: async () => ({ error: 'workflow-reference-not-authorized' }) };
      },
    };
    const gatewayRequest = new Function(...Object.keys(requestBindings),
      `${generatedEntrypoint.slice(errorStart, errorEnd)};
       ${generatedEntrypoint.slice(requestStart, requestEnd)}; return workflowGatewayRequest;`,
    )(...Object.values(requestBindings));
    await expect(gatewayRequest('http://gateway', '/runs/reference', { admission: currentAdmission }))
      .rejects.toMatchObject({ status: 403, code: 'workflow_authorization_denied' });


    expect(generatedEntrypoint).toContain(
      "from '@archimancy/runtime-s3'",
    );
    expect(generatedEntrypoint).toContain(
      'installApplicationObjectStorageRuntimeResolver',
    );
    expect(generatedEntrypoint).toContain(
      '"Artifacts": createApplicationObjectStoreRuntimeHandle',
    );
    expect(generatedEntrypoint).toContain('"maxObjectBytes":4096');
    expect(generatedEntrypoint).toContain('"deletion":"retained"');
    expect(generatedEntrypoint).toContain("kind: 'operation'");
    expect(generatedEntrypoint).toContain('identity: operation.id');
    expect(generatedEntrypoint).toContain('definition: operation.id');
    expect(generatedEntrypoint).toContain("relationship: 'synchronous'");
    expect(generatedEntrypoint).toContain(
      'const operationIdempotencyKey = nextOperationIdempotencyKey(operation.id);',
    );
    expect(generatedEntrypoint).toContain(
      '() => invoke(operationInput, { idempotencyKey: operationIdempotencyKey })',
    );
    expect(generatedEntrypoint).toContain('occurrences: new Map()');
    expect(generatedEntrypoint).toContain('failure.retryable = false');
    expect(generatedEntrypoint).toContain(
      'if (error?.retryable === false) throw error',
    );
    expect(generatedEntrypoint).toContain(
      'workflowDispatchIdentity(context.invocationId, contractName, input, callerKey, occurrence)',
    );
    expect(generatedEntrypoint).toContain(
      'correlationId:\n      metadata?.correlationId ?? context.admission.correlationId',
    );
    expect(generatedEntrypoint).not.toContain(
      'withApplicationWorkflowCausalPrincipal({',
    );
    expect(generatedEntrypoint).toContain(
      "purpose: 'archimancy.workflow-gateway-admission/v1'",
    );
    expect(generatedEntrypoint).toMatch(
      /"Post":\s*\{\s*"find":\s*modelHandle\("Post"\)\["find"\]/u,
    );
    expect(generatedEntrypoint).toMatch(
      /applicationPostgresModelReadClients\(\s*sql,\s*route\.transaction\.models,\s*\{\s*values:\s*applicationRequestContextValues\([\s\S]*?digest:\s*principal\.trustedContextDigest,[\s\S]*?changeScopes:\s*applicationRelationalChangeScopes/u,
    );
    expect(generatedEntrypoint).not.toContain(
      '"Billing": modelHandle("Post")',
    );
    const deployment = artifacts[0]!.resources.find(
      (resource) => resource.kind === 'Deployment',
    );
    const podSpec = deployment?.spec?.template
      && typeof deployment.spec.template === 'object'
      ? Reflect.get(deployment.spec.template, 'spec')
      : undefined;
    const containers = podSpec && typeof podSpec === 'object'
      ? Reflect.get(podSpec, 'containers')
      : undefined;
    const environment = Array.isArray(containers)
      && containers[0]
      && typeof containers[0] === 'object'
      ? Reflect.get(containers[0], 'env')
      : undefined;
    expect(deployment?.spec?.replicas).toBe(2);
    expect(Reflect.get(containers[0] as object, 'startupProbe')).toEqual({
      httpGet: { path: '/healthz', port: 'http' }, periodSeconds: 5, failureThreshold: 60, timeoutSeconds: 2,
    });
    expect(Reflect.get(containers[0] as object, 'livenessProbe')).toMatchObject({ periodSeconds: 10, failureThreshold: 3 });
    expect(Reflect.get(containers[0] as object, 'resources')).toEqual({
      requests: { cpu: '25m', memory: '256Mi' },
      limits: { cpu: '1', memory: '512Mi' },
    });
    expect(
      Array.isArray(environment)
        ? environment.map((entry) => Reflect.get(entry, 'name'))
        : [],
    ).toEqual(expect.arrayContaining([
      'ARCHIMANCY_APPLICATION_NAME',
      'ARCHIMANCY_NAMESPACE',
      'ARCHIMANCY_HTTP_CONTEXT_SECRET',
      'ARCHIMANCY_NATS_SERVERS',
      'ARCHIMANCY_DATABASE_MAIN_URL',
      'ARCHIMANCY_WORKFLOW_GATEWAY_TOKEN_FILE',
      'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
      'ARCHIMANCY_OBJECT_STORAGE_BUCKET',
      'ARCHIMANCY_OBJECT_STORAGE_REGION',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
    ]));
    expect(Reflect.get(containers[0] as object, 'volumeMounts')).toEqual([
      expect.objectContaining({
        name: 'workflow-gateway-token',
        readOnly: true,
      }),
    ]);
    expect(Reflect.get(podSpec as object, 'volumes')).toEqual([
      expect.objectContaining({
        name: 'workflow-gateway-token',
        projected: expect.objectContaining({
          defaultMode: 0o444,
          sources: [expect.objectContaining({
            serviceAccountToken: expect.objectContaining({
              audience: 'https://kubernetes.default.svc',
            }),
          })],
        }),
      }),
    ]);
    const natsServers = Array.isArray(environment)
      ? environment.find(
          (entry) => Reflect.get(entry, 'name') === 'ARCHIMANCY_NATS_SERVERS',
        )
      : undefined;
    expect(Reflect.get(natsServers as object, 'value')).toBe(
      applicationGraphJsonStringArray([selectedEventLogServer]),
    );
    expect(Reflect.get(natsServers as object, 'value')).not.toContain(
      'archimancy-events',
    );

    const awsOutDir = await mkdtemp(
      join(tmpdir(), 'archimancy-http-worker-aws-'),
    );
    directories.push(awsOutDir);
    await emitGeneratedApplicationHttpServers({
      entrypoint: compilerTestEntrypoint,
      graph: graphWithSelectedEventLog,
      operationCatalog: compileApplicationOperationCatalog(
        graphWithSelectedEventLog,
      ),
      outDir: awsOutDir,
      executionTarget: 'aws',
    });
    const awsGeneratedEntrypoint = await readFile(
      join(awsOutDir, 'public-api', 'http.generated.ts'),
      'utf8',
    );
    expect(awsGeneratedEntrypoint).toContain(
      "from '@archimancy/runtime-aws/kinesis'",
    );
    expect(awsGeneratedEntrypoint).not.toContain(
      "from '@archimancy/runtime-nats/event-log'",
    );
  }, 120_000);

  it('compiles app.http into one OCI worker and removes the raw server bundle', async () => {
    const directory = await mkdtemp(
      join(process.cwd(), '.tmp-archimancy-http-pipeline-'),
    );
    directories.push(directory);
    const entrypoint = join(directory, 'entrypoint.ts');
    await mkdir(join(directory, 'migrations'));
    await writeFile(
      join(directory, 'migrations', '0000_posts.sql'),
      'create table pipeline_http_posts (id text primary key, body text not null, revision text not null default \'\');\n',
    );
    await writeFile(entrypoint, `
import { Database as Databases, EventLog, IdentityProvider, TransactionalDatabase, WorkflowEngine, WorkflowGateway, app, workflow } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { ApplicationTaskOperationAuthorityError, ApplicationTaskOperationFailedError, ApplicationTaskOperationRejectedError, ApplicationCommandAdmissionConflictError } from '@archimancy/archimancy/task-operation-runtime';
import { pgTable, text } from 'drizzle-orm/pg-core';

const posts = pgTable('pipeline_http_posts', {
  id: text('id').primaryKey(),
  body: text('body').notNull(),
  revision: text('revision').notNull().default(''),
});
const application = app('pipeline-http', {
  namespace: 'pipeline-http',
  spec: type({ profile: "'starter' | 'dedicated'" }),
  status: type({ ready: 'boolean' }),
});
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter',
  application: 'pipeline-http',
  subject: 'alice',
  audience: ['pipeline-http'],
  catalogRevision: 'catalog-v1',
  authorityRevision: 'authority-v1',
}));
const events = EventLog.jetStream({
  name: 'events',
  namespace: 'pipeline-http',
  provision: false,
  servers: ['nats://events.pipeline-http.svc:4222'],
});
application.provide(EventLog, events);
// Private workflow calls need a WorkflowGateway, which only a profile selects;
// the profile then also selects the WorkflowEngine, aliased from the
// installation-selected binding that owns its credential branches.
const DurableWorkflows = WorkflowEngine.named('durable');
const hatchet = () => WorkflowEngine.hatchet({
  namespace: 'pipeline-http',
  tokenKey: 'token',
  workerTokenSecret: {
    apiVersion: 'v1',
    kind: 'Secret',
    name: 'pipeline-http-workflow-token',
    namespace: 'pipeline-http',
  },
});
application.profile(application.installation.spec, 'profile')
  .provide(DurableWorkflows)
  .starter(hatchet)
  .dedicated(hatchet)
  .exhaustive();
application.provide(WorkflowEngine, application.inject(DurableWorkflows));
application.profile('starter', profile => {
  const workflows = hatchet();
  profile.provide(DurableWorkflows, workflows);
  profile.provide(WorkflowEngine, workflows);
  profile.provide(WorkflowGateway, WorkflowGateway.kubernetes());
  profile.provide(TransactionalDatabase, Databases.postgres({
    name: 'pipeline-http',
    clusterName: 'pipeline-http-models',
    namespace: 'pipeline-http',
    database: 'pipeline_http',
  }));
  profile.provide(EventLog, events);
});
const Database = application.database.postgres('main', {
  schema: { posts },
  migrations: { path: './migrations' },
});
const Post = application.model(posts, { name: 'Post', database: Database });
Post.create.public();
const api = application.http('public-api', { replicas: 2 });
const Provision = workflow('tenant.provision.v1', {
  input: type({ tenantId: 'string' }),
  output: type({ accepted: 'boolean' }),
});
const provision = application.workflow(
  Provision,
  { retries: 1 },
  async () => ({ accepted: true }),
);
const provisionTenant = api.post('provision-tenant', '/tenants/provision', { internal: true,
  input: type({ tenantId: 'string' }),
  output: type({ accepted: 'boolean' }),
}, async ({ input }) => provision(input, {
  idempotencyKey: input.tenantId,
}));
provisionTenant.public();
const createPost = api.post('create-post', '/posts', { internal: true,
  input: type({ id: 'string', body: 'string' }),
  output: type({
    identity: 'string',
    value: { id: 'string', body: 'string', revision: 'string' },
    'revision?': 'string',
  }),
}, async ({ input }) => Post.create(input));
createPost.public();
export const pipelineHttpStack = application.composition;
`);

    const result = await compileTypeKroComposition({
      entrypoint,
      compositionName: 'pipelineHttpStack',
      profile: 'starter',
      outDir: join(directory, 'dist'),
      runtimeVersionRange: '^0.7.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1',
      adapter: 'wasmComponent',
      portability: {
        deterministicBuild: true,
        allowEnvironmentAccess: false,
        allowFilesystemAccess: false,
        allowNetworkAccess: false,
        allowedHostImports: [],
        sourceMaps: {
          emit: true,
          includeSourceContent: false,
          redactPaths: false,
        },
      },
    });

    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    expect(result.value.artifacts.httpArtifacts).toHaveLength(1);
    expect(result.value.artifacts.workflowArtifacts).toHaveLength(1);
    const workflowArtifact = result.value.artifacts.workflowArtifacts[0];
    expect(workflowArtifact?.resources.some((resource) =>
      resource.kind === 'Service'
      && Array.isArray(resource.spec?.ports)
      && resource.spec.ports.some((port) =>
        Reflect.get(port as object, 'name') === 'gateway'))).toBe(true);
    expect(workflowArtifact?.resources.some((resource) =>
      resource.kind === 'NetworkPolicy'
      && JSON.stringify(resource).includes('public-api'))).toBe(true);
    const workflowGeneratedSource = workflowArtifact
      ? await readFile(
          join(
            dirname(workflowArtifact.sourcePath),
            'workflow-worker.generated.ts',
          ),
          'utf8',
        )
      : '';
    expect(
      workflowGeneratedSource,
    ).toContain(
      '{"namespace":"pipeline-http","serviceAccount":"public-api","operator":"public-api","contracts":["tenant.provision.v1"],"queryObservations":[]}',
    );
    expect(workflowGeneratedSource).toContain('gatewayCallerContracts');
    expect(workflowGeneratedSource).toContain(
      "from '@archimancy/runtime-kubernetes/workflow-gateway-admission'",
    );
    expect(workflowGeneratedSource).not.toContain(
      "from '@kubernetes/client-node'",
    );
    expect(workflowGeneratedSource).toContain(
      "audiences: ['https://kubernetes.default.svc']",
    );
    expect(workflowGeneratedSource).toContain(
      '!gatewayCallerContracts.get(gatewayCaller)?.has(contract)',
    );
    expect(workflowGeneratedSource).toContain('admission-invalid');
    const resources = result.value.artifacts.resources.filter((resource) =>
      resource.metadata?.name === 'public-api'
      || resource.metadata?.name === 'public-api-source');
    expect(resources.filter((resource) =>
      resource.kind === 'Deployment')).toHaveLength(1);
    expect(resources.filter((resource) =>
      resource.kind === 'Service')).toHaveLength(1);
    expect(resources.some((resource) =>
      resource.kind === 'ConfigMap'
      && resource.metadata?.name === 'public-api-source')).toBe(false);
    const deployment = resources.find((resource) =>
      resource.kind === 'Deployment');
    expect(deployment?.metadata?.labels).toMatchObject({
      'app.kubernetes.io/component': 'typed-http',
    });
  }, 120_000);

  it('compiles an injected provider operation without application runtime glue', async () => {
    const directory = await mkdtemp(
      join(process.cwd(), '.tmp-archimancy-provider-http-'),
    );
    directories.push(directory);
    const entrypoint = join(directory, 'entrypoint.ts');
    await mkdir(join(directory, 'migrations'));
    await writeFile(
      join(directory, 'migrations', '0000_provider_records.sql'),
      'create table provider_records (id text primary key);\n',
    );
    const providerPackage = join(
      directory,
      'node_modules',
      '@fixture',
      'acquisition',
    );
    await mkdir(providerPackage, { recursive: true });
    await writeFile(
      join(providerPackage, 'package.json'),
      JSON.stringify({
        name: '@fixture/acquisition',
        version: '1.0.0',
        type: 'module',
        exports: {
          '.': './index.js',
          './runtime': './runtime.js',
        },
      }),
    );
    await writeFile(join(providerPackage, 'runtime.js'), `
export async function acquireItem(input) {
  return { value: (process.env.ACQUISITION_SOURCE || 'missing') + ':' + input.id };
}
`);
    await writeFile(join(providerPackage, 'index.js'), `
import { defineApplicationProvider, module } from '@archimancy/archimancy';
export const AcquisitionProvider = defineApplicationProvider({
  interface: 'AcquisitionProvider',
  version: 'v1alpha1',
  runtime: {
    bind(implementation) {
      return {
        env: { ACQUISITION_SOURCE: implementation.source },
        secretEnv: {
          ACQUISITION_TOKEN: {
            secret: implementation.credentialSecret,
            key: 'token',
          },
        },
        readiness: {
          dependencies: [implementation.credentialSecret],
          condition: 'the selected acquisition credential is projected',
          timeoutSeconds: 30,
        },
      };
    },
    operations: {
      acquire: {
        module: '@fixture/acquisition/runtime',
        export: 'acquireItem',
        access: {
          kind: 'provider',
          operations: ['connection.use', 'network.connect'],
        },
      },
    },
  },
  accepts: candidate => candidate?.kind === 'acquisition'
    && candidate.credentialSecret?.kind === 'Secret'
    && typeof candidate.acquire === 'function',
}).named('primary');
export const acquisition = module('acquisition', application => {
  const provider = application.inject(AcquisitionProvider);
  const acquire = provider.acquire;
  async function acquireThroughHelper(input) {
    return acquire(input);
  }
  return Object.freeze({ acquire, acquireThroughHelper });
});
`);
    await writeFile(entrypoint, `
import { IdentityProvider, app } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { ApplicationTaskOperationAuthorityError, ApplicationTaskOperationFailedError, ApplicationTaskOperationRejectedError, ApplicationCommandAdmissionConflictError } from '@archimancy/archimancy/task-operation-runtime';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { AcquisitionProvider, acquisition } from '@fixture/acquisition';

const application = app('provider-http', {
  namespace: 'provider-http',
  spec: type({ profile: "'starter' | 'dedicated'" }),
  status: type({ ready: 'boolean' }),
});
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter',
  application: 'provider-http',
  subject: 'alice',
  audience: ['provider-http'],
  catalogRevision: 'catalog-v1',
  authorityRevision: 'authority-v1',
}));
const records = pgTable('provider_records', { id: text('id').primaryKey() });
const database = application.database.postgres('main', {
  schema: { records },
  migrations: { path: './migrations' },
});
application.model(records, { name: 'ProviderRecord', database });
const implementation = (source, secretName) => ({
  kind: 'acquisition',
  source,
  credentialSecret: {
    apiVersion: 'v1',
    kind: 'Secret',
    name: secretName,
    namespace: 'provider-http',
  },
  async acquire(input) { return { value: this.source + ':' + input.id }; },
});
application.profile(application.installation.spec, 'profile')
  .provide(AcquisitionProvider)
  .starter(() => implementation('starter', 'acquisition-starter'))
  .dedicated(() => implementation('dedicated', 'acquisition-dedicated'))
  .exhaustive();
const provider = application.inject(AcquisitionProvider);
const { acquire, acquireThroughHelper } = acquisition(application);
const api = application.http('public-api');
api.post('acquire-direct', '/acquire/direct', { internal: true,
  input: type({ id: 'string' }),
  output: type({ value: 'string' }),
}, async ({ input }) => provider.acquire(input)).public();
api.post('acquire-extracted', '/acquire/extracted', { internal: true,
  input: type({ id: 'string' }),
  output: type({ value: 'string' }),
}, async ({ input }) => acquire(input)).public();
api.post('acquire-helper', '/acquire/helper', { internal: true,
  input: type({ id: 'string' }),
  output: type({ value: 'string' }),
}, async ({ input }) => acquireThroughHelper(input)).public();
api.webhook('signed-event', '/webhooks/signed', {
  event: type({ id: 'string', nonce: 'string' }),
  output: type({ received: 'boolean' }),
  responseHeaders: ['neutral-verification'],
  authenticate: async request => {
    const verified = await provider.acquire({ id: new TextDecoder().decode(request.body) });
    return { id: verified.value, nonce: 'echo:' + verified.value };
  },
}, async ({ input }, context) => {
  context.response.setHeader('neutral-verification', input.nonce);
  return { received: true };
});
const health = application.http('health-api');
health.post('health', '/health', { internal: true,
  input: type({}),
  output: type({ ok: 'boolean' }),
}, async () => ({ ok: true })).public();
export const providerHttpStack = application.composition;
`);

    const compilation = {
      entrypoint,
      compositionName: 'providerHttpStack',
      outDir: join(directory, 'dist'),
      runtimeVersionRange: '^0.8.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1',
      adapter: 'wasmComponent',
      portability: {
        deterministicBuild: true,
        allowEnvironmentAccess: false,
        allowFilesystemAccess: false,
        allowNetworkAccess: false,
        allowedHostImports: [],
        sourceMaps: {
          emit: true,
          includeSourceContent: false,
          redactPaths: false,
        },
      },
    } as const;
    const result = await compileTypeKroComposition(compilation);

    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const artifact = result.value.artifacts.httpArtifacts.find(
      (candidate) => candidate.serverId === 'server.public-api',
    );
    if (!artifact) throw new Error('Expected a generated provider HTTP worker.');
    const source = await generatedProgramSource(artifact);
    // The webhook authenticator receives the route's selected provider
    // bindings, and the success response may carry its declared header.
    const generated = await readdir(dirname(artifact.sourcePath));
    const authenticatorFile = generated.find(file => /^webhook-authenticate-\d+\.generated\.ts$/u.test(file));
    if (!authenticatorFile) throw new Error('Expected a generated webhook authenticator: ' + generated.join(', '));
    const authenticator = await readFile(join(dirname(artifact.sourcePath), authenticatorFile), 'utf8');
    expect(authenticator).toContain('export function createAuthenticator(__archimancyBindings = {})');
    expect(authenticator).toMatch(/const provider = __archimancyBindings\["provider"\]/u);
    expect(authenticator).not.toContain('application.inject');
    const server = await readFile(join(dirname(artifact.sourcePath), 'http.generated.ts'), 'utf8');
    expect(server).toContain('route.createAuthenticator(route.bindings)');
    expect(server).toContain('responseHeaders: ["neutral-verification"]');
    const setterStart = server.indexOf('...(route.responseHeaders.length > 0');
    const setterEnd = server.indexOf('}) } : {}),', setterStart) + '}) } : {})'.length;
    expect(setterStart).toBeGreaterThan(0);
    const contextFor = new Function('route', 'responseHeaders', 'isApplicationWebhookResponseHeaderValue',
      'return ({ ' + server.slice(setterStart, setterEnd) + ' });') as (route: object, headers: Map<string, string>, valid: typeof isApplicationWebhookResponseHeaderValue) => { response?: { setHeader(name: string, value: string): void } };
    const sent = new Map<string, string>();
    const declaredContext = contextFor({ id: 'signed-event', responseHeaders: ['neutral-verification'] }, sent, isApplicationWebhookResponseHeaderValue);
    declaredContext.response?.setHeader('neutral-verification', 'echo:nonce');
    expect(() => declaredContext.response?.setHeader('neutral-other', 'value')).toThrow('undeclared response header');
    expect(() => declaredContext.response?.setHeader('neutral-verification', 'line\r\nset-cookie: a')).toThrow('invalid response header value');
    expect([...sent]).toEqual([['neutral-verification', 'echo:nonce']]);
    expect(contextFor({ id: 'plain', responseHeaders: [] }, new Map(), isApplicationWebhookResponseHeaderValue).response).toBeUndefined();
    expect(source).toContain('ARCHIMANCY_PROFILE_VARIANT');
    expect(source).toContain('acquireItem');
    // The production bundle may inline and rename the framework wrapper. Its
    // admitted provider-operation descriptor is the stable semantic evidence.
    expect(source).toMatch(/(?:"interface"|interface):"AcquisitionProvider"/u);
    expect(source).toMatch(/(?:"member"|member):"acquire"/u);
    expect(source).toContain('dedicated');
    const deployment = artifact.resources.find(
      (resource) => resource.kind === 'Deployment',
    );
    const deploymentSource = JSON.stringify(deployment);
    expect(deploymentSource).toContain('ARCHIMANCY_PROFILE_VARIANT');
    expect(deploymentSource).toContain('ACQUISITION_SOURCE');
    expect(deploymentSource).toContain('ACQUISITION_TOKEN');
    expect(deploymentSource).toContain('acquisition-starter');
    const unrelated = result.value.artifacts.httpArtifacts.find(
      (candidate) => candidate.serverId === 'server.health-api',
    );
    expect(JSON.stringify(unrelated?.resources ?? [])).not.toContain(
      'ACQUISITION_TOKEN',
    );
    const graph = JSON.parse(
      await readFile(
        result.value.artifacts.applicationGraphJsonPath ?? '',
        'utf8',
      ),
    ) as ApplicationGraph;
    const providerNode = graph.nodes.find(
      (node) => node.kind === 'provider'
        && node.interface === 'AcquisitionProvider',
    );
    const authorityModel = graph.nodes.find(node => node.kind === 'model' && node.name === 'ProviderRecord');
    if (authorityModel?.kind !== 'model') throw new Error('Expected authority model');
    expect(graph.edges).toContainEqual({ from: { nodeId: 'server.health-api' }, relationship: 'dependsOn', to: { nodeId: authorityModel.database.nodeId } });
    expect(providerNode?.kind).toBe('provider');
    if (providerNode?.kind !== 'provider') return;
    expect(providerNode.config?.callableRuntime).toMatchObject({
      kind: 'profileSelection',
      cases: {
        starter: {
          runtime: {
            env: { ACQUISITION_SOURCE: 'starter' },
            secretEnv: {
              ACQUISITION_TOKEN: {
                secret: expect.objectContaining({
                  kind: 'Secret',
                  name: 'acquisition-starter',
                }),
                key: 'token',
              },
            },
            readiness: expect.objectContaining({
              condition: 'the selected acquisition credential is projected',
              timeoutSeconds: 30,
            }),
          },
        },
      },
    });
    expect(
      [...applicationProviderConsumerWorkloads(
        graph,
        new Set([providerNode.id]),
      )],
    ).toEqual(['public-api']);
    const serverNode = graph.nodes.find(
      (node) => node.kind === 'server' && node.id === 'server.public-api',
    );
    expect(
      serverNode?.kind === 'server'
        ? serverNode.routes.flatMap(
            (route) => route.functionNative?.providerBindings ?? [],
          )
        : [],
    ).toEqual(expect.arrayContaining([
      expect.objectContaining({
        provider: expect.objectContaining({ nodeId: providerNode.id }),
        operation: expect.objectContaining({
          runtime: expect.objectContaining({
            access: expect.objectContaining({
              operations: expect.arrayContaining([
                'connection.use',
                'network.connect',
              ]),
            }),
          }),
        }),
      }),
    ]));
    const access = deriveApplicationGraphFoundation(graph)
      .runtimeAccess.filter(
        (requirement) =>
          requirement.target.capabilityId === providerNode.id,
      );
    expect(access).toEqual(expect.arrayContaining([
      expect.objectContaining({
        consumer: expect.objectContaining({ nodeId: 'server.public-api' }),
        target: expect.objectContaining({ operation: 'connection.use' }),
      }),
      expect.objectContaining({
        consumer: expect.objectContaining({ nodeId: 'server.public-api' }),
        target: expect.objectContaining({ operation: 'network.connect' }),
      }),
    ]));
    expect(
      access.every(
        (requirement) => requirement.consumer.nodeId === 'server.public-api',
      ),
    ).toBe(true);
    const repeated = await compileTypeKroComposition({
      ...compilation,
      outDir: join(directory, 'dist-repeat'),
    });
    expect(repeated.ok, repeated.ok ? undefined : repeated.error.message).toBe(true);
    if (!repeated.ok) return;
    const repeatedArtifact = repeated.value.artifacts.httpArtifacts.find(
      (candidate) => candidate.serverId === 'server.public-api',
    );
    expect(repeatedArtifact?.digest).toBe(artifact.digest);
    if (!repeatedArtifact) throw new Error('Expected the repeated HTTP artifact');
    expect(await generatedProgramSource(repeatedArtifact)).toBe(source);
    const missingRuntimeGraph = {
      ...graph,
      nodes: graph.nodes.filter(
        (node) => node.id !== 'server.health-api',
      ).map((node) =>
        node.kind !== 'server' || node.id !== 'server.public-api'
          ? node
          : {
              ...node,
              routes: node.routes.map((route) => ({
                ...route,
                ...(route.functionNative
                  ? {
                      functionNative: {
                        ...route.functionNative,
                        providerBindings:
                          route.functionNative.providerBindings?.map(
                            (binding) => ({
                              ...binding,
                              ...(binding.operation
                                ? {
                                    operation: {
                                      member: binding.operation.member,
                                    },
                                  }
                                : {}),
                            }),
                          ),
                      },
                    }
                  : {}),
              })),
            }),
      edges: graph.edges.filter(
        (edge) => edge.from.nodeId !== 'server.health-api'
          && edge.to.nodeId !== 'server.health-api',
      ),
    } as ApplicationGraph;
    await expect(
      emitGeneratedApplicationHttpServers({
        entrypoint: compilerTestEntrypoint,
        graph: missingRuntimeGraph,
        outDir: join(directory, 'missing-runtime'),
      }),
    ).rejects.toThrow(/has no public static runtime operation/);
    const placementOnlyGraph = {
      ...missingRuntimeGraph,
      nodes: missingRuntimeGraph.nodes.map((node) =>
        node.kind !== 'server'
          ? node
          : {
              ...node,
              routes: node.routes.map((route) => ({
                ...route,
                ...(route.functionNative
                  ? {
                      functionNative: {
                        ...route.functionNative,
                        providerBindings:
                          route.functionNative.providerBindings?.map(
                            ({ operation: _operation, ...binding }) => binding,
                          ),
                      },
                    }
                  : {}),
              })),
            }),
    } as ApplicationGraph;
    await expect(
      emitGeneratedApplicationHttpServers({
        entrypoint: compilerTestEntrypoint,
        graph: placementOnlyGraph,
        outDir: join(directory, 'placement-only'),
      }),
    ).rejects.toThrow(/has no callable operation metadata/);
  }, 120_000);

  it('hydrates a direct ML.model call through the qualified managed-worker provider', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-ml-http-'));
    directories.push(directory);
    await mkdir(join(directory, 'migrations'));
    await writeFile(join(directory, 'migrations', '0000_http.sql'), '-- fixture\n');
    const entrypoint = join(directory, 'entrypoint.ts');
    await writeFile(entrypoint, `
import { app, IdentityProvider } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { ApplicationTaskOperationAuthorityError, ApplicationTaskOperationFailedError, ApplicationTaskOperationRejectedError, ApplicationCommandAdmissionConflictError } from '@archimancy/archimancy/task-operation-runtime';
import { ML } from '@archimancy/ml';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('ml-http', { namespace: 'ml-http' });
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter', application: 'ml-http', subject: 'member', audience: ['ml-http'],
  catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
}));
const requests = pgTable('ml_requests', { id: text('id').primaryKey() });
const database = application.database.postgres('application', {
  schema: { requests }, migrations: { path: './migrations' },
});
application.model(requests, { name: 'MLRequest', database });
const artifact = ML.artifact({
  digest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  format: 'fixture',
  mediaType: 'application/vnd.archimancy.ml.fixture+json',
  sizeBytes: 128,
  modelVersion: '2026-08-31',
});
const RiskScore = ML.model('risk-score.v1', {
  input: type({ accountAgeDays: 'number.integer >= 0', amount: 'number >= 0' }),
  output: type({ score: '0 <= number <= 1', version: 'string' }),
}, {
  capabilities: [ML.predict, ML.batchPrediction],
  requirements: { deterministic: true, locality: 'local', maximumBatchSize: 8 },
});
application.provide(RiskScore, ML.deterministic({
  artifact, output: { score: 0.25, version: '2026-08-31' },
}));
const api = application.http('public-api');
api.post('risk-score', '/risk-score', { internal: true,
  input: type({ accountAgeDays: 'number.integer >= 0', amount: 'number >= 0' }),
  output: type({ score: '0 <= number <= 1', version: 'string', batchScore: '0 <= number <= 1' }),
}, async ({ input }) => {
  const prediction = await RiskScore(input);
  const batch = await RiskScore.batch([input], { partialFailure: 'fail' });
  const first = batch.items[0];
  if (!first || first.status !== 'succeeded') throw new Error('ML batch result is incomplete.');
  return { ...prediction.output, batchScore: first.output.score };
}).public();
export const mlHttpStack = application.composition;
`);
    const result = await compileTypeKroComposition({
      entrypoint,
      compositionName: 'mlHttpStack',
      outDir: join(directory, 'dist'),
      runtimeVersionRange: '^0.8.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1',
      adapter: 'wasmComponent',
      portability: {
        deterministicBuild: true,
        allowEnvironmentAccess: false,
        allowFilesystemAccess: false,
        allowNetworkAccess: false,
        allowedHostImports: [],
        sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false },
      },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const artifact = result.value.artifacts.httpArtifacts.find(
      (candidate) => candidate.serverId === 'server.public-api',
    );
    if (!artifact) throw new Error('Expected a generated ML HTTP worker.');
    const source = await generatedProgramSource(artifact);
    expect(source).toContain('predictApplicationML');
    expect(source).toContain('batchApplicationML');
    expect(source).toContain('instrumentApplicationProviderOperation');
    expect(source).toContain('withApplicationProviderBindings');
    expect(source).toMatch(/(?:"interface"|interface):"MLModel"/u);
    expect(source).toMatch(/(?:"member"|member):"predict"/u);
    const deployment = artifact.resources.find((resource) => resource.kind === 'Deployment');
    expect(JSON.stringify(deployment)).toContain(
      'ARCHIMANCY_ML_PROVIDER_MLMODEL_V1ALPHA1_RISK_SCORE_V1',
    );
  }, 120_000);

  it('emits multiple grouped HTTP servers with shared chunks when packRetainedRuntime is enabled', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-multi-http-retained-'));
    directories.push(directory);
    await mkdir(join(directory, 'migrations'));
    await writeFile(join(directory, 'migrations', '0000_http.sql'), '-- fixture\n');
    const application = app('multi-http-retained', { namespace: 'multi-http-retained' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'multi-http-retained', subject: 'member', audience: ['multi-http-retained'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    const entries = pgTable('multi_http_entries', { id: text('id').primaryKey() });
    const database = application.database.postgres('application', {
      schema: { entries }, migrations: { path: join(directory, 'migrations') },
    });
    application.model(entries, { name: 'MultiHttpEntry', database });
    const alpha = application.http('alpha-api');
    alpha.post('ping-alpha', '/alpha', {
      internal: true,
      input: type({ value: 'string' }),
      output: type({ ok: 'boolean', echo: 'string' }),
    }, async ({ input }) => ({ ok: true, echo: `alpha:${input.value}` })).public();
    const beta = application.http('beta-api');
    beta.post('ping-beta', '/beta', {
      internal: true,
      input: type({ value: 'string' }),
      output: type({ ok: 'boolean', echo: 'string' }),
    }, async ({ input }) => ({ ok: true, echo: `beta:${input.value}` })).public();

    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected application graph.');
    const artifacts = await emitGeneratedApplicationHttpServers({
      graph,
      outDir: directory,
      entrypoint: compilerTestEntrypoint,
      executionTarget: 'local',
      packRetainedRuntime: true,
    });
    expect(artifacts.map((artifact) => artifact.name).sort()).toEqual(['alpha-api', 'beta-api']);
    for (const artifact of artifacts) {
      expect(artifact.container.image).toMatch(/^archimancy\/multi-http-retained-typed-http-/u);
      expect(artifact.container.retainedPayload).toBeUndefined();
      expect(artifact.container.executionFiles?.files.some((file) => file.kind === 'module')).toBe(true);
    }
  }, 120_000);

  it('supports optional Idempotency-Key per POST route while keeping default POST routes required', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-http-optional-idempotency-'));
    directories.push(directory);
    await mkdir(join(directory, 'migrations'));
    await writeFile(join(directory, 'migrations', '0000_http.sql'), '-- fixture\n');
    const application = app('idempotency-mode-test', { namespace: 'idempotency-mode-test' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'idempotency-mode-test', subject: 'member', audience: ['idempotency-mode-test'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    const entries = pgTable('idempotency_entries', { id: text('id').primaryKey() });
    const database = application.database.postgres('application', {
      schema: { entries }, migrations: { path: join(directory, 'migrations') },
    });
    application.model(entries, { name: 'IdempotencyEntry', database });
    const api = application.http('idempotency-api');
    api.post('optional-read', '/optional', {
      internal: true,
      idempotency: 'optional',
      input: type({ value: 'string' }),
      output: type({ echo: 'string', key: 'string' }),
    }, async ({ input }, context) => ({ echo: input.value, key: context.idempotencyKey })).public();
    api.post('required-write', '/required', {
      internal: true,
      input: type({ value: 'string' }),
      output: type({ echo: 'string' }),
    }, async ({ input }) => ({ echo: input.value })).public();
    expect(() => api.post('invalid-mode', '/invalid', {
      internal: true,
      // typecast: verify authoring-time validation rejects unsupported idempotency modes.
      idempotency: 'never' as never,
      input: type({ value: 'string' }),
      output: type({ ok: 'boolean' }),
    }, async () => ({ ok: true }))).toThrow(/idempotency must be 'required' or 'optional'/u);

    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected application graph.');
    const [artifact] = await emitGeneratedApplicationHttpServers({
      graph,
      outDir: directory,
      entrypoint: compilerTestEntrypoint,
      executionTarget: 'local',
    });
    if (!artifact) throw new Error('Expected generated HTTP artifact.');
    const generatedEntrypoint = await readFile(
      join(directory, 'idempotency-api', 'http.generated.ts'),
      'utf8',
    );
    expect(generatedEntrypoint).toContain('id: "optional-read"');
    expect(generatedEntrypoint).toContain('idempotency: "optional"');
    expect(generatedEntrypoint).toContain('id: "required-write"');
    expect(generatedEntrypoint).toContain('idempotency: "required"');
    expect(generatedEntrypoint).toContain('requestIdempotencyKey(request, route.idempotency)');

    const errorStart = generatedEntrypoint.indexOf('class HttpFailure extends Error');
    const errorEnd = generatedEntrypoint.indexOf('\n}\n', errorStart) + 3;
    const keyStart = generatedEntrypoint.indexOf('function requestIdempotencyKey(');
    const keyEnd = generatedEntrypoint.indexOf('\n}\n', keyStart) + 3;
    const requestIdempotencyKey = new Function(
      'randomUUID',
      `${generatedEntrypoint.slice(errorStart, errorEnd)}\n${generatedEntrypoint.slice(keyStart, keyEnd)}\nreturn requestIdempotencyKey;`,
    )(() => '00000000-0000-4000-8000-000000000001') as (request: Request, mode?: string) => string;

    // Optional route succeeds without Idempotency-Key, preserves supplied key, and still rejects oversized keys.
    expect(requestIdempotencyKey(new Request('http://local/optional', { method: 'POST' }), 'optional'))
      .toBe('request:00000000-0000-4000-8000-000000000001');
    expect(requestIdempotencyKey(new Request('http://local/optional', {
      method: 'POST',
      headers: { 'idempotency-key': '  caller-key-1  ' },
    }), 'optional')).toBe('caller-key-1');
    expect(() => requestIdempotencyKey(new Request('http://local/optional', {
      method: 'POST',
      headers: { 'idempotency-key': 'x'.repeat(257) },
    }), 'optional')).toThrow('idempotency_key_required');

    // Default required route still enforces 400 idempotency_key_required when absent.
    expect(() => requestIdempotencyKey(new Request('http://local/required', { method: 'POST' }), 'required'))
      .toThrow('idempotency_key_required');
    expect(requestIdempotencyKey(new Request('http://local/required', {
      method: 'POST',
      headers: { 'idempotency-key': 'req-123' },
    }), 'required')).toBe('req-123');
  }, 120_000);

  it('assigns per-request ordinal idempotency keys when an HTTP route invokes the same operation multiple times in a loop', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-http-op-loop-idempotency-'));
    const application = app('loop-idempotency-api', { namespace: 'loop-idempotency-api' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'loop-idempotency-api',
      subject: 'operator',
      audience: ['loop-idempotency-api'],
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    }));
    const items = pgTable('loop_items', { id: text('id').primaryKey(), title: text('title').notNull() });
    const database = application.database.postgres('main', {
      schema: { items },
      migrations: { path: './migrations' },
    });
    const Item = application.model(items, { name: 'LoopItem', database });
    const api = application.http('loop-api');
    api.post('batch-create', '/items/batch', {
      internal: true,
      input: type({ titles: 'string[]' }),
      output: type({ count: 'number' }),
    }, async ({ input }) => {
      for (let index = 0; index < input.titles.length; index += 1) {
        await Item.create({ id: `item-${index}`, title: input.titles[index] ?? '' });
      }
      return { count: input.titles.length };
    }).public();

    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected application graph.');
    const [artifact] = await emitGeneratedApplicationHttpServers({
      graph,
      outDir: directory,
      entrypoint: compilerTestEntrypoint,
      executionTarget: 'local',
    });
    if (!artifact) throw new Error('Expected generated HTTP artifact.');
    const generatedEntrypoint = await readFile(
      join(directory, 'loop-api', 'http.generated.ts'),
      'utf8',
    );
    expect(generatedEntrypoint).toContain('const operationOccurrences = new Map();');
    expect(generatedEntrypoint).toContain('const nextOperationIdempotencyKey = (operationId) => {');
    expect(generatedEntrypoint).toContain('const operationIdempotencyKey = nextOperationIdempotencyKey(operation.id);');

    const helperStart = generatedEntrypoint.indexOf('const operationOccurrences = new Map();');
    const helperEnd = generatedEntrypoint.indexOf('const execute = {', helperStart);
    expect(helperStart).toBeGreaterThan(0);
    expect(helperEnd).toBeGreaterThan(helperStart);
    const nextOperationIdempotencyKey = new Function(
      'idempotencyKey',
      `${generatedEntrypoint.slice(helperStart, helperEnd)}\nreturn nextOperationIdempotencyKey;`,
    )('req-batch-1') as (operationId: string) => string;

    // 1st call keeps exact backward-compatible key; 2nd and 3rd calls append ordinal suffix.
    expect(nextOperationIdempotencyKey('models.LoopItem.create.v1')).toBe('req-batch-1:models.LoopItem.create.v1');
    expect(nextOperationIdempotencyKey('models.LoopItem.create.v1')).toBe('req-batch-1:models.LoopItem.create.v1:2');
    expect(nextOperationIdempotencyKey('models.LoopItem.create.v1')).toBe('req-batch-1:models.LoopItem.create.v1:3');
    // Distinct operation starts its own 1st-call counter without suffix.
    expect(nextOperationIdempotencyKey('models.LoopItem.update.v1')).toBe('req-batch-1:models.LoopItem.update.v1');
  }, 120_000);
});
