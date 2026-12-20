import { app, applicationGraphFor } from '../src/index.js';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';

function fixture() {
  const application = app('neutral-workflow-read');
  const records = pgTable('workflow_read_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const Root = application.workflow('neutral.inspect.v1', { input: type({ id: 'string' }), output: type({ id: 'string' }) }, async input => input);
  return { application, database, Record, Root };
}

it('refuses captured workflow attachment before publishing a snapshot query graph', () => {
  const { application, database, Record, Root } = fixture();
  const before = applicationGraphFor(application.composition);
  // Compiler-emitted capture fields retain the actual registered public handle.
  expect(() => application.query('records.workflow-status.v1', {
    input: type({ run: 'string', admittedAt: 'string' }), output: type({ state: 'string' }), database, reads: [Record],
    authorize: () => true, __generatedBindings: { Root },
    run: async ({ input }) => {
      const attached = await Root.attach({ provider: 'workflow', workflow: Root.definition.id, run: input.run }, input.admittedAt);
      return { state: (await attached.observe({ timeoutMs: 1000 })).phase };
    },
  })).toThrow('APPLICATION_QUERY_WORKFLOW_OBSERVATION_UNLOWERED: query=records.workflow-status.v1 binding=Root phase=query-dependency-capture');
  expect(applicationGraphFor(application.composition)).toEqual(before);
});

it('keeps ordinary model queries and unrelated attach methods outside the workflow refusal', () => {
  const { application, database, Record } = fixture();
  const foreign = { attach: async () => ({ state: 'completed' }) };
  const Read = application.query('records.read.v1', {
    input: type({}), output: type({ state: 'string' }), database, reads: [Record],
    authorize: () => true, __generatedBindings: { foreign },
    run: async () => foreign.attach(),
  });
  expect(Read.id).toBe('records.read.v1');
  expect(applicationGraphFor(application.composition)?.nodes.some(node => node.id === 'query.records.read.v1')).toBe(true);
});

it('refuses the named model-view surface before publishing its query node', () => {
  const { application, database, Record, Root } = fixture();
  const before = applicationGraphFor(application.composition);
  expect(() => Record.view('workflowStatus', {
    input: type({ run: 'string', admittedAt: 'string' }), output: type({ phase: 'string' }), database,
    authorize: () => true, __generatedBindings: { Root },
    run: async ({ input }) => {
    const attached = await Root.attach({ provider: 'workflow', workflow: Root.definition.id, run: input.run }, input.admittedAt);
      return { phase: (await attached.observe({ timeoutMs: 1000 })).phase };
    },
  })).toThrow('APPLICATION_QUERY_WORKFLOW_OBSERVATION_UNLOWERED: query=Record.workflowStatus binding=Root');
  expect(applicationGraphFor(application.composition)).toEqual(before);
});


it('allows a captured registered workflow descriptor without calling attach', () => {
  const { application, database, Record, Root } = fixture();
  const Read = application.query('records.workflow-descriptor.v1', {
    input: type({}), output: type({ state: 'string' }), database, reads: [Record],
    authorize: () => true, __generatedBindings: { Root },
    run: async () => ({ state: Root.definition.id }),
  });
  expect(Read.id).toBe('records.workflow-descriptor.v1');
});

it('allows an uncalled attachment alias on a captured workflow', () => {
  const { application, database, Record, Root } = fixture();
  const Read = application.query('records.unused-attachment.v1', {
    input: type({}), output: type({ state: 'string' }), database, reads: [Record],
    authorize: () => true, __generatedBindings: { Root },
    run: async () => {
      const attachment = Root.attach;
      return { state: typeof attachment };
    },
  });
  expect(Read.id).toBe('records.unused-attachment.v1');
});

it('allows a callback-local object that shadows a captured workflow name', () => {
  const { application, database, Record, Root } = fixture();
  const Read = application.query('records.local-attachment.v1', {
    input: type({}), output: type({ state: 'string' }), database, reads: [Record],
    authorize: () => true, __generatedBindings: { Root },
    run: async () => {
      const Root = { attach: async () => ({ state: 'local' }) };
      return Root.attach();
    },
  });
  expect(Read.id).toBe('records.local-attachment.v1');
});

it('refuses an attachment alias when it is actually called', () => {
  const { application, database, Record, Root } = fixture();
  const before = applicationGraphFor(application.composition);
  expect(() => application.query('records.called-attachment.v1', {
    input: type({ run: 'string', admittedAt: 'string' }), output: type({ state: 'string' }), database, reads: [Record],
    authorize: () => true, __generatedBindings: { Root },
    run: async ({ input }) => {
      const attachment = Root.attach;
      const run = await attachment({ provider: 'workflow', workflow: Root.definition.id, run: input.run }, input.admittedAt);
      return { state: (await run.observe()).phase };
    },
  })).toThrow('APPLICATION_QUERY_WORKFLOW_OBSERVATION_UNLOWERED');
  expect(applicationGraphFor(application.composition)).toEqual(before);
});


it('refuses a genuine same-name workflow from another application lineage', () => {
  const owned = fixture(); const foreign = fixture();
  expect(() => owned.application.query('records.foreign-workflow.v1', {
    input: type({}), output: type({ state: 'string' }), database: owned.database, reads: [owned.Record],
    authorize: () => true, __generatedBindings: { Root: foreign.Root }, run: async () => ({ state: foreign.Root.definition.id }),
  })).toThrow('APPLICATION_QUERY_WORKFLOW_CAPTURE_AUTHORITY_INVALID');
});
