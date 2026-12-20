import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../../compiler/src/application-http/index.js';
import { applicationWorkflowGatewayRuntimeBinding } from '../../compiler/src/application-workflow-gateway-provider.js';
import { applicationWorkflowCompilationEntries } from '../../compiler/src/application-workflows/index.js';
import { applicationDeploymentGraphForImplementationPlan } from '../../deployment-compiler/src/implementation-plan-graph.js';
import { defineEnvironments } from '../src/index.js';
import { defineLocalRuntime } from '../src/local.js';

const identitySchema = JSON.stringify({ type: 'object', properties: { traits: { type: 'object' } } });
const tickets = pgTable('tickets', { id: text('id').primaryKey(), subject: text('subject').notNull() });

/** One workflow and one route that calls it, with no provider or namespace configuration: Local selects the rest. */
function routeCallingWorkflow(namespace: string | undefined) {
  const application = namespace ? app('neutral-workflow-route', { namespace }) : app('neutral-workflow-route');
  const database = application.database.postgres('main', { schema: { tickets } });
  application.model(tickets, { name: 'Ticket', database });
  const countWords = application.workflow(
    'tickets.count.v1',
    { input: type({ subject: 'string' }), output: type({ words: 'number' }) },
    async (input) => ({ words: input.subject.split(' ').length }),
  );
  application.http('api').post('count', '/count', {
    input: type({ subject: 'string' }),
    output: type({ words: 'number' }),
    authorize: () => true,
    // What the compiler's discovery transform records for a handler that calls `countWords`.
    __generatedCalls: [countWords],
    __generatedBindings: { countWords },
  }, async (request) => countWords({ subject: request.input.subject }));
  defineEnvironments(application, { databases: ['main'], identity: { schema: identitySchema, provider: 'ory' }, local: defineLocalRuntime() });
  // The selected physical graph `archimancy dev` plans from, for the `local` environment.
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Expected the authored application graph');
  return applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('local'));
}

describe('a route calling a workflow on the Local runtime', () => {
  it('selects the local WorkflowGateway when the application provides none', () => {
    expect(applicationWorkflowGatewayRuntimeBinding(routeCallingWorkflow(undefined)))
      .toEqual({ kind: 'local', implementation: 'local-workflow-gateway' });
  });

  for (const namespace of [undefined, 'neutral-system']) {
    it(`places the worker beside its HTTP caller, not in the Rivet engine namespace (app namespace ${namespace ?? 'unset'})`, async () => {
      const graph = routeCallingWorkflow(namespace);
      const [entry, ...others] = applicationWorkflowCompilationEntries({ graph, executionTarget: 'local' });
      expect(others).toEqual([]);
      expect(entry?.contract.namespace).toBe(namespace ?? 'default');
      expect(entry?.contract.gatewayCallers.map(caller => caller.namespace)).toEqual([namespace ?? 'default']);
      const outDir = await mkdtemp(join(tmpdir(), 'archimancy-local-workflow-route-'));
      try {
        const servers = await emitGeneratedApplicationHttpServers({ graph, outDir, entrypoint: import.meta.filename, executionTarget: 'local' });
        expect(servers).toHaveLength(1);
      } finally {
        await rm(outDir, { recursive: true, force: true });
      }
    });
  }
});
