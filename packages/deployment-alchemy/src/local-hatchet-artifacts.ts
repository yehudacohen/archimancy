// typecast-file-boundary: private YAML and token documents are revalidated before issuing an in-process credential capability.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { parseDocument } from 'yaml';

/** @internal Public selected coordinates only; no credential values enter props/state. */
export interface ApplicationLocalHatchetArtifactInput {
  readonly directory: string;
  readonly databaseHost: string;
  readonly databaseName: string;
  readonly databaseUser: string;
  readonly tenantId: string;
  readonly apiOrigin: string;
  readonly grpcHostPort: string;
  readonly tokenLifetimeSeconds: number;
  readonly databasePool: { readonly max: number; readonly queueMax: number; readonly ddlMax: number };
}
export interface ApplicationLocalHatchetArtifacts {
  readonly directory: string;
  readonly databasePasswordFile: string;
  readonly adminPasswordFile: string;
  readonly startupFile: string;
  readonly databaseConfigFile: string;
  readonly serverConfigFile: string;
  readonly bootstrapStateFile: string;
  readonly workerTokenFile: string;
}
/** @internal Issued only after private bootstrap completion; authenticated readiness remains separate. */
export interface ApplicationLocalHatchetCredentialCapability {
  readonly artifacts: ApplicationLocalHatchetArtifacts;
  readonly directoryIdentity: string;
  credentials(): Readonly<{ token: string; tenantId: string; databasePassword: string }>;
}
const issued = new WeakSet<object>();
export function isApplicationLocalHatchetCredentialCapability(value: unknown): value is ApplicationLocalHatchetCredentialCapability {
  return value !== null && typeof value === 'object' && issued.has(value);
}
/** @internal Initial operational database authentication before Hatchet bootstrap. */
export async function readApplicationLocalHatchetDatabasePassword(directory: string, current: () => Promise<void>): Promise<string> {
  try {
    await current(); await privateDirectory(dirname(directory)); await privateDirectory(directory);
    const value = await privateFile(paths(directory).databasePasswordFile, 0o600);
    if (!/^[A-Za-z0-9_-]{43}$/u.test(value)) throw new Error('Invalid operational credential');
    await current(); return value;
  } catch { throw new Error('LOCAL_HATCHET_DATABASE_CREDENTIAL_INVALID'); }
}

/** Fresh only. Any partial creation is retained as unknown, never repaired or adopted. */
export async function createApplicationLocalHatchetArtifacts(input: ApplicationLocalHatchetArtifactInput,
  current: () => Promise<void>): Promise<ApplicationLocalHatchetArtifacts> {
  try {
    input = snapshotInput(input);
    validate(input);
    await current();
    await privateDirectory(dirname(input.directory));
    await mkdir(input.directory, { mode: 0o700 });
    await current();
    const artifacts = paths(input.directory);
    const databasePassword = randomBytes(32).toString('base64url');
    const adminPassword = `Aa1!${randomBytes(32).toString('base64url')}`;
    const database = { host: input.databaseHost, port: 5432, username: input.databaseUser,
      password: databasePassword, dbName: input.databaseName, sslMode: 'disable',
      maxConns: input.databasePool.max, minConns: 1, maxQueueConns: input.databasePool.queueMax, minQueueConns: 1,
      ddlPoolMaxConns: input.databasePool.ddlMax, ddlPoolMinConns: 1,
      seed: { adminEmail: 'admin@archimancy.local', adminPassword, defaultTenantId: input.tenantId } };
    // JSON is YAML-compatible. Official quickstart rewrites these existing files
    // with generated keys, preserving the host API owner's uid and0600 mode.
    const server = { runtime: { port: 8080, url: input.apiOrigin, grpcPort: 7070,
      grpcBindAddress: '0.0.0.0', grpcBroadcastAddress: input.grpcHostPort, grpcInsecure: true },
      msgQueue: { kind: 'postgres' }, internalClient: { internalGRPCBroadcastAddress: '127.0.0.1:7070' },
      auth: { cookie: { domain: new URL(input.apiOrigin).hostname, insecure: true } }, encryption: { jwt: {}, cloudKMS: { enabled: false } } };
    for (const [path, content, mode] of [
      [artifacts.databasePasswordFile, databasePassword, 0o600],
      [artifacts.adminPasswordFile, adminPassword, 0o600],
      [artifacts.databaseConfigFile, JSON.stringify(database), 0o600],
      [artifacts.serverConfigFile, JSON.stringify(server), 0o600],
      [artifacts.workerTokenFile, '', 0o600],
      [join(input.directory, 'token-create.log'), '', 0o600],
      [artifacts.bootstrapStateFile, 'prepared\n', 0o600],
      [artifacts.startupFile, applicationLocalHatchetStartupScript(input), 0o700],
    ] as const) {
      await current();
      await writeFile(path, content, { flag: 'wx', mode });
      await current();
    }
    return artifacts;
  } catch { throw new Error('LOCAL_HATCHET_ARTIFACT_CREATION_FAILED_PRESERVE_OUTCOME'); }
}

/** Bootstrap may be polled until complete, but partial stages never authorize regeneration. */
export async function readApplicationLocalHatchetArtifacts(input: ApplicationLocalHatchetArtifactInput,
  current: () => Promise<void>, previous?: ApplicationLocalHatchetCredentialCapability): Promise<ApplicationLocalHatchetCredentialCapability> {
  try {
    input = snapshotInput(input);
    validate(input); await current();
    await privateDirectory(dirname(input.directory));
    const directoryIdentity = await privateDirectory(input.directory);
    const artifacts = paths(input.directory);
    if (await privateFile(artifacts.startupFile, 0o700) !== applicationLocalHatchetStartupScript(input)) throw new Error('Startup changed');
    if (await privateFile(artifacts.bootstrapStateFile, 0o600) !== 'complete\n') throw new Error('Bootstrap incomplete');
    const databasePassword = await privateFile(artifacts.databasePasswordFile, 0o600);
    const adminPassword = await privateFile(artifacts.adminPasswordFile, 0o600);
    if (!/^[A-Za-z0-9_-]{43}$/u.test(databasePassword) || !/^Aa1![A-Za-z0-9_-]{43}$/u.test(adminPassword)) throw new Error('Password contract');
    const databaseSource = await privateFile(artifacts.databaseConfigFile, 0o600);
    const serverSource = await privateFile(artifacts.serverConfigFile, 0o600);
    const database = yamlRecord(databaseSource);
    const server = yamlRecord(serverSource);
    const seed = record(database.seed), runtime = record(server.runtime), queue = record(server.msgqueue);
    const auth = record(server.auth), cookie = record(auth?.cookie), encryption = record(server.encryption), jwt = record(encryption?.jwt);
    if (database.host !== input.databaseHost || database.port !== 5432 || database.username !== input.databaseUser
      || database.dbname !== input.databaseName || database.password !== databasePassword || database.sslmode !== 'disable'
      || database.maxconns !== input.databasePool.max || database.maxqueueconns !== input.databasePool.queueMax
      || database.ddlpoolmaxconns !== input.databasePool.ddlMax || seed?.defaulttenantid !== input.tenantId
      || seed?.adminpassword !== adminPassword || runtime?.grpcport !== 7070 || runtime?.grpcbindaddress !== '0.0.0.0'
      || runtime?.grpcbroadcastaddress !== input.grpcHostPort || runtime?.grpcinsecure !== true || runtime?.url !== input.apiOrigin
      || record(server.internalclient)?.internalgrpcbroadcastaddress !== '127.0.0.1:7070'
      || queue?.kind !== 'postgres' || cookie?.domain !== new URL(input.apiOrigin).hostname || cookie.insecure !== true || typeof cookie?.secrets !== 'string' || cookie.secrets.trim().split(/\s+/u).length !== 2
      || typeof encryption?.masterkeyset !== 'string' || !encryption.masterkeyset.trim()
      || typeof jwt?.privatejwtkeyset !== 'string' || !jwt.privatejwtkeyset.trim()
      || typeof jwt.publicjwtkeyset !== 'string' || !jwt.publicjwtkeyset.trim()) throw new Error('Config authority incomplete');
    const token = (await privateFile(artifacts.workerTokenFile, 0o600)).trim();
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(token)) throw new Error('Token absent');
    const payload = record(JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')));
    const expiry = payload?.exp;
    const tokenInfo = await lstat(artifacts.workerTokenFile);
    if (typeof expiry !== 'number' || !Number.isSafeInteger(expiry) || expiry <= Date.now() / 1000 + 30
      || expiry > tokenInfo.mtimeMs / 1000 + input.tokenLifetimeSeconds + 60) throw new Error('Token expiry outside selected custody');
    // Structural shape is not authentication. Owning readiness must prove an
    // authenticated workerList tenant read and the actual worker's gRPC handshake.
    const credentials = Object.freeze({ token, tenantId: input.tenantId, databasePassword });
    const fingerprint = privateFingerprint([databasePassword, adminPassword, cookie.secrets,
      encryption.masterkeyset, jwt.privatejwtkeyset, jwt.publicjwtkeyset, token, databaseSource, serverSource]);
    if (previous && (!isApplicationLocalHatchetCredentialCapability(previous)
      || previous.directoryIdentity !== directoryIdentity || previous.artifacts.directory !== input.directory
      || fingerprints.get(previous) !== fingerprint)) throw new Error('Retained credentials changed');
    await current();
    const capability = { artifacts, directoryIdentity } as ApplicationLocalHatchetCredentialCapability;
    Object.defineProperty(capability, 'credentials', { value: () => credentials, enumerable: false });
    issued.add(capability); fingerprints.set(capability, fingerprint); return Object.freeze(capability);
  } catch { throw new Error('LOCAL_HATCHET_RETAINED_ARTIFACTS_INVALID_NO_REGENERATION'); }
}
function snapshotInput(input: ApplicationLocalHatchetArtifactInput): ApplicationLocalHatchetArtifactInput {
  return Object.freeze({ ...input, databasePool: Object.freeze({ ...input.databasePool }) });
}
const fingerprints = new WeakMap<object, string>();

/** @internal Private stop evidence for the selected workflow member. */
export function applicationLocalHatchetCredentialCommitment(capability: ApplicationLocalHatchetCredentialCapability,
  implementationId: string, volumeClaimToken: string): string {
  const fingerprint = fingerprints.get(capability);
  if (!fingerprint || !/^[a-f0-9]{64}$/u.test(volumeClaimToken)) {
    throw new Error('LOCAL_HATCHET_STOP_CREDENTIAL_CUSTODY_UNAVAILABLE');
  }
  return `sha256:${createHmac('sha256', Buffer.from(volumeClaimToken, 'hex'))
    .update(JSON.stringify(['archimancy.localHatchetCredentialCustody/v1', implementationId, capability.artifacts.directory,
      capability.directoryIdentity, fingerprint])).digest('hex')}`;
}

/** Pinned v0.94.10 binary contract. Secrets remain within private mounted files. */
export function applicationLocalHatchetStartupScript(input: ApplicationLocalHatchetArtifactInput): string {
  validate(input);
  return `#!/bin/sh
set -eu
umask 077
state=/config/bootstrap-state
if ./hatchet-admin authdisabled >/dev/null 2>&1; then
  echo 'LOCAL_HATCHET_AUTH_DISABLED_IMAGE_REFUSED' >&2
  exit 1
fi
export DATABASE_POSTGRES_PASSWORD="$(cat /run/archimancy/postgres-password)"
export ADMIN_PASSWORD="$(cat /config/admin-password)"
export DATABASE_POSTGRES_HOST=${quote(input.databaseHost)}
export DATABASE_POSTGRES_PORT=5432
export DATABASE_POSTGRES_USERNAME=${quote(input.databaseUser)}
export DATABASE_POSTGRES_DB_NAME=${quote(input.databaseName)}
export DATABASE_POSTGRES_SSL_MODE=disable
export DATABASE_URL="postgresql://${input.databaseUser}:$DATABASE_POSTGRES_PASSWORD@${input.databaseHost}:5432/${input.databaseName}?sslmode=disable"
export DEFAULT_TENANT_ID=${quote(input.tenantId)}
export DATABASE_MAX_CONNS=${input.databasePool.max}
export DATABASE_MIN_CONNS=1
export DATABASE_MAX_QUEUE_CONNS=${input.databasePool.queueMax}
export DATABASE_MIN_QUEUE_CONNS=1
export DATABASE_DDL_POOL_MAX_CONNS=${input.databasePool.ddlMax}
export DATABASE_DDL_POOL_MIN_CONNS=1
export SERVER_MSGQUEUE_KIND=postgres
export SERVER_AUTH_COOKIE_DOMAIN=${quote(new URL(input.apiOrigin).hostname)}
export SERVER_AUTH_COOKIE_INSECURE=true
export SERVER_GRPC_PORT=7070
export SERVER_GRPC_BIND_ADDRESS=0.0.0.0
export SERVER_GRPC_BROADCAST_ADDRESS=${quote(input.grpcHostPort)}
export SERVER_GRPC_INSECURE=true
export SERVER_INTERNAL_CLIENT_INTERNAL_GRPC_BROADCAST_ADDRESS=127.0.0.1:7070
export LITE_RUNTIME_PORT=8888
export LITE_FRONTEND_PORT=8081
phase="$(cat "$state")"
if [ "\${1:-}" = "--reopen" ] && [ "$phase" != complete ]; then
  echo 'LOCAL_HATCHET_RETAINED_BOOTSTRAP_INCOMPLETE' >&2
  exit 1
fi
case "$phase" in
  prepared)
    printf 'bootstrapping\\n' > "$state"
    ./hatchet-migrate >/dev/null 2>&1 || { echo 'LOCAL_HATCHET_MIGRATION_FAILED' >&2; exit 1; }
    ./hatchet-admin quickstart --config /config --skip certs --generated-config-dir /config --overwrite=false >/dev/null 2>&1 || { echo 'LOCAL_HATCHET_BOOTSTRAP_FAILED' >&2; exit 1; }
    printf 'minting\\n' > "$state"
    ./hatchet-admin token create --config /config --tenant-id ${quote(input.tenantId)} --name archimancy-local-worker --expiresIn ${input.tokenLifetimeSeconds}s > /config/worker-token 2>/config/token-create.log || { echo 'LOCAL_HATCHET_TOKEN_MINT_UNKNOWN' >&2; exit 1; }
    test -s /config/worker-token || { echo 'LOCAL_HATCHET_TOKEN_EMPTY' >&2; exit 1; }
    printf 'complete\\n' > "$state"
    ;;
  complete)
    test -s /config/database.yaml && test -s /config/server.yaml && test -s /config/worker-token || { echo 'LOCAL_HATCHET_RETAINED_BOOTSTRAP_INCOMPLETE' >&2; exit 1; }
    ;;
  *) echo 'LOCAL_HATCHET_BOOTSTRAP_PARTIAL_NO_REGENERATION' >&2; exit 1 ;;
esac
# Migration/admin commands need bootstrap environment; the long-running engine
# reads the validated private configuration files instead.
unset DATABASE_POSTGRES_PASSWORD ADMIN_PASSWORD DATABASE_URL
exec ./hatchet-lite --config /config
`;
}

function paths(directory: string): ApplicationLocalHatchetArtifacts {
  return Object.freeze({ directory, databasePasswordFile: join(directory, 'postgres-password'), adminPasswordFile: join(directory, 'admin-password'),
    startupFile: join(directory, 'start-hatchet.sh'), databaseConfigFile: join(directory, 'database.yaml'), serverConfigFile: join(directory, 'server.yaml'),
    bootstrapStateFile: join(directory, 'bootstrap-state'), workerTokenFile: join(directory, 'worker-token') });
}
async function privateDirectory(path: string): Promise<string> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o700
    || (process.getuid && info.uid !== process.getuid()) || await realpath(path) !== path) throw new Error('Private directory invalid');
  return `${info.dev}:${info.ino}`;
}
async function privateFile(path: string, mode: number): Promise<string> {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await fd.stat();
    if (!info.isFile() || (info.mode & 0o777) !== mode || info.size > 1024 * 1024
      || (process.getuid && info.uid !== process.getuid())) throw new Error('Private file invalid');
    return await fd.readFile('utf8');
  } finally { await fd.close(); }
}
function yamlRecord(source: string): Record<string, unknown> {
  const doc = parseDocument(source, { uniqueKeys: true });
  if (doc.errors.length) throw new Error('Invalid configuration');
  const value = record(normalizeConfigKeys(doc.toJS({ maxAliasCount: 0 })));
  if (!value) throw new Error('Invalid configuration');
  // Pinned quickstart uses sigs.k8s.io/yaml and emits JSON-tag casing.
  return value;
}
function normalizeConfigKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeConfigKeys);
  const input = record(value); if (!input) return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(input)) {
    const canonical = key.toLowerCase();
    if (Object.hasOwn(result, canonical)) throw new Error('Duplicate config field');
    result[canonical] = normalizeConfigKeys(item);
  }
  return result;
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function privateFingerprint(values: readonly string[]): string { return createHash('sha256').update(JSON.stringify(values)).digest('hex'); }
function quote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }
function validate(input: ApplicationLocalHatchetArtifactInput): void {
  if (!isAbsolute(input.directory) || resolve(input.directory) !== input.directory || input.directory === '/'
    || /[\r\n\0:]/u.test(input.directory)
    || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(input.databaseHost)
    || !/^[a-z][a-z0-9_]{0,62}$/u.test(input.databaseName) || !/^[a-z][a-z0-9_]{0,62}$/u.test(input.databaseUser)
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(input.tenantId)
    || !/^127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(input.grpcHostPort)
    || !Number.isSafeInteger(input.tokenLifetimeSeconds) || input.tokenLifetimeSeconds < 1
    || Object.values(input.databasePool).some(value => !Number.isSafeInteger(value) || value < 1 || value > 1000)) throw new Error('LOCAL_HATCHET_ARTIFACT_INPUT_INVALID');
  const api = new URL(input.apiOrigin);
  if (api.protocol !== 'http:' || api.hostname !== '127.0.0.1' || !api.port || api.username || api.password
    || api.pathname !== '/' || api.search || api.hash || Number(input.grpcHostPort.split(':')[1]) > 65535) throw new Error('LOCAL_HATCHET_ARTIFACT_INPUT_INVALID');
}
