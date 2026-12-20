import { Type, type } from 'arktype';
import { PgDialect, pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { applicationConfigurationValueForDigest } from '../src/application-configuration.js';
import { app, applicationGraphFor, applicationRelationalChangeScopes, createApplicationRelationalContext, Database, postgres, stream, TransactionalDatabase, trustedContext, validateTrustedContextValue } from '../src/index.js';

const recordsTable = () => pgTable('rls_access_records', {
  id: text('id').primaryKey().default(''),
  opaqueId: text('opaque_id').notNull(),
  scope: text('scope').notNull().default(''),
  label: text('label').notNull(),
});

function expectScopedSettings(executed: readonly unknown[], scope: string) {
  const dialect = new PgDialect();
  const expected = [
    ['archimancy.context.scope', scope],
    ['archimancy.principal.id', ''],
    ['archimancy.principal.causal_id', ''],
  ].map(params => ({ sql: 'select set_config($1, $2, true)', params }));
  // typecast: the execute stub captures Drizzle SQL objects in place of a connection.
  expect(executed.map(statement => dialect.sqlToQuery(statement as never))).toMatchObject(expected);
}

describe('local PostgreSQL provider declared trusted-context/RLS access', () => {
  it('admits a scoped scalar identity when the binding adopts the matching required policy declared by the local provider', () => {
    const scope = trustedContext('scope', { schema: type('string') });
    const application = app('local-rls-adopt');
    const implementation = Database.postgres.local({
      access: postgres.rls({ context: scope, column: 'scope' }),
    });
    const provider = application.provide(TransactionalDatabase.named('records'), implementation);
    const records = recordsTable();
    const database = application.database.bind('records', { provider, schema: { records } });
    expect(database.access).toBeDefined();
    expect(database.access?.default).toBe('required');
    expect(database.access?.context.name).toBe('scope');
    application.model(records, {
      name: 'ScopedRecord',
      database,
      identityPolicy: {
        apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1',
        kind: 'trusted-context-opaque',
        context: 'scope',
        opaqueProperty: 'opaqueId',
      },
    });
    const graph = applicationGraphFor(application.composition);
    expect(graph).toBeDefined();
    const models = graph?.nodes.filter(node => node.kind === 'model');
    expect(models).toHaveLength(1);
  });

  it('generates query and stream runtime access from provider-only adoption and validates it in relational execution', async () => {
    const scope = trustedContext('scope', { schema: type('string') });
    const application = app('local-rls-runtime');
    const implementation = Database.postgres.local({ access: postgres.rls({ context: scope, column: 'scope' }) });
    const provider = application.provide(TransactionalDatabase.named('records'), implementation);
    const database = application.database.bind('records', { provider, schema: { records: recordsTable() } });
    const Record = application.model(database.schema.records, { name: 'Record', database });
    const query = application.query('records.list.v1', {
      input: type({}), output: type({ ok: 'boolean' }), database, reads: [Record],
      authorize: () => true, run: async () => ({ ok: true }),
    });
    application.stream(stream('records.changed.v1', { payload: type({ id: 'string' }) }), {
      database, retention: { maxAgeSeconds: 60 }, partitionBy: payload => payload.id,
      authorize: () => true,
    });
    const graph = applicationGraphFor(application.composition);
    expect(query).toBeDefined();
    for (const kind of ['query', 'stream']) {
      const node = graph?.nodes.find(candidate => candidate.kind === kind);
      if (node?.kind !== 'query' && node?.kind !== 'stream') throw new Error(`Expected ${kind} runtime node.`);
      if (!node.database) throw new Error(`Expected ${kind} database contract.`);
      expect(node.database.access).toMatchObject({
        context: 'scope', contextSchema: scope.contract.jsonSchema,
        default: 'required', column: 'scope', setting: 'archimancy.context.scope',
      });
    }
    const access = database.access;
    if (!access) throw new Error('Expected required provider access.');
    expect(validateTrustedContextValue(access.context, 'scope-1')).toBe('scope-1');
    expect(() => validateTrustedContextValue(access.context, 12)).toThrow(/failed runtime validation/);

    const executed: unknown[] = [];
    const tx = { async execute(statement: unknown) { executed.push(statement); return []; } };
    const db = { async transaction<TResult>(handler: (client: typeof tx) => Promise<TResult>) { return handler(tx); } };
    const relational = (values: Readonly<Record<string, unknown>>) => createApplicationRelationalContext({
      // typecast: the test driver executes SET LOCAL without implementing unrelated Drizzle methods.
      databases: [{ binding: database, db: db as never }],
      admittedContext: { values, digestSecret: 'test-only-secret' },
    });
    await expect(relational({ scope: 'scope-1' }).run(database, async () => 'admitted')).resolves.toBe('admitted');
    expectScopedSettings(executed, 'scope-1');
    executed.length = 0;
    await expect(relational({}).run(database, async () => 'not-admitted')).rejects.toThrow(/Required trusted context scope is missing/);
    await expect(relational({ scope: 12 }).run(database, async () => 'not-admitted')).rejects.toThrow(/failed runtime validation/);
    expect(executed).toHaveLength(0);
  });

  it('fails closed for a scoped scalar identity when neither binding nor local provider declares a policy', () => {
    const application = app('local-rls-missing');
    const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres.local());
    const records = recordsTable();
    const database = application.database.bind('records', { provider, schema: { records } });
    expect(() => application.model(records, {
      name: 'ScopedRecord',
      database,
      identityPolicy: {
        apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1',
        kind: 'trusted-context-opaque',
        context: 'scope',
        opaqueProperty: 'opaqueId',
      },
    })).toThrow('requires the same required PostgreSQL trusted-context/RLS policy');
  });

  it('keeps live access through identified profile and qualified binding, but rejects a detached provider snapshot', () => {
    const scope = trustedContext('scope', { schema: type('string') });
    const application = app('local-rls-profile');
    const implementation = Database.postgres.local({ access: postgres.rls({ context: scope, column: 'scope' }) }).identified('records-database.v1');
    application.profile('local', profile => profile.provide(TransactionalDatabase.named('records'), implementation));
    expect(application.implementationPlan('local').implementations).toHaveLength(1);
    const provider = application.provide(TransactionalDatabase.named('records'), implementation);
    const database = application.database.bind('records', { provider, schema: { records: recordsTable() } });
    if (!database.access) throw new Error('Expected required provider access.');
    expect(validateTrustedContextValue(database.access.context, 'scope-1')).toBe('scope-1');

    if (provider.implementation.kind !== 'local-postgres' || !implementation.access) throw new Error('Expected local required provider.');
    const detached = {
      ...provider,
      implementation: { ...provider.implementation, access: structuredClone(implementation.access) },
    };
    expect(() => application.database.bind('detached', {
      provider: detached, schema: { records: recordsTable() },
    })).toThrow(/original validated trusted-context\/RLS declaration/);
  });

  it('isolates explicit and omitted bindings from later caller mutation across reactive and relational admission', async () => {
    const scope = trustedContext('scope', { schema: type('string') });
    const policy = postgres.rls({ context: scope, column: 'scope' });
    const application = app('local-rls-mutation');
    const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres.local({ access: policy }));
    const omitted = application.database.bind('omitted', { provider, schema: { records: recordsTable() } });
    const explicit = application.database.bind('explicit', { provider, schema: { records: recordsTable() }, access: policy });
    const Record = application.model(explicit.schema.records, { name: 'ExplicitRecord', database: explicit });
    // These writes are ordinary JavaScript mutations despite the public readonly TypeScript type.
    Reflect.set(scope.contract.jsonSchema, 'type', 'number');
    Reflect.set(scope.contract, 'source', 'application-provider');
    for (const binding of [omitted, explicit]) {
      expect(binding.access?.context.contract).toMatchObject({ source: 'identity-provider', jsonSchema: { type: 'string' } });
      const access = binding.access;
      if (!access) throw new Error('Expected required access.');
      expect(validateTrustedContextValue(access.context, 'scope-1')).toBe('scope-1');
      expect(() => validateTrustedContextValue(access.context, 42)).toThrow(/failed runtime validation/);
    }
    application.query('records.explicit.v1', {
      input: type({}), output: type({ ok: 'boolean' }), database: explicit, reads: [Record],
      authorize: () => true, run: async () => ({ ok: true }),
    });
    application.stream(stream('records.explicit-changed.v1', { payload: type({ id: 'string' }) }), {
      database: explicit, retention: { maxAgeSeconds: 60 }, partitionBy: payload => payload.id, authorize: () => true,
    });
    const graph = applicationGraphFor(application.composition);
    for (const kind of ['query', 'stream']) {
      const node = graph?.nodes.find(candidate => candidate.kind === kind);
      if (node?.kind !== 'query' && node?.kind !== 'stream') throw new Error(`Expected ${kind} node.`);
      expect(node.database?.access?.contextSchema).toMatchObject({ type: 'string' });
    }
    const executed: unknown[] = [];
    const tx = { async execute(statement: unknown) { executed.push(statement); return []; } };
    const db = { async transaction<TResult>(handler: (client: typeof tx) => Promise<TResult>) { return handler(tx); } };
    const relational = createApplicationRelationalContext({
      // typecast: SET LOCAL-only test driver does not implement unrelated Drizzle methods.
      databases: [{ binding: explicit, db: db as never }],
      admittedContext: { values: { scope: 42 }, digestSecret: 'test-only-secret' },
    });
    await expect(relational.run(explicit, async () => 'not-admitted')).rejects.toThrow(/failed runtime validation/);
    expect(executed).toHaveLength(0);
  });

  it('rejects a foreign callable that self-reports the string schema but admits a number', async () => {
    const scope = trustedContext('scope', { schema: type('string') });
    const forgedSchema = Object.assign((value: unknown) => value, { toJsonSchema: () => scope.contract.jsonSchema });
    const forged = {
      ...postgres.rls({ context: scope, column: 'scope' }),
      context: { ...scope, schema: forgedSchema },
    };
    expect(() => Reflect.apply(Database.postgres.local, undefined, [{ access: forged }]))
      .toThrow(/validated trusted-context\/RLS schema contract/);
    const application = app('local-rls-foreign-explicit');
    const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres.local({
      access: postgres.rls({ context: scope, column: 'scope' }),
    }));
    expect(() => application.database.bind('records', {
      provider, schema: { records: recordsTable() },
      // typecast: adversarial structural callable must fail explicit admission.
      access: forged as never,
    })).toThrow(/validated trusted-context\/RLS schema contract/);
    // A direct public constructor cannot turn the same foreign callable into trusted admission.
    expect(() => Reflect.apply(postgres.rls, undefined, [{ context: forged.context, column: 'scope' }]))
      .toThrow(/original ArkType declaration/);
    expect(() => Reflect.apply(trustedContext, undefined, ['foreign', { schema: forgedSchema }]))
      .toThrow(/ArkType|trusted-context schema/i);
    // typecast: deliberately malformed context probes public runtime admission.
    expect(() => validateTrustedContextValue(forged.context as never, 42))
      .toThrow(/untrusted|ArkType|trusted-context schema/i);
  });

  it('rejects a prototype-spoofed callable before it can mint a trusted context', () => {
    const actual = type('string');
    const forged = (value: unknown) => value;
    Object.setPrototypeOf(forged, Type.prototype);
    Object.defineProperty(forged, 'toJsonSchema', { value: () => actual.toJsonSchema() });
    expect(forged instanceof Type).toBe(true);
    expect(() => Reflect.apply(trustedContext, undefined, ['scope', { schema: forged }]))
      .toThrow(/ArkType.*declaration|schema.*validation/i);
    const genuine = trustedContext('scope', { schema: actual });
    const forgedContext = { ...genuine, schema: forged };
    const forgedPolicy = { ...postgres.rls({ context: genuine, column: 'scope' }), context: forgedContext };
    expect(() => Reflect.apply(postgres.rls, undefined, [{ context: forgedContext, column: 'scope' }]))
      .toThrow(/ArkType.*declaration|schema.*validation/i);
    expect(() => Reflect.apply(Database.postgres.local, undefined, [{ access: forgedPolicy }]))
      .toThrow(/validated trusted-context\/RLS schema contract/);
    const application = app('local-rls-prototype-explicit');
    const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres.local({
      access: postgres.rls({ context: genuine, column: 'scope' }),
    }));
    expect(() => application.database.bind('records', {
      provider, schema: { records: recordsTable() },
      // typecast: forged handle must be rejected by explicit binding admission.
      access: forgedPolicy as never,
    })).toThrow(/validated trusted-context\/RLS schema contract/);
  });

  it('rejects values despite a callable proxy around a real schema and an honest string contract', async () => {
    const actual = type('string');
    const forged = new Proxy(actual, { apply: (_target, _this, argumentsList: unknown[]) => argumentsList[0] });
    const scope = trustedContext('scope', { schema: forged });
    const policy = postgres.rls({ context: scope, column: 'scope' });
    const application = app('local-rls-proxy-parser');
    const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres.local({ access: policy }));
    const omitted = application.database.bind('omitted', { provider, schema: { records: recordsTable() } });
    const explicit = application.database.bind('explicit', { provider, schema: { records: recordsTable() }, access: policy });
    const Record = application.model(explicit.schema.records, { name: 'ProxyRecord', database: explicit });
    application.query('records.proxy.v1', {
      input: type({}), output: type({ ok: 'boolean' }), database: explicit, reads: [Record],
      authorize: () => true, run: async () => ({ ok: true }),
    });
    application.stream(stream('records.proxy-changed.v1', { payload: type({ id: 'string' }) }), {
      database: explicit, retention: { maxAgeSeconds: 60 }, partitionBy: payload => payload.id, authorize: () => true,
    });
    const graph = applicationGraphFor(application.composition);
    for (const kind of ['query', 'stream']) {
      const node = graph?.nodes.find(candidate => candidate.kind === kind);
      if (node?.kind !== 'query' && node?.kind !== 'stream') throw new Error(`Expected ${kind} node.`);
      expect(node.database?.access?.contextSchema).toMatchObject({ type: 'string' });
    }
    for (const binding of [omitted, explicit]) {
      if (!binding.access) throw new Error('Expected required access.');
      const access = binding.access;
      expect(validateTrustedContextValue(access.context, 'scope-1')).toBe('scope-1');
      expect(() => validateTrustedContextValue(access.context, 42)).toThrow(/failed runtime validation/);
      const executed: unknown[] = [];
      const tx = { async execute(statement: unknown) { executed.push(statement); return []; } };
      const db = { async transaction<TResult>(handler: (client: typeof tx) => Promise<TResult>) { return handler(tx); } };
      const relational = createApplicationRelationalContext({
        // typecast: SQL-only test driver deliberately omits unrelated Drizzle methods.
        databases: [{ binding, db: db as never }],
        admittedContext: { values: { scope: 42 }, digestSecret: 'test-only-secret' },
      });
      await expect(relational.run(binding, async () => 'not-admitted')).rejects.toThrow(/failed runtime validation/);
      expect(executed).toHaveLength(0);
    }
  });

  it('never substitutes another valid scope into RLS SQL while admission and change scopes retain the original', async () => {
    const actual = type('string');
    const parser = new Proxy(actual, { apply: () => 'scope-b' });
    const scope = trustedContext('scope', { schema: parser });
    const policy = postgres.rls({ context: scope, column: 'scope' });
    const application = app('local-rls-same-type-substitution');
    const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres.local({ access: policy }));
    const omitted = application.database.bind('omitted', { provider, schema: { records: recordsTable() } });
    const explicit = application.database.bind('explicit', { provider, schema: { records: recordsTable() }, access: policy });
    const admitted = { values: { scope: 'scope-a' }, digestSecret: 'test-only-secret' };
    const scopes = applicationRelationalChangeScopes(admitted);
    expect(scopes['context:scope']).toBe(applicationRelationalChangeScopes(admitted)['context:scope']);
    expect(scopes['context:scope']).not.toBe(applicationRelationalChangeScopes({
      values: { scope: 'scope-b' }, digestSecret: admitted.digestSecret,
    })['context:scope']);
    // typecast: emulate the managed closure's schema-only form of the same public context.
    const managed = { ...scope, schema: undefined } as unknown as typeof scope;
    expect(validateTrustedContextValue(managed, 'scope-a')).toBe('scope-a');
    for (const binding of [omitted, explicit]) {
      if (!binding.access) throw new Error('Expected required access.');
      const access = binding.access;
      expect(() => validateTrustedContextValue(access.context, 'scope-a')).toThrow(/altered admitted trusted context/i);
      const executed: unknown[] = [];
      const tx = { async execute(statement: unknown) { executed.push(statement); return []; } };
      const db = { async transaction<TResult>(handler: (client: typeof tx) => Promise<TResult>) { return handler(tx); } };
      const relational = createApplicationRelationalContext({
        // typecast: mocked SQL driver observes admission without implementing unrelated Drizzle methods.
        databases: [{ binding, db: db as never }], admittedContext: admitted,
      });
      expect(relational.trustedContext.scope).toBe('scope-a');
      await expect(relational.run(binding, async () => 'not-admitted')).rejects.toThrow(/altered admitted trusted context/i);
      await expect(relational.snapshot(binding, async () => 'not-admitted')).rejects.toThrow(/altered admitted trusted context/i);
      await expect(relational.transaction(binding, async () => 'not-admitted')).rejects.toThrow(/altered admitted trusted context/i);
      expect(executed).toHaveLength(0);
    }
  });

  it('rejects a non-enumerable toJSON scope substitution before any relational SQL', async () => {
    const scope = trustedContext('scope', { schema: type({ id: 'string' }) });
    const application = app('local-rls-json-serialization-substitution');
    const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres.local({
      access: postgres.rls({ context: scope, column: 'scope' }),
    }));
    const binding = application.database.bind('records', { provider, schema: { records: recordsTable() } });
    const admittedScope = { id: 'scope-a' };
    Object.defineProperty(admittedScope, 'toJSON', { value: () => ({ id: 'scope-b' }) });
    const executed: unknown[] = [];
    const tx = { async execute(statement: unknown) { executed.push(statement); return []; } };
    const db = { async transaction<TResult>(handler: (client: typeof tx) => Promise<TResult>) { return handler(tx); } };
    expect(() => createApplicationRelationalContext({
      // typecast: SQL-only test driver deliberately omits unrelated Drizzle methods.
      databases: [{ binding, db: db as never }],
      admittedContext: { values: { scope: admittedScope }, digestSecret: 'test-only-secret' },
    })).toThrow(/serialization altered admitted trusted context identity/i);
    expect(executed).toHaveLength(0);
  });

  it('retains the canonical admitted object while rejecting caller mutation before SQL', async () => {
    const scope = trustedContext('scope', { schema: type({ id: 'string' }) });
    const application = app('local-rls-context-capture');
    const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres.local({
      access: postgres.rls({ context: scope, column: 'scope' }),
    }));
    const binding = application.database.bind('records', { provider, schema: { records: recordsTable() } });
    const raw = { id: 'scope-a' };
    const admitted = { values: { scope: raw }, digestSecret: 'test-only-secret' };
    const expectedScopes = applicationRelationalChangeScopes(admitted);
    const executed: unknown[] = [];
    const tx = { async execute(statement: unknown) { executed.push(statement); return []; } };
    const db = { async transaction<TResult>(handler: (client: typeof tx) => Promise<TResult>) { return handler(tx); } };
    const relational = createApplicationRelationalContext({
      // typecast: SQL-only test driver deliberately omits unrelated Drizzle methods.
      databases: [{ binding, db: db as never }], admittedContext: admitted,
    });
    raw.id = 'scope-b';
    expect(relational.admittedContext.values.scope).toEqual({ id: 'scope-a' });
    expect(relational.trustedContext.scope).toEqual({ id: 'scope-a' });
    expect(applicationRelationalChangeScopes(relational.admittedContext)).toEqual(expectedScopes);
    await expect(relational.run(binding, async () => 'not-admitted')).rejects.toThrow(/admitted authority context changed/);
    expect(executed).toHaveLength(0);
    raw.id = 'scope-a';
    await expect(relational.run(binding, async () => 'admitted')).resolves.toBe('admitted');
    expectScopedSettings(executed, '{"id":"scope-a"}');
  });

  it('fails closed when the explicit binding context name differs from the provider-declared trusted context', () => {
    const scope = trustedContext('scope', { schema: type('string') });
    const tenant = trustedContext('tenant', { schema: type('string') });
    const application = app('local-rls-context-mismatch');
    const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres.local({
      access: postgres.rls({ context: scope, column: 'scope' }),
    }));
    const records = recordsTable();
    expect(() => application.database.bind('records', {
      provider,
      schema: { records },
      access: postgres.rls({ context: tenant, column: 'scope' }),
    })).toThrow(/conflicts with the PostgreSQL trusted-context\/RLS policy declared by provider "scope"/);
  });

  it('rejects global defaults, foreign shapes, and provider/binding conflicts at admission without echoing values', () => {
    const scope = trustedContext('scope', { schema: type('string') });
    // local() admits only required postgres.rls policies.
    expect(() => Reflect.apply(Database.postgres.local, undefined, [
      { access: postgres.rls({ context: scope, column: 'scope', default: 'global' }) },
    ])).toThrow('Database.postgres.local access admits only a default required trusted-context/RLS policy');
    expect(() => Reflect.apply(Database.postgres.local, undefined, [
      { access: 'private-inferred-policy' },
    ])).toThrow('Database.postgres.local access requires a postgres.rls trusted-context/RLS policy');
    expect(() => Reflect.apply(Database.postgres.local, undefined, [
      { access: { kind: 'postgresRls', column: 'scope', default: 'required', setting: 'archimancy.context.scope' } },
    ])).toThrow('Database.postgres.local access requires a stable trusted-context/RLS policy context');
    try { Reflect.apply(Database.postgres.local, undefined, [{ access: 'private-inferred-policy' }]); }
    catch (error) { expect(String(error)).not.toContain('private-inferred-policy'); }
    // Explicit binding policy must match the provider-declared policy shape.
    const application = app('local-rls-shape-conflict');
    const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres.local({
      access: postgres.rls({ context: scope, column: 'scope' }),
    }));
    const records = recordsTable();
    expect(() => application.database.bind('records', {
      provider,
      schema: { records },
      access: postgres.rls({ context: scope, column: 'tenant_id' }),
    })).toThrow(/conflicts with the PostgreSQL trusted-context\/RLS policy declared by provider "scope"/);

    const sameNameDifferentSchema = trustedContext('scope', { schema: type('number') });
    expect(() => application.database.bind('records', {
      provider, schema: { records }, access: postgres.rls({ context: sameNameDifferentSchema, column: 'scope' }),
    })).toThrow(/conflicts with the PostgreSQL trusted-context\/RLS policy/);
    expect(() => Reflect.apply(Database.postgres.local, undefined, [{ access: {
      kind: 'postgresRls', default: 'required', column: 'scope', setting: 'archimancy.context.scope',
      context: { kind: 'applicationTrustedContext', name: 'scope', contract: { source: 'identity-provider', trust: 'server-admitted' } },
    } }])).toThrow(/requires a validated trusted-context\/RLS schema contract/);
    expect(() => Reflect.apply(Database.postgres.local, undefined, [{ access: {
      ...postgres.rls({ context: scope, column: 'scope' }),
      context: { ...scope, contract: { ...scope.contract, jsonSchema: { type: 'number' } } },
    } }])).toThrow(/requires a validated trusted-context\/RLS schema contract/);
  });

  it('keeps the provider configuration digest-safe: the frozen snapshot contributes identity without the schema callable', () => {
    const scope = trustedContext('scope', { schema: type('string') });
    const provider = Database.postgres.local({
      access: postgres.rls({ context: scope, column: 'scope' }),
    });
    const snapshot = provider.access;
    expect(snapshot).toEqual({
      kind: 'postgresRls',
      default: 'required',
      column: 'scope',
      setting: 'archimancy.context.scope',
      context: { kind: 'applicationTrustedContext', name: 'scope', source: 'identity-provider', trust: 'server-admitted' },
    });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot?.context)).toBe(true);
    expect(snapshot?.context).not.toHaveProperty('schema');
    expect(() => applicationConfigurationValueForDigest(provider)).not.toThrow();
    expect(applicationConfigurationValueForDigest(provider)).toMatchObject({
      access: {
        kind: 'postgresRls',
        default: 'required',
        column: 'scope',
        setting: 'archimancy.context.scope',
        context: { name: 'scope', source: 'identity-provider', trust: 'server-admitted' },
      },
    });
    expect(JSON.stringify(applicationConfigurationValueForDigest(provider))).not.toContain('function');
  });
});
