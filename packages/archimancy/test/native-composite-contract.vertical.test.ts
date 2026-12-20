import { describe, expect, it } from 'vitest';
import { pgTable, primaryKey, text, uuid, boolean } from 'drizzle-orm/pg-core';
import { applicationCommandSourceViolations } from '../src/application-route-source.js';
import { nativeTupleIdentityForTable } from '../src/native-model-tuple-schema.js';
import { decodeNativeIdentity, encodeNativeIdentity, nativeIdentityFromRow, nativeTupleIdentityExpression, nativeTupleKeySource, type NativeIdentityContract, withNativeIdentitySubject } from '../src/native-model-identity.js';

const fields = ['principal', 'workspace', 'domain', 'operation'] as const;
const table = () => pgTable('neutral_complete_tuple', {
  principal: text('principal_id').notNull(), workspace: text('workspace_scope').notNull(),
  domain: text('domain_key').notNull().default('private'), operation: uuid('operation_id').notNull(), body: text('body').notNull(),
}, columns => [primaryKey({ columns: [columns.principal, columns.workspace, columns.domain, columns.operation] })]);
const row = { principal: 'one', workspace: 'space', domain: 'private', operation: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', body: 'declared' };
function contract(): NativeIdentityContract {
  return { property: 'principal', column: 'principal_id', tuple: nativeTupleIdentityForTable(table(), fields) };
}

describe('complete physical tuple qualification', () => {
  it('uses the actual complete physical PK order regardless of option order', () => {
    const value = table();
    expect(nativeTupleIdentityForTable(value, fields).fields.map(field => field.column))
      .toEqual(['principal_id', 'workspace_scope', 'domain_key', 'operation_id']);
    expect(nativeTupleIdentityForTable(value, [...fields].reverse())).toEqual(nativeTupleIdentityForTable(value, fields));
    for (const keys of [fields.slice(0, 3), [...fields, 'body'], [...fields, 'principal']]) {
      expect(() => nativeTupleIdentityForTable(value, keys)).toThrow('primary-key-invalid');
    }
  });

  it('refuses nullable, unsupported and duplicate physical key columns', () => {
    const nullable = pgTable('nullable_tuple', { scope: text('scope'), id: uuid('id').notNull() }, c => [primaryKey({ columns: [c.scope, c.id] })]);
    expect(() => nativeTupleIdentityForTable(nullable, ['scope', 'id'])).toThrow('column-unqualified');
    const numeric = pgTable('boolean_tuple', { scope: text('scope').notNull(), id: boolean('id').notNull() }, c => [primaryKey({ columns: [c.scope, c.id] })]);
    expect(() => nativeTupleIdentityForTable(numeric, ['scope', 'id'])).toThrow('column-unqualified');
    const duplicate = pgTable('duplicate_tuple', { scope: text('same').notNull(), id: uuid('same').notNull() }, c => [primaryKey({ columns: [c.scope, c.id] })]);
    expect(() => nativeTupleIdentityForTable(duplicate, ['scope', 'id'])).toThrow('primary-key-invalid');
  });

  it('keeps generated create/update/delete key callbacks equal to the owning codec', () => {
    const identity = contract();
    expect(applicationCommandSourceViolations(nativeTupleKeySource(identity, true, { model: 'NeutralTuple', operation: 'create' }), 'key')).toEqual([]);
    expect(applicationCommandSourceViolations(nativeTupleKeySource(identity, false, { model: 'NeutralTuple', operation: 'update' }), 'key')).toEqual([]);
    const { body: _body, ...logical } = row;
    // The source is a fixed compiler-owned callback over exact literal field descriptors.
    const create = Function(`return (${nativeTupleKeySource(identity, true, { model: 'NeutralTuple', operation: 'create' })});`)();
    const byIdentity = Function(`return (${nativeTupleKeySource(identity, false, { model: 'NeutralTuple', operation: 'update' })});`)();
    const encoded = encodeNativeIdentity(identity, logical);
    expect(create(row)).toBe(encoded);
    expect(byIdentity({ identity: logical, patch: { body: 'new' } })).toBe(encoded);
    expect(byIdentity({ identity: { ...logical, operation: logical.operation.toUpperCase() } })).toBe(encoded);
    expect(() => create({ ...row, domain: undefined })).toThrow('native-identity-invalid');
    expect(() => byIdentity({ identity: { ...logical, extra: 'other' } })).toThrow('native-identity-invalid');
  });

  it('names the model, the operation, the broken rule and the key properties in an identity refusal, never the values', () => {
    const identity = contract();
    const { body: _body, ...logical } = row;
    const refusal = (step: () => unknown): string => {
      try { step(); } catch (error) { return error instanceof Error ? error.message : String(error); }
      throw new Error('expected an identity refusal');
    };
    const secret = 'neutral-secret-value';
    const cases: readonly (readonly [string, () => unknown, string])[] = [
      ['key set', () => withNativeIdentitySubject('NeutralTuple', 'edit', () => encodeNativeIdentity(identity, { ...logical, extra: secret })),
        'archimancy-native-identity-invalid: NeutralTuple edit: key set: the identity must have exactly the key properties (unexpected extra)'],
      ['missing key', () => withNativeIdentitySubject('NeutralTuple', 'delete', () => encodeNativeIdentity(identity, { principal: secret, workspace: 'space', domain: 'private' })),
        'archimancy-native-identity-invalid: NeutralTuple delete: key set: the identity must have exactly the key properties (missing operation)'],
      ['type', () => withNativeIdentitySubject('NeutralTuple', 'update', () => encodeNativeIdentity(identity, { ...logical, operation: secret })),
        'archimancy-native-identity-invalid: NeutralTuple update: type: a key property is not its column\'s type or range (operation: uuid)'],
      ['insert key', () => withNativeIdentitySubject('NeutralTuple', 'create', () => nativeIdentityFromRow(identity, { ...row, principal: secret, domain: undefined })),
        'archimancy-native-identity-invalid: NeutralTuple create: row key: the row does not carry its key properties (domain: text)'],
      ['encoding', () => withNativeIdentitySubject('NeutralTuple', 'get', () => decodeNativeIdentity(identity, `${secret}`)),
        'archimancy-native-identity-invalid: NeutralTuple get: encoding: the key is not this model\'s canonical encoding (domain, operation, principal, workspace)'],
      ['generated create', () => Function(`return (${nativeTupleKeySource(identity, true, { model: 'NeutralTuple', operation: 'create' })});`)()({ ...row, principal: secret, domain: undefined }),
        'archimancy-native-identity-invalid: NeutralTuple create: row key (domain: text)'],
      ['generated update', () => Function(`return (${nativeTupleKeySource(identity, false, { model: 'NeutralTuple', operation: 'update' })});`)()({ identity: { ...logical, principal: secret, extra: secret } }),
        'archimancy-native-identity-invalid: NeutralTuple update: key set (unexpected extra)'],
    ];
    for (const [name, step, message] of cases) {
      const text = refusal(step);
      expect(text, name).toBe(message);
      expect(text, name).not.toContain(secret);
    }
  });

  it('creates typed logical lifecycle and beforeCommit identities from the exact row', () => {
    const identity = contract();
    const logical = Function('model', `return (${nativeTupleIdentityExpression(identity, 'model.value')});`)({ value: row });
    expect(logical).toEqual({ principal: row.principal, workspace: row.workspace, domain: row.domain, operation: row.operation });
    expect(Object.isFrozen(logical)).toBe(true);
    expect(logical).not.toHaveProperty('body');
    expect(encodeNativeIdentity(identity, logical)).toBe(encodeNativeIdentity(identity, { ...logical, operation: logical.operation.toUpperCase() }));
  });
});
