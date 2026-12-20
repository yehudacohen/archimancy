import { pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { expect, expectTypeOf, it } from 'vitest';
import { promoteDrizzleTable, getRequiredDrizzleApplicationModelFacet } from '../src/native-models.js';
import { encodeNativeIdentity, type NativeIdentityContract } from '../src/native-model-identity.js';
import { withApplicationNativeModelClients } from '../src/native-model-execution.js';
import type { ApplicationModelCommandParticipantClient } from '../src/application-models.js';

it('restores complete typed tuple identity from promoted get and inserted RETURNING snapshots', async () => {
  const table = pgTable('public_tuple_facade', {
    principal: text('principal_id').notNull(), workspace: text('workspace_scope').notNull(),
    domain: text('domain_key').notNull().default('private'), operation: uuid('operation_id').notNull(), body: text('body').notNull(),
  }, c => [primaryKey({ columns: [c.principal, c.workspace, c.domain, c.operation] })]);
  const Model = promoteDrizzleTable(table, { name: 'PublicTupleFacade', identity: ['principal', 'workspace', 'domain', 'operation'] as const });
  const facet = getRequiredDrizzleApplicationModelFacet(Model);
  if (!facet.identity.tuple) throw new Error('Missing qualified tuple identity');
  const identity: NativeIdentityContract = { property: 'principal', column: 'principal_id', tuple: facet.identity.tuple };
  const row = { principal: 'owner', workspace: 'space', domain: 'private', operation: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE', body: 'value' };
  const logical = { principal: row.principal, workspace: row.workspace, domain: row.domain, operation: row.operation.toLowerCase() };
  const wire = encodeNativeIdentity(identity, logical);
  const returned = { ...row, operation: row.operation.toLowerCase() };
  const client: ApplicationModelCommandParticipantClient = {
    async get(ref) { expect(ref.id).toBe(wire); return { id: wire, spec: returned }; },
    async query() { return { items: [{ id: wire, spec: returned }] }; },
    async create(input) { expect(input.id).toBe(wire); return { id: wire, spec: returned }; },
    async patch() { throw new Error('not used'); }, async delete() { throw new Error('not used'); },
  };
  await withApplicationNativeModelClients({ PublicTupleFacade: client }, async () => {
    const inserted = await Model.insert(row);
    const found = await Model.get(logical);
    expectTypeOf(inserted.identity).toEqualTypeOf<Readonly<{ principal: string; workspace: string; domain: string; operation: string }>>();
    expect(inserted.identity).toEqual(logical);
    expect(found?.identity).toEqual(logical);
    expect((await Model.find({ limit: 1 }))[0]?.identity).toEqual(logical);
    expect(Model.ref().assert(logical)).toEqual(logical);
    expect(() => Model.ref().assert({ ...logical, body: 'extra' })).toThrow();
  });
});
