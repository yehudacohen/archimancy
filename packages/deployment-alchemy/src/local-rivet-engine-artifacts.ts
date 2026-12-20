import { randomBytes, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/**
 * @internal An application-owned Rivet engine's private admin token. The
 * engine reads it from its mounted configuration file; workloads receive it
 * only through process hydration. Neither the value nor a hash is serialized.
 */
export interface ApplicationLocalRivetEngineCredentialCapability {
  readonly artifacts: { readonly directory: string; readonly configFile: string };
  token(): string;
}

const issued = new WeakSet<object>();
export function isApplicationLocalRivetEngineCredentialCapability(value: unknown): value is ApplicationLocalRivetEngineCredentialCapability {
  return value !== null && typeof value === 'object' && issued.has(value);
}

/** Private continuity check across reopen; the token never rotates silently. */
export function applicationLocalRivetEngineCredentialsAreIdentical(left: ApplicationLocalRivetEngineCredentialCapability, right: ApplicationLocalRivetEngineCredentialCapability): boolean {
  return isApplicationLocalRivetEngineCredentialCapability(left) && isApplicationLocalRivetEngineCredentialCapability(right)
    && left.artifacts.configFile === right.artifacts.configFile
    && timingSafeEqual(Buffer.from(left.token()), Buffer.from(right.token()));
}

/**
 * The engine's configuration file: the admin token and a single-datacenter
 * topology whose public URL is the loopback port workloads use.
 */
function engineConfiguration(token: string, port: number) {
  return {
    auth: { admin_token: token },
    topology: { datacenter_label: 1, datacenters: { default: { datacenter_label: 1, is_leader: true,
      peer_url: 'http://127.0.0.1:6421', public_url: `http://127.0.0.1:${port}/` } } },
  };
}

export async function createApplicationLocalRivetEngineArtifacts(directory: string, port: number,
  assertCurrent: () => Promise<void>): Promise<ApplicationLocalRivetEngineCredentialCapability> {
  let authorityFailure: { readonly cause: unknown } | undefined;
  const checkCurrent = async () => {
    try { await assertCurrent(); } catch (cause) { authorityFailure = { cause }; throw cause; }
  };
  try {
    await privateDirectory(dirname(directory));
    assertPath(directory);
    await checkCurrent();
    await mkdir(directory, { mode: 0o700 });
    await checkCurrent();
    const token = randomBytes(32).toString('base64url');
    await writeFile(join(directory, 'engine.json'), JSON.stringify(engineConfiguration(token, port)), { mode: 0o600, flag: 'wx' });
    await checkCurrent();
    return await readApplicationLocalRivetEngineArtifacts(directory, port, checkCurrent);
  } catch { if (authorityFailure) throw authorityFailure.cause; throw new Error('LOCAL_RIVET_ENGINE_ARTIFACT_CREATION_FAILED_PRESERVE_OUTCOME'); }
}

/** Retained admission never rewrites or rotates the token. */
export async function readApplicationLocalRivetEngineArtifacts(directory: string, port: number,
  assertCurrent: () => Promise<void>): Promise<ApplicationLocalRivetEngineCredentialCapability> {
  let authorityFailure: { readonly cause: unknown } | undefined;
  const checkCurrent = async () => {
    try { await assertCurrent(); } catch (cause) { authorityFailure = { cause }; throw cause; }
  };
  try {
    assertPath(directory);
    await checkCurrent();
    await privateDirectory(dirname(directory));
    await privateDirectory(directory);
    const configFile = join(directory, 'engine.json');
    const document: unknown = JSON.parse(await privateFile(configFile));
    const auth = record(record(document)?.auth);
    const token = auth?.admin_token;
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(token)
      || JSON.stringify(document) !== JSON.stringify(engineConfiguration(token, port))) throw new Error('Configuration contract invalid');
    await checkCurrent();
    const capability: ApplicationLocalRivetEngineCredentialCapability = { artifacts: Object.freeze({ directory, configFile }), token: () => token };
    Object.defineProperty(capability, 'token', { value: () => token, enumerable: false, writable: false });
    issued.add(capability);
    return Object.freeze(capability);
  } catch { if (authorityFailure) throw authorityFailure.cause; throw new Error('LOCAL_RIVET_ENGINE_RETAINED_ARTIFACTS_INVALID_NO_REGENERATION'); }
}

async function privateDirectory(directory: string): Promise<void> {
  assertPath(directory);
  const info = await lstat(directory);
  if (!info.isDirectory() || (info.mode & 0o777) !== 0o700
    || (process.getuid && info.uid !== process.getuid()) || await realpath(directory) !== directory) throw new Error('Private directory invalid');
}

async function privateFile(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || (info.mode & 0o777) !== 0o600 || info.size > 16384
      || (process.getuid && info.uid !== process.getuid())) throw new Error('Private file invalid');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}

function assertPath(directory: string): void {
  if (!isAbsolute(directory) || resolve(directory) !== directory || directory === '/' || /[\r\n\0:]/u.test(directory)) throw new Error('Private path invalid');
}
function record(value: unknown): Record<string, unknown> | undefined { return isRecord(value) ? value : undefined; }
function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
