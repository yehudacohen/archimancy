import { AI } from '@archimancy/ai';
import { app, applicationGraphFor, IdentityProvider } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { getApplicationOperationContract, getApplicationOperationSchemas } from '@archimancy/client';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { compileApplicationOperationCatalog, compileApplicationWorkloadAuthority } from '../../compiler/src/application-operations/index.js';

// Granting start must not grant the child's effects.
// These authoring checks are separate from deployed admission qualification.
describe('workflow start uses canonical static authority', () => {
  // typecast: Keep each tested workflow form within the public authoring union.
  for (const form of ['orchestration', 'single-step'] as const) {
    it(`retains the same start permission on callable and start for ${form}`, () => {
      const platform = app(`workflow-start-${form}`);
      const definition = {
        input: type({ requestId: 'string' }),
        output: type({ accepted: 'boolean' }),
      };
      const begin = form === 'single-step'
        ? platform.workflow('resource.activate.v1', definition, { retries: 2 }, async () => ({ accepted: true }))
        : platform.workflow('resource.activate.v1', definition, async () => ({ accepted: true }));
      const operator = platform.role('activation-operator');
      operator.can(begin.start);
      const firstPermission = begin.authority.permissionIds[0];
      expect(begin.start.authority).toBe(begin.authority);
      expect(firstPermission).toBeDefined();
      operator.can(begin);
      expect(begin.start.authority).toBe(begin.authority);
      expect(begin.authority.permissionIds).toHaveLength(1);
      expect(begin.authority.permissionIds[0]).toBe(firstPermission);
      const id = 'archimancy://workflows/resource.activate.v1/operations/start';
      expect(getApplicationOperationContract(begin)?.id).toBe(id);
      expect(getApplicationOperationContract(begin.start)?.id).toBe(id);
      const graph = applicationGraphFor(platform.composition);
      if (!graph) throw new Error('Expected authored application graph.');
      const catalog = compileApplicationOperationCatalog(graph);
      const start = catalog.operations.find(operation => operation.id === id);
      expect(start?.authority).toMatchObject({ classification: 'assigned' });
      expect(start?.authority.checks).toContain('admission');
      const manifest = graph.nodes.find(node => node.kind === 'authorityManifest');
      if (manifest?.kind !== 'authorityManifest') throw new Error('Expected static authority.');
      expect(manifest.manifest.permissions.flatMap(permission => permission.operationIds)).toEqual([id]);
      expect(manifest.manifest.grants).toEqual([]);
      if (form === 'single-step') {
        const child = catalog.operations.find(operation => operation.id ===
          'archimancy://tasks/resource.activate.v1.step/operations/run');
        expect(child?.authority.classification).toBe('application-policy');
      }
      // Materialize once, mutate an alias, and prove cached graph invalidation.
      expect(begin.start.requires({ id: 'permission:additional-start' })).toBe(begin.start);
      expect(begin.authority.permissionIds).toContain('permission:additional-start');
      const refreshed = applicationGraphFor(platform.composition);
      const refreshedNode = refreshed?.nodes.find(node => node.kind === 'workflow' && node.name === 'resource.activate.v1');
      if (refreshedNode?.kind !== 'workflow') throw new Error('Expected workflow node.');
      expect(refreshedNode.authority?.permissionIds).toContain('permission:additional-start');
    });
  }

  it('attaches authored operation schemas on workflow and task handles so agents can bind them directly as tools', () => {
    const platform = app('workflow-agent-tool-dx');
    platform.provide(AI, AI.deterministic({ fixture: { response: 'ok' } }));
    platform.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter',
      application: 'workflow-agent-tool-dx',
      subject: 'agent-operator',
      audience: ['workflow-agent-tool-dx'],
      catalogRevision: 'catalog-test',
      authorityRevision: 'authority-test',
    }));
    const records = pgTable('workflow_agent_records', {
      id: text('id').primaryKey(),
    });
    const database = platform.database.postgres('application', {
      schema: { records },
      migrations: { path: './drizzle' },
    });
    platform.model(records, { name: 'AgentRecord', database, access: 'global' });

    const workflowInput = type({ requestId: 'string' });
    const workflowOutput = type({ accepted: 'boolean' });
    const publishWorkflow = platform.workflow(
      'artifact.publish.v1',
      { input: workflowInput, output: workflowOutput },
      async () => ({ accepted: true }),
    );
    const stepInput = type({ itemId: 'string' });
    const stepOutput = type({ checked: 'boolean' });
    const inspectWorkflow = platform.workflow(
      'artifact.inspect.v1',
      { input: stepInput, output: stepOutput },
      { retries: 2 },
      async () => ({ checked: true }),
    );

    expect(getApplicationOperationSchemas(publishWorkflow)).toEqual({
      input: workflowInput,
      output: workflowOutput,
    });
    expect(getApplicationOperationSchemas(publishWorkflow.start)).toEqual({
      input: workflowInput,
      output: workflowOutput,
    });
    expect(getApplicationOperationSchemas(inspectWorkflow)).toEqual({
      input: stepInput,
      output: stepOutput,
    });
    expect(getApplicationOperationSchemas(inspectWorkflow.start)).toEqual({
      input: stepInput,
      output: stepOutput,
    });

    const identity = platform.serviceIdentity('publisher-agent');
    identity.can(publishWorkflow, inspectWorkflow);
    platform.agent('publisher-assistant', {
      identity,
      model: AI.model('assistant', { capabilities: [AI.chat, AI.tools] }),
      instructions: 'Invoke the declared workflow tool when requested.',
      tools: [publishWorkflow, inspectWorkflow],
    }, async () => ({ ok: true }));

    const graph = applicationGraphFor(platform.composition);
    if (!graph) throw new Error('Expected authored application graph.');
    const agentNode = graph.nodes.find((node) => node.kind === 'aiAgent' && node.name === 'publisher-assistant');
    if (agentNode?.kind !== 'aiAgent') throw new Error('Expected aiAgent node.');
    expect(agentNode.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({
        operationId: 'archimancy://workflows/artifact.publish.v1/operations/start',
        graphNode: { nodeId: 'workflow.artifact.publish.v1' },
      }),
      expect.objectContaining({
        operationId: 'archimancy://workflows/artifact.inspect.v1/operations/start',
        graphNode: { nodeId: 'workflow.artifact.inspect.v1' },
      }),
    ]));

    const catalog = compileApplicationOperationCatalog(graph);
    const envelopes = compileApplicationWorkloadAuthority(graph, catalog);
    expect(envelopes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        operationId: 'archimancy://workflows/artifact.publish.v1/operations/start',
        serviceIdentity: expect.objectContaining({ subject: 'publisher-agent' }),
      }),
      expect.objectContaining({
        operationId: 'archimancy://workflows/artifact.inspect.v1/operations/start',
        serviceIdentity: expect.objectContaining({ subject: 'publisher-agent' }),
      }),
    ]));
  });
});
