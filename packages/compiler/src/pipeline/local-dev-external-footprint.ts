import { createHash } from 'node:crypto';
import { constants, type BigIntStats, type Stats } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { types } from 'node:util';
import { ArtifactWitnessSession, revalidateArtifactFileWitnesses } from '../bundling/artifact-build-witnesses.js';
import { joinCompilerExecutionFileProofs } from '../bundling/compiler-execution-file-proof-pool.js';
import { visitArtifactCacheWire } from '../bundling/artifact-cache-wire.js';
import { defaultCompilerProofDeadlineMs, isCompilerProofDeadlineMs } from '../bundling/compiler-proof-deadline.js';

/** Output import rows from the canonical discovery build, not a package allowlist. */
export interface LocalDevExternalImport { readonly path: string; readonly kind: string; readonly external?: boolean; }
type Check = 'input' | 'specifier' | 'capacity' | 'environment' | 'file-type' | 'file-size' | 'file-currentness'
  | 'file-digest' | 'witness' | 'new-external' | 'closed' | 'busy' | 'root' | 'timeout';
const failures = new WeakSet<Error>();
const refuse = (check: Check) => {
  const error = new Error(`LOCAL_DEV_EXTERNAL_FOOTPRINT_CHECKPOINT_REQUIRED check=${check}`); failures.add(error); return error;
};
const maximumChecks = 2049, maximumEntries = 2048, maximumFileBytes = 16 * 1024 * 1024, maximumBytes = 128 * 1024 * 1024;
const kinds = new Set(['import-statement', 'dynamic-import', 'require-call', 'require-resolve']);
type Identity = Pick<Stats, 'dev' | 'ino' | 'mode' | 'uid' | 'gid' | 'nlink' | 'size' | 'mtimeMs' | 'ctimeMs'>;
const identity = (a: Identity): Identity => Object.freeze({ dev:a.dev,ino:a.ino,mode:a.mode,uid:a.uid,gid:a.gid,nlink:a.nlink,size:a.size,mtimeMs:a.mtimeMs,ctimeMs:a.ctimeMs });
const same = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode
  && a.uid === b.uid && a.gid === b.gid && a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const sameBigInt = (a: BigIntStats, b: BigIntStats) => a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.mode === b.mode
  && a.uid === b.uid && a.gid === b.gid && a.nlink === b.nlink && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.birthtimeNs === b.birthtimeNs;

// Exact same-process identity, not an emulation of Node's transitive resolver.
// The process entry still owns the closed environment. These fields detect a
// changed resolution environment; their raw values never enter diagnostics.
export function localDevExternalNodeTuple() {
  if (!/^22\./u.test(process.versions.node)) throw refuse('environment');
  // @environment user NODE_OPTIONS
  // @environment user NODE_PATH
  // @environment runtime ARCHIMANCY_WORKSPACE_ROOT: set by the CLI's Node build runner.
  return JSON.stringify([process.versions.node, process.versions.modules, process.versions.v8, process.platform, process.arch,
    process.execPath, process.execArgv, process.cwd(), process.env.NODE_OPTIONS, process.env.NODE_PATH,
    process.env.ARCHIMANCY_WORKSPACE_ROOT]);
}
function members(imports: readonly LocalDevExternalImport[]) {
  if (!Array.isArray(imports) || types.isProxy(imports) || imports.length > maximumEntries) throw refuse('capacity');
  const selected = new Map<string, { readonly path: string; readonly specifier: string; readonly kind: string }>();
  for (let index = 0; index < imports.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(imports, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw refuse('input');
    const row: unknown = descriptor.value;
    if (!row || typeof row !== 'object' || types.isProxy(row) || ![Object.prototype, null].includes(Object.getPrototypeOf(row))) throw refuse('input');
    const pathField = Object.getOwnPropertyDescriptor(row, 'path'), kindField = Object.getOwnPropertyDescriptor(row, 'kind');
    const externalField = Object.getOwnPropertyDescriptor(row, 'external');
    if (!pathField || !kindField || !Object.hasOwn(pathField, 'value') || !Object.hasOwn(kindField, 'value')
      || (externalField && !Object.hasOwn(externalField, 'value'))) throw refuse('input');
    const value = { path: pathField.value, kind: kindField.value, external: externalField?.value };
    if (typeof value.path !== 'string' || value.path.length > 32768 || /[\0\r\n]/u.test(value.path)
      || typeof value.kind !== 'string' || !kinds.has(value.kind) || (value.external !== undefined && typeof value.external !== 'boolean')) throw refuse('input');
    if (value.external === false || isBuiltin(value.path)) continue;
    let path: string;
    try {
      if (value.path.startsWith('file:')) {
        path = fileURLToPath(value.path);
        if (pathToFileURL(path).href !== value.path) throw refuse('specifier');
      } else path = value.path;
      if (!isAbsolute(path) || resolve(path) !== path) throw refuse('specifier');
    } catch { throw refuse('specifier'); }
    const key = JSON.stringify([value.path, value.kind]);
    selected.set(key, Object.freeze({ path, specifier: value.path, kind: value.kind }));
  }
  return selected;
}
export interface LocalDevExternalFileBaseline { readonly path: string; readonly realPath: string; readonly before: Identity; readonly digest: string; }
export interface LocalDevExternalBaseline {
  readonly tuple: string; readonly imports: readonly LocalDevExternalImport[]; readonly files: readonly LocalDevExternalFileBaseline[];
}
export interface LocalDevExternalReadPolicy { readonly allowedRoots: readonly string[]; readonly timeoutMs: number; }
type Row = LocalDevExternalFileBaseline;
const inside = (path: string, roots: readonly string[]) => roots.some(root => { const local = relative(root,path); return local !== '..' && !local.startsWith('../') && !isAbsolute(local); });
async function readPolicy(policy: LocalDevExternalReadPolicy) {
  if (!isCompilerProofDeadlineMs(policy.timeoutMs)
    || !Array.isArray(policy.allowedRoots) || !policy.allowedRoots.length || policy.allowedRoots.length > 16) throw refuse('input');
  const roots: string[] = [];
  for (const root of policy.allowedRoots) {
    if (typeof root !== 'string' || !isAbsolute(root) || resolve(root) !== root || root === parse(root).root || /[\0\r\n]/u.test(root)) throw refuse('root');
    if (await realpath(root) !== root || !(await stat(root)).isDirectory()) throw refuse('root');
    roots.push(root);
  }
  return Object.freeze({ roots:Object.freeze(roots),timeoutMs:policy.timeoutMs });
}
async function readMember(path: string, remaining: number, baseline?: Row, policy?: {readonly roots: readonly string[];readonly deadline: number},
  resolvedDirs?: Map<string, Promise<string>>, verifiedStat?: BigIntStats) {
  const current = () => { if (policy && performance.now() >= policy.deadline) throw refuse('timeout'); };
  const owned = (path: string) => { if (policy && !inside(path,policy.roots)) throw refuse('root'); };
  owned(path); current();
  try {
    let canonical: string, named: Stats, target: Stats, directFile = false;
    let directBigInt: BigIntStats | undefined;
    if (resolvedDirs) {
      const linkStat = await lstat(path, { bigint: true }); current();
      if (!linkStat.isSymbolicLink()) {
        const parent = dirname(path);
        let dirPromise = resolvedDirs.get(parent);
        if (!dirPromise) { dirPromise = realpath(parent); resolvedDirs.set(parent, dirPromise); }
        canonical = join(await dirPromise, basename(path)); current();
        if (baseline && verifiedStat && linkStat.isFile() && canonical === baseline.realPath
          && linkStat.nlink === 1n && (linkStat.mode & 0o022n) === 0n && sameBigInt(verifiedStat, linkStat)) {
          owned(canonical);
          return { row: baseline, bytes: undefined, verified: verifiedStat };
        }
        directBigInt = linkStat;
        named = await lstat(path); current(); target = named; directFile = true;
      } else {
        canonical = await realpath(path); current();
        named = await stat(path); current(); target = await lstat(canonical); current();
      }
    } else {
      canonical = await realpath(path); current();
      named = await stat(path); current(); target = await lstat(canonical); current();
    }
    owned(canonical);
    if (!named.isFile() || !target.isFile() || target.isSymbolicLink()) throw refuse('file-type');
    if (!Number.isSafeInteger(named.size) || named.size < 0 || named.size > maximumFileBytes || named.size > remaining) throw refuse('file-size');
    if (baseline && (canonical !== baseline.realPath || !same(named, baseline.before))) throw refuse('file-currentness');
    if (directBigInt && baseline && verifiedStat && directBigInt.nlink === 1n && (directBigInt.mode & 0o022n) === 0n && sameBigInt(verifiedStat, directBigInt)) {
      return { row: baseline, bytes: undefined, verified: verifiedStat };
    }
    const handle = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await handle.stat(); current(); if (!before.isFile() || !same(named, before)) throw refuse('file-currentness');
      const beforeBigInt = baseline ? await handle.stat({ bigint: true }) : undefined;
      current();
      const unchanged = baseline !== undefined && verifiedStat !== undefined && beforeBigInt !== undefined
        && beforeBigInt.nlink === 1n && (beforeBigInt.mode & 0o022n) === 0n && sameBigInt(verifiedStat, beforeBigInt);
      if (unchanged) {
        if (directFile) {
          const afterNamed = await lstat(path);
          if (afterNamed.isSymbolicLink() || !same(before, afterNamed)) throw refuse('file-currentness');
        } else if (!same(before, await stat(path)) || await realpath(path) !== canonical) {
          throw refuse('file-currentness');
        }
        current();
        return { row: baseline, bytes: undefined, verified: verifiedStat };
      }
      const hash = createHash('sha256'), chunks: Buffer[] = [];
      await visitArtifactCacheWire(before.size, maximumFileBytes,
        async (buffer, length) => { current(); const read = await handle.read(buffer,0,length,null); current(); return read.bytesRead; },
        chunk => { hash.update(chunk); if (!baseline) chunks.push(Buffer.from(chunk)); });
      if (!same(before, await handle.stat())) throw refuse('file-currentness');
      if (directFile) {
        const afterNamed = await lstat(path);
        if (afterNamed.isSymbolicLink() || !same(before, afterNamed)) throw refuse('file-currentness');
      } else if (!same(before, await stat(path)) || await realpath(path) !== canonical) {
        throw refuse('file-currentness');
      }
      current();
      const digest = hash.digest('hex');
      if (baseline && digest !== baseline.digest) throw refuse('file-digest');
      const verified = beforeBigInt && beforeBigInt.nlink === 1n && (beforeBigInt.mode & 0o022n) === 0n ? beforeBigInt : undefined;
      return { row: Object.freeze({ path, realPath: canonical, before:identity(before), digest }), bytes: baseline ? undefined : Buffer.concat(chunks), verified };
    } finally { await handle.close(); }
  } catch (cause) {
    if (cause instanceof Error && failures.has(cause)) throw cause;
    throw refuse('file-currentness');
  }
}

/** @internal Direct-output external file footprint, DATA ONLY. No import,
 * evaluation, loader installation, resolver replacement or authority grant.
 * Captured file identities are rechecked by stat AND SHA-256, even if metadata
 * is unchanged. Every baseline file remains checked when an import is removed.
 *
 * This deliberately does NOT qualify transitive Node execution: entry.js can
 * import child.js, CommonJS can require a cached/dynamic target, and a package
 * can read side inputs. A Node22 tuple is not a transitive resolution trace.
 * Do not wire this handle alone into the discovery closure's external bypass.
 * The private runtime owner now composes ORIGINAL cold transitive/load rows,
 * actual warm-load comparison and fresh Node resolution. That new process/loader
 * path still awaits focused selection. The cooperative read deadline is backed
 * by an independent fixed proof watchdog and existing owner-group retirement. */
export async function captureLocalDevExternalFootprint(imports: readonly LocalDevExternalImport[], suppliedPolicy?: LocalDevExternalReadPolicy,
  transitivePaths: readonly string[] = []) {
  const baseline = members(imports), tuple = localDevExternalNodeTuple(), session = new ArtifactWitnessSession();
  const policy = suppliedPolicy ? await readPolicy(suppliedPolicy) : undefined;
  const deadline = performance.now() + (policy?.timeoutMs ?? defaultCompilerProofDeadlineMs);
  const files = new Map<string, Row>(); let bytes = 0;
  const paths = new Set([...baseline.values()].map(row => row.path));
  if (transitivePaths.length > 4096) throw refuse('capacity');
  for (const path of transitivePaths) {
    if (!isAbsolute(path) || resolve(path) !== path || /[\0\r\n]/u.test(path)) throw refuse('input'); paths.add(path);
  }
  if (paths.size > 4096) throw refuse('capacity');
  for (const path of paths) {
    const value = await readMember(path,maximumBytes-bytes,undefined,policy ? {...policy,deadline} : undefined);
    if (!value.bytes) throw refuse('witness');
    bytes += value.row.before.size; files.set(path,value.row);
    session.file(path,value.bytes); session.link(path,value.row.realPath);
  }
  const snapshot = session.snapshot();
  if (await revalidateArtifactFileWitnesses(snapshot)) throw refuse('witness');
  if (localDevExternalNodeTuple() !== tuple) throw refuse('environment');
  const captured = Object.freeze({ tuple,imports:Object.freeze([...baseline.values()].map(row=>Object.freeze({path:row.specifier,kind:row.kind,external:true}))),files:Object.freeze([...files.values()]) });
  return owner(captured,suppliedPolicy,!!policy);
}

/** Reopen ORIGINAL cold rows. Never replace their hashes/stat identities with
 * current warm bytes. Only the joined cold result can supply the production DTO. */
export async function openLocalDevExternalFootprint(baseline: LocalDevExternalBaseline, policy: LocalDevExternalReadPolicy) {
  await readPolicy(policy); return owner(baseline,policy,true);
}
function owner(captured: LocalDevExternalBaseline, suppliedPolicy: LocalDevExternalReadPolicy | undefined, transferable: boolean) {
  const baseline = members(captured.imports), files = captured.files, tuple = captured.tuple;
  const bytes = files.reduce((sum,row)=>sum+row.before.size,0);
  if (files.length > 4096 || bytes > maximumBytes) throw refuse('capacity');
  let state: 'open' | 'closing' | 'closed' = 'open', failure: Error | undefined;
  let pending: Promise<void> | undefined, closing: Promise<void> | undefined, checks = 0;
  const verifiedStats = new Map<number, BigIntStats>();
  return Object.freeze({
    assertCurrent(imports: readonly LocalDevExternalImport[], editedImports?: readonly LocalDevExternalImport[]): Promise<void> {
      if (state !== 'open') return Promise.reject(refuse('closed'));
      if (failure) return Promise.reject(failure);
      if (pending) return Promise.reject(refuse('busy'));
      if (checks >= maximumChecks) return Promise.reject(refuse('capacity'));
      const run = (async () => {
        for (const table of editedImports === undefined ? [imports] : [imports, editedImports]) {
          for (const key of members(table).keys()) if (!baseline.has(key)) throw refuse('new-external');
        }
        const policy = suppliedPolicy ? await readPolicy(suppliedPolicy) : undefined;
        const deadline = performance.now() + (policy?.timeoutMs ?? defaultCompilerProofDeadlineMs);
        if (localDevExternalNodeTuple() !== tuple) throw refuse('environment');
        checks++;
        const readPolicyWithDeadline = policy ? { ...policy, deadline } : undefined;
        const resolvedDirs = new Map<string, Promise<string>>();
        const nextVerified = new Map<number, BigIntStats>();
        await joinCompilerExecutionFileProofs(files.length, async (index) => {
          const row = files[index];
          if (!row) throw refuse('witness');
          const result = await readMember(row.path, maximumBytes, row, readPolicyWithDeadline, resolvedDirs, verifiedStats.get(index));
          if (result.verified) nextVerified.set(index, result.verified);
        });
        for (const [dir, expected] of resolvedDirs) {
          if (readPolicyWithDeadline && performance.now() >= readPolicyWithDeadline.deadline) throw refuse('timeout');
          if (await realpath(dir) !== await expected) throw refuse('file-currentness');
        }
        if (localDevExternalNodeTuple() !== tuple) throw refuse('environment');
        if (state !== 'open') throw refuse('closed');
        verifiedStats.clear();
        for (const [index, stamp] of nextVerified) verifiedStats.set(index, stamp);
      })();
      const accepted = run.catch(cause => {
        failure ??= cause instanceof Error && failures.has(cause) ? cause : refuse('witness'); throw failure;
      }).finally(() => { pending = undefined; });
      pending = accepted; return accepted;
    },
    coldSnapshot(): LocalDevExternalBaseline {
      if (!transferable || state !== 'open' || failure || pending) throw refuse('input');
      return captured;
    },
    observation() { return Object.freeze({ executionClosureQualified: false as const,state,entries:baseline.size,files:files.length,
      bytes,checks,busy:pending!==undefined,checkpointRequired:failure!==undefined,maximumChecks,maximumEntries,maximumFileBytes,maximumBytes }); },
    close(): Promise<void> {
      if (closing) return closing;
      state='closing';closing=(async()=>{await pending?.catch(()=>{});state='closed';})();return closing;
    },
  });
}
