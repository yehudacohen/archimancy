// Test-local correlation only. This is NOT a host claim or process authority;
// the external bounded gate runner owns the real host claim through child join.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
const failure = () => new Error('NEUTRAL_COMPONENT_CLAIM_REQUIRED');
export function prepareNeutralCompilerClaim(root: string): () => void {
  const directory = lstatSync(root);
  if (!isAbsolute(root) || !basename(root).startsWith('archimancy-neutral-qualified-compiler-')
    || !directory.isDirectory() || directory.isSymbolicLink() || (directory.mode & 0o777) !== 0o700
    || directory.uid !== process.geteuid?.() || realpathSync(root) !== root) throw failure();
  const path = join(root,'compiler-component-claim.json');
  const bytes = JSON.stringify({ scope:'neutral-component-only',token:randomBytes(32).toString('hex') })+'\n';
  writeFileSync(path,bytes,{ mode:0o600,flag:'wx' });
  return () => {
    let fd: number | undefined;
    try {
      fd = openSync(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const before = fstatSync(fd,{ bigint:true });
      if (!before.isFile() || (before.mode & 0o777n) !== 0o600n || before.nlink !== 1n
        || before.uid !== BigInt(process.geteuid?.() ?? -1) || before.size !== BigInt(Buffer.byteLength(bytes))) throw failure();
      const current = readFileSync(fd,'utf8'),after = fstatSync(fd,{ bigint:true });
      if (current !== bytes || before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
        || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw failure();
    } catch { throw failure(); } finally { if (fd !== undefined) closeSync(fd); }
  };
}

/** Read-only injected gate correlation; paths/owner are NEVER supplier literals.
 * The external runner supplies its actual claim/state and still owns the lease.
 * Unit tests supply only self-written neutral files. A point match is no new
 * host authority, continuous lease, deadline or process-retirement receipt. */
export function assertInjectedCompilerGateClaim(claimPath: string | undefined, statePath: string | undefined): void {
  const read = (path: string | undefined): unknown => {
    if (!path || !isAbsolute(path)) throw failure();
    let fd: number | undefined;
    try {
      fd = openSync(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const before = fstatSync(fd,{ bigint:true });
      if (!before.isFile() || before.nlink !== 1n || before.size < 2n || before.size > 65536n
        || (before.mode & 0o022n) !== 0n || before.uid !== BigInt(process.geteuid?.() ?? -1)) throw failure();
      const text = readFileSync(fd,'utf8'),after = fstatSync(fd,{ bigint:true }),named = lstatSync(path,{ bigint:true });
      if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs
        || before.ctimeNs !== after.ctimeNs || named.isSymbolicLink() || named.dev !== after.dev || named.ino !== after.ino) throw failure();
      return JSON.parse(text);
    } finally { if (fd !== undefined) closeSync(fd); }
  };
  try {
    const proof = read(claimPath),state = read(statePath);
    if (!proof || typeof proof !== 'object' || !state || typeof state !== 'object') throw failure();
    const owner = Reflect.get(proof,'owner'),claimId = Reflect.get(proof,'claimId'),active = Reflect.get(state,'active');
    if (typeof owner !== 'string' || owner.length < 1 || owner.length > 128 || typeof claimId !== 'string' || claimId.length < 1 || claimId.length > 128
      || !active || typeof active !== 'object' || Reflect.get(active,'owner') !== owner || Reflect.get(active,'claimId') !== claimId) throw failure();
  } catch { throw failure(); }
}
