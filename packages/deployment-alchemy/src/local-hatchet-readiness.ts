import { registerLocalProviderProbeObservation, localProviderTransportOutcome, type LocalProviderProbeOutcome } from './local-provider-readiness-observation.js';
import { applicationLocalSqlRetirement } from './local-sql-retirement.js';
import { createConnection } from 'node:net';
import { performance } from 'node:perf_hooks';
import postgres from 'postgres';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import { Resource } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import { readApplicationLocalHatchetArtifacts, readApplicationLocalHatchetDatabasePassword,
  type ApplicationLocalHatchetArtifactInput, type ApplicationLocalHatchetCredentialCapability } from './local-hatchet-artifacts.js';

export interface LocalHatchetDatabaseFailureObservation {
  readonly phase: 'operational-database';
  readonly check: 'session-identity';
  readonly failureClass: 'connection-reset' | 'connection-refused' | 'connection-closed' | 'timeout' | 'sqlstate' | 'session-mismatch' | 'unknown';
  readonly sqlState?: string;
  readonly elapsedMs: number;
  readonly deadlineMs: 5000;
}
export interface LocalHatchetRunningDatabaseFailureObservation extends LocalHatchetDatabaseFailureObservation {
  readonly physicalState: 'running';
  readonly memberDigest: string;
}
const databaseFailures = new WeakMap<object, LocalHatchetDatabaseFailureObservation>();
/** Source-registered, value-free SQL observation; never a message, URL or password. */
export function localHatchetDatabaseFailureObservation(cause: unknown): LocalHatchetDatabaseFailureObservation | undefined {
  return cause instanceof Error ? databaseFailures.get(cause) : undefined;
}
function databaseFailureClass(cause: unknown): Pick<LocalHatchetDatabaseFailureObservation, 'failureClass' | 'sqlState'> {
  let code: unknown;
  try { if (cause && typeof cause === 'object') code = Object.getOwnPropertyDescriptor(cause, 'code')?.value; } catch { /* Diagnostic only. */ }
  if (code === 'ECONNRESET') return { failureClass: 'connection-reset' };
  if (code === 'ECONNREFUSED' || code === 'ConnectionRefused') return { failureClass: 'connection-refused' };
  if (code === 'CONNECTION_CLOSED' || code === 'CONNECTION_ENDED' || code === 'EPIPE') return { failureClass: 'connection-closed' };
  if (code === 'ETIMEDOUT' || code === 'CONNECT_TIMEOUT') return { failureClass: 'timeout' };
  // PostgreSQL class prefixes, rather than arbitrary five-character errno values.
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/u.test(code)
    && /^(?:08|22|23|25|28|3D|3F|40|42|53|54|55|57|58|XX)/u.test(code)) {
    return { failureClass: code === '57014' ? 'timeout' : 'sqlstate', sqlState: code };
  }
  return { failureClass: 'unknown' };
}
interface DatabaseProps {
  readonly hostname: '127.0.0.1'; readonly port: number; readonly database: string; readonly username: 'hatchet';
  readonly artifactDirectory: string; readonly containerId: string; readonly maxConnections: number;
}
export interface HatchetDatabaseReadiness extends Resource<'Archimancy.Local.HatchetDatabaseReadiness', DatabaseProps,
  { readonly ready: string }> {}
export const ApplicationLocalHatchetDatabaseReadiness = Resource<HatchetDatabaseReadiness>('Archimancy.Local.HatchetDatabaseReadiness');
interface HatchetProps extends ApplicationLocalHatchetArtifactInput {
  readonly containerId: string; readonly databaseReady: string; readonly configurationDigest: string;
}
export interface HatchetReadiness extends Resource<'Archimancy.Local.HatchetReadiness', HatchetProps, { readonly ready: string }> {}
export const ApplicationLocalHatchetReadiness = Resource<HatchetReadiness>('Archimancy.Local.HatchetReadiness');

/** Operational DB only; no application Model database/framework/role bootstrap. */
export async function assertLocalHatchetDatabaseReady(input: DatabaseProps, current: () => Promise<void>, wait = false,
  authorityLost?: AbortSignal): Promise<void> {
  if (input.hostname !== '127.0.0.1' || !Number.isSafeInteger(input.port) || input.port < 1 || input.port > 65535
    || input.username !== 'hatchet' || !/^[a-z][a-z0-9_]{0,62}$/u.test(input.database)
    || !/^[a-f0-9]{64}$/u.test(input.containerId) || !Number.isSafeInteger(input.maxConnections) || input.maxConnections < 1) {
    throw new Error('LOCAL_HATCHET_DATABASE_READINESS_CONFIGURATION_INVALID');
  }
  authorityLost?.throwIfAborted();
  const password = await readApplicationLocalHatchetDatabasePassword(input.artifactDirectory, current);
  authorityLost?.throwIfAborted();
  const deadline = Date.now() + (wait ? 30000 : 0);
  for (;;) {
    authorityLost?.throwIfAborted();
    await current(); authorityLost?.throwIfAborted(); let ready = false;
    const began = performance.now();
    let failure: Pick<LocalHatchetDatabaseFailureObservation, 'failureClass' | 'sqlState'> = { failureClass: 'session-mismatch' };
    const sql = postgres({ host: input.hostname, port: input.port, database: input.database, username: input.username,
      password, max: 1, prepare: false, connect_timeout: 2, idle_timeout: 2, connection: { statement_timeout: 2000 }, onnotice: () => {} });
    const retirement = applicationLocalSqlRetirement(sql, 1, authorityLost);
    try {
      const rows = await sql.unsafe("SELECT current_database() AS database, session_user AS username, current_setting('max_connections') AS max_connections, current_setting('TimeZone') AS timezone");
      const row = rows[0];
      ready = rows.length === 1 && row?.database === input.database && row?.username === input.username
        && row?.max_connections === String(input.maxConnections) && row?.timezone === 'UTC';
    } catch (cause) { failure = databaseFailureClass(cause); }
    finally {
      try { await retirement.close(); }
      catch (cause) { ready = false; failure = databaseFailureClass(cause); }
    }
    authorityLost?.throwIfAborted();
    await current(); authorityLost?.throwIfAborted();
    if (ready) return;
    if (!wait || Date.now() >= deadline) {
      const cause = new Error('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY');
      databaseFailures.set(cause, Object.freeze({ phase: 'operational-database', check: 'session-identity', ...failure,
        elapsedMs: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(performance.now() - began))), deadlineMs: 5000 }));
      throw cause;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

/** Successful bearer tenant read, complete retained key/token state and gRPC listener. */
export async function assertLocalHatchetReady(input: HatchetProps, current: () => Promise<void>,
  wait = false, previous?: ApplicationLocalHatchetCredentialCapability): Promise<ApplicationLocalHatchetCredentialCapability> {
  if (!/^[a-f0-9]{64}$/u.test(input.containerId) || !/^[a-f0-9]{64}$/u.test(input.databaseReady)
    || !/^sha256:[a-f0-9]{64}$/u.test(input.configurationDigest)) throw new Error('LOCAL_HATCHET_READINESS_CONFIGURATION_INVALID');
  const deadline = Date.now() + (wait ? 120000 : 0);
  for (;;) {
    await current(); let capability: ApplicationLocalHatchetCredentialCapability | undefined, ready = false;
    const began = performance.now(); let activeSignal: AbortSignal | undefined, status: number | undefined;
    let outcome: LocalProviderProbeOutcome = 'probe-unavailable', integrityInvalid = false;
    try {
      capability = await readApplicationLocalHatchetArtifacts(input, current, previous);
      activeSignal = AbortSignal.timeout(2000);
      const health = await fetch(`${input.apiOrigin}/api/ready`, { redirect: 'error', signal: activeSignal });
      await health.body?.cancel();
      status = health.status;
      if (health.status !== 200) { outcome = health.status === 401 || health.status === 403 ? 'access-denied' : 'not-ready'; throw new Error('API not ready'); }
      const credentials = capability.credentials();
      activeSignal = AbortSignal.timeout(2000);
      const response = await fetch(`${input.apiOrigin}/api/v1/tenants/${credentials.tenantId}/worker`, {
        redirect: 'error', signal: activeSignal, headers: { authorization: `Bearer ${credentials.token}` },
      });
      status = response.status;
      if (response.status !== 200) { outcome = response.status === 401 || response.status === 403 ? 'access-denied' : 'not-ready'; await response.body?.cancel(); throw new Error('Token rejected'); }
      const result: unknown = await response.json();
      if (!result || typeof result !== 'object' || Array.isArray(result)
        || (Reflect.get(result, 'rows') !== undefined && !Array.isArray(Reflect.get(result, 'rows')))) throw new Error('Unexpected workerList');
      activeSignal = AbortSignal.timeout(2000);
      const denied = await fetch(`${input.apiOrigin}/api/v1/tenants/${credentials.tenantId}/worker`, {
        redirect: 'error', signal: activeSignal, headers: { authorization: 'Bearer archimancy-invalid-readiness-token' },
      });
      await denied.body?.cancel();
      status = denied.status;
      if (denied.status !== 401 && denied.status !== 403) { integrityInvalid = denied.status >= 200 && denied.status < 300; outcome = 'not-ready'; throw new Error('Bearer authentication unenforced'); }
      const port = Number(input.grpcHostPort.split(':')[1]);
      await tcpReady(port);
      ready = true;
    } catch (cause) {
      if (activeSignal?.aborted) outcome = 'timed-out';
      else if (outcome === 'probe-unavailable') outcome = localProviderTransportOutcome(cause);
    }
    await current();
    if (integrityInvalid) throw new Error('LOCAL_HATCHET_AUTHENTICATED_READINESS_INVALID');
    if (ready && capability) return capability;
    if (!wait || Date.now() >= deadline) {
      const cause = new Error('LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY');
      registerLocalProviderProbeObservation(cause, { check: 'authenticated-engine', outcome,
        elapsedMs: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(performance.now() - began))), deadlineMs: 8000,
        ...(status === undefined ? {} : { httpStatus: status }) });
      throw cause;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

export function applicationLocalHatchetDatabaseReadinessProvider(current: () => Promise<void>, authorityLost?: AbortSignal) {
  return LocalProvider.make(ApplicationLocalHatchetDatabaseReadiness, import.meta.url, Effect.succeed({
    start: ({ news }: LocalProvider.StartContext<HatchetDatabaseReadiness, LocalProvider.DefaultLocalConfig<HatchetDatabaseReadiness>>) => Effect.gen(function* () {
      yield* Effect.promise(() => assertLocalHatchetDatabaseReady(news, current, true, authorityLost));
      return { ready: news.containerId };
    }),
  }));
}
export function applicationLocalHatchetReadinessProvider(current: () => Promise<void>,
  accept?: (input: HatchetProps, capability: ApplicationLocalHatchetCredentialCapability) => Promise<void>) {
  return LocalProvider.make(ApplicationLocalHatchetReadiness, import.meta.url, Effect.succeed({
    start: ({ news }: LocalProvider.StartContext<HatchetReadiness, LocalProvider.DefaultLocalConfig<HatchetReadiness>>) => Effect.gen(function* () {
      const capability = yield* Effect.promise(() => assertLocalHatchetReady(news, current, true));
      if (accept) yield* Effect.promise(() => accept(news, capability));
      return { ready: news.containerId };
    }),
  }));
}
async function tcpReady(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(2000);
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('gRPC listener unavailable')); });
    socket.once('error', () => { socket.destroy(); reject(new Error('gRPC listener unavailable')); });
  });
}
