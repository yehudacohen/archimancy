import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityPostgresSql,
  type ApplicationAuthorityPostgresTransaction,
  type ApplicationRuntimeSecretKeyCustody,
  ApplicationRuntimeSecretError,
  createApplicationRuntimeSecretReader,
  createFileApplicationRuntimeSecretKeyCustody,
  createMemoryApplicationRuntimeSecretKeyCustody,
  applicationRuntimeSecretPostgresSchemaStatements,
  createPostgresApplicationRuntimeSecretVault,
} from '../src/index.js';
import { applicationRuntimeSecretVaultConformance, createTestApplicationRuntimeSecretVault } from '../src/runtime-secret-conformance.js';

const actor = { id: 'workload:neutral' };
const sentinel = 'neutral-secret-value-41c9';

function postgres(database: PGlite): ApplicationAuthorityPostgresSql {
  return {
    async unsafe(query, parameters = []) {
      return (await database.query<Record<string, unknown>>(query, [...parameters])).rows;
    },
    async begin(work) {
      return database.transaction(async (connection) => {
        const transaction: ApplicationAuthorityPostgresTransaction = {
          async unsafe(query, parameters = []) {
            return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows;
          },
        };
        return work(transaction);
      });
    },
  };
}

/** A database with the vault's tables, as the application's framework migration creates them. PGlite runs queries in order. */
function migrated(): PGlite {
  const database = new PGlite();
  database.exec(applicationRuntimeSecretPostgresSchemaStatements.join(';\n')).catch(() => undefined);
  return database;
}

function vault(database: PGlite, custody: ApplicationRuntimeSecretKeyCustody = createMemoryApplicationRuntimeSecretKeyCustody()) {
  return createPostgresApplicationRuntimeSecretVault({ sql: postgres(database), application: 'neutral-app', custody });
}

applicationRuntimeSecretVaultConformance({ describe, it }, async () => vault(migrated()));
describe('in-memory test vault', () => {
  applicationRuntimeSecretVaultConformance({ describe, it }, async () => createTestApplicationRuntimeSecretVault());
  it('serves injected values without key material', async () => {
    const testVault = createTestApplicationRuntimeSecretVault({ values: { 'signing-key': { key: 'injected' } } });
    await expect(testVault.use({ secret: 'signing-key', actor }, value => value)).resolves.toEqual({ key: 'injected' });
  });
});

describe('PostgreSQL runtime secret vault', () => {
  it('lets writers seal without being able to open, and readers open without creating keys', async () => {
    const database = migrated();
    const keys = createMemoryApplicationRuntimeSecretKeyCustody();
    const manager = vault(database, keys);
    await manager.rotateSealingKey('api-key', actor);
    const { destroy, open } = keys;
    if (!destroy || !open) throw new Error('memory custody grants every capability by default');
    const writer = vault(database, { destroy });
    const reader = vault(database, { open });
    await writer.store('api-key', sentinel, actor);
    await expect(writer.use({ secret: 'api-key', actor }, value => value)).rejects.toMatchObject({ code: 'RUNTIME_SECRET_CUSTODY_DENIED' });
    await expect(reader.use({ secret: 'api-key', actor }, value => value)).resolves.toBe(sentinel);
    await expect(reader.rotateSealingKey('api-key', actor)).rejects.toMatchObject({ code: 'RUNTIME_SECRET_CUSTODY_DENIED' });
  });

  it('refuses an unmigrated database without creating any table', async () => {
    const database = new PGlite();
    await expect(vault(database).store('api-key', sentinel, actor)).rejects.toMatchObject({ code: 'RUNTIME_SECRET_SCHEMA_MISSING' });
    expect((await database.query("SELECT count(*)::integer AS count FROM pg_tables WHERE tablename LIKE 'archimancy_%'")).rows).toEqual([{ count: 0 }]);
  });

  it('ensures a first sealing key once, without rotating an existing one', async () => {
    const store = vault(migrated());
    const first = await store.ensureSealingKey?.('api-key', actor);
    expect(first?.created).toBe(true);
    await store.store('api-key', sentinel, actor);
    await expect(store.ensureSealingKey?.('api-key', actor)).resolves.toEqual({ keyId: first?.keyId, created: false });
    await expect(store.use({ secret: 'api-key', actor }, value => value)).resolves.toBe(sentinel);
  });

  it('initializes one sealing key when two workloads start together', async () => {
    const database = migrated();
    const custody = createMemoryApplicationRuntimeSecretKeyCustody();
    let readers = 0;
    let release = () => {};
    const bothRead = new Promise<void>(resolve => { release = resolve; });
    const connection = () => {
      const sql = postgres(database);
      // Make any unlocked active-key reads see the same initial state.
      return {
        ...sql,
        async unsafe(query: string, parameters?: readonly unknown[]) {
          const rows = await sql.unsafe(query, parameters);
          if (query.startsWith('SELECT key_id, public_key') && rows.length === 0) {
            if (++readers === 2) release();
            await bothRead;
          }
          return rows;
        },
      };
    };
    const startup = () => createPostgresApplicationRuntimeSecretVault({ sql: connection(), application: 'neutral-app', custody });
    try {
      const first = startup();
      const second = startup();
      const observed = await Promise.all([first.ensureSealingKey?.('api-key', actor), second.ensureSealingKey?.('api-key', actor)]);
      expect(observed.filter(value => value?.created)).toHaveLength(1);
      expect(new Set(observed.map(value => value?.keyId)).size).toBe(1);
      expect(custody.retainedKeyCount('api-key')).toBe(1);
      expect((await database.query('SELECT action FROM archimancy_runtime_secret_audit')).rows).toEqual([{ action: 'sealing-key-rotated' }]);
      await first.store('api-key', sentinel, actor);
      await expect(second.use({ secret: 'api-key', actor }, value => value)).resolves.toBe(sentinel);
    } finally { await database.close(); }
  });

  it('stores no plaintext and audits without values', async () => {
    const database = migrated();
    const store = vault(database);
    await store.rotateSealingKey('api-key', actor);
    await store.store('api-key', { token: sentinel }, actor);
    await store.use({ secret: 'api-key', actor }, () => undefined);
    await store.use({ secret: 'api-key', actor }, () => undefined);
    await store.revoke('api-key', actor);
    for (const table of ['archimancy_runtime_secret_generations', 'archimancy_runtime_secret_audit', 'archimancy_runtime_secret_use', 'archimancy_runtime_secret_keys']) {
      const rows = (await database.query(`SELECT * FROM ${table}`)).rows;
      expect(JSON.stringify(rows)).not.toContain(sentinel);
    }
    const actions = (await database.query<{ action: string }>('SELECT action FROM archimancy_runtime_secret_audit ORDER BY recorded_at')).rows.map(row => row.action);
    expect(actions).toEqual(['sealing-key-rotated', 'stored', 'revoked']);
    const uses = (await database.query<{ uses: number }>('SELECT uses FROM archimancy_runtime_secret_use')).rows;
    expect(uses.map(row => Number(row.uses))).toEqual([2]);
  });

  it('crypto-shreds: a restored copy of a revoked generation cannot be opened', async () => {
    const database = migrated();
    const keys = createMemoryApplicationRuntimeSecretKeyCustody();
    const store = vault(database, keys);
    await store.rotateSealingKey('api-key', actor);
    await store.store('api-key', sentinel, actor);
    const backup = (await database.query<Record<string, unknown>>('SELECT * FROM archimancy_runtime_secret_generations')).rows[0];
    const receipt = await store.revoke('api-key', actor);
    expect(receipt.keyDestroyed).toBe(true);
    expect(keys.retainedKeyCount('api-key')).toBe(0);
    await database.query(
      'INSERT INTO archimancy_runtime_secret_generations (application, secret, generation, key_id, sealed, stored_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [backup?.application, backup?.secret, backup?.generation, backup?.key_id, JSON.stringify(backup?.sealed), backup?.stored_at],
    );
    await expect(store.use({ secret: 'api-key', actor }, value => value)).rejects.toMatchObject({ code: 'RUNTIME_SECRET_OPENING_KEY_ABSENT' });
  });

  it('binds each sealed box to its secret and generation', async () => {
    const database = migrated();
    const store = vault(database);
    await store.rotateSealingKey('api-key', actor);
    await store.store('api-key', 'first', actor);
    await store.store('api-key', 'second', actor);
    await database.query("UPDATE archimancy_runtime_secret_generations SET sealed = (SELECT sealed FROM archimancy_runtime_secret_generations WHERE generation = 2) WHERE generation = 1");
    const failure = await store.use({ secret: 'api-key', generation: 1, actor }, value => value).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApplicationRuntimeSecretError);
    expect(failure).toMatchObject({ code: 'RUNTIME_SECRET_OPEN_FAILED' });
  });
});

describe('Local file key custody', () => {
  let directory: string;
  beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), 'runtime-secret-custody-')); });
  afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

  it('keeps private keys in a 0600 file and removes them on destroy', async () => {
    const path = join(directory, 'state', 'runtime-secret-keys.json');
    const custody = createFileApplicationRuntimeSecretKeyCustody({ path });
    const created = await custody.create?.('api-key');
    expect(created?.publicKey).toBeTruthy();
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const reopened = createFileApplicationRuntimeSecretKeyCustody({ path, capabilities: ['open'] });
    expect(await reopened.open?.('api-key', created?.keyId ?? '')).toBeDefined();
    expect(reopened.create).toBeUndefined();
    expect(reopened.destroy).toBeUndefined();
    await expect(custody.destroy?.('api-key', [created?.keyId ?? ''])).resolves.toBe(true);
    expect(await readFile(path, 'utf8')).not.toContain(created?.keyId ?? 'missing');
    expect(await reopened.open?.('api-key', created?.keyId ?? '')).toBeUndefined();
  });
});

describe('runtime secret reader', () => {
  it('opens through the vault, validates the value and hides it from validation errors', async () => {
    const testVault = createTestApplicationRuntimeSecretVault({ values: { 'signing-key': { key: sentinel } } });
    const reader = createApplicationRuntimeSecretReader<{ key: string }>({
      vault: testVault, secret: 'signing-key', actor,
      validate: (value) => {
        if (!value || typeof value !== 'object' || typeof Reflect.get(value, 'key') !== 'string') throw new Error(`invalid ${JSON.stringify(value)}`);
        return { key: String(Reflect.get(value, 'key')) };
      },
    });
    await expect(reader.use(value => value.key.length)).resolves.toBe(sentinel.length);
    await expect(reader.useGeneration(1, (_value, use) => use.generation)).resolves.toBe(1);
    const strict = createApplicationRuntimeSecretReader({ vault: testVault, secret: 'signing-key', actor, validate: (value) => { throw new Error(`invalid ${JSON.stringify(value)}`); } });
    const failure = await strict.use(() => undefined).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'RUNTIME_SECRET_VALUE_INVALID' });
    expect(String(failure)).not.toContain(sentinel);
  });
});
