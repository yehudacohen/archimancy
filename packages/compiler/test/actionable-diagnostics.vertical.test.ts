import { app, applicationGraphFor, IdentityProvider, type } from '@archimancy/archimancy';
import type { ApplicationGraph, ApplicationGraphNode } from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { generatedCallbackFactoryModule } from '../src/application-callback-module.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { validateWorkflowExecutionBinding } from '../src/application-workflows/execution-binding-validation.js';
import {
  diagnosticAdviceForReason,
  formatActionableCompilerDiagnostic,
} from '../src/diagnostics/index.js';

describe('DX-2 actionable compiler failure diagnostics', () => {
  it('formats structured diagnostics with source span, plain-English reason, expression snippet, and fix example', () => {
    const formatted = formatActionableCompilerDiagnostic({
      code: 'SAMPLE_STATIC_REFUSAL',
      summary: 'Handler could not be statically traced.',
      location: { file: 'src/application.ts', line: 42, column: 7 },
      expression: 'dynamicHelper().run()',
      reason: 'Dynamic call chains hide which model handle is read at runtime.',
      hint: 'Move the model read directly into the static handler body.',
      example: 'const rows = await Item.list({ limit: 10 });',
    });
    expect(formatted).toContain('SAMPLE_STATIC_REFUSAL: Handler could not be statically traced.');
    expect(formatted).toContain('at: src/application.ts:42:7');
    expect(formatted).toContain('why: Dynamic call chains hide which model handle is read at runtime. (expression: `dynamicHelper().run()`)');
    expect(formatted).toContain('fix: Move the model read directly into the static handler body.');
    expect(formatted).toContain('    const rows = await Item.list({ limit: 10 });');
  });

  it('provides authored diagnostic advice for static-inference, authority, and manifest-linker codes', () => {
    for (const code of [
      'ACTOR_HANDLER_REGISTRAR_UNRESOLVABLE',
      'AUTHORITY_UNCLASSIFIED_OPERATION',
      'APPLICATION_HTTP_ROUTE_NOT_EXPORTED',
      'MANIFEST_LINK_CURSOR_SECRET_MISMATCH',
      'MANIFEST_LINK_ENDPOINT_SERVICE_MISSING',
      'MANIFEST_LINK_HATCHET_TOKEN_UNWIRED',
      'MANIFEST_LINK_UNSAFE_RUNTIME_URL',
      'EXECUTION_SERVICE_IDENTITY_MISMATCH',
    ]) {
      const advice = diagnosticAdviceForReason(code);
      expect(advice).toBeDefined();
      expect(advice?.howToFix).not.toContain('Inspect the diagnostic details and the owning source listed below');
    }
  });

  it('provides actionable hints for dynamic context reads inside batchable query bodies', () => {
    const sample = app('dx2-dynamic-query-app', { namespace: 'dx2-ns' });
    sample.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'dx2-dynamic-query-app',
      subject: 'reader',
      audience: ['dx2-dynamic-query-app'],
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    }));
    const items = pgTable('dx2_dynamic_items', { id: text('id').primaryKey() });
    const database = sample.database.postgres('main', { schema: { items } });
    const Item = sample.model(items, { name: 'Item', database });

    let dynamicContextError = '';
    try {
      Item.query(
        {
          input: type({ id: 'string' }),
          output: Item.schema.select.array(),
          database,
          authorize: () => true,
          budgets: { maxRows: 10 },
        },
        (input, context) => {
          const unused: unknown = Reflect.get(context, 'now');
          void unused;
          return context.select(Item).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc());
        },
      );
    } catch (error) {
      dynamicContextError = error instanceof Error ? error.message : String(error);
    }
    expect(dynamicContextError).toContain('Batchable query selection capture cannot read context.now');
    expect(dynamicContextError).toContain('why: Reading `context.now`');
    expect(dynamicContextError).toContain('fix:');
    expect(dynamicContextError).toContain('example:');
  });

  it('includes source span and remediation hints when an operation catalog has unclassified operations', () => {
    const sample = app('dx2-catalog-app', { namespace: 'dx2-ns' });
    const api = sample.http('public-api');
    api.post(
      'submit',
      '/submit',
      { input: type({ title: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );
    const graph = applicationGraphFor(sample.composition);
    if (!graph) throw new Error('Expected application graph.');

    // Attach a concrete authoring sourceLocation to verify catalog diagnostics surface file:line:col.
    const locatedGraph: ApplicationGraph = {
      ...graph,
      nodes: graph.nodes.map((node): ApplicationGraphNode =>
        node.kind === 'server'
          ? {
              ...node,
              routes: node.routes.map((route) => ({
                ...route,
                sourceLocation: { file: 'src/routes/submit.ts', line: 18, column: 5 },
              })),
            }
          : node),
    };

    let caught = '';
    try {
      compileApplicationOperationCatalog(locatedGraph, { requireClassified: true });
    } catch (error) {
      caught = error instanceof Error ? error.message : String(error);
    }
    expect(caught).toContain('operation catalog is not production-ready');
    expect(caught).toContain('[AUTHORITY_UNCLASSIFIED_OPERATION]');
    expect(caught).toContain('(at src/routes/submit.ts:18:5)');
    expect(caught).toContain('why:');
    expect(caught).toContain('fix:');
    expect(caught).toContain('.public()');
  });

  it('reports exact offending AST constructs, key diffs, and fix hints on invalid workflow execution bindings', () => {
    const runWithBindingSource = (projectionSource: string): string => {
      try {
        validateWorkflowExecutionBinding('task-handler.dx2.write.v1', 'createRow', {
          apiVersion: 'archimancy.executionBinding/v1alpha1',
          id: 'binding:dx2-create-row',
          revision: 'r1',
          operationId: 'archimancy://models/Row/operations/create',
          source: 'input',
          projectionDigest: `sha256:${'0'.repeat(64)}`,
          projectionSource,
          boundKeys: ['tenantId', 'region'],
          inferred: false,
          provenance: { nodeId: 'task-handler.dx2.write.v1' },
        });
        return '';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };

    const blockError = runWithBindingSource('(input) => { return { tenantId: input.tenantId, region: input.region }; }');
    expect(blockError).toContain('must use an expression body');
    expect(blockError).toContain('why: Block bodies');
    expect(blockError).toContain('fix:');
    expect(blockError).toContain('example:');

    const spreadError = runWithBindingSource('(input) => ({ ...input, tenantId: input.tenantId })');
    expect(spreadError).toContain('cannot use spreads, computed keys, methods, or accessors');
    expect(spreadError).toContain('object spread (`...`)');
    expect(spreadError).toContain('expression: `...input`');

    const callError = runWithBindingSource('(input) => ({ tenantId: computeTenant(input), region: input.region })');
    expect(callError).toContain('must be deterministic and side-effect free');
    expect(callError).toContain('function call');
    expect(callError).toContain('expression: `computeTenant(input)`');

    const mismatchError = runWithBindingSource('(input) => ({ tenantId: input.tenantId, extraKey: input.region })');
    expect(mismatchError).toContain('missing: [region]');
    expect(mismatchError).toContain('unexpected: [extraKey]');

    const outerRefError = runWithBindingSource('(input) => ({ tenantId: externalTenant, region: input.region })');
    expect(outerRefError).toContain('references undeclared identifier externalTenant');
    expect(outerRefError).toContain('at: task-handler.dx2.write.v1.createRow.binding.ts:');
    expect(outerRefError).toContain('fix: Derive the value from `input`');
  });

  it('reports exact snippet and fix hint when a callback captures an unpromoted module-local .view() handle', () => {
    let caught = '';
    try {
      generatedCallbackFactoryModule({
        exportName: 'createHandler',
        source: 'async () => RecentRows()',
        injectedIdentifiers: ['Row'],
        dependencies: {
          source: 'const RecentRows = Row.view({ name: "recent" });',
          resolveDir: process.cwd(),
        },
      });
    } catch (error) {
      caught = error instanceof Error ? error.message : String(error);
    }
    expect(caught).toContain('cannot reconstruct module-local application handle RecentRows declared with .view()');
    expect(caught).toContain('why:');
    expect(caught).toContain('fix:');
    expect(caught).toContain('example:');
    expect(caught).toContain('export const RecentRows = Model.view');
  });

  it('provides actionable lowering diagnostics on invalid batchable query-body patterns', () => {
    const sample = app('dx2-query-app', { namespace: 'dx2-ns' });
    sample.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'dx2-query-app',
      subject: 'reader',
      audience: ['dx2-query-app'],
      catalogRevision: 'catalog-v1',
      authorityRevision: 'authority-v1',
    }));
    const items = pgTable('dx2_items', { id: text('id').primaryKey() });
    const database = sample.database.postgres('main', { schema: { items } });
    const Item = sample.model(items, { name: 'Item', database });

    let asyncError = '';
    try {
      // typecast: intentionally passes an async callback to verify the runtime lowering diagnostic.
      const invalidAsyncBody = (async (input: { readonly id: string }, context: { select: (model: typeof Item) => { where: (fn: (row: { id: { eq: (value: string) => unknown } }) => unknown) => { orderBy: (fn: (row: { id: { asc: () => unknown } }) => unknown) => unknown } } }) =>
        context.select(Item).where((row) => row.id.eq(input.id)).orderBy((row) => row.id.asc())) as unknown as Parameters<typeof Item.query>[1];
      Item.query(
        {
          input: type({ id: 'string' }),
          output: Item.schema.select.array(),
          database,
          authorize: () => true,
          budgets: { maxRows: 10 },
        },
        invalidAsyncBody,
      );
    } catch (error) {
      asyncError = error instanceof Error ? error.message : String(error);
    }
    expect(asyncError).toContain('must return context.select(...) synchronously');
    expect(asyncError).toContain('why:');
    expect(asyncError).toContain('fix: Remove `async`');
    expect(asyncError).toContain('example:');

    let missingOrderError = '';
    try {
      Item.query(
        {
          input: type({ id: 'string' }),
          output: Item.schema.select.array(),
          database,
          authorize: () => true,
          budgets: { maxRows: 10 },
        },
        (input, context) => context.select(Item).where((row) => row.id.eq(input.id)),
      );
    } catch (error) {
      missingOrderError = error instanceof Error ? error.message : String(error);
    }
    expect(missingOrderError).toContain('must declare a deterministic orderBy(...)');
    expect(missingOrderError).toContain('why:');
    expect(missingOrderError).toContain('fix:');
    expect(missingOrderError).toContain('context.select(Item).orderBy');
  });
});
