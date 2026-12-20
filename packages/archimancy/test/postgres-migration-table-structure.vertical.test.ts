import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { readApplicationPostgresMigrationTableStructure } from '../src/postgres-migration-execution.js';

it('fingerprints actual source structure with an exact intrinsic-object whitelist, never blanket automatic dependency permission', async () => {
  const engine = new PGlite();
  try {
    await engine.exec("CREATE ROLE catalog_owner NOSUPERUSER NOBYPASSRLS; CREATE ROLE catalog_other NOSUPERUSER NOBYPASSRLS; CREATE TABLE source_structure (id text PRIMARY KEY, amount numeric(30,8) NOT NULL DEFAULT 0, recorded_at timestamptz(6) NOT NULL, label text); ALTER TABLE source_structure OWNER TO catalog_owner; CREATE TABLE related_structure (id text PRIMARY KEY); GRANT USAGE, CREATE ON SCHEMA public TO catalog_owner; SET ROLE catalog_owner;");
    const read = (connection: { query(query: string, parameters: unknown[]): Promise<{ rows: Record<string, unknown>[] }> }) =>
      readApplicationPostgresMigrationTableStructure({ async unsafe(query, parameters = []) { return (await connection.query(query, [...parameters])).rows; } },
        { schema: 'public', table: 'source_structure' });
    const original = await engine.transaction(read);
    expect(original).toMatchObject({ ownerRole: 'catalog_owner', currentRole: 'catalog_owner', supported: true });
    if (!original) throw new Error('Expected real catalog fingerprint.');
    expect(original.structuralJson).toContain('sourceTableStructure/v1alpha1');
    expect(original.structuralJson).toContain('pg_type');
    expect(original.structuralJson).toContain('pg_constraint');
    expect(original.structuralJson).toContain('pg_class');
    expect(await engine.transaction(read)).toEqual(original);
    await engine.exec('GRANT SELECT ON source_structure TO catalog_other');
    expect((await engine.transaction(read))?.schemaDigest).not.toBe(original.schemaDigest);
    await engine.exec('REVOKE SELECT ON source_structure FROM catalog_other');
    const before = await engine.transaction(read);
    await expect(engine.transaction(async connection => {
      await connection.exec('ALTER TABLE source_structure ALTER COLUMN label SET COMPRESSION pglz');
      expect((await read(connection))?.schemaDigest).not.toBe(before?.schemaDigest);
      throw new Error('Rollback actual column compression change.');
    })).rejects.toThrow('Rollback actual column compression change.');
    expect(await engine.transaction(read)).toEqual(before);
    for (const sql of [
      'CREATE SEQUENCE source_structure_extra; ALTER SEQUENCE source_structure_extra OWNER TO catalog_owner; ALTER SEQUENCE source_structure_extra OWNED BY source_structure.id',
      'ALTER TABLE source_structure ADD COLUMN generated_length integer GENERATED ALWAYS AS (length(label)) STORED',
      'ALTER TABLE source_structure ADD COLUMN generated_identity bigint GENERATED ALWAYS AS IDENTITY',
      'CREATE VIEW source_structure_view AS SELECT id FROM source_structure',
      'ALTER TABLE source_structure ADD CONSTRAINT outbound_fk FOREIGN KEY (id) REFERENCES related_structure(id)',
      'ALTER TABLE related_structure ADD CONSTRAINT inbound_fk FOREIGN KEY (id) REFERENCES source_structure(id)',
      'CREATE TABLE inherited_structure () INHERITS (source_structure)',
      'CREATE FUNCTION structure_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$; CREATE TRIGGER source_structure_trigger BEFORE DELETE ON source_structure FOR EACH ROW EXECUTE FUNCTION structure_trigger()',
      'CREATE RULE structure_rule AS ON DELETE TO source_structure DO INSTEAD NOTHING',
      'ALTER TABLE source_structure ENABLE ROW LEVEL SECURITY; CREATE POLICY structure_policy ON source_structure USING (true)',
      'ALTER EXTENSION plpgsql ADD TABLE source_structure',
    ]) {
      await expect(engine.transaction(async connection => {
        // Genuine DDL on this private embedded fixture, never pg_catalog
        // fabrication. Superuser only constructs foreign/extension cases;
        // the actual observation and later runtime execute as a non-superuser.
        await connection.exec('RESET ROLE');
        await connection.exec(sql);
        await connection.exec('SET LOCAL ROLE catalog_owner');
        expect((await read(connection))?.supported, sql).toBe(false);
        throw new Error('Rollback structural diagnostic.');
      })).rejects.toThrow('Rollback structural diagnostic.');
      expect(await engine.transaction(read)).toEqual(before);
    }
    expect(await engine.transaction(connection => readApplicationPostgresMigrationTableStructure({
      async unsafe(query, parameters = []) { return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows; },
    }, { schema: 'public', table: 'absent_structure' }))).toBeUndefined();
  } finally { await engine.close(); }
}, 60_000);
