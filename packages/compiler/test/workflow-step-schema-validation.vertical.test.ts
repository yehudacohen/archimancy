// typecast-file-boundary: These compiler tests patch emitted JSON Schema nodes to
// verify compile-time workflow contract schema rejection.
import { Database, TransactionalDatabase, app, applicationGraphFor } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import type {
  ApplicationGraph,
  ApplicationWorkflowWorkerNode,
  JsonObject,
} from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { workflowContract } from '../src/application-workflows/contracts.js';

function buildWorkflowGraph() {
  const application = app('workflow-schema-validation', { namespace: 'workflow-system' });
  application.provide(TransactionalDatabase, Database.postgres({ name: 'workflow-schema-db' }));
  application.workflow(
    'http.fetch.v1',
    {
      input: type({ headers: 'Record<string, string>' }),
      output: type({ status: 'number' }),
      errors: {
        UpstreamError: type({ reason: 'string' }),
      },
    },
    async () => ({ status: 200 }),
  );
  application.workflow(
    'http.sync.v1',
    {
      input: type({ headers: 'Record<string, string>' }),
      output: type({ ok: 'boolean' }),
      errors: {
        SyncError: type({ detail: 'string' }),
      },
    },
    async () => ({ ok: true }),
  );
  application.transaction.saga(
    'order.fulfill.v1',
    {
      input: type({ orderId: 'string' }),
      output: type({ fulfilled: 'boolean' }),
    },
    async () => ({ fulfilled: true }),
  );
  const graph = applicationGraphFor(application.composition) as ApplicationGraph;
  const worker = graph.nodes.find(
    (node): node is ApplicationWorkflowWorkerNode => node.kind === 'workflowWorker',
  );
  if (!worker) throw new Error('Expected a workflow worker');
  return { graph, worker };
}

function replaceNodeSchema(
  graph: ApplicationGraph,
  name: string,
  side: 'input' | 'output' | 'error',
  jsonSchema: JsonObject,
): ApplicationGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (node.kind === 'task' && node.name === name) {
        if (side === 'error') {
          return {
            ...node,
            contract: {
              ...node.contract,
              errors: node.contract.errors.map((error, index) =>
                index === 0 ? { ...error, schema: { ...error.schema, jsonSchema } } : error,
              ),
            },
          };
        }
        return {
          ...node,
          contract: {
            ...node.contract,
            [side]: { ...node.contract[side], jsonSchema },
          },
        };
      }
      if (node.kind === 'workflow' && node.name === name) {
        if (side === 'error') {
          return {
            ...node,
            contract: {
              ...node.contract,
              errors: node.contract.errors.map((error, index) =>
                index === 0 ? { ...error, schema: { ...error.schema, jsonSchema } } : error,
              ),
            },
          };
        }
        return {
          ...node,
          contract: {
            ...node.contract,
            [side]: { ...node.contract[side], jsonSchema },
          },
        };
      }
      if (node.kind === 'saga' && node.name === name && side !== 'error') {
        return {
          ...node,
          contract: {
            ...node.contract,
            [side]: { ...node.contract[side], jsonSchema },
          },
        };
      }
      return node;
    }),
  };
}

describe('compile-time workflow step schema validation', () => {
  it('accepts valid ArkType Record<string, string> schemas emitted as additionalProperties', () => {
    const { graph, worker } = buildWorkflowGraph();
    const contract = workflowContract(graph, worker);
    expect(contract.tasks.length + contract.workflows.length).toBeGreaterThanOrEqual(2);
    expect(contract.sagas).toHaveLength(1);
  });

  it('rejects raw Record<string, string> type strings on step input', () => {
    const { graph, worker } = buildWorkflowGraph();
    const patched = replaceNodeSchema(graph, 'http.fetch.v1', 'input', { type: 'Record<string, string>' });
    expect(() => workflowContract(patched, worker)).toThrow(
      /WORKFLOW_STEP_SCHEMA_UNSUPPORTED.*http\.fetch\.v1\.input/u,
    );
  });

  it('rejects unsupported propertyNames keyword on step output', () => {
    const { graph, worker } = buildWorkflowGraph();
    const patched = replaceNodeSchema(graph, 'http.fetch.v1', 'output', {
      type: 'object',
      properties: {
        headers: {
          type: 'object',
          propertyNames: { type: 'string' },
          additionalProperties: { type: 'string' },
        },
      },
    });
    expect(() => workflowContract(patched, worker)).toThrow(
      /WORKFLOW_STEP_SCHEMA_UNSUPPORTED.*http\.fetch\.v1\.output.*propertyNames/u,
    );
  });

  it('rejects unsupported patternProperties keyword on workflow input', () => {
    const { graph, worker } = buildWorkflowGraph();
    const patched = replaceNodeSchema(graph, 'http.sync.v1', 'input', {
      type: 'object',
      patternProperties: { '^x-': { type: 'string' } },
    });
    expect(() => workflowContract(patched, worker)).toThrow(
      /WORKFLOW_STEP_SCHEMA_UNSUPPORTED.*http\.sync\.v1\.input.*patternProperties/u,
    );
  });

  it('rejects invalid regular expression patterns on saga input', () => {
    const { graph, worker } = buildWorkflowGraph();
    const patched = replaceNodeSchema(graph, 'order.fulfill.v1', 'input', {
      type: 'object',
      properties: { code: { type: 'string', pattern: '[' } },
    });
    expect(() => workflowContract(patched, worker)).toThrow(
      /WORKFLOW_STEP_SCHEMA_UNSUPPORTED.*order\.fulfill\.v1\.input/u,
    );
  });

  it('rejects unsupported keywords on declared error schemas', () => {
    const { graph, worker } = buildWorkflowGraph();
    const patched = replaceNodeSchema(graph, 'http.fetch.v1', 'error', {
      type: 'object',
      patternProperties: { '^detail': { type: 'string' } },
    });
    expect(() => workflowContract(patched, worker)).toThrow(
      /WORKFLOW_STEP_SCHEMA_UNSUPPORTED.*http\.fetch\.v1\.errors\.UpstreamError/u,
    );
  });

  it('rejects excessively deep schemas exceeding the bounded schema-sizing budget', () => {
    const { graph, worker } = buildWorkflowGraph();
    let deep: JsonObject = { type: 'string' };
    for (let i = 0; i < 80; i += 1) {
      deep = { type: 'object', properties: { nested: deep } };
    }
    const patched = replaceNodeSchema(graph, 'http.sync.v1', 'output', deep);
    expect(() => workflowContract(patched, worker)).toThrow(
      /WORKFLOW_STEP_SCHEMA_UNSUPPORTED.*http\.sync\.v1\.output/u,
    );
  });
});
