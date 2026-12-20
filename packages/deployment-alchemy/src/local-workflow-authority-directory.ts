import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';

/** Internal directory custody inside the existing root/epoch, never another provider. */
export interface LocalWorkflowAuthorityDirectory { readonly directory: string; readonly identity: string; readonly statePath: string; }
export interface LocalWorkflowAuthorityStopEvidence { readonly directoryIdentity: string; readonly stateDigest: string | null; }
const issued = new WeakSet<object>();

export async function assertApplicationLocalFreshPrivateDirectoryAbsent(directory: string, current: () => Promise<void>): Promise<void> {
  if (!isAbsolute(directory) || resolve(directory) !== directory || directory === '/' || /[\r\n\0:]/u.test(directory)) throw new Error('LOCAL_WORKFLOW_PRIVATE_DIRECTORY_INVALID');
  await current();
  await privateDirectory(dirname(directory));
  await current();
  try { await lstat(directory); }
  catch (cause) {
    if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT') { await current(); return; }
    throw new Error('LOCAL_WORKFLOW_PRIVATE_DIRECTORY_OBSERVATION_UNAVAILABLE');
  }
  throw new Error('LOCAL_WORKFLOW_PRIVATE_DIRECTORY_PRESENT_NO_ADOPTION');
}

export async function createLocalWorkflowAuthorityDirectory(statePath: string, current: () => Promise<void>): Promise<LocalWorkflowAuthorityDirectory> {
  const directory = dirname(statePath);
  await assertApplicationLocalFreshPrivateDirectoryAbsent(directory, current);
  await current();
  try { await mkdir(directory, { mode: 0o700 }); }
  catch { throw new Error('LOCAL_WORKFLOW_AUTHORITY_DIRECTORY_FRESH_CREATION_FAILED'); }
  await current();
  const capability = Object.freeze({ directory, identity: await privateDirectory(directory), statePath });
  issued.add(capability);
  await current();
  return capability;
}

/** @internal Capture the state only after the owning authority process has joined. */
export async function captureLocalWorkflowAuthorityStopEvidence(capability: LocalWorkflowAuthorityDirectory,
  current: () => Promise<void>): Promise<LocalWorkflowAuthorityStopEvidence> {
  await assertLocalWorkflowAuthorityDirectory(capability, current);
  const stateDigest = await retainedStateDigest(capability.statePath, current);
  await assertLocalWorkflowAuthorityDirectory(capability, current);
  return Object.freeze({ directoryIdentity: capability.identity, stateDigest });
}

export async function reopenLocalWorkflowAuthorityDirectory(statePath: string, evidence: LocalWorkflowAuthorityStopEvidence,
  current: () => Promise<void>): Promise<LocalWorkflowAuthorityDirectory> {
  const directory = dirname(statePath);
  await current();
  const identity = await privateDirectory(directory);
  if (identity !== evidence.directoryIdentity || await retainedStateDigest(statePath, current) !== evidence.stateDigest
    || await privateDirectory(directory) !== identity) throw new Error('LOCAL_WORKFLOW_AUTHORITY_RETAINED_STATE_CHANGED');
  await current();
  const capability = Object.freeze({ directory, identity, statePath });
  issued.add(capability);
  return capability;
}

async function retainedStateDigest(statePath: string, current: () => Promise<void>): Promise<string | null> {
  const named = () => lstat(statePath, { bigint: true }).catch((cause: unknown) => {
    if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT') return undefined;
    throw cause;
  });
  const first = await named();
  if (!first) {
    await current();
    if (await named()) throw new Error('LOCAL_WORKFLOW_AUTHORITY_RETAINED_STATE_CHANGED');
    return null;
  }
  const safe = (value: typeof first) => value.isFile() && value.nlink === 1n
    && (value.mode & 0o7777n) === 0o600n && (!process.getuid || value.uid === BigInt(process.getuid()));
  const same = (value: typeof first | undefined) => value !== undefined && safe(value)
    && value.dev === first.dev && value.ino === first.ino && value.size === first.size
    && value.mtimeNs === first.mtimeNs && value.ctimeNs === first.ctimeNs;
  if (!safe(first)) throw new Error('LOCAL_WORKFLOW_AUTHORITY_RETAINED_STATE_CHANGED');
  const handle = await open(statePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!same(await handle.stat({ bigint: true }))) throw new Error('LOCAL_WORKFLOW_AUTHORITY_RETAINED_STATE_CHANGED');
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      await current();
      hash.update(chunk);
    }
    if (!same(await handle.stat({ bigint: true })) || !same(await named())) throw new Error('LOCAL_WORKFLOW_AUTHORITY_RETAINED_STATE_CHANGED');
    return `sha256:${hash.digest('hex')}`;
  } finally {
    await handle.close();
  }
}

export async function assertLocalWorkflowAuthorityDirectory(capability: LocalWorkflowAuthorityDirectory, current: () => Promise<void>): Promise<void> {
  if (!issued.has(capability)) throw new Error('LOCAL_WORKFLOW_AUTHORITY_DIRECTORY_CAPABILITY_INVALID');
  await current();
  if (await privateDirectory(capability.directory) !== capability.identity) throw new Error('LOCAL_WORKFLOW_AUTHORITY_DIRECTORY_CHANGED');
  await current();
}

async function privateDirectory(path: string): Promise<string> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || (info.mode & 0o777) !== 0o700
    || (process.getuid && info.uid !== process.getuid()) || await realpath(path) !== path) throw new Error('LOCAL_WORKFLOW_PRIVATE_DIRECTORY_INVALID');
  return `${info.dev}:${info.ino}`;
}
