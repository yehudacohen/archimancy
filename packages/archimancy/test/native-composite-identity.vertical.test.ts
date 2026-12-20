// typecast-file-boundary: controlled tuple descriptors and SQL adapters exercise the actual kernel against the declared neutral physical schema.
import { app } from '../src/index.js';
import { applicationRelationalChangeScopes, applicationRelationalFrameworkMigrationSql } from '../src/relational-runtime.js';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { applicationModelMigrationSql } from '../src/application-models.js';
import { pgTable, text, uuid, primaryKey } from 'drizzle-orm/pg-core';
import { promoteDrizzleTable, getRequiredDrizzleApplicationModelFacet, type ApplicationTableIdentity } from '../src/native-models.js';
import { executePostgresModelCommand, applicationPostgresModelReadClients } from '../src/model-command-postgres-runtime.js';
import { encodeNativeIdentity, decodeNativeIdentity, nativeIdentityFromRow, type NativeIdentityContract } from '../src/native-model-identity.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

const tuple: NonNullable<NativeIdentityContract['tuple']> = {
  apiVersion: 'archimancy.nativeIdentityTuple/v1alpha1', fields: [
    { property: 'principal', column: 'principal_id', valueType: 'text' },
    { property: 'workspace', column: 'workspace_scope', valueType: 'text' },
    { property: 'domain', column: 'domain_key', valueType: 'text' },
    { property: 'operation', column: 'operation_id', valueType: 'uuid' },
  ],
};
const identity: NativeIdentityContract = { property: 'principal', column: 'principal_id', tuple };
const operation = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const logical = { principal: 'one', workspace: 'private', domain: 'private', operation };
const key = encodeNativeIdentity(identity, logical);
const model: ApplicationRuntimeModelContract = {
  name: 'CompositeEntry', tableName: 'composite_entries', provider: 'postgres', database: 'test',
  clusterName: 'test', secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_DATABASE',
  constraints: [], indexes: [], retention: { mode: 'retain' }, storageShape: 'native-relational',
  nativeRelational: { identity, columns: [
    ...tuple.fields.map(field => ({ property: field.property, column: field.column, logicalType: 'string' })),
    { property: 'body', column: 'body', logicalType: 'string' },
  ] },
};

describe('native composite physical identity', () => {
  it('promotes only explicit qualified physical composite identities', () => {
    const table = pgTable('guarded_composite', { principal: text('principal_id').notNull(), workspace: text('workspace_scope').notNull(), domain: text('domain_key').notNull(), operation: uuid('operation_id').notNull() }, columns => [primaryKey({ columns: [columns.principal, columns.workspace, columns.domain, columns.operation] })]);
    const keys = ['principal', 'workspace', 'domain', 'operation'] as const;
    expectTypeOf<ApplicationTableIdentity<typeof table, typeof keys>>().toEqualTypeOf<Readonly<{ principal: string; workspace: string; domain: string; operation: string }>>();
    const promoted = promoteDrizzleTable(table, { identity: keys });
    expect(getRequiredDrizzleApplicationModelFacet(promoted).identity.encoding).toBe('canonical-tuple-v1');
    const fresh = pgTable('inferred_composite', { principal: text('principal_id').notNull(), workspace: text('workspace_scope').notNull(), domain: text('domain_key').notNull(), operation: uuid('operation_id').notNull() }, columns => [primaryKey({ columns: [columns.principal, columns.workspace, columns.domain, columns.operation] })]);
    expect(() => promoteDrizzleTable(fresh)).toThrow('explicit-identity-required');
  });
  it('normalizes physical aliases and UUID spelling without collapsing scoped keys', () => {
    expect(encodeNativeIdentity(identity, { ...logical, operation: operation.toUpperCase() })).toBe(key);
    const alias: NativeIdentityContract = { property: 'owner', column: 'principal_id', tuple: {
      ...tuple, fields: [...tuple.fields].reverse().map(field => field.property === 'principal' ? { ...field, property: 'owner' } : field),
    } };
    const { principal, ...rest } = logical;
    expect(encodeNativeIdentity(alias, { ...rest, owner: principal })).toBe(key);
    expect(encodeNativeIdentity(identity, { ...logical, principal: 'other' })).not.toBe(key);
    expect(encodeNativeIdentity(identity, { ...logical, workspace: 'other' })).not.toBe(key);
    expect(decodeNativeIdentity(identity, key)).toEqual(['private', operation, 'one', 'private']);
    expect(nativeIdentityFromRow(identity, logical)).toEqual(logical);
    expect(encodeNativeIdentity({ property: 'id', column: 'id' }, 'released-key')).toBe('released-key');
  });

  it('rejects partial, extra, accessor and noncanonical identities before SQL', () => {
    const { workspace: _workspace, ...partial } = logical;
    for (const input of [partial, { ...logical, extra: 'x' }, { ...logical, principal: null }, { ...logical, operation: 'bad' }]) {
      expect(() => encodeNativeIdentity(identity, input)).toThrow('native-identity-invalid');
    }
    const access = { ...logical };
    Object.defineProperty(access, 'principal', { get() { throw new Error('must not evaluate'); }, enumerable: true });
    expect(() => encodeNativeIdentity(identity, access)).toThrow('native-identity-invalid');
    expect(() => decodeNativeIdentity(identity, key.replace(operation, operation.toUpperCase()))).toThrow('native-identity-invalid');
  });

  it('uses the complete tuple for kernel insertion, scoped patch, replay and deletion', async () => {
    const engine = new PGlite();
    const statements: Array<{ query: string; parameters: readonly unknown[] }> = [];
    try {
      await engine.exec(`CREATE TABLE composite_entries (
        principal_id text NOT NULL, workspace_scope text NOT NULL, domain_key text NOT NULL,
        operation_id uuid NOT NULL, body text NOT NULL,
        PRIMARY KEY (principal_id, workspace_scope, domain_key, operation_id));`);
      await engine.exec(applicationModelMigrationSql(model));
      const database = app('neutral-composite-kernel-fixture').database.postgres('test', { schema: {} });
      await engine.exec(applicationRelationalFrameworkMigrationSql(database, []));
      const admitted = { values: {}, digestSecret: 'neutral-composite-fixture-only' };
      const context = { values: admitted.values, digest: 'a'.repeat(64), changeScopes: applicationRelationalChangeScopes(admitted) };
      const invoke = async (messageId: string, targetKey: string, action: 'insert' | 'patch' | 'delete' | 'key-patch', body: string) => engine.transaction(async sql => {
        const transaction: ApplicationPostgresTransactionSql = {
          json: value => JSON.stringify(value),
          async unsafe(query, parameters = []) {
            statements.push({ query, parameters });
            return (await sql.query<Record<string, unknown>>(query, [...parameters])).rows;
          },
        };
        return executePostgresModelCommand({
          bindingId: 'CompositeEntry.edit', model, transaction,
          command: { name: 'composite.edit', version: 'v1' },
          message: { id: messageId, targetKey, idempotencyKey: messageId, input: { action, body }, context },
          ...(action === 'insert' ? { operation: 'create' as const, initialize: () => ({ ...logical, principal: targetKey === key ? 'one' : 'other', body }) } : {}),
          async handler(target) {
            if (action === 'patch') target.patch({ spec: { body } });
            if (action === 'delete') target.delete();
            if (action === 'key-patch') target.patch({ spec: { workspace: 'foreign' } });
            return { body };
          },
        });
      });
      const foreignKey = encodeNativeIdentity(identity, { ...logical, principal: 'other' });
      await invoke('first-one', key, 'insert', 'one');
      await invoke('first-other', foreignKey, 'insert', 'other');
      await invoke('patch-one', key, 'patch', 'changed');
      await invoke('no-op-one', key, 'patch', 'changed');
      await expect(invoke('forbidden-key', key, 'key-patch', 'changed')).rejects.toThrow('native-identity-mutation-forbidden');
      expect((await engine.query('SELECT principal_id, body FROM composite_entries ORDER BY principal_id')).rows)
        .toEqual([{ principal_id: 'one', body: 'changed' }, { principal_id: 'other', body: 'other' }]);
      const readers = await applicationPostgresModelReadClients({
        json: value => JSON.stringify(value),
        async unsafe(query, parameters = []) { statements.push({ query, parameters }); return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows; },
      }, [model]);
      const page = await readers.CompositeEntry!.query({ where: { principal: 'one' }, limit: 10 });
      expect(page.items.map(item => item.id)).toEqual([key]);
      expect(Reflect.get(page.items[0]?.spec ?? {}, 'body')).toBe('changed');
      expect(statements.some(item => item.query.includes('ORDER BY "domain_key" ASC, "operation_id" ASC, "principal_id" ASC, "workspace_scope" ASC'))).toBe(true);
      const replay = await invoke('patch-one', key, 'patch', 'changed');
      expect(replay.replayed).toBe(true);
      await expect(invoke('patch-one', key, 'patch', 'conflict')).rejects.toThrow('command-input-conflict');
      await invoke('delete-one', key, 'delete', 'deleted');
      expect((await engine.query('SELECT principal_id FROM composite_entries')).rows).toEqual([{ principal_id: 'other' }]);
      const mutations = statements.filter(item => /^(UPDATE "composite_entries"|DELETE FROM "composite_entries")/u.test(item.query)
        // An edit locks its row FOR NO KEY UPDATE, a delete FOR UPDATE.
        || (item.query.startsWith('SELECT * FROM "composite_entries"') && /FOR (?:NO KEY )?UPDATE/u.test(item.query)));
      expect(mutations.length).toBeGreaterThan(2);
      for (const { query } of mutations) for (const column of ['principal_id', 'workspace_scope', 'domain_key', 'operation_id']) expect(query).toContain(`"${column}" = $`);
      const insertion = statements.find(item => item.query.startsWith('INSERT INTO "composite_entries"'));
      expect(insertion?.query).toContain('ON CONFLICT ("domain_key", "operation_id", "principal_id", "workspace_scope") DO NOTHING');
    } finally { await engine.close(); }
  }, 30_000);
});
