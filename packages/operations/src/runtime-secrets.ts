// Runtime secrets: app-owned values acquired while the application runs.
//
// Each declared secret has its own X25519 sealing key pair. Writers seal every
// generation to the public key; only workloads holding the private key can
// open it. Revoking a secret destroys its private key material as well as the
// sealed generations, so copies left in backups or WAL cannot be opened.
// Values never appear in errors, audit rows or return values.
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { postgresFrameworkTablesPresent } from '@archimancy/runtime/postgres-schema';
import type { ApplicationAuthorityPostgresSql, ApplicationAuthorityPostgresTransaction } from './postgres.js';

export class ApplicationRuntimeSecretError extends Error {
  override readonly name = 'ApplicationRuntimeSecretError';
  constructor(readonly code: ApplicationRuntimeSecretErrorCode, secret: string) {
    super(`${code}: runtime secret ${secret}`);
  }
}

export type ApplicationRuntimeSecretErrorCode =
  | 'RUNTIME_SECRET_NAME_INVALID'
  | 'RUNTIME_SECRET_ABSENT'
  | 'RUNTIME_SECRET_GENERATION_ABSENT'
  | 'RUNTIME_SECRET_SEALING_KEY_ABSENT'
  | 'RUNTIME_SECRET_OPENING_KEY_ABSENT'
  | 'RUNTIME_SECRET_OPEN_FAILED'
  | 'RUNTIME_SECRET_VALUE_INVALID'
  | 'RUNTIME_SECRET_CUSTODY_DENIED'
  | 'RUNTIME_SECRET_SCHEMA_MISSING';

export interface ApplicationRuntimeSecretGeneration {
  readonly secret: string;
  readonly generation: number;
  readonly keyId: string;
  readonly storedAt: string;
}

export interface ApplicationRuntimeSecretRevocationReceipt {
  readonly secret: string;
  /** Generations whose sealed boxes were overwritten and deleted. */
  readonly generations: readonly number[];
  /** True when every private key of this secret was destroyed in custody. */
  readonly keyDestroyed: boolean;
  readonly revokedAt: string;
}

export interface ApplicationRuntimeSecretSealingKeyRotation {
  readonly secret: string;
  readonly keyId: string;
  readonly previousKeyIds: readonly string[];
  readonly resealedGenerations: readonly number[];
}

export interface ApplicationRuntimeSecretUse {
  readonly secret: string;
  readonly generation: number;
}

export interface ApplicationRuntimeSecretActor {
  /** Workload or execution identity recorded in the audit row; never a value. */
  readonly id: string;
}

/**
 * The provider seam. The default implementation keeps sealed generations in
 * the application's transactional database and private keys in a custody
 * backend; an external vault or KMS can implement this interface directly.
 *
 * `use` holds the plaintext in memory for the duration of the callback only.
 * Provider code inside the callback must not log, return or retain it; the
 * framework cannot enforce that inside the callback.
 */
export interface ApplicationRuntimeSecretVault {
  current(secret: string): Promise<ApplicationRuntimeSecretGeneration | undefined>;
  store(secret: string, value: unknown, actor: ApplicationRuntimeSecretActor): Promise<ApplicationRuntimeSecretGeneration>;
  use<T>(
    request: { readonly secret: string; readonly generation?: number; readonly actor: ApplicationRuntimeSecretActor },
    callback: (value: unknown, use: ApplicationRuntimeSecretUse) => T | Promise<T>,
  ): Promise<T>;
  revoke(secret: string, actor: ApplicationRuntimeSecretActor): Promise<ApplicationRuntimeSecretRevocationReceipt>;
  /** Creates the first sealing key, or rotates to a new one and re-seals retained generations. */
  rotateSealingKey(secret: string, actor: ApplicationRuntimeSecretActor): Promise<ApplicationRuntimeSecretSealingKeyRotation>;
  /** Creates the first sealing key when none is active; otherwise does nothing. The custodian calls it at startup. */
  ensureSealingKey?(secret: string, actor: ApplicationRuntimeSecretActor): Promise<{ readonly keyId: string; readonly created: boolean }>;
}

/**
 * Private-key custody. Capabilities are granted separately: writer workloads
 * get none (they seal to the public key) or `destroy` for revocation, reader
 * workloads get `open`, and the key manager gets `create`.
 */
export interface ApplicationRuntimeSecretKeyCustody {
  create?(secret: string): Promise<{ readonly keyId: string; readonly publicKey: string }>;
  open?(secret: string, keyId: string): Promise<KeyObject | undefined>;
  /** Destroys the private keys of `secret`; returns whether none remain. */
  destroy?(secret: string, keyIds: readonly string[]): Promise<boolean>;
}

export interface ApplicationRuntimeSecretKeyMaterial {
  readonly keyId: string;
  /** Base64 SPKI DER; not secret. */
  readonly publicKey: string;
  /** Base64 PKCS#8 DER; secret. */
  readonly privateKey: string;
}

export function createApplicationRuntimeSecretKeyMaterial(): ApplicationRuntimeSecretKeyMaterial {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return Object.freeze({
    keyId: `rsk_${randomUUID().replaceAll('-', '')}`,
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  });
}

export function applicationRuntimeSecretOpeningKey(privateKey: string): KeyObject {
  return createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' });
}

interface SealedBox {
  readonly v: 1;
  readonly epk: string;
  readonly iv: string;
  readonly ct: string;
  readonly tag: string;
}

function boxContext(application: string, secret: string, generation: number, keyId: string): Buffer {
  return Buffer.from(['archimancy.runtimeSecret/v1', application, secret, String(generation), keyId].join('\u0000'), 'utf8');
}

function symmetricKey(shared: Buffer, ephemeral: Buffer, context: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', shared, ephemeral, context, 32));
}

function seal(publicKey: string, plaintext: Buffer, context: Buffer): SealedBox {
  const recipient = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  const ephemeral = generateKeyPairSync('x25519');
  const ephemeralPublic = ephemeral.publicKey.export({ type: 'spki', format: 'der' });
  const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipient });
  const key = symmetricKey(shared, ephemeralPublic, context);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(context);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  shared.fill(0);
  key.fill(0);
  return { v: 1, epk: ephemeralPublic.toString('base64'), iv: iv.toString('base64'), ct: ciphertext.toString('base64'), tag: tag.toString('base64') };
}

function open(privateKey: KeyObject, box: SealedBox, context: Buffer): Buffer {
  const ephemeralPublic = Buffer.from(box.epk, 'base64');
  const ephemeral = createPublicKey({ key: ephemeralPublic, format: 'der', type: 'spki' });
  const shared = diffieHellman({ privateKey, publicKey: ephemeral });
  const key = symmetricKey(shared, ephemeralPublic, context);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
    decipher.setAAD(context);
    decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(box.ct, 'base64')), decipher.final()]);
  } finally {
    shared.fill(0);
    key.fill(0);
  }
}

function sealedBox(value: unknown): SealedBox | undefined {
  const box = typeof value === 'string' ? safeJson(value) : value;
  if (!box || typeof box !== 'object') return undefined;
  const fields = ['epk', 'iv', 'ct', 'tag'] as const;
  if (Reflect.get(box, 'v') !== 1 || fields.some(field => typeof Reflect.get(box, field) !== 'string')) return undefined;
  return { v: 1, epk: String(Reflect.get(box, 'epk')), iv: String(Reflect.get(box, 'iv')), ct: String(Reflect.get(box, 'ct')), tag: String(Reflect.get(box, 'tag')) };
}

function safeJson(value: string): unknown {
  try { return JSON.parse(value); } catch { return undefined; }
}

const secretName = /^[a-z][a-z0-9-]{0,62}$/u;
function checkedSecret(secret: string): string {
  if (typeof secret !== 'string' || !secretName.test(secret)) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_NAME_INVALID', JSON.stringify(String(secret).slice(0, 64)));
  return secret;
}

function encodedValue(secret: string, value: unknown): Buffer {
  let encoded: string | undefined;
  try { encoded = JSON.stringify(value); } catch { encoded = undefined; }
  if (encoded === undefined) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_VALUE_INVALID', secret);
  return Buffer.from(encoded, 'utf8');
}

function guardedRuntimeSecretRelationSql(relationName: string, ddl: string): string {
  const trimmed = ddl.trim().replace(/;+$/u, '');
  return `DO $archimancy_secret_ddl$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relname = '${relationName}'
  ) THEN
    ${trimmed};
  END IF;
END
$archimancy_secret_ddl$`;
}

export const applicationRuntimeSecretPostgresSchemaStatements = [
  guardedRuntimeSecretRelationSql('archimancy_runtime_secret_keys', `CREATE TABLE IF NOT EXISTS archimancy_runtime_secret_keys (
    application text NOT NULL,
    secret text NOT NULL,
    key_id text NOT NULL,
    public_key text NOT NULL,
    state text NOT NULL CHECK (state IN ('active', 'retired')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (application, secret, key_id)
  )`),
  guardedRuntimeSecretRelationSql('archimancy_runtime_secret_keys_active', `CREATE UNIQUE INDEX IF NOT EXISTS archimancy_runtime_secret_keys_active
   ON archimancy_runtime_secret_keys (application, secret) WHERE state = 'active'`),
  guardedRuntimeSecretRelationSql('archimancy_runtime_secret_generations', `CREATE TABLE IF NOT EXISTS archimancy_runtime_secret_generations (
    application text NOT NULL,
    secret text NOT NULL,
    generation integer NOT NULL CHECK (generation > 0),
    key_id text NOT NULL,
    sealed jsonb NOT NULL,
    stored_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (application, secret, generation)
  )`),
  guardedRuntimeSecretRelationSql('archimancy_runtime_secret_counters', `CREATE TABLE IF NOT EXISTS archimancy_runtime_secret_counters (
    application text NOT NULL,
    secret text NOT NULL,
    last_generation integer NOT NULL CHECK (last_generation >= 0),
    PRIMARY KEY (application, secret)
  )`),
  guardedRuntimeSecretRelationSql('archimancy_runtime_secret_audit', `CREATE TABLE IF NOT EXISTS archimancy_runtime_secret_audit (
    application text NOT NULL,
    id text NOT NULL,
    secret text NOT NULL,
    action text NOT NULL CHECK (action IN ('stored', 'revoked', 'sealing-key-rotated', 'used')),
    generation integer,
    actor text NOT NULL,
    details jsonb NOT NULL DEFAULT '{}'::jsonb,
    recorded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (application, id)
  )`),
  guardedRuntimeSecretRelationSql('archimancy_runtime_secret_audit_secret', `CREATE INDEX IF NOT EXISTS archimancy_runtime_secret_audit_secret
   ON archimancy_runtime_secret_audit (application, secret, recorded_at)`),
  guardedRuntimeSecretRelationSql('archimancy_runtime_secret_use', `CREATE TABLE IF NOT EXISTS archimancy_runtime_secret_use (
    application text NOT NULL,
    secret text NOT NULL,
    actor text NOT NULL,
    generation integer NOT NULL,
    uses bigint NOT NULL CHECK (uses > 0),
    last_used_at timestamptz NOT NULL,
    PRIMARY KEY (application, secret, actor, generation)
  )`),
] as const;

const runtimeSecretTables = ['archimancy_runtime_secret_keys', 'archimancy_runtime_secret_generations',
  'archimancy_runtime_secret_counters', 'archimancy_runtime_secret_audit', 'archimancy_runtime_secret_use'] as const;

/**
 * The application's framework migration creates the vault's tables, so a
 * workload's own login role needs no CREATE on the schema. The vault only
 * checks that each table exists before its first use.
 */
async function verifyApplicationRuntimeSecretPostgres(sql: ApplicationAuthorityPostgresSql): Promise<void> {
  if (!await postgresFrameworkTablesPresent(sql, runtimeSecretTables)) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_SCHEMA_MISSING', '*');
}

export interface PostgresApplicationRuntimeSecretVaultOptions {
  readonly sql: ApplicationAuthorityPostgresSql;
  readonly application: string;
  readonly custody: ApplicationRuntimeSecretKeyCustody;
  /** Generations kept after a store, including the new one. Default 2. */
  readonly retainGenerations?: (secret: string) => number;
  readonly now?: () => Date;
}

/** Default vault: sealed generations in PostgreSQL, private keys in custody. */
export function createPostgresApplicationRuntimeSecretVault(options: PostgresApplicationRuntimeSecretVaultOptions): ApplicationRuntimeSecretVault {
  const { sql, application, custody } = options;
  if (!application.trim()) throw new Error('Runtime secret vault requires an application name.');
  const now = options.now ?? (() => new Date());
  const retained = (secret: string) => {
    const count = options.retainGenerations?.(secret) ?? 2;
    if (!Number.isSafeInteger(count) || count < 1) throw new Error('Runtime secret retainGenerations must be a positive integer.');
    return count;
  };
  let prepared: Promise<void> | undefined;
  const ready = () => {
    prepared ??= verifyApplicationRuntimeSecretPostgres(sql)
      .catch((error: unknown) => { prepared = undefined; throw error; });
    return prepared;
  };
  const audit = (transaction: ApplicationAuthorityPostgresTransaction, secret: string, action: string, actor: ApplicationRuntimeSecretActor, generation: number | null, details: Record<string, unknown>) =>
    transaction.unsafe(
      'INSERT INTO archimancy_runtime_secret_audit (application, id, secret, action, generation, actor, details, recorded_at) VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb, $8)',
      [application, `rsa_${randomUUID()}`, secret, action, generation, actor.id, JSON.stringify(details), now().toISOString()],
    );
  const generationRow = (secret: string, row: Record<string, unknown>): ApplicationRuntimeSecretGeneration => Object.freeze({
    secret,
    generation: Number(row.generation),
    keyId: String(row.key_id),
    storedAt: new Date(String(row.stored_at instanceof Date ? row.stored_at.toISOString() : row.stored_at)).toISOString(),
  });

  async function activeKey(transaction: ApplicationAuthorityPostgresTransaction, secret: string) {
    const rows = await transaction.unsafe(
      "SELECT key_id, public_key FROM archimancy_runtime_secret_keys WHERE application = $1 AND secret = $2 AND state = 'active'",
      [application, secret],
    );
    const row = rows[0];
    return row ? { keyId: String(row.key_id), publicKey: String(row.public_key) } : undefined;
  }

  async function openingKey(secret: string, keyId: string): Promise<KeyObject> {
    if (!custody.open) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_CUSTODY_DENIED', secret);
    const key = await custody.open(secret, keyId);
    if (!key) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_OPENING_KEY_ABSENT', secret);
    return key;
  }

  function withKeyCustodyLock<T>(work: (transaction: ApplicationAuthorityPostgresTransaction) => Promise<T>): Promise<T> {
    return sql.begin(async transaction => {
      await transaction.unsafe('SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
        [`archimancy.runtime-secret-custody:${application}`]);
      return work(transaction);
    });
  }

  async function retireCustodyKeys(secret: string, keyIds: readonly string[]): Promise<void> {
    if (custody.destroy && keyIds.length > 0) {
      await withKeyCustodyLock(async () => { await custody.destroy?.(secret, keyIds); });
    }
  }

  async function publishSealingKey(secret: string, actor: ApplicationRuntimeSecretActor, onlyIfMissing: boolean) {
    checkedSecret(secret);
    if (!onlyIfMissing && !custody.create) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_CUSTODY_DENIED', secret);
    await ready();
    let createdKeyId: string | undefined;
    const published = await withKeyCustodyLock(async transaction => {
      // Local readers can start in separate processes with the same vault
      // and key file. Serialize the absence check and private-key creation.
      const active = onlyIfMissing ? await activeKey(transaction, secret) : undefined;
      if (active) return { keyId: active.keyId, created: false, previous: [], resealed: [] };
      if (!custody.create) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_CUSTODY_DENIED', secret);
      const created = await custody.create(secret);
      createdKeyId = created.keyId;
      const previous = (await transaction.unsafe(
        'SELECT key_id FROM archimancy_runtime_secret_keys WHERE application = $1 AND secret = $2',
        [application, secret],
      )).map(row => String(row.key_id));
      const rows = await transaction.unsafe(
        'SELECT generation, key_id, sealed FROM archimancy_runtime_secret_generations WHERE application = $1 AND secret = $2 ORDER BY generation FOR UPDATE',
        [application, secret],
      );
      const resealed: number[] = [];
      const openedKeys = new Map<string, KeyObject>();
      for (const row of rows) {
        const generation = Number(row.generation);
        const keyId = String(row.key_id);
        const box = sealedBox(row.sealed);
        if (!box) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_OPEN_FAILED', secret);
        const key = openedKeys.get(keyId) ?? await openingKey(secret, keyId);
        openedKeys.set(keyId, key);
        const plaintext = (() => {
          try { return open(key, box, boxContext(application, secret, generation, keyId)); }
          catch { throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_OPEN_FAILED', secret); }
        })();
        try {
          const next = seal(created.publicKey, plaintext, boxContext(application, secret, generation, created.keyId));
          await transaction.unsafe(
            'UPDATE archimancy_runtime_secret_generations SET key_id = $4, sealed = $5::text::jsonb WHERE application = $1 AND secret = $2 AND generation = $3',
            [application, secret, generation, created.keyId, JSON.stringify(next)],
          );
        } finally {
          plaintext.fill(0);
        }
        resealed.push(generation);
      }
      await transaction.unsafe(
        "UPDATE archimancy_runtime_secret_keys SET state = 'retired' WHERE application = $1 AND secret = $2 AND state = 'active'",
        [application, secret],
      );
      await transaction.unsafe(
        "INSERT INTO archimancy_runtime_secret_keys (application, secret, key_id, public_key, state) VALUES ($1, $2, $3, $4, 'active')",
        [application, secret, created.keyId, created.publicKey],
      );
      await transaction.unsafe(
        "DELETE FROM archimancy_runtime_secret_keys WHERE application = $1 AND secret = $2 AND state = 'retired'",
        [application, secret],
      );
      await audit(transaction, secret, 'sealing-key-rotated', actor, null, { keyId: created.keyId, resealed });
      return { keyId: created.keyId, created: true, previous, resealed };
    }).catch(async (error: unknown) => {
      if (createdKeyId) await retireCustodyKeys(secret, [createdKeyId]);
      throw error;
    });
    await retireCustodyKeys(secret, published.previous);
    return published;
  }

  const vault: ApplicationRuntimeSecretVault = {
    async ensureSealingKey(secret, actor) {
      const { keyId, created } = await publishSealingKey(secret, actor, true);
      return { keyId, created };
    },
    async current(secret) {
      checkedSecret(secret);
      await ready();
      const rows = await sql.unsafe(
        'SELECT generation, key_id, stored_at FROM archimancy_runtime_secret_generations WHERE application = $1 AND secret = $2 ORDER BY generation DESC LIMIT 1',
        [application, secret],
      );
      return rows[0] ? generationRow(secret, rows[0]) : undefined;
    },

    async store(secret, value, actor) {
      checkedSecret(secret);
      const plaintext = encodedValue(secret, value);
      await ready();
      try {
        return await sql.begin(async (transaction) => {
          const key = await activeKey(transaction, secret);
          if (!key) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_SEALING_KEY_ABSENT', secret);
          const counters = await transaction.unsafe(
            `INSERT INTO archimancy_runtime_secret_counters (application, secret, last_generation) VALUES ($1, $2, 1)
             ON CONFLICT (application, secret) DO UPDATE SET last_generation = archimancy_runtime_secret_counters.last_generation + 1
             RETURNING last_generation`,
            [application, secret],
          );
          const generation = Number(counters[0]?.last_generation);
          const box = seal(key.publicKey, plaintext, boxContext(application, secret, generation, key.keyId));
          const storedAt = now().toISOString();
          await transaction.unsafe(
            'INSERT INTO archimancy_runtime_secret_generations (application, secret, generation, key_id, sealed, stored_at) VALUES ($1, $2, $3, $4, $5::text::jsonb, $6)',
            [application, secret, generation, key.keyId, JSON.stringify(box), storedAt],
          );
          const keep = retained(secret);
          await transaction.unsafe(
            "UPDATE archimancy_runtime_secret_generations SET sealed = '{}'::jsonb WHERE application = $1 AND secret = $2 AND generation <= $3",
            [application, secret, generation - keep],
          );
          await transaction.unsafe(
            'DELETE FROM archimancy_runtime_secret_generations WHERE application = $1 AND secret = $2 AND generation <= $3',
            [application, secret, generation - keep],
          );
          await audit(transaction, secret, 'stored', actor, generation, { keyId: key.keyId });
          return Object.freeze({ secret, generation, keyId: key.keyId, storedAt });
        });
      } finally {
        plaintext.fill(0);
      }
    },

    async use(request, callback) {
      const secret = checkedSecret(request.secret);
      await ready();
      const rows = request.generation === undefined
        ? await sql.unsafe(
            'SELECT generation, key_id, sealed FROM archimancy_runtime_secret_generations WHERE application = $1 AND secret = $2 ORDER BY generation DESC LIMIT 1',
            [application, secret],
          )
        : await sql.unsafe(
            'SELECT generation, key_id, sealed FROM archimancy_runtime_secret_generations WHERE application = $1 AND secret = $2 AND generation = $3',
            [application, secret, request.generation],
          );
      const row = rows[0];
      if (!row) throw new ApplicationRuntimeSecretError(request.generation === undefined ? 'RUNTIME_SECRET_ABSENT' : 'RUNTIME_SECRET_GENERATION_ABSENT', secret);
      const generation = Number(row.generation);
      const keyId = String(row.key_id);
      const box = sealedBox(row.sealed);
      if (!box) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_OPEN_FAILED', secret);
      const key = await openingKey(secret, keyId);
      let plaintext: Buffer;
      try {
        plaintext = open(key, box, boxContext(application, secret, generation, keyId));
      } catch {
        throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_OPEN_FAILED', secret);
      }
      let value: unknown;
      try {
        value = JSON.parse(plaintext.toString('utf8'));
      } catch {
        throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_OPEN_FAILED', secret);
      } finally {
        plaintext.fill(0);
      }
      await sql.unsafe(
        `INSERT INTO archimancy_runtime_secret_use (application, secret, actor, generation, uses, last_used_at) VALUES ($1, $2, $3, $4, 1, $5)
         ON CONFLICT (application, secret, actor, generation) DO UPDATE SET uses = archimancy_runtime_secret_use.uses + 1, last_used_at = EXCLUDED.last_used_at`,
        [application, secret, request.actor.id, generation, now().toISOString()],
      );
      return callback(value, Object.freeze({ secret, generation }));
    },

    async revoke(secret, actor) {
      checkedSecret(secret);
      await ready();
      const result = await sql.begin(async (transaction) => {
        const generations = (await transaction.unsafe(
          "UPDATE archimancy_runtime_secret_generations SET sealed = '{}'::jsonb WHERE application = $1 AND secret = $2 RETURNING generation",
          [application, secret],
        )).map(row => Number(row.generation)).sort((left, right) => left - right);
        await transaction.unsafe('DELETE FROM archimancy_runtime_secret_generations WHERE application = $1 AND secret = $2', [application, secret]);
        const keyIds = (await transaction.unsafe(
          'DELETE FROM archimancy_runtime_secret_keys WHERE application = $1 AND secret = $2 RETURNING key_id',
          [application, secret],
        )).map(row => String(row.key_id));
        return { generations, keyIds };
      });
      // Key material is destroyed after the rows are gone, so a failure leaves
      // nothing openable through the vault; the receipt says what remains.
      if (!custody.destroy) throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_CUSTODY_DENIED', secret);
      const keyDestroyed = await custody.destroy(secret, result.keyIds);
      const revokedAt = now().toISOString();
      await audit(sql, secret, 'revoked', actor, null, { generations: result.generations, keyDestroyed });
      return Object.freeze({ secret, generations: Object.freeze(result.generations), keyDestroyed, revokedAt });
    },

    async rotateSealingKey(secret, actor) {
      const { keyId, previous, resealed } = await publishSealingKey(secret, actor, false);
      return Object.freeze({ secret, keyId, previousKeyIds: Object.freeze(previous), resealedGenerations: Object.freeze(resealed) });
    },
  };
  return Object.freeze(vault);
}

/** What a reader's private runtime receives as `runtime.runtimeSecrets[name]`. */
export interface ApplicationRuntimeSecretReader<TValue = unknown> {
  /**
   * Opens the current generation for this call only. The value is held in
   * memory while `callback` runs; provider code must not log, return or keep it.
   */
  use<T>(callback: (value: TValue, use: ApplicationRuntimeSecretUse) => T | Promise<T>): Promise<T>;
  /** Opens a retained generation, for example to verify during a rotation overlap. */
  useGeneration<T>(generation: number, callback: (value: TValue, use: ApplicationRuntimeSecretUse) => T | Promise<T>): Promise<T>;
}

export function createApplicationRuntimeSecretReader<TValue = unknown>(options: {
  readonly vault: ApplicationRuntimeSecretVault;
  readonly secret: string;
  readonly actor: ApplicationRuntimeSecretActor;
  /** Checks an opened value against the declared schema; throws on mismatch. */
  readonly validate: (value: unknown) => TValue;
}): ApplicationRuntimeSecretReader<TValue> {
  const secret = checkedSecret(options.secret);
  const checked = (value: unknown): TValue => {
    try { return options.validate(value); } catch { throw new ApplicationRuntimeSecretError('RUNTIME_SECRET_VALUE_INVALID', secret); }
  };
  return Object.freeze({
    use: <T>(callback: (value: TValue, use: ApplicationRuntimeSecretUse) => T | Promise<T>) =>
      options.vault.use({ secret, actor: options.actor }, (value, use) => callback(checked(value), use)),
    useGeneration: <T>(generation: number, callback: (value: TValue, use: ApplicationRuntimeSecretUse) => T | Promise<T>) =>
      options.vault.use({ secret, generation, actor: options.actor }, (value, use) => callback(checked(value), use)),
  });
}
