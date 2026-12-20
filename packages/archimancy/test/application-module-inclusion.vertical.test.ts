import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type } from 'arktype';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { field, model } from '../src/drizzle.js';
import {
  app,
  applicationGraphFor,
  defineApplicationModule,
  module,
} from '../src/index.js';

describe('application module inclusion', () => {
  it('keeps reusable modules independent of a concrete root installation schema', () => {
    const application = app('typed-root-module-fixture', {
      spec: type({ profile: "'developer' | 'production'" }),
      status: type({ ready: 'boolean' }),
    });
    application.database.postgres('application', { schema: {} });
    const capability: 'portable' = 'portable';
    const reusable = module('reusable-capability', () => ({
      capability,
    }));

    const included = application.include(reusable);

    expectTypeOf(included.capability).toEqualTypeOf<'portable'>();
    expect(included).toEqual({ capability: 'portable' });
  });

  it('installs named modules once and resolves nested module dependencies', () => {
    const application = app('module-fixture');
    let dependencyInstalls = 0;
    let featureInstalls = 0;

    function dependency(target: typeof application) {
      dependencyInstalls += 1;
      return target.config('dependency', {});
    }

    function feature(target: typeof application) {
      featureInstalls += 1;
      return Object.freeze({
        dependency: target.include(dependency),
      });
    }

    const first = application.include(feature);
    const second = application.include(feature);

    expect(first).toBe(second);
    expect(dependencyInstalls).toBe(1);
    expect(featureInstalls).toBe(1);
    expect(applicationGraphFor(application.composition)?.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'config',
          name: 'dependency',
        }),
      ]),
    );
  });

  it('fails closed for recursive module inclusion', () => {
    const application = app('module-cycle-fixture');

    function alpha(target: typeof application): unknown {
      return target.include(beta);
    }

    function beta(target: typeof application): unknown {
      return target.include(alpha);
    }

    expect(() => application.include(alpha)).toThrow(
      'module inclusion cycle: alpha -> beta -> alpha',
    );
  });

  it('declares an application-owned CRD without a separate entity value', () => {
    const application = app('named-crd-fixture');
    const ImportJob = application.crd('ImportJob', {
      apiVersion: 'imports.example.dev/v1alpha1',
      spec: type({ source: 'string' }),
      status: type({ phase: "'Pending' | 'Ready'" }),
    });

    ImportJob.on.reconcile(async (resource) => {
      resource.status.phase = 'Ready';
    });

    expect(ImportJob.kind).toBe('ImportJob');
    expect(ImportJob.apiVersion).toBe('imports.example.dev/v1alpha1');
    expect(applicationGraphFor(application.composition)?.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'crd', name: 'ImportJob' }),
        expect.objectContaining({ kind: 'operator' }),
      ]),
    );
  });

  it('promotes a module model exactly once when its schema joins the bound database', () => {
    const application = app('module-model-fixture');
    application.database.postgres('application', { schema: {} });
    const Note = model('notes', {
      id: field.uuid('id').defaultRandom().primaryKey(),
      body: field.text('body').notNull(),
    });
    const notes = defineApplicationModule(
      function installNotes() {
        throw new Error('Include notes through application.include(notes).');
      },
      {
        name: 'notes',
        schema: { Note },
        install() {
          return Object.freeze({ Note });
        },
      },
    );

    const included = application.include(notes);

    expect(included.Note).toBe(Note);
    expect(Note.$model.name).toBe('Note');
    expect(Note.$model.database).toBe('application');
    expect(Note.create).toBeTypeOf('function');
    expect(applicationGraphFor(application.composition)?.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'model', name: 'Note' }),
      ]),
    );
  });

  it.each(['module first', 'application first'] as const)('names both owners when a module model name collides with an application model (%s)', (order) => {
    const application = app('module-model-collision-fixture');
    const database = application.database.postgres('application', { schema: {} });
    const ModuleNote = model('module_notes', {
      id: field.uuid('id').defaultRandom().primaryKey(),
    });
    const notes = module('notes', { schema: { Note: ModuleNote } }, () => ({ Note: ModuleNote }));
    const appNotes = model('notes', {
      id: field.uuid('id').defaultRandom().primaryKey(),
    });
    const declare = () => {
      if (order === 'module first') {
        application.include(notes);
        application.model(appNotes, { name: 'Note', database });
      } else {
        application.model(appNotes, { name: 'Note', database });
        application.include(notes);
      }
      applicationGraphFor(application.composition);
    };
    const [first, second] = order === 'module first'
      ? ['module notes (table module_notes)', 'the application (table notes)']
      : ['the application (table notes)', 'module notes (table module_notes)'];
    expect(declare).toThrow(
      `Model name "Note" is declared by ${first} and by ${second}. Model names are one namespace per application, `
      + 'including the models of included modules. Rename the application\'s model with '
      + 'application.model(table, { name: \'<UniqueName>\' }).',
    );
  });

  it('infers callback-native exports, freezes them, and installs once per application', () => {
    const firstApplication = app('callback-module-first');
    const secondApplication = app('callback-module-second');
    firstApplication.database.postgres('application', { schema: {} });
    secondApplication.database.postgres('application', { schema: {} });
    const Note = model('callback_notes', {
      id: field.uuid('id').defaultRandom().primaryKey(),
      body: field.text('body').notNull(),
    });
    let installs = 0;
    const notes = module('callback-notes', (application) => {
      installs += 1;
      const Reader = application.role('callback-note-reader');
      return { Note, Reader };
    });

    const first = firstApplication.include(notes);
    const same = firstApplication.include(notes);
    const second = secondApplication.include(notes);

    expect(first).toBe(same);
    expect(first).not.toBe(second);
    expect(Object.isFrozen(first)).toBe(true);
    expect(installs).toBe(2);
    expect(first.Note).toBe(Note);
    expectTypeOf(first.Note).toEqualTypeOf<typeof Note>();
    expect(Note.$model.database).toBe('application');
  });

  it('binds explicit module schema before setup and rejects invalid exports', () => {
    const application = app('callback-module-explicit-schema');
    application.database.postgres('application', { schema: {} });
    const Note = model('explicit_notes', {
      id: field.uuid('id').defaultRandom().primaryKey(),
    });
    const notes = module(
      'explicit-notes',
      { schema: { Note } },
      () => {
        expect(Note.create).toBeTypeOf('function');
        return { Note };
      },
    );

    expect(application.include(notes).Note).toBe(Note);
    expect(() => application.include(module('invalid', () => (
      { missing: undefined }
    )))).toThrow('export "missing" is undefined');
  });

  it('treats an explicit empty schema as callback-only without a phantom model', () => {
    const application = app('callback-module-empty-schema');
    let installs = 0;
    const empty = module('empty-schema', { schema: {} }, () => {
      installs += 1;
      // typecast: preserve the literal return type exercised by module inclusion.
      return { value: 'callback-only' as const };
    });

    const included = application.include(empty);

    expect(included).toEqual({ value: 'callback-only' });
    expect(installs).toBe(1);
    expect(applicationGraphFor(application.composition)?.nodes).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'model' })]),
    );
    expect(application.include(empty)).toBe(included);
  });

  it('accepts one directly owned model without a structural schema map', () => {
    const application = app('callback-module-direct-model');
    application.database.postgres('application', { schema: {} });
    const Note = model('direct_module_notes', {
      id: field.uuid('id').defaultRandom().primaryKey(),
      body: field.text('body').notNull(),
    });
    const notes = module('direct-notes', Note, () => {
      expect(Note.create).toBeTypeOf('function');
      return { Note };
    });

    expect(application.include(notes).Note).toBe(Note);
    expect(Note.$model.database).toBe('application');
  });

  it('registers a returned two-argument model view with exact reads, budgets, and assigned authority', () => {
    const application = app('module-returned-view');
    const database = application.database.postgres('application', { schema: {} });
    const Note = model('module_view_notes', {
      id: field.uuid('id').defaultRandom().primaryKey(),
      body: field.text('body').notNull(),
    });
    const Audit = model('module_view_audits', {
      id: field.uuid('id').defaultRandom().primaryKey(),
    });
    const notes = module(
      'module-view-notes',
      { schema: { Note, Audit } },
      () => ({
        VisibleNotes: Note.view(
          {
            input: type({}),
            output: type({ id: 'string', body: 'string' }).array(),
            database,
            reads: [Audit],
            authorize: ({ principal }) => principal.id.length > 0,
            budgets: {
              timeoutMs: 1_234,
              maxRows: 17,
              maxResultBytes: 32_768,
            },
          },
          async function visibleNotes() {
            return [];
          },
        ),
      }),
    );

    const { VisibleNotes } = application.include(notes);
    application.role('reader').can(VisibleNotes);

    expect(VisibleNotes.operation.id).toBe('Note.visibleNotes');
    expect(applicationGraphFor(application.composition)?.nodes.find(
      (node) => node.id === 'query.Note.visibleNotes',
    )).toMatchObject({
      modelOperation: {
        model: { nodeId: 'model.note' },
        name: 'visibleNotes',
        kind: 'view',
      },
      reads: [
        { model: { nodeId: 'model.note' } },
        { model: { nodeId: 'model.audit' } },
      ],
      budgets: {
        timeoutMs: 1_234,
        maxRows: 17,
        maxResultBytes: 32_768,
      },
      authority: {
        classification: 'assigned',
        permissionIds: [expect.stringMatching(/^permission:module-returned-view:role-reader-/u)],
        grantable: false,
        delegable: false,
        scope: { kind: 'all' },
        transports: ['http', 'mcp'],
      },
    });
  });

  it('fails closed for duplicate module identities and missing schema providers', () => {
    const application = app('callback-module-diagnostics');
    const first = module('same-name', () => ({ value: 'first' }));
    const second = module('same-name', () => ({ value: 'second' }));

    expect(application.include(first)).toEqual({ value: 'first' });
    expect(() => application.include(second)).toThrow(
      'includes distinct modules named "same-name"',
    );

    const Note = model('missing_provider_notes', {
      id: field.uuid('id').defaultRandom().primaryKey(),
    });
    const requiresDatabase = module(
      'requires-database',
      { schema: { Note } },
      () => ({ Note }),
    );
    expect(() => application.include(requiresDatabase)).toThrow(
      'requires the application profile to provide and bind its native database',
    );
  });

  it('emits published module model declarations without unresolvable packages/ source imports', () => {
    const approvalsDistFiles = [
      resolve(process.cwd(), 'packages/approvals/dist/index.d.ts'),
      resolve(process.cwd(), 'packages/approvals/dist/schema.d.ts'),
    ];
    for (const file of approvalsDistFiles) {
      if (!existsSync(file)) continue;
      const content = readFileSync(file, 'utf8');
      expect(content).not.toContain('import("packages/');
    }
  });
});
