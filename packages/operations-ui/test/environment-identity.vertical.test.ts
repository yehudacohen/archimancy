import { app, applicationGraphFor, type } from '@archimancy/archimancy';
import { operationsOverview, defineOperatorMcpSurface } from '@archimancy/operations-ui';
import { defineEnvironments } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { applicationGraphWithEntrypointPublicSurface } from '../../compiler/src/application-facade/public-surface.js';
import { describe, expect, it } from 'vitest';

function operatorApplication(name: string) {
  const application = app(name, { namespace: `${name}-system` });
  const records = pgTable('neutral_records', { id: text('id').primaryKey(), status: text('status').notNull() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'NeutralRecord', database });
  const listRecords = Record.view({
    input: type({}), output: type({ id: 'string' }).array(), database,
    authorize: ({ principal }) => principal.id.length > 0,
  }, async function listNeutralRecords() { return []; });
  application.include(operationsOverview);
  defineOperatorMcpSurface(application, { reads: [listRecords], deployment: { namespace: `${name}-system` } });
  return application;
}

describe('generated gateways with environment-supplied identity', () => {
  it('assembles an operations console whose identity comes from the environments', () => {
    const application = operatorApplication('operations-console-environments');
    defineEnvironments(application, { databases: ['records'], identity: { schema: '{"type":"object"}' }, local: defineLocalRuntime({ databases: ['records'] }) });
    const gateway = applicationGraphFor(application.composition)?.nodes.find((node) => node.id === 'gateway.admin-operations');
    expect(gateway?.kind).toBe('gateway');
  });

  it('refuses the gateway with a code when the selected profile supplies no identity', () => {
    const application = operatorApplication('operations-console-no-identity');
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected the application graph.');
    expect(() => applicationGraphWithEntrypointPublicSurface(graph, { operationIds: [], modelNames: [] }))
      .toThrow(/APPLICATION_GATEWAY_IDENTITY_REQUIRED: gateway gateway\.admin-operations .* found 0/u);
  });
});
