import { type } from '@archimancy/archimancy/dsl';
import { applicationGraphMetadataProperty } from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import '../src/application-deployment-typekro.js';
import { actor } from '../src/application-actors.js';
import { app, applicationGraphFor, module } from '../src/application-builder.js';
import { IdentityProvider, JobRuntime } from '../src/application-providers.js';

// A composition is what the compiler reads from the program's export. Every
// declaration made after it was taken must be refused, never silently dropped.
function notesApplication() {
  const application = app('declaration-order');
  const notes = pgTable('notes', { id: text('id').primaryKey(), body: text('body').notNull() });
  const database = application.database.postgres('main', { schema: { notes } });
  const Note = application.model(notes, { name: 'Note', database });
  const AllNotes = Note.view({
    input: type({}),
    output: Note.schema.select.array(),
    database,
    authorize: () => true,
    budgets: { maxRows: 50 },
  }, function allNotes(_input, context) {
    return context.select(Note).orderBy((note) => note.id.asc());
  });
  const Counter = application.actor('counter.v1', {
    key: type('string'),
    state: type({ count: 'number.integer >= 0' }),
    protocol: { read: actor.command({ input: type({}), output: type({ count: 'number.integer >= 0' }) }) },
  });
  Counter.on.initialize(() => ({ count: 0 }));
  Counter.on.read(async (turn) => turn.state());
  const http = application.http('api');
  http.get('list-notes', '/notes', AllNotes);
  http.post('add-note', '/notes', {
    input: type({ body: 'string > 0' }),
    output: type({ id: 'string' }),
    authorize: () => true,
  }, async (request) => ({ id: request.input.body }));
  return { application, database, AllNotes, Counter, http };
}

type Fixture = ReturnType<typeof notesApplication>;

const lateDeclarations: readonly (readonly [kind: string, named: RegExp, declare: (fixture: Fixture) => void])[] = [
  ['an http route', /all-notes/u, ({ http, AllNotes }) => { http.get('all-notes', '/notes/all', AllNotes); }],
  ['an http mutation route', /remove-note/u, ({ http }) => {
    http.post('remove-note', '/notes/remove', {
      input: type({ id: 'string' }), output: type({ removed: 'boolean' }), authorize: () => true,
    }, async () => ({ removed: true }));
  }],
  ['a model', /model\.tag\b/u, ({ application, database }) => {
    application.model(pgTable('tags', { id: text('id').primaryKey() }), { name: 'Tag', database });
  }],
  ['a workflow', /notes\.archive\.v1/u, ({ application }) => {
    application.workflow('notes.archive.v1', { input: type({ id: 'string' }), output: type({ archived: 'boolean' }) },
      async () => ({ archived: true }));
  }],
  ['a job', /notes\.reindex\.v1/u, ({ application }) => {
    application.provide(JobRuntime, JobRuntime.local({ persistence: 'application-database' }));
    application.job('notes.reindex.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) }, {},
      () => ({ done: true }));
  }],
  ['a provider', /provider\.identity-provider/u, ({ application }) => {
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'declaration-order', subject: 'reader', audience: ['declaration-order'],
      catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
  }],
  ['an included module', /notes\.export\.v1/u, ({ application }) => {
    application.include(module('notes-export', (included) => {
      included.workflow('notes.export.v1', { input: type({ id: 'string' }), output: type({ exported: 'boolean' }) },
        async () => ({ exported: true }));
      return {};
    }));
  }],
  ['an authority change', /counter\.v1/u, ({ Counter }) => { Counter.read.public(); }],
];

describe('declarations after the composition is taken', () => {
  it.each(lateDeclarations)('refuses %s declared after the composition, naming it', (_kind, named, declare) => {
    const fixture = notesApplication();
    const composition = fixture.application.composition;
    declare(fixture);

    let refusal: unknown;
    try {
      applicationGraphFor(composition);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal).toMatchObject({
      code: 'APPLICATION_DECLARED_AFTER_COMPOSITION',
      message: expect.stringMatching(named),
    });
    expect(refusal).toMatchObject({
      message: expect.stringMatching(/before `export const composition = application\.composition`/u),
    });

    // The compiler reads the graph attached to the exported composition, not
    // through applicationGraphFor; that read is refused the same way.
    expect(() => Reflect.get(composition, applicationGraphMetadataProperty))
      .toThrow(expect.objectContaining({ code: 'APPLICATION_DECLARED_AFTER_COMPOSITION' }));

    // The builder itself stays current: a composition taken after every
    // declaration includes the late one and is accepted.
    const current = applicationGraphFor(fixture.application.composition);
    expect(JSON.stringify(current)).toMatch(named);
  });

  it('accepts a composition when nothing is declared after it is taken', () => {
    const { application } = notesApplication();
    const composition = application.composition;
    expect(applicationGraphFor(composition)?.nodes.length).toBeGreaterThan(0);
    // Reading again changes nothing, so the first composition stays valid.
    expect(applicationGraphFor(application.composition)).toBeDefined();
    expect(applicationGraphFor(composition)).toBeDefined();
  });
});
