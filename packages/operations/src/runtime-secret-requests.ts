// Durable custodian requests for runtime secrets.
//
// Workflows ask the custodian reader to destroy keys (revoke) or rotate the
// sealing key by inserting a request; the custodian claims requests for its
// secrets, acts, and records a value-free result the workflow waits for.
//
// Every workload shares one database role, so authority is enforced by the
// database through two SECURITY DEFINER functions owned by a separate role:
// a request carries an HMAC proof with that secret's writer key, a completion
// one with its custodian key. The runtime role cannot write the request table
// directly and cannot read the key table. Writer keys reach only the secret's
// writer workloads, custodian keys only its custodian.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { ApplicationAuthorityPostgresTransaction } from './postgres.js';

export type ApplicationRuntimeSecretRequestKind = 'destroy' | 'rotate';

export interface ApplicationRuntimeSecretRequestFields {
  readonly application: string;
  readonly requestId: string;
  readonly secret: string;
  readonly kind: ApplicationRuntimeSecretRequestKind;
  /** Key ids a destroy targets; empty for a rotation. */
  readonly keyIds: readonly string[];
  /** Requesting workflow execution and workload, recorded for the audit trail. */
  readonly execution: string;
  readonly workload: string;
}

export interface ApplicationRuntimeSecretRequestRow extends ApplicationRuntimeSecretRequestFields {
  readonly state: 'pending' | 'done' | 'failed';
  readonly result?: Readonly<Record<string, unknown>>;
}

const separator = '\u001f';
const identifier = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/u;

function field(name: string, value: string): string {
  if (typeof value !== 'string' || !value || value.length > 512 || [...value].some(character => character.charCodeAt(0) < 0x20)) {
    throw new Error(`RUNTIME_SECRET_REQUEST_FIELD_INVALID: ${name}`);
  }
  return value;
}

/** The exact bytes both the database and the workloads sign. */
export function applicationRuntimeSecretRequestPayload(request: ApplicationRuntimeSecretRequestFields): string {
  return [
    field('application', request.application), field('requestId', request.requestId), field('secret', request.secret),
    field('kind', request.kind), [...request.keyIds].map(keyId => field('keyId', keyId)).sort().join(','),
    field('execution', request.execution), field('workload', request.workload),
  ].join(separator);
}

function completionPayload(requestId: string, state: 'done' | 'failed', result: string): string {
  return [field('requestId', requestId), state, result].join(separator);
}

export function applicationRuntimeSecretRequestProof(key: Buffer, payload: string): string {
  return createHmac('sha256', key).update(payload, 'utf8').digest('hex');
}

/** A new random per-secret writer or custodian key. */
export function createApplicationRuntimeSecretRequestKey(): Buffer {
  return randomBytes(32);
}

/**
 * Privileged setup, run by the database owner. `ownerRole` owns the tables and
 * functions; `runtimeRole` is the shared application role. Idempotent.
 */
export function applicationRuntimeSecretRequestSchemaStatements(roles: { readonly ownerRole: string; readonly runtimeRole: string }): readonly string[] {
  const owner = roles.ownerRole, runtime = roles.runtimeRole;
  if (!identifier.test(owner) || !identifier.test(runtime) || owner === runtime) throw new Error('RUNTIME_SECRET_REQUEST_ROLES_INVALID');
  const sep = "chr(31)";
  return [
    'CREATE EXTENSION IF NOT EXISTS pgcrypto',
    `CREATE TABLE IF NOT EXISTS archimancy_runtime_secret_requests (
      request_id text PRIMARY KEY,
      application text NOT NULL,
      secret text NOT NULL,
      kind text NOT NULL CHECK (kind IN ('destroy', 'rotate')),
      key_ids text NOT NULL,
      execution text NOT NULL,
      workload text NOT NULL,
      state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done', 'failed')),
      result jsonb,
      requested_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz
    )`,
    `CREATE TABLE IF NOT EXISTS archimancy_runtime_secret_request_keys (
      application text NOT NULL,
      secret text NOT NULL,
      writer_key bytea NOT NULL,
      custodian_key bytea NOT NULL,
      PRIMARY KEY (application, secret)
    )`,
    `ALTER TABLE archimancy_runtime_secret_requests OWNER TO ${owner}`,
    `ALTER TABLE archimancy_runtime_secret_request_keys OWNER TO ${owner}`,
    'REVOKE ALL ON archimancy_runtime_secret_requests FROM PUBLIC',
    'REVOKE ALL ON archimancy_runtime_secret_request_keys FROM PUBLIC',
    `REVOKE ALL ON archimancy_runtime_secret_requests FROM ${runtime}`,
    `REVOKE ALL ON archimancy_runtime_secret_request_keys FROM ${runtime}`,
    // Workflows read their request's result; custodians list pending work.
    `GRANT SELECT ON archimancy_runtime_secret_requests TO ${runtime}`,
    `CREATE OR REPLACE FUNCTION archimancy_runtime_secret_request(
      p_application text, p_request_id text, p_secret text, p_kind text, p_key_ids text,
      p_execution text, p_workload text, p_proof text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    DECLARE
      k bytea;
      existing archimancy_runtime_secret_requests%ROWTYPE;
    BEGIN
      SELECT writer_key INTO k FROM archimancy_runtime_secret_request_keys WHERE application = p_application AND secret = p_secret;
      IF k IS NULL OR encode(hmac(convert_to(concat_ws(${sep}, p_application, p_request_id, p_secret, p_kind, p_key_ids, p_execution, p_workload), 'UTF8'), k, 'sha256'), 'hex') <> p_proof THEN
        RAISE EXCEPTION 'RUNTIME_SECRET_REQUEST_UNAUTHORIZED' USING ERRCODE = '42501';
      END IF;
      SELECT * INTO existing FROM archimancy_runtime_secret_requests WHERE request_id = p_request_id;
      IF FOUND THEN
        IF existing.application <> p_application OR existing.secret <> p_secret OR existing.kind <> p_kind
          OR existing.key_ids <> p_key_ids OR existing.execution <> p_execution OR existing.workload <> p_workload THEN
          RAISE EXCEPTION 'RUNTIME_SECRET_REQUEST_CONFLICT' USING ERRCODE = '23505';
        END IF;
        RETURN existing.state;
      END IF;
      INSERT INTO archimancy_runtime_secret_requests (request_id, application, secret, kind, key_ids, execution, workload)
        VALUES (p_request_id, p_application, p_secret, p_kind, p_key_ids, p_execution, p_workload);
      PERFORM pg_notify('archimancy_runtime_secret_requests', p_request_id);
      RETURN 'pending';
    END $$`,
    `CREATE OR REPLACE FUNCTION archimancy_runtime_secret_complete(
      p_request_id text, p_state text, p_result text, p_proof text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    DECLARE
      k bytea;
      request archimancy_runtime_secret_requests%ROWTYPE;
    BEGIN
      SELECT * INTO request FROM archimancy_runtime_secret_requests WHERE request_id = p_request_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'RUNTIME_SECRET_REQUEST_ABSENT' USING ERRCODE = 'P0002'; END IF;
      SELECT custodian_key INTO k FROM archimancy_runtime_secret_request_keys WHERE application = request.application AND secret = request.secret;
      IF k IS NULL OR p_state NOT IN ('done', 'failed')
        OR encode(hmac(convert_to(concat_ws(${sep}, p_request_id, p_state, p_result), 'UTF8'), k, 'sha256'), 'hex') <> p_proof THEN
        RAISE EXCEPTION 'RUNTIME_SECRET_REQUEST_UNAUTHORIZED' USING ERRCODE = '42501';
      END IF;
      -- A completed request is never re-run or overwritten.
      IF request.state <> 'pending' THEN RETURN false; END IF;
      UPDATE archimancy_runtime_secret_requests SET state = p_state, result = p_result::jsonb, completed_at = now() WHERE request_id = p_request_id;
      RETURN true;
    END $$`,
    `ALTER FUNCTION archimancy_runtime_secret_request(text, text, text, text, text, text, text, text) OWNER TO ${owner}`,
    `ALTER FUNCTION archimancy_runtime_secret_complete(text, text, text, text) OWNER TO ${owner}`,
    'REVOKE ALL ON FUNCTION archimancy_runtime_secret_request(text, text, text, text, text, text, text, text) FROM PUBLIC',
    'REVOKE ALL ON FUNCTION archimancy_runtime_secret_complete(text, text, text, text) FROM PUBLIC',
    `GRANT EXECUTE ON FUNCTION archimancy_runtime_secret_request(text, text, text, text, text, text, text, text) TO ${runtime}`,
    `GRANT EXECUTE ON FUNCTION archimancy_runtime_secret_complete(text, text, text, text) TO ${runtime}`,
  ];
}

/** Privileged: installs a secret's writer and custodian keys (owner role). */
export async function installApplicationRuntimeSecretRequestKeys(
  owner: ApplicationAuthorityPostgresTransaction,
  keys: { readonly application: string; readonly secret: string; readonly writerKey: Buffer; readonly custodianKey: Buffer },
): Promise<void> {
  await owner.unsafe(
    `INSERT INTO archimancy_runtime_secret_request_keys (application, secret, writer_key, custodian_key)
     VALUES ($1, $2, decode($3, 'hex'), decode($4, 'hex'))
     ON CONFLICT (application, secret) DO UPDATE SET writer_key = EXCLUDED.writer_key, custodian_key = EXCLUDED.custodian_key`,
    [field('application', keys.application), field('secret', keys.secret), keys.writerKey.toString('hex'), keys.custodianKey.toString('hex')],
  );
}

/** A writer asks the custodian to act. Idempotent by request id. */
export async function requestApplicationRuntimeSecretKeyAction(
  sql: ApplicationAuthorityPostgresTransaction,
  request: ApplicationRuntimeSecretRequestFields,
  writerKey: Buffer,
): Promise<'pending' | 'done' | 'failed'> {
  const payload = applicationRuntimeSecretRequestPayload(request);
  const rows = await sql.unsafe('SELECT archimancy_runtime_secret_request($1, $2, $3, $4, $5, $6, $7, $8) AS state', [
    request.application, request.requestId, request.secret, request.kind, [...request.keyIds].sort().join(','),
    request.execution, request.workload, applicationRuntimeSecretRequestProof(writerKey, payload),
  ]);
  const state = rows[0]?.state;
  if (state !== 'pending' && state !== 'done' && state !== 'failed') throw new Error('RUNTIME_SECRET_REQUEST_STATE_INVALID');
  return state;
}

function requestRow(row: Readonly<Record<string, unknown>>): ApplicationRuntimeSecretRequestRow {
  const state = String(row.state);
  if (state !== 'pending' && state !== 'done' && state !== 'failed') throw new Error('RUNTIME_SECRET_REQUEST_STATE_INVALID');
  const kind = String(row.kind);
  if (kind !== 'destroy' && kind !== 'rotate') throw new Error('RUNTIME_SECRET_REQUEST_KIND_INVALID');
  const result = row.result && typeof row.result === 'object' ? Object.freeze({ ...row.result }) : undefined;
  return Object.freeze({
    application: String(row.application), requestId: String(row.request_id), secret: String(row.secret), kind,
    keyIds: Object.freeze(String(row.key_ids).split(',').filter(Boolean)), execution: String(row.execution),
    workload: String(row.workload), state, ...(result ? { result } : {}),
  });
}

export async function readApplicationRuntimeSecretRequest(
  sql: ApplicationAuthorityPostgresTransaction, requestId: string,
): Promise<ApplicationRuntimeSecretRequestRow | undefined> {
  const rows = await sql.unsafe('SELECT * FROM archimancy_runtime_secret_requests WHERE request_id = $1', [field('requestId', requestId)]);
  return rows[0] ? requestRow(rows[0]) : undefined;
}

/** The custodian lists pending requests for the secrets it holds keys for. */
export async function pendingApplicationRuntimeSecretRequests(
  sql: ApplicationAuthorityPostgresTransaction, application: string, secrets: readonly string[],
): Promise<readonly ApplicationRuntimeSecretRequestRow[]> {
  if (secrets.length === 0) return [];
  const rows = await sql.unsafe(
    "SELECT * FROM archimancy_runtime_secret_requests WHERE application = $1 AND secret = ANY($2::text[]) AND state = 'pending' ORDER BY requested_at",
    [field('application', application), secrets.map(secret => field('secret', secret))],
  );
  return rows.map(requestRow);
}

/** The custodian records a value-free result; a completed request is never re-run. */
export async function completeApplicationRuntimeSecretRequest(
  sql: ApplicationAuthorityPostgresTransaction,
  completion: { readonly requestId: string; readonly state: 'done' | 'failed'; readonly result: Readonly<Record<string, string | number | boolean | readonly string[]>> },
  custodianKey: Buffer,
): Promise<boolean> {
  const result = JSON.stringify(completion.result);
  const rows = await sql.unsafe('SELECT archimancy_runtime_secret_complete($1, $2, $3, $4) AS completed', [
    completion.requestId, completion.state, result,
    applicationRuntimeSecretRequestProof(custodianKey, completionPayload(completion.requestId, completion.state, result)),
  ]);
  return rows[0]?.completed === true;
}

/**
 * Workflow-side revoke: in one transaction, overwrite and delete every sealed
 * generation, delete the key rows and file a destroy request for the
 * custodian; then wait until the custodian confirms. The receipt says
 * keyDestroyed only after that confirmation.
 */
export async function revokeApplicationRuntimeSecretWithCustodian(options: {
  readonly sql: import('./postgres.js').ApplicationAuthorityPostgresSql;
  readonly application: string;
  readonly secret: string;
  readonly requestId: string;
  readonly execution: string;
  readonly workload: string;
  readonly writerKey: Buffer;
  readonly timeoutMs?: number;
  readonly pollMs?: number;
  readonly now?: () => Date;
}): Promise<{ readonly secret: string; readonly generations: readonly number[]; readonly keyDestroyed: boolean; readonly revokedAt: string }> {
  const { sql, application, secret } = options;
  const filed = await sql.begin(async (transaction) => {
    const existing = await readApplicationRuntimeSecretRequest(transaction, options.requestId);
    const none: number[] = [];
    if (existing) return { keyIds: existing.keyIds, generations: none };
    const generations = (await transaction.unsafe(
      "UPDATE archimancy_runtime_secret_generations SET sealed = '{}'::jsonb WHERE application = $1 AND secret = $2 RETURNING generation",
      [application, secret],
    )).map(row => Number(row.generation)).sort((left, right) => left - right);
    await transaction.unsafe('DELETE FROM archimancy_runtime_secret_generations WHERE application = $1 AND secret = $2', [application, secret]);
    const keyIds = (await transaction.unsafe(
      'DELETE FROM archimancy_runtime_secret_keys WHERE application = $1 AND secret = $2 RETURNING key_id', [application, secret],
    )).map(row => String(row.key_id)).sort();
    await requestApplicationRuntimeSecretKeyAction(transaction, {
      application, requestId: options.requestId, secret, kind: 'destroy', keyIds: keyIds.length ? keyIds : ['none'],
      execution: options.execution, workload: options.workload,
    }, options.writerKey);
    return { keyIds, generations };
  });
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  const pollMs = options.pollMs ?? 250;
  for (;;) {
    const request = await readApplicationRuntimeSecretRequest(sql, options.requestId);
    if (request && request.state !== 'pending') {
      const generations = Array.isArray(request.result?.generations) ? request.result.generations.map(Number) : filed.generations;
      const keyDestroyed = request.state === 'done' && request.result?.keyDestroyed === true;
      const revokedAt = (options.now ?? (() => new Date()))().toISOString();
      const revoked = filed.generations.length ? filed.generations : generations;
      await sql.unsafe(
        'INSERT INTO archimancy_runtime_secret_audit (application, id, secret, action, generation, actor, details, recorded_at) VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb, $8)',
        [application, `rsa_${randomUUID()}`, secret, 'revoked', null, options.workload,
          JSON.stringify({ generations: revoked, keyDestroyed, requestId: options.requestId }), revokedAt],
      );
      return Object.freeze({ secret, generations: Object.freeze(revoked), keyDestroyed, revokedAt });
    }
    if (Date.now() >= deadline) throw new Error('RUNTIME_SECRET_CUSTODIAN_TIMEOUT');
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}

/**
 * Custodian side: processes pending requests for the secrets this workload
 * holds keys for. It re-checks that the requester is a declared writer before
 * acting, and never re-runs a completed request.
 */
export async function processApplicationRuntimeSecretRequests(options: {
  readonly sql: ApplicationAuthorityPostgresTransaction;
  readonly application: string;
  readonly secrets: readonly { readonly name: string; readonly custodianKey: Buffer; readonly writers: readonly string[] }[];
  readonly destroy: (secret: string, keyIds: readonly string[]) => Promise<boolean>;
  readonly rotate: (secret: string) => Promise<{ readonly keyId: string }>;
}): Promise<number> {
  const bySecret = new Map(options.secrets.map(secret => [secret.name, secret]));
  const pending = await pendingApplicationRuntimeSecretRequests(options.sql, options.application, [...bySecret.keys()]);
  let completed = 0;
  for (const request of pending) {
    const secret = bySecret.get(request.secret);
    if (!secret) continue;
    let state: 'done' | 'failed' = 'done';
    let result: Record<string, string | number | boolean | readonly string[]>;
    if (!secret.writers.includes(request.workload)) {
      state = 'failed';
      result = { reason: 'requester-not-a-writer' };
    } else if (request.kind === 'destroy') {
      const keyIds = request.keyIds.filter(keyId => keyId !== 'none');
      const keyDestroyed = await options.destroy(request.secret, keyIds);
      state = keyDestroyed ? 'done' : 'failed';
      result = { keyDestroyed };
    } else {
      result = { keyId: (await options.rotate(request.secret)).keyId };
    }
    if (await completeApplicationRuntimeSecretRequest(options.sql, { requestId: request.requestId, state, result }, secret.custodianKey)) completed += 1;
  }
  return completed;
}

/** The notification channel the request function signals on. */
export const applicationRuntimeSecretRequestChannel = 'archimancy_runtime_secret_requests';

export interface ApplicationRuntimeSecretCustodianSql extends ApplicationAuthorityPostgresTransaction {
  /** postgres-js LISTEN; optional, polling covers its absence. */
  listen?(channel: string, onNotify: (payload: string) => void): Promise<{ unlisten(): Promise<void> }>;
}

/**
 * The custodian loop: processes requests when the request function notifies
 * and on a poll interval, one pass at a time. Failures are reported by code
 * only and retried on the next pass; a completed request is never re-run.
 */
export function startApplicationRuntimeSecretCustodian(options: Parameters<typeof processApplicationRuntimeSecretRequests>[0] & {
  readonly sql: ApplicationRuntimeSecretCustodianSql;
  readonly pollMs?: number;
  readonly onError?: (code: string) => void;
}): { readonly stop: () => Promise<void>; readonly pass: () => Promise<void> } {
  const pollMs = options.pollMs ?? 5_000;
  if (!Number.isSafeInteger(pollMs) || pollMs < 10) throw new Error('RUNTIME_SECRET_CUSTODIAN_POLL_INVALID');
  const report = options.onError ?? ((code: string) => { console.error(`[archimancy] runtime secret custodian pass failed: ${code}`); });
  let stopped = false;
  let running: Promise<void> | undefined;
  let again = false;
  const pass = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (running) { again = true; return running; }
    running = (async () => {
      do {
        again = false;
        try { await processApplicationRuntimeSecretRequests(options); }
        catch (error) {
          // Report a stable code, never a message that could carry a value.
          const message = error instanceof Error ? error.message : '';
          report(/^[A-Z][A-Z0-9_]{5,}/u.exec(message)?.[0] ?? 'RUNTIME_SECRET_CUSTODIAN_PASS_FAILED');
        }
      } while (again && !stopped);
    })().finally(() => { running = undefined; });
    return running;
  };
  const timer = setInterval(() => { void pass(); }, pollMs);
  timer.unref?.();
  const listening = options.sql.listen?.(applicationRuntimeSecretRequestChannel, () => { void pass(); })
    .catch(() => { report('RUNTIME_SECRET_CUSTODIAN_LISTEN_UNAVAILABLE'); return undefined; });
  void pass();
  return Object.freeze({
    pass,
    async stop() {
      stopped = true;
      clearInterval(timer);
      await (await listening)?.unlisten();
      await running;
    },
  });
}
