import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type ApplicationStreamProcessContext,
  app,
  applicationGraphFor,
  event,
  WorkflowEngine,
} from '@archimancy/archimancy';
import { bindApplicationCallableDependencies } from '@archimancy/archimancy/provider-extension-runtime';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { admitDestinationFromDependency } from './fixtures/destination-scope-helper.js';

function attachDestinationHelperDependency(processor: {
  readonly handlerSource: string;
}): void {
  const transformedNamespace = /\b(__vite_ssr_import_[0-9]+__)\.admitDestinationFromDependency\b/u
    .exec(processor.handlerSource)?.[1];
  const source = transformedNamespace
    ? `import * as ${transformedNamespace} from "./fixtures/destination-scope-helper.js";`
    : 'import { admitDestinationFromDependency } from "./fixtures/destination-scope-helper.js";';
  Reflect.deleteProperty(processor, 'handlerUnresolved');
  Reflect.set(processor, 'handlerDependencies', {
    source,
    resolveDir: dirname(import.meta.filename),
  });
}

function destinationApplication(options: {
  readonly grant: boolean;
  readonly captureRoute: boolean;
  readonly admission?: 'direct' | 'assignment' | 'alias' | 'dependency';
}) {
  const admission = options.admission ?? 'direct';
  const application = app(`destination-scope-${options.grant ? 'granted' : 'ungranted'}-${options.captureRoute ? 'route' : 'no-route'}-${admission}`, {
    namespace: 'destination-scope',
  });
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'destination-scope' }));
  const routes = pgTable('destination_scope_routes', {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull(),
    revision: text('revision').notNull(),
    policyRevision: text('policy_revision').notNull(),
  });
  const Database = application.database.postgres('application', { schema: { routes } });
  const Route = application.model(routes, { name: 'Route', database: Database });
  const RouteWithViews = Route.view('open', {
    input: type({ routeId: 'string' }),
    output: type({ id: 'string', workspaceId: 'string', revision: 'string', policyRevision: 'string' }).array(),
    database: Database,
    authorize: ({ principal }) => principal.kind === 'execution' && principal.serviceIdentity?.subject === 'dispatcher',
    run: async () => [],
  });
  const OpenRoutes = RouteWithViews.open;
  const dispatcher = application.serviceIdentity('dispatcher');
  if (options.grant) dispatcher.can(OpenRoutes);
  const Reevaluate = application.workflow('destination.reevaluate.v1', {
    input: type({ routeId: 'string' }),
    output: type({ accepted: 'boolean' }),
  }, async () => ({ accepted: true }));
  const RevisionPublished = event('destination.revision-published.v1', {
    payload: type({ routeId: 'string' }),
  });
  const revisions = application.stream(RevisionPublished, {
    database: Database,
    retention: { maxAgeSeconds: 3_600 },
    partitionBy: ({ routeId }) => routeId,
    authorize: () => false,
  });
  if (options.captureRoute && admission === 'direct') {
    async function dispatch(payload: { readonly routeId: string }, context: ApplicationStreamProcessContext<Readonly<Record<never, never>>, { readonly reevaluate: typeof Reevaluate }>) {
      const [route] = await OpenRoutes({ routeId: payload.routeId });
      if (!route) return;
      const destinationScope = await context.admitDestinationScope({
        trustedContext: { workspaceId: route.workspaceId },
        relationship: { id: route.id, revision: route.revision, destination: route.workspaceId },
        policy: { id: 'route-policy', revision: route.policyRevision },
      }, async evidence => {
        const [current] = await OpenRoutes({ routeId: evidence.relationship.id });
        return current?.revision === evidence.relationship.revision
          && current.workspaceId === evidence.relationship.destination
          && current.policyRevision === evidence.policy.revision;
      });
      await context.workflows.reevaluate(
        { routeId: route.id },
        { destinationScope },
      );
    }
    bindApplicationCallableDependencies(dispatch, [
      { identifier: 'OpenRoutes', value: OpenRoutes },
    ]);
    revisions.onEvent({ workflows: { reevaluate: Reevaluate } }, dispatch);
  } else if (options.captureRoute && admission === 'assignment') {
    async function dispatchAliased(payload: { readonly routeId: string }, context: ApplicationStreamProcessContext<Readonly<Record<never, never>>, { readonly reevaluate: typeof Reevaluate }>) {
      const [route] = await OpenRoutes({ routeId: payload.routeId });
      if (!route) return;
      const admit = context.admitDestinationScope;
      const destinationScope = await admit({
        trustedContext: { workspaceId: route.workspaceId },
        relationship: { id: route.id, revision: route.revision, destination: route.workspaceId },
        policy: { id: 'route-policy', revision: route.policyRevision },
      }, async evidence => {
        const [current] = await OpenRoutes({ routeId: evidence.relationship.id });
        return current?.revision === evidence.relationship.revision
          && current.workspaceId === evidence.relationship.destination
          && current.policyRevision === evidence.policy.revision;
      });
      await context.workflows.reevaluate(
        { routeId: route.id },
        { destinationScope },
      );
    }
    bindApplicationCallableDependencies(dispatchAliased, [
      { identifier: 'OpenRoutes', value: OpenRoutes },
    ]);
    revisions.onEvent({ workflows: { reevaluate: Reevaluate } }, dispatchAliased);
  } else if (options.captureRoute && admission === 'alias') {
    async function dispatchDestructured(payload: { readonly routeId: string }, context: ApplicationStreamProcessContext<Readonly<Record<never, never>>, { readonly reevaluate: typeof Reevaluate }>) {
      const [route] = await OpenRoutes({ routeId: payload.routeId });
      if (!route) return;
      const { admitDestinationScope: admit, workflows } = context;
      const destinationScope = await admit({
        trustedContext: { workspaceId: route.workspaceId },
        relationship: { id: route.id, revision: route.revision, destination: route.workspaceId },
        policy: { id: 'route-policy', revision: route.policyRevision },
      }, async evidence => {
        const [current] = await OpenRoutes({ routeId: evidence.relationship.id });
        return current?.revision === evidence.relationship.revision
          && current.workspaceId === evidence.relationship.destination
          && current.policyRevision === evidence.policy.revision;
      });
      await workflows.reevaluate(
        { routeId: route.id },
        { destinationScope },
      );
    }
    bindApplicationCallableDependencies(dispatchDestructured, [
      { identifier: 'OpenRoutes', value: OpenRoutes },
    ]);
    revisions.onEvent({ workflows: { reevaluate: Reevaluate } }, dispatchDestructured);
  } else if (options.captureRoute) {
    async function dispatchThroughDependency(payload: { readonly routeId: string }, context: ApplicationStreamProcessContext<Readonly<Record<never, never>>, { readonly reevaluate: typeof Reevaluate }>) {
      const [route] = await OpenRoutes({ routeId: payload.routeId });
      if (!route) return;
      const destinationScope = await admitDestinationFromDependency(context, {
        trustedContext: { workspaceId: route.workspaceId },
        relationship: { id: route.id, revision: route.revision, destination: route.workspaceId },
        policy: { id: 'route-policy', revision: route.policyRevision },
      }, async evidence => {
        const [current] = await OpenRoutes({ routeId: evidence.relationship.id });
        return current?.revision === evidence.relationship.revision
          && current.workspaceId === evidence.relationship.destination
          && current.policyRevision === evidence.policy.revision;
      });
      await context.workflows.reevaluate(
        { routeId: route.id },
        { destinationScope },
      );
    }
    bindApplicationCallableDependencies(dispatchThroughDependency, [
      { identifier: 'OpenRoutes', value: OpenRoutes },
    ]);
    revisions.onEvent(
      { workflows: { reevaluate: Reevaluate } },
      dispatchThroughDependency,
    );
  } else if (admission === 'dependency') {
    async function dispatchWithoutRouteThroughDependency(payload: { readonly routeId: string }, context: ApplicationStreamProcessContext<Readonly<Record<never, never>>, { readonly reevaluate: typeof Reevaluate }>) {
      const destinationScope = await admitDestinationFromDependency(context, {
        trustedContext: { workspaceId: 'workspace-from-code' },
        relationship: { id: payload.routeId, revision: 'route-v1', destination: 'workspace-from-code' },
        policy: { id: 'route-policy', revision: 'policy-v1' },
      }, () => true);
      await context.workflows.reevaluate({ routeId: payload.routeId }, { destinationScope });
    }
    revisions.onEvent(
      { workflows: { reevaluate: Reevaluate } },
      dispatchWithoutRouteThroughDependency,
    );
  } else if (admission === 'alias') {
    async function dispatchWithoutRouteAliased(payload: { readonly routeId: string }, context: ApplicationStreamProcessContext<Readonly<Record<never, never>>, { readonly reevaluate: typeof Reevaluate }>) {
      const { workflows, admitDestinationScope: admit } = context;
      const destinationScope = await admit({
        trustedContext: { workspaceId: 'workspace-from-code' },
        relationship: { id: payload.routeId, revision: 'route-v1', destination: 'workspace-from-code' },
        policy: { id: 'route-policy', revision: 'policy-v1' },
      }, () => true);
      await workflows.reevaluate({ routeId: payload.routeId }, { destinationScope });
    }
    revisions.onEvent(
      { workflows: { reevaluate: Reevaluate } },
      dispatchWithoutRouteAliased,
    );
  } else {
    async function dispatchWithoutRoute(payload: { readonly routeId: string }, context: ApplicationStreamProcessContext<Readonly<Record<never, never>>, { readonly reevaluate: typeof Reevaluate }>) {
      const destinationScope = await context.admitDestinationScope({
        trustedContext: { workspaceId: 'workspace-from-code' },
        relationship: { id: payload.routeId, revision: 'route-v1', destination: 'workspace-from-code' },
        policy: { id: 'route-policy', revision: 'policy-v1' },
      }, () => true);
      await context.workflows.reevaluate({ routeId: payload.routeId }, { destinationScope });
    }
    revisions.onEvent({ workflows: { reevaluate: Reevaluate } }, dispatchWithoutRoute);
  }
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected application graph.');
  return graph;
}

describe('generated service-to-destination admission', () => {
  it('infers static alias forms from the handler AST even without graph or dependency hints', async () => {
    const handlers = [
      `async (payload, context) => {
        const [route] = await OpenRoutes({ routeId: payload.routeId });
        if (!route) return;
        const admit = context['admitDestinationScope'];
        const destinationScope = await admit({
          trustedContext: { workspaceId: route.workspaceId },
          relationship: { id: route.id, revision: route.revision, destination: route.workspaceId },
          policy: { id: 'route-policy', revision: route.policyRevision },
        }, () => true);
        await context.workflows.reevaluate({ routeId: route.id }, { destinationScope });
      }`,
      `async (payload, context) => {
        const [route] = await OpenRoutes({ routeId: payload.routeId });
        if (!route) return;
        const { admitDestinationScope: admit = fallback, workflows } = context;
        const destinationScope = await admit({
          trustedContext: { workspaceId: route.workspaceId },
          relationship: { id: route.id, revision: route.revision, destination: route.workspaceId },
          policy: { id: 'route-policy', revision: route.policyRevision },
        }, () => true);
        await workflows.reevaluate({ routeId: route.id }, { destinationScope });
      }`,
      `async (payload, context) => {
        const [route] = await OpenRoutes({ routeId: payload.routeId });
        if (!route) return;
        let admit;
        ({ admitDestinationScope: admit } = context);
        const destinationScope = await admit({
          trustedContext: { workspaceId: route.workspaceId },
          relationship: { id: route.id, revision: route.revision, destination: route.workspaceId },
          policy: { id: 'route-policy', revision: route.policyRevision },
        }, () => true);
        await context.workflows.reevaluate({ routeId: route.id }, { destinationScope });
      }`,
    ];
    for (const [index, handlerSource] of handlers.entries()) {
      const graph = destinationApplication({ grant: true, captureRoute: true });
      const processor = graph.nodes.find((candidate) => candidate.kind === 'streamProcessor');
      if (processor?.kind !== 'streamProcessor') throw new Error('Expected stream processor.');
      Reflect.set(processor, 'handlerSource', handlerSource);
      Reflect.deleteProperty(processor, 'handlerDependencies');
      Reflect.deleteProperty(processor, 'destinationScopeAdmission');
      expect(processor.handlerSource).toBe(handlerSource);
      expect(processor.handlerDependencies).toBeUndefined();
      expect(processor.destinationScopeAdmission).toBeUndefined();
      const artifacts = await emitGeneratedApplicationReactive({
        graph,
        outDir: await mkdtemp(join(tmpdir(), `archimancy-destination-static-alias-${index}-`)),
        entrypoint: import.meta.filename,
      });
      const artifact = artifacts.find(candidate => candidate.kind === 'streamProcessorWorker');
      const source = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'), 'utf8');
      expect(source).toContain(
        'admitDestinationScope: (request, verify) => admitProcessorDestinationScope',
      );

      const noQueryGraph = destinationApplication({ grant: true, captureRoute: false });
      const noQueryProcessor = noQueryGraph.nodes.find(
        (candidate) => candidate.kind === 'streamProcessor',
      );
      if (noQueryProcessor?.kind !== 'streamProcessor') throw new Error('Expected no-query stream processor.');
      Reflect.set(noQueryProcessor, 'handlerSource', handlerSource);
      Reflect.deleteProperty(noQueryProcessor, 'handlerDependencies');
      Reflect.deleteProperty(noQueryProcessor, 'destinationScopeAdmission');
      await expect(emitGeneratedApplicationReactive({
        graph: noQueryGraph,
        outDir: await mkdtemp(join(tmpdir(), `archimancy-destination-static-alias-no-query-${index}-`)),
        entrypoint: import.meta.filename,
      })).rejects.toThrow('without a captured bounded query');
    }
  }, 120_000);

  it('binds retained-route verification, one service grant, destination scope and signed workflow delivery', async () => {
    const graph = destinationApplication({ grant: true, captureRoute: true });
    const artifacts = await emitGeneratedApplicationReactive({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-destination-scope-')),
      entrypoint: import.meta.filename,
    });
    const artifact = artifacts.find(candidate => candidate.kind === 'streamProcessorWorker');
    const source = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'), 'utf8');

    expect(source).toContain('createApplicationDestinationScopeAdmissionRuntime');
    expect(source).toContain('admitDestinationScope: (request, verify) => admitProcessorDestinationScope');
    expect(source).toContain('processorDestinationScopes.resolve(destinationScope)');
    expect(source).toContain('authenticateApplicationWorkflowInvocation');
    expect(source).toContain('serviceIdentity: {"id":"identity:destination-scope-granted-route-direct:service:dispatcher"');
    expect(source).toContain('ARCHIMANCY_DESTINATION_ADMISSION_FORGED');
    expect(source).toContain('ARCHIMANCY_WORKFLOW_AUTHORITY_OVERRIDE');
    expect(JSON.stringify(artifact?.resources)).toContain('ARCHIMANCY_CONTEXT_SECRET');
    expect(JSON.stringify(artifact?.resources)).toContain('ARCHIMANCY_INTERNAL_OPERATION_SECRET');
  }, 120_000);

  it('rejects destination admission without a captured retained-relationship query', async () => {
    await expect(emitGeneratedApplicationReactive({
      graph: destinationApplication({ grant: true, captureRoute: false }),
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-destination-no-route-')),
      entrypoint: import.meta.filename,
    })).rejects.toThrow('without a captured bounded query');
  });

  it('rejects destination admission when no one service identity owns every inferred operation', async () => {
    await expect(emitGeneratedApplicationReactive({
      graph: destinationApplication({ grant: false, captureRoute: true }),
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-destination-no-grant-')),
      entrypoint: import.meta.filename,
    })).rejects.toThrow('without one service identity granted every inferred operation');
  });

  it('infers aliased destination admission and preserves its generated runtime method', async () => {
    const graph = destinationApplication({
      grant: true,
      captureRoute: true,
      admission: 'assignment',
    });
    const processor = graph.nodes.find(
      (candidate) => candidate.kind === 'streamProcessor',
    );
    expect(processor).toMatchObject({ destinationScopeAdmission: true });
    const artifacts = await emitGeneratedApplicationReactive({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-destination-alias-')),
      entrypoint: import.meta.filename,
    });
    const artifact = artifacts.find(candidate => candidate.kind === 'streamProcessorWorker');
    const source = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'), 'utf8');
    expect(source).toContain(
      'admitDestinationScope: (request, verify) => admitProcessorDestinationScope',
    );
  }, 120_000);

  it('infers destination admission from a multi-property destructure in either property position', async () => {
    const graph = destinationApplication({
      grant: true,
      captureRoute: true,
      admission: 'alias',
    });
    const processor = graph.nodes.find(
      (candidate) => candidate.kind === 'streamProcessor',
    );
    expect(processor).toMatchObject({ destinationScopeAdmission: true });
    await expect(emitGeneratedApplicationReactive({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-destination-destructure-first-')),
      entrypoint: import.meta.filename,
    })).resolves.toBeDefined();

    await expect(emitGeneratedApplicationReactive({
      graph: destinationApplication({
        grant: true,
        captureRoute: false,
        admission: 'alias',
      }),
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-destination-destructure-last-')),
      entrypoint: import.meta.filename,
    })).rejects.toThrow('without a captured bounded query');
  }, 120_000);

  it('infers destination admission reached through a serialized helper dependency', async () => {
    const graph = destinationApplication({
      grant: true,
      captureRoute: true,
      admission: 'dependency',
    });
    const processor = graph.nodes.find(
      (candidate) => candidate.kind === 'streamProcessor',
    );
    if (processor?.kind !== 'streamProcessor') {
      throw new Error('Expected dependency-backed stream processor.');
    }
    // The direct Bun/Vitest authoring loader cannot recover imported callback
    // dependencies from its transformed stack. Reconstruct the exact
    // serialized dependency contract that a compiled application entrypoint
    // supplies so this regression exercises compiler closure analysis.
    attachDestinationHelperDependency(processor);
    const artifacts = await emitGeneratedApplicationReactive({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-destination-dependency-')),
      entrypoint: import.meta.filename,
    });
    const artifact = artifacts.find(candidate => candidate.kind === 'streamProcessorWorker');
    const source = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'), 'utf8');
    expect(source).toContain(
      'admitDestinationScope: (request, verify) => admitProcessorDestinationScope',
    );
  }, 120_000);

  it('rejects aliased destination admission without a captured relationship query', async () => {
    await expect(emitGeneratedApplicationReactive({
      graph: destinationApplication({
        grant: true,
        captureRoute: false,
        admission: 'alias',
      }),
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-destination-alias-no-route-')),
      entrypoint: import.meta.filename,
    })).rejects.toThrow('without a captured bounded query');
  });

  it('rejects dependency-hidden destination admission without a captured relationship query', async () => {
    const graph = destinationApplication({
      grant: true,
      captureRoute: false,
      admission: 'dependency',
    });
    const processor = graph.nodes.find(
      (candidate) => candidate.kind === 'streamProcessor',
    );
    if (processor?.kind !== 'streamProcessor') {
      throw new Error('Expected dependency-backed stream processor.');
    }
    attachDestinationHelperDependency(processor);
    await expect(emitGeneratedApplicationReactive({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-destination-dependency-no-route-')),
      entrypoint: import.meta.filename,
    })).rejects.toThrow('without a captured bounded query');
  });
});
