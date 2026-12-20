import { createHash } from 'node:crypto';
import { constants, type BigIntStats, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { createApplicationRuntimeExecutionFiles, parseApplicationRuntimeExecutionFiles,
  type ApplicationRuntimeExecutionFile, type ApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { visitArtifactCacheWire } from '../bundling/artifact-cache-wire.js';

// typecast: Fixed verifier vocabulary shared by the closed diagnostic parser.
export const generatedRuntimeExecutionFileChecks = Object.freeze(['contract', 'root-path', 'root-currentness', 'contract-digest', 'reader-identity',
  'context-stat', 'context-type', 'context-permissions', 'context-currentness',
  'file-stat', 'file-absent', 'file-type', 'file-layout', 'file-permissions', 'file-open',
  'file-currentness', 'file-read', 'file-digest'] as const); // typecast: Closed value-free verifier check vocabulary.
type ExecutionFileCheck = typeof generatedRuntimeExecutionFileChecks[number];
/** @internal Defining-module lookup over the fixed frozen check vocabulary;
 * exported collection rebinding cannot widen either diagnostic decoder. */
export function readGeneratedRuntimeExecutionFileCheck(value: unknown): ExecutionFileCheck | undefined {
  return generatedRuntimeExecutionFileChecks.find(check => check === value);
}
interface ExecutionFileFailureDetails { readonly check: ExecutionFileCheck; readonly memberKind?: ApplicationRuntimeExecutionFile['kind']; }
const failures = new WeakMap<object, ExecutionFileFailureDetails>();
const invalid = (check: ExecutionFileCheck = 'contract', memberKind?: ApplicationRuntimeExecutionFile['kind']) => {
  const context = Object.freeze({ check, ...(memberKind === undefined ? {} : { memberKind }) });
  const cause = Object.assign(new Error(`LOCAL_RUNTIME_EXECUTION_FILES_INVALID: check=${check} kind=${memberKind ?? 'context'}`),
    { code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', context });
  failures.set(cause, context); return cause;
};
/** @internal Closed value-free diagnostics only; never a filesystem path/value. */
export const generatedRuntimeExecutionFilesFailureDetails = (cause: unknown): ExecutionFileFailureDetails | undefined =>
  cause !== null && typeof cause === 'object' ? failures.get(cause) : undefined;
const permissionRefusals = new WeakSet<object>();
const permissions = (check: ExecutionFileCheck, memberKind?: ApplicationRuntimeExecutionFile['kind']) => { const cause = invalid(check, memberKind); permissionRefusals.add(cause); return cause; };
const ownUid = () => process.geteuid?.() ?? process.getuid?.();
const ownedMode = (info: Stats, uid: number) => info.uid === uid && (info.mode & 0o7022) === 0;
const ownedBigIntMode = (info: BigIntStats, uid: number) => Number(info.uid) === uid && (info.mode & 0o7022n) === 0n;
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid && a.mode === b.mode;
const stableBigInt = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid
  && a.mode === b.mode && a.size === b.size && a.nlink === b.nlink
  && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.birthtimeNs === b.birthtimeNs;
// Bounded in-process stat-verified digest cache for large (>= 256 KiB)
// immutable single-link owner-only execution files. Every check still verifies
// ancestor directories, opens the descriptor with O_NOFOLLOW, and validates
// post-check BigIntStats.
const minimumStatVerifiedExecutionFileBytes = 262_144n;
const verifiedExecutionFileDigests = new Map<string, Readonly<{ stat: BigIntStats; digest: `sha256:${string}` }>>();
function rememberVerifiedExecutionFileDigest(path: string, stat: BigIntStats, digest: `sha256:${string}`): void {
  verifiedExecutionFileDigests.delete(path);
  verifiedExecutionFileDigests.set(path, Object.freeze({ stat, digest }));
  while (verifiedExecutionFileDigests.size > 256) {
    const oldest = verifiedExecutionFileDigests.keys().next().value;
    if (oldest === undefined) break;
    verifiedExecutionFileDigests.delete(oldest);
  }
}
const maximumParallelExecutionFileReads = 4;

/** Emitter-owned file selection only, not a sandbox or a native execution-closure
 * grant. All reads are descriptor-bounded; no whole executable/map is retained. */
export async function captureGeneratedRuntimeExecutionFiles(context: string,
  selected: readonly Pick<ApplicationRuntimeExecutionFile, 'path' | 'kind'>[]): Promise<ApplicationRuntimeExecutionFiles> {
  // Validate names/cardinality before opening any selected path. These placeholder
  // hashes are discarded; the returned contract always describes observed bytes.
  const validated = createApplicationRuntimeExecutionFiles(selected.map(value => ({ ...value,
    bytes: 0, mode: 0, digest: `sha256:${'0'.repeat(64)}` })));
  return createApplicationRuntimeExecutionFiles(await observe(context, validated.files, false, validated.apiVersion.endsWith('/v2alpha1')?256*1024*1024:Infinity));
}

/** Optional producer data only. A permission-policy refusal omits the contract
 * without chmod of existing inputs; links, mutation, schema and I/O failures do
 * not degrade. Present contracts always use the strict verifier below. */
export async function captureOptionalGeneratedRuntimeExecutionFiles(context: string,
  selected: readonly Pick<ApplicationRuntimeExecutionFile, 'path' | 'kind'>[]): Promise<ApplicationRuntimeExecutionFiles | undefined> {
  try { return await captureGeneratedRuntimeExecutionFiles(context, selected); }
  catch (cause) { if (cause instanceof Error && permissionRefusals.has(cause)) return undefined; throw cause; }
}

/** A decoded contract is data, so the parent verifies every declared byte before
 * preflight. Omission remains legacy-compatible at the caller. Unknown outside
 * imports and filesystem reads still require separate resolver/closure proof. */
export async function assertGeneratedRuntimeExecutionFilesCurrent(context: string, allowedRoot: string,
  supplied: ApplicationRuntimeExecutionFiles): Promise<void> {
  const contract = parseApplicationRuntimeExecutionFiles(supplied); if (!contract) throw invalid();
  try {
    const root = await realpath(allowedRoot), directory = await realpath(context);
    const location = relative(root, directory);
    if (isAbsolute(location) || location === '..' || location.startsWith('..' + sep)) throw invalid('root-path');
    const actual = createApplicationRuntimeExecutionFiles(await observe(context, contract.files, true, contract.apiVersion.endsWith('/v2alpha1')?256*1024*1024:Infinity));
    if (actual.digest !== contract.digest) throw invalid('contract-digest');
    if (await realpath(allowedRoot) !== root) throw invalid('root-currentness');
  } catch (cause) { if (generatedRuntimeExecutionFilesFailureDetails(cause)) throw cause; throw invalid('root-path'); }
}

async function observe(context: string, selected: readonly ApplicationRuntimeExecutionFile[], expected = false, maximumBytes = Infinity): Promise<readonly ApplicationRuntimeExecutionFile[]> {
  let check: ExecutionFileCheck = 'reader-identity';
  try {
    const uid = ownUid(); if (uid === undefined) throw permissions('reader-identity');
    check = 'context-stat';
    const directory = await realpath(context), beforeDirectory = await lstat(directory);
    if (!beforeDirectory.isDirectory() || beforeDirectory.isSymbolicLink()) throw invalid('context-type');
    if (!ownedMode(beforeDirectory, uid)) throw permissions('context-permissions');
    const files: ApplicationRuntimeExecutionFile[] = [];
    let remaining = Math.min(maximumBytes, Number.MAX_SAFE_INTEGER);
    if (expected && Number.isFinite(maximumBytes)) {
      // A checked member must match its declared size before opening. Reserve
      // those sizes in contract order so concurrent reads share the same bound.
      for (let start = 0; start < selected.length; start += maximumParallelExecutionFileReads) {
        const members = selected.slice(start, start + maximumParallelExecutionFileReads);
        const settled = await Promise.allSettled(members.map(file => {
          const available = remaining;
          remaining -= file.bytes;
          return observeFile(file, directory, uid, expected, available);
        }));
        // Join every accepted descriptor read before returning the first
        // refusal in contract order or allowing a later batch to start.
        for (const result of settled) {
          if (result.status === 'rejected') throw result.reason;
          files.push(result.value);
        }
      }
    } else {
      for (const file of selected) {
        const result = await observeFile(file, directory, uid, expected, remaining);
        remaining -= result.bytes;
        files.push(result);
      }
    }
    check = 'context-currentness';
    const finalDirectory = await lstat(directory);
    if (ownUid() !== uid || !same(beforeDirectory, finalDirectory) || await realpath(context) !== directory) throw invalid(check);
    return Object.freeze(files);
  } catch (cause) {
    if (generatedRuntimeExecutionFilesFailureDetails(cause)) throw cause;
    throw invalid(check);
  }
}

async function observeFile(file: ApplicationRuntimeExecutionFile, directory: string, uid: number,
  expected: boolean, maximumBytes: number): Promise<ApplicationRuntimeExecutionFile> {
  let check: ExecutionFileCheck = 'file-stat';
  try {
    const parents:{path:string;info:Stats}[]=[];
    let parent=directory;
    for(const part of file.path.split('/').slice(0,-1)) {
      parent=join(parent,part);const info=await lstat(parent);
      if(!info.isDirectory()||info.isSymbolicLink()||!ownedMode(info,uid)||await realpath(parent)!==parent)throw invalid('file-layout',file.kind);
      parents.push({path:parent,info});
    }
    const path = join(directory, file.path), named = await lstat(path, { bigint: true });
    if (named.size < 0n || named.size > BigInt(Math.min(maximumBytes, Number.MAX_SAFE_INTEGER))) throw invalid('file-layout', file.kind);
    if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1n) throw invalid('file-type', file.kind);
    if (expected && (named.size !== BigInt(file.bytes) || Number(named.mode & 0o777n) !== file.mode)) throw invalid('file-layout', file.kind);
    if (!ownedBigIntMode(named, uid)) throw permissions('file-permissions', file.kind);
    check = 'file-open';
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      check = 'file-currentness';
      const before = await handle.stat({ bigint: true }); if (!stableBigInt(named, before)) throw invalid(check, file.kind);
      const cached = before.size >= minimumStatVerifiedExecutionFileBytes
        ? verifiedExecutionFileDigests.get(path) : undefined;
      let observedDigest: `sha256:${string}`;
      if (cached && before.nlink === 1n && ownedBigIntMode(before, uid) && stableBigInt(cached.stat, before)) {
        observedDigest = cached.digest;
      } else {
        const digest = createHash('sha256'); check = 'file-read';
        const byteCount = Number(before.size);
        await visitArtifactCacheWire(byteCount, byteCount,
          async (buffer, length) => (await handle.read(buffer, 0, length, null)).bytesRead, chunk => { digest.update(chunk); }, 'execution-file');
        observedDigest = `sha256:${digest.digest('hex')}`;
      }
      check = 'file-currentness';
      const after = await handle.stat({ bigint: true }), finalNamed = await lstat(path, { bigint: true });
      if (!stableBigInt(before, after) || !stableBigInt(before, finalNamed)) throw invalid(check, file.kind);
      if (expected && observedDigest !== file.digest) throw invalid('file-digest', file.kind);
      for(const row of parents)if(!same(row.info,await lstat(row.path))||await realpath(row.path)!==row.path)throw invalid('file-currentness',file.kind);
      if (before.size >= minimumStatVerifiedExecutionFileBytes && before.nlink === 1n && ownedBigIntMode(before, uid)) {
        rememberVerifiedExecutionFileDigest(path, before, observedDigest);
      }
      return Object.freeze({ path: file.path, kind: file.kind, bytes: Number(before.size), mode: Number(before.mode & 0o777n), digest: observedDigest });
    } finally { await handle.close(); }
  } catch (cause) {
    if (generatedRuntimeExecutionFilesFailureDetails(cause)) throw cause;
    const absent = check === 'file-stat' && cause !== null && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT';
    throw invalid(absent ? 'file-absent' : check, file.kind);
  }
}


/** Internal emitter module snapshot. Validation placeholders select the same
 * bounded v2 filename grammar; they are never observed or retained as evidence. */
function validatedModuleFiles(files:readonly ApplicationRuntimeExecutionFile[]):readonly ApplicationRuntimeExecutionFile[] {
  const zero:ApplicationRuntimeExecutionFile['digest']=`sha256:${'0'.repeat(64)}`;
  if(!files.length||files.filter(row=>row.kind==='entrypoint').length!==1
    ||files.some(row=>!['entrypoint','module'].includes(row.kind)||!row.path.endsWith('.mjs')))throw invalid();
  const contract=createApplicationRuntimeExecutionFiles([...files,
    {kind:'dockerfile',path:'__validation__/Dockerfile',bytes:0,mode:0,digest:zero},
    {kind:'dockerignore',path:'__validation__/Dockerfile.dockerignore',bytes:0,mode:0,digest:zero}]);
  return contract.files.filter(row=>row.kind==='entrypoint'||row.kind==='module');
}
export async function captureGeneratedRuntimeModuleFiles(context:string,selected:readonly Pick<ApplicationRuntimeExecutionFile,'path'|'kind'>[]):Promise<readonly ApplicationRuntimeExecutionFile[]> {
  return observe(context,validatedModuleFiles(selected.map(row=>({...row,bytes:0,mode:0,digest:`sha256:${'0'.repeat(64)}`}))),false,256*1024*1024);
}
export async function assertGeneratedRuntimeModuleFilesCurrent(context:string, files:readonly ApplicationRuntimeExecutionFile[]):Promise<void> {
  const expected=validatedModuleFiles(files),actual=await observe(context,expected,true,256*1024*1024);
  if(JSON.stringify(actual)!==JSON.stringify(expected))throw invalid('contract-digest');
}

/** Selected execution bytes only, never a complete generation inventory. This
 * keeps shared siblings outside a changed artifact's publication while hashing
 * every selected member through the original strict descriptor verifier. */
export async function observeGeneratedRuntimeExecutionFileInventory(context: string, allowedRoot: string,
  supplied: ApplicationRuntimeExecutionFiles) {
  const contract = parseApplicationRuntimeExecutionFiles(supplied); if (!contract) throw invalid();
  await assertGeneratedRuntimeExecutionFilesCurrent(context, allowedRoot, contract);
  const parents = new Set<string>(['']);
  for (const file of contract.files) {
    const parts = file.path.split('/');
    for (let index = 1; index < parts.length; index++) parents.add(parts.slice(0, index).join('/'));
  }
  const directories: { readonly path: string; readonly mode: number }[] = [];
  for (const path of [...parents].sort()) {
    const named = await lstat(join(context, path));
    if (!named.isDirectory() || named.isSymbolicLink() || ownUid() === undefined || !ownedMode(named, ownUid() ?? -1)
      || await realpath(join(context, path)) !== join(context, path)) throw invalid('file-layout');
    directories.push(Object.freeze({ path, mode: named.mode & 0o777 }));
  }
  const files = Object.freeze(contract.files.map(({ path, mode, bytes, digest }) => Object.freeze({ path, mode, bytes, digest })));
  const logicalBytes = files.reduce((sum, row) => sum + row.bytes, 0);
  const digest = 'sha256:' + createHash('sha256').update(JSON.stringify(['archimancy.selectedExecutionInventory/v1', directories, files])).digest('hex');
  await assertGeneratedRuntimeExecutionFilesCurrent(context, allowedRoot, contract);
  return Object.freeze({ digest, logicalBytes, directories: Object.freeze(directories), files });
}
