import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { visitArtifactCacheWire } from '../bundling/artifact-cache-wire.js';
import { createCompilerExecutionOpenGate } from '../bundling/compiler-execution-file-proof-pool.js';
import { isLocalDevBodySourceCandidate, maximumLocalDevModuleBytes, type LocalDevBodySourceCandidate } from './local-dev-body-source-tracker.js';

type Check = 'candidate' | 'path' | 'file-stat' | 'file-absent' | 'file-type' | 'file-size' | 'file-open' | 'file-read' | 'file-currentness' | 'file-digest' | 'file-text';
const failures = new WeakSet<Error>();
const refuse = (check: Check) => {
  const cause = new Error(`LOCAL_DEV_BODY_MODULE_CHECKPOINT_REQUIRED check=${check}`); failures.add(cause); return cause;
};
const same = (a: BigIntStats, b: BigIntStats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid
  && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size
  && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.birthtimeNs === b.birthtimeNs;
type Identity = Readonly<{ realPath: string; device: number; inode: number }>;
const verified = new WeakMap<Identity, { path: string; digest: string; stat: BigIntStats }>();
const openGate = createCompilerExecutionOpenGate(8);

/** @internal Bounded raw-byte/named-file observation of the one authored module
 * already inspected by the private tracker. Reuses the maintained descriptor
 * chunk/growth-probe reader. No module import/evaluation, mutation, file-custody
 * or full source-closure/resolver/authority receipt. A private isolated owner
 * deadline still bounds host filesystem stalls; this byte cap is not a timer. */
export async function observeLocalDevBodyModuleCurrent(
  candidate: LocalDevBodySourceCandidate,
  previous?: Identity,
): Promise<Readonly<{ realPath: string; device: number; inode: number }>> {
  if (!isLocalDevBodySourceCandidate(candidate)) throw refuse('candidate');
  return (await readModule(candidate.sourceName, candidate.nextSourceDigest, false, previous)).identity;
}

/** @internal Fixed compiler boot uses the same bounded descriptor observation
 * for its parent-selected baseline module. This returns file identity only;
 * graph/source-closure reproof is still required around baseline emission. */
export async function observeLocalDevBodyModuleBaseline(path: string, sourceDigest: string, previous?: Identity) {
  if (!/^sha256:[a-f0-9]{64}$/u.test(sourceDigest)) throw refuse('candidate');
  return (await readModule(path, sourceDigest, false, previous)).identity;
}

/** @internal Read the selected authored baseline once using the SAME bounded
 * descriptor/growth/currentness checks. Data only; never import/evaluate it or
 * treat these bytes as a selected graph, credential or execution grant. */
export async function captureLocalDevBodyModuleBaseline(path: string) {
  const result = await readModule(path,undefined,true);
  if (result.source === undefined) throw refuse('file-text');
  return Object.freeze({ ...result.identity,source:result.source,sourceDigest:result.digest });
}

/** Return only the digest and file witness for an already selected source input. */
export async function observeLocalDevModuleDigest(path: string, previous?: Identity, canonicalPath = true) {
  return readModule(path, undefined, false, previous, canonicalPath);
}

async function readModule(path: string, sourceDigest: string | undefined, capture: boolean, previous?: Identity, canonicalPath = false) {
  if (!isAbsolute(path) || resolve(path) !== path) throw refuse('path');
  let check: Check = 'file-stat';
  try {
    const named = await lstat(path, { bigint: true });
    if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1n) throw refuse('file-type');
    if (named.size < 0n || named.size > BigInt(maximumLocalDevModuleBytes)) throw refuse('file-size');
    check = 'file-currentness'; const canonical = await realpath(path);
    if (canonicalPath && canonical !== path) throw refuse('file-currentness');
    const retained = previous && verified.get(previous);
    if (!capture && retained && retained.path === path && (sourceDigest === undefined || retained.digest === sourceDigest)
      && previous?.realPath === canonical && (named.mode & 0o022n) === 0n && same(retained.stat, named)) {
      return Object.freeze({ identity: previous, digest: retained.digest, source: undefined });
    }
    check = 'file-open';
    return await openGate(async () => {
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        check = 'file-currentness'; const before = await handle.stat({ bigint: true });
        if (!same(named, before) || (canonicalPath && await realpath(path) !== path)) throw refuse(check);
        const chunks: Buffer[] = [];
        let digest: string;
        if (retained && retained.path === path && (sourceDigest === undefined || retained.digest === sourceDigest)
          && previous?.realPath === canonical && same(retained.stat, before)) {
          digest = retained.digest;
        } else {
          check = 'file-read';
          const hash = createHash('sha256');
          await visitArtifactCacheWire(Number(before.size), maximumLocalDevModuleBytes,
            async (buffer, length) => (await handle.read(buffer, 0, length, null)).bytesRead, chunk => { hash.update(chunk); if (capture) chunks.push(Buffer.from(chunk)); });
          digest = `sha256:${hash.digest('hex')}`;
        }
        check = 'file-currentness';
        if (!same(before, await handle.stat({ bigint: true })) || !same(before, await lstat(path, { bigint: true })) || await realpath(path) !== canonical) throw refuse(check);
        if (sourceDigest !== undefined && digest !== sourceDigest) throw refuse('file-digest');
        let source: string | undefined;
        if (capture) { check = 'file-text'; source = new TextDecoder('utf-8',{ fatal:true,ignoreBOM:true }).decode(Buffer.concat(chunks)); }
        const identity = Object.freeze({ realPath: canonical, device: Number(before.dev), inode: Number(before.ino) });
        verified.set(identity, { path, digest, stat: before });
        return Object.freeze({ identity, digest, source });
      } finally { await handle.close(); }
    });
  } catch (cause) {
    if (cause instanceof Error && failures.has(cause)) throw cause;
    const absent = check === 'file-stat' && cause !== null && typeof cause === 'object' && Object.getOwnPropertyDescriptor(cause, 'code')?.value === 'ENOENT';
    throw refuse(absent ? 'file-absent' : check);
  }
}
