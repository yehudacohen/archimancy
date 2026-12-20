import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/** @internal Private file references only; no serialized credential values. */
export interface ApplicationLocalS3Artifacts {
  readonly configFile: string;
  readonly startupFile: string;
}

/** @internal Retained bytes enter only authenticated probes and process hydration. */
export interface ApplicationLocalS3CredentialCapability {
  readonly artifacts: ApplicationLocalS3Artifacts;
  credentials(): Readonly<{ accessKeyId: string; secretAccessKey: string }>;
}

/** Private continuity proof; neither values nor their hashes enter serialized state. */
export function applicationLocalS3CredentialsAreIdentical(left: ApplicationLocalS3CredentialCapability, right: ApplicationLocalS3CredentialCapability): boolean {
  if (!isApplicationLocalS3CredentialCapability(left) || !isApplicationLocalS3CredentialCapability(right)
    || left.artifacts.configFile !== right.artifacts.configFile) return false;
  const first = left.credentials(), second = right.credentials();
  return timingSafeEqual(Buffer.from(first.accessKeyId), Buffer.from(second.accessKeyId))
    && timingSafeEqual(Buffer.from(first.secretAccessKey), Buffer.from(second.secretAccessKey));
}

/** @internal Private stop evidence for the selected storage member. */
export function applicationLocalS3CredentialCommitment(capability: ApplicationLocalS3CredentialCapability,
  implementationId: string, volumeClaimToken: string): string {
  if (!isApplicationLocalS3CredentialCapability(capability) || !/^[a-f0-9]{64}$/u.test(volumeClaimToken)) {
    throw new Error('LOCAL_OBJECT_STORAGE_STOP_CREDENTIAL_CUSTODY_UNAVAILABLE');
  }
  const { accessKeyId, secretAccessKey } = capability.credentials();
  return `sha256:${createHmac('sha256', Buffer.from(volumeClaimToken, 'hex'))
    .update(JSON.stringify(['archimancy.localS3CredentialCustody/v1', implementationId, capability.artifacts, accessKeyId, secretAccessKey]))
    .digest('hex')}`;
}

// The pinned image starts as root with /entrypoint.sh. Its default entrypoint
// drops privileges before reading host-owned 0600 files. This exact private
// replacement keeps the mounted static S3 config readable without forwarding
// credentials through container properties or environment-bootstrap logging.
const issuedCredentials = new WeakSet<object>();
export function isApplicationLocalS3CredentialCapability(value: unknown): value is ApplicationLocalS3CredentialCapability {
  return value !== null && typeof value === 'object' && issuedCredentials.has(value);
}

export const localS3StartupScript = '#!/bin/sh\nset -eu\nexport GODEBUG=fips140=on\nexec /usr/bin/weed "$@"\n';

export async function createApplicationLocalS3Artifacts(
  directory: string, assertCurrent: () => Promise<void>,
): Promise<ApplicationLocalS3CredentialCapability> {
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
    const values = { accessKeyId: randomBytes(32).toString('base64url'), secretAccessKey: randomBytes(32).toString('base64url') };
    const config = { identities: [{ name: 'archimancy', credentials: [{ accessKey: values.accessKeyId, secretKey: values.secretAccessKey }],
      actions: ['Admin', 'Read', 'Write', 'List', 'Tagging'] }] };
    await checkCurrent();
    await writeFile(join(directory, 's3.json'), JSON.stringify(config), { mode: 0o600, flag: 'wx' });
    await checkCurrent();
    await writeFile(join(directory, 'entrypoint.sh'), localS3StartupScript, { mode: 0o700, flag: 'wx' });
    await checkCurrent();
    return await readApplicationLocalS3Artifacts(directory, checkCurrent);
  } catch { if (authorityFailure) throw authorityFailure.cause; throw new Error('LOCAL_OBJECT_STORAGE_ARTIFACT_CREATION_FAILED_PRESERVE_OUTCOME'); }
}

/** Retained admission never rewrites or rotates credentials after partial creation. */
export async function readApplicationLocalS3Artifacts(
  directory: string, assertCurrent: () => Promise<void>,
): Promise<ApplicationLocalS3CredentialCapability> {
  let authorityFailure: { readonly cause: unknown } | undefined;
  const checkCurrent = async () => {
    try { await assertCurrent(); } catch (cause) { authorityFailure = { cause }; throw cause; }
  };
  try {
    assertPath(directory);
    await checkCurrent();
    await privateDirectory(dirname(directory));
    await privateDirectory(directory);
    const artifacts = Object.freeze({ configFile: join(directory, 's3.json'), startupFile: join(directory, 'entrypoint.sh') });
    const script = await privateFile(artifacts.startupFile, 0o700);
    if (script !== localS3StartupScript) throw new Error('Startup migration required');
    const document: unknown = JSON.parse(await privateFile(artifacts.configFile, 0o600));
    const config = record(document);
    const identities = config?.identities;
    const identity = Array.isArray(identities) && identities.length === 1 ? record(identities[0]) : undefined;
    const credentials = identity?.credentials;
    const value = Array.isArray(credentials) && credentials.length === 1 ? record(credentials[0]) : undefined;
    if (!config || Object.keys(config).join(',') !== 'identities'
      || !identity || Object.keys(identity).sort().join(',') !== 'actions,credentials,name'
      || identity.name !== 'archimancy' || JSON.stringify(identity.actions) !== JSON.stringify(['Admin', 'Read', 'Write', 'List', 'Tagging'])
      || !value || Object.keys(value).sort().join(',') !== 'accessKey,secretKey'
      || typeof value.accessKey !== 'string' || typeof value.secretKey !== 'string'
      || !/^[A-Za-z0-9_-]{43}$/u.test(value.accessKey) || !/^[A-Za-z0-9_-]{43}$/u.test(value.secretKey)
      || value.accessKey === value.secretKey) throw new Error('Credential contract invalid');
    const retained = Object.freeze({ accessKeyId: value.accessKey, secretAccessKey: value.secretKey });
    await checkCurrent();
    const capability: ApplicationLocalS3CredentialCapability = { artifacts, credentials: () => retained };
    Object.defineProperty(capability, 'credentials', { value: () => retained, enumerable: false, writable: false });
    issuedCredentials.add(capability);
    return Object.freeze(capability);
  } catch { if (authorityFailure) throw authorityFailure.cause; throw new Error('LOCAL_OBJECT_STORAGE_RETAINED_ARTIFACTS_INVALID_NO_REGENERATION'); }
}

async function privateDirectory(directory: string): Promise<void> {
  assertPath(directory);
  const info = await lstat(directory);
  if (!info.isDirectory() || (info.mode & 0o777) !== 0o700
    || (process.getuid && info.uid !== process.getuid()) || await realpath(directory) !== directory) throw new Error('Private directory invalid');
}

async function privateFile(path: string, mode: number): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || (info.mode & 0o777) !== mode || info.size > 16384
      || (process.getuid && info.uid !== process.getuid())) throw new Error('Private file invalid');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}

function assertPath(directory: string): void {
  if (!isAbsolute(directory) || resolve(directory) !== directory || directory === '/' || /[\r\n\0:]/u.test(directory)) throw new Error('Private path invalid');
}
function record(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
