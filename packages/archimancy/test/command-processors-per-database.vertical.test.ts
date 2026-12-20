import { app, applicationGraphFor } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';

function table(name: string) {
  return pgTable(name, { id: text('id').primaryKey(), revision: text('revision').notNull() });
}

function processorsOf(application: { readonly composition: Parameters<typeof applicationGraphFor>[0] }) {
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected an application graph.');
  return graph.nodes.flatMap((node) => (node.kind === 'processor' ? [node] : []));
}

describe('command processors are shared by database', () => {
  test('two models on one database with no option share one processor with all six handlers', () => {
    const application = app('neutral-one-database', { namespace: 'neutral-one-database' });
    const first = table('first_rows');
    const second = table('second_rows');
    const database = application.database.postgres('records', { schema: { first, second } });
    application.model(first, { name: 'First', database });
    application.model(second, { name: 'Second', database });
    const processors = processorsOf(application);
    expect(processors.map((processor) => processor.name)).toEqual(['records-commands']);
    expect(processors[0]?.handlers).toHaveLength(6);
  });

  test('the database binding group names the shared processor, and a model joins it without an option', () => {
    const application = app('neutral-database-group', { namespace: 'neutral-database-group' });
    const first = table('first_rows');
    const second = table('second_rows');
    const database = application.database.postgres('records', {
      schema: { first },
      processor: { group: 'records-processor', replicas: 2 },
    });
    application.model(first, { name: 'First', database });
    application.model(second, { name: 'Second', database });
    const processors = processorsOf(application);
    expect(processors.map((processor) => processor.name)).toEqual(['records-processor']);
    expect(processors[0]?.handlers).toHaveLength(6);
    expect(processors[0]?.deployment).toMatchObject({ replicas: 2 });
  });

  test('deployment options on the database binding without a group configure the database processor', () => {
    const application = app('neutral-database-options', { namespace: 'neutral-database-options' });
    const first = table('first_rows');
    const second = table('second_rows');
    const database = application.database.postgres('records', {
      schema: { first, second },
      processor: { concurrency: 16 },
    });
    application.model(first, { name: 'First', database });
    application.model(second, { name: 'Second', database });
    const processors = processorsOf(application);
    expect(processors.map((processor) => processor.name)).toEqual(['records-commands']);
    expect(processors[0]?.deployment).toMatchObject({ concurrency: 16 });
  });

  test('an explicit processor group still gives a model its own processor', () => {
    const application = app('neutral-explicit-group', { namespace: 'neutral-explicit-group' });
    const first = table('first_rows');
    const second = table('second_rows');
    const database = application.database.postgres('records', { schema: { first, second } });
    application.model(first, { name: 'First', database });
    application.model(second, { name: 'Second', database, processor: { group: 'second-isolated', replicas: 3 } });
    const processors = processorsOf(application);
    expect(processors.map((processor) => processor.name).sort()).toEqual(['records-commands', 'second-isolated']);
    const isolated = processors.find((processor) => processor.name === 'second-isolated');
    expect(isolated?.handlers).toHaveLength(3);
    expect(isolated?.deployment).toMatchObject({ replicas: 3 });
    expect(processors.find((processor) => processor.name === 'records-commands')?.handlers).toHaveLength(3);
  });

  test('two databases give two processors', () => {
    const application = app('neutral-two-databases', { namespace: 'neutral-two-databases' });
    const first = table('first_rows');
    const second = table('second_rows');
    const left = application.database.postgres('left', { schema: { first } });
    const right = application.database.postgres('right', { schema: { second } });
    application.model(first, { name: 'First', database: left });
    application.model(second, { name: 'Second', database: right });
    const processors = processorsOf(application);
    expect(processors.map((processor) => processor.name).sort()).toEqual(['left-commands', 'right-commands']);
    expect(processors.every((processor) => processor.handlers.length === 3)).toBe(true);
  });

  test('a model with its own deployment options and no group is refused', () => {
    const application = app('neutral-options-without-group', { namespace: 'neutral-options-without-group' });
    const first = table('first_rows');
    const database = application.database.postgres('records', { schema: { first } });
    expect(() => application.model(first, { name: 'First', database, processor: { replicas: 3 } }))
      .toThrow(/sets processor options \(replicas\) without processor\.group/);
  });
});
