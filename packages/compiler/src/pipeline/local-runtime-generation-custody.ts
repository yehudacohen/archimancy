import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, type Dir, type Stats } from 'node:fs';
import { link, lstat, mkdir, open, opendir, realpath, rename, rmdir, statfs, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { inspect, promisify } from 'node:util';
import { observeLocalRuntimeGenerationFiles, type LocalRuntimeGenerationFileInventory, type LocalRuntimeGenerationInventoryPolicy,
  snapshotLocalRuntimeGenerationInventoryPolicy } from './local-runtime-generation-inventory.js';

/**
 * @internal Durable post-run custody for compiled runtime generations.
 *
 * The existing generation inventory and retention records are process-local: after
 * a run exits nothing records what a `runtime/<key>-<uuid>` directory is, whether
 * its roles are closed, or whether it may be removed. This module adds exactly
 * that record and a conservative lifecycle (retire -> quarantine -> delete), and
 * nothing else. It issues no launch, pin, reuse or selected-plan authority.
 *
 * Authority model:
 * - A custody record is DATA about one generation directory. It never authorizes
 *   an operation by itself. Every transition re-observes the directory with the
 *   existing bounded inventory visitor and requires the recorded exact members.
 * - Records live OUTSIDE the generation directory (`runtime-custody/`), because a
 *   file inside would change that generation's inventory digest.
 * - Closing roles is a named owner declaration, never inferred from age.
 * - Removal unlinks exactly the recorded files and removes exactly the recorded
 *   directories. There is no recursive removal, and unknown members stop it.
 * - Nonempty generations (including apparently public output, private
 *   configuration, source, diagnostics and authority material) can be recorded
 *   and retired as DATA, but are never moved or deleted by this module.
 */

const invalid = (code: string, cause?: unknown) => {
  const message = `LOCAL_RUNTIME_GENERATION_CUSTODY_${code}`;
  const error = new Error(message, cause === undefined ? undefined : { cause });
  // Ordinary Node inspection/Console must not walk the owner-private cause or
  // hidden publication context. Explicit property access, disabled customInspect
  // and nonstandard serializers remain PRIVATE operations, not a secrecy barrier.
  Object.defineProperty(error, inspect.custom, { value: () => `Error: ${message}` });
  return error;
};
const errno = (cause: unknown): unknown => (typeof cause === 'object' && cause !== null ? Reflect.get(cause, 'code') : undefined);
const ownUid = () => process.geteuid?.() ?? process.getuid?.();
const NAME = /^[a-f0-9]{64}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const API_VERSION = 'archimancy.localRuntimeGenerationCustody/v1alpha2';
const LEGACY_API_VERSION = 'archimancy.localRuntimeGenerationCustody/v1alpha1';
const MAXIMUM_RECORD_BYTES = 4 * 1024 * 1024;

export type LocalRuntimeGenerationCustodyState = 'recorded' | 'retired' | 'quarantined' | 'deleting' | 'deleted';
interface Transition { readonly state: LocalRuntimeGenerationCustodyState; readonly at: string; readonly by?: string }
export interface LocalRuntimeGenerationCustodyRecovery {
  /** Bytes allocated by the removed files (blocks x 512), measured before removal. */
  readonly allocatedBytes: number;
  readonly logicalBytes: number;
  /** Volume free bytes sampled immediately before and after. Descriptive only:
   * other writers, APFS clones and purgeable space make this delta approximate. */
  readonly freeBytesBefore: number;
  readonly freeBytesAfter: number;
}
export interface LocalRuntimeGenerationCustodyRecord {
  readonly apiVersion: typeof API_VERSION;
  readonly name: string;
  /** `created`: recorded from the owner's retained generation. `legacy-observed`:
   * an older directory with no creation-time record; only observed facts. */
  readonly origin: 'created' | 'legacy-observed';
  readonly recordedAt: string;
  readonly recordedBy: string;
  readonly inventory: {
    readonly digest: string;
    readonly logicalBytes: number;
    readonly heldMaterial: boolean;
    readonly directories: LocalRuntimeGenerationFileInventory['directories'];
    readonly files: LocalRuntimeGenerationFileInventory['files'];
  };
  readonly state: LocalRuntimeGenerationCustodyState;
  readonly history: readonly Transition[];
  readonly closedRoles?: { readonly by: string; readonly at: string };
  readonly recovery?: LocalRuntimeGenerationCustodyRecovery;
}

/** Point-in-time use check. Implementations must fail closed (throw) when they
 * cannot decide; returning false means "no use observed now", not a lease. */
export interface LocalRuntimeGenerationLiveUseProbe { inUse(directory: string): Promise<boolean> }
export const MINIMUM_DELETE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
export interface LocalRuntimeGenerationCustodyDependencies {
  readonly inventory: LocalRuntimeGenerationInventoryPolicy;
  readonly probe: LocalRuntimeGenerationLiveUseProbe;
  readonly now?: () => number;
}

const run = promisify(execFile);
/** Default probe. `lsof +D` sees open files, cwd and mappings, but NOT a running
 * process that already loaded its modules and closed them, so command lines that
 * mention the directory or the generation name are also treated as use. Anything
 * unexpected (missing tool, timeout, odd exit) throws rather than answering "free". */
/** Pure interpretation of a completed lsof observation, not an owner/lease proof.
 * Positive use stays held even if the scan was partial. Only the exact ordinary
 * exit-1/no-output/no-error shape can be called a no-match. */
export function classifyLocalRuntimeGenerationLsofObservation(stdout: unknown, stderr: unknown,
  exitCode: unknown, exitedNormally: boolean): 'in-use' | 'no-match' | 'undecided' {
  if (typeof stdout === 'string' && /^p[1-9][0-9]*$/mu.test(stdout)) return 'in-use';
  if (exitedNormally && exitCode === 1 && typeof stdout === 'string' && stdout.trim() === ''
    && typeof stderr === 'string' && stderr.trim() === '') return 'no-match';
  return 'undecided';
}
interface LocalRuntimeGenerationProbeCommand {
  (command: 'lsof' | 'ps', args: string[], options: { timeout: number; maxBuffer: number }): Promise<{ stdout: string | Buffer; stderr: string | Buffer }>;
}
/** @internal Same probe body with an inert command seam for bounded controls.
 * The maintained default below always uses the actual execFile implementation. */
export function createLocalRuntimeGenerationLiveUseProbe(runCommand: LocalRuntimeGenerationProbeCommand): LocalRuntimeGenerationLiveUseProbe {
  return Object.freeze({
    async inUse(directory: string): Promise<boolean> {
      const name = basename(directory);
      let observation: ReturnType<typeof classifyLocalRuntimeGenerationLsofObservation>, originalFailure: unknown;
      try {
        const { stdout, stderr } = await runCommand('lsof', ['-nP', '-Fp', '+D', directory], { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
        observation = classifyLocalRuntimeGenerationLsofObservation(stdout, stderr, 0, true);
      } catch (cause) {
        originalFailure = cause;
        const field = (key: string) => cause && typeof cause === 'object' ? Reflect.get(cause, key) : undefined;
        observation = classifyLocalRuntimeGenerationLsofObservation(field('stdout'), field('stderr'), field('code'),
          field('killed') === false && field('signal') === null);
      }
      if (observation === 'in-use') return true;
      if (observation !== 'no-match') throw invalid('LIVE_USE_UNDECIDED', originalFailure);
      let listing: string;
      try {
        const { stdout, stderr } = await runCommand('ps', ['-axo', 'pid=,command='], { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
        if (typeof stdout !== 'string' || stdout.trim() === '' || typeof stderr !== 'string' || stderr.trim() !== '') throw invalid('LIVE_USE_UNDECIDED');
        listing = stdout;
      } catch (cause) { throw invalid('LIVE_USE_UNDECIDED', cause); }
      return listing.split('\n').some(line => line.includes(name) || line.includes(directory));
    },
  });
}
export const lsofAndProcessListLiveUseProbe = createLocalRuntimeGenerationLiveUseProbe(
  (command, args, options) => run(command, args, options));

async function privateDirectory(path: string): Promise<Stats> {
  if (!isAbsolute(path) || resolve(path) !== path || path === dirname(path) || /[\r\n\0]/u.test(path) || ownUid() === undefined) throw invalid('ROOT_INVALID');
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== ownUid() || (info.mode & 0o777) !== 0o700 || await realpath(path) !== path) throw invalid('ROOT_INVALID');
    return info;
  } catch (cause) {
    if (cause instanceof Error && cause.message.startsWith('LOCAL_RUNTIME_GENERATION_CUSTODY_')) throw cause;
    throw invalid('ROOT_INVALID', cause);
  }
}
const exists = async (path: string) => { try { await lstat(path); return true; } catch (cause) { if (errno(cause) === 'ENOENT') return false; throw cause; } };
const locations = (root: string, name: string) => ({
  runtime: join(root, 'runtime', name), quarantine: join(root, 'runtime-quarantine', name),
  custodyDirectory: join(root, 'runtime-custody'), record: join(root, 'runtime-custody', `${name}.json`),
});
const checkName = (name: string) => { if (!NAME.test(name)) throw invalid('NAME_INVALID'); };
const clock = (deps: Pick<LocalRuntimeGenerationCustodyDependencies, 'now'>): number => {
  const value = (deps.now ?? Date.now)();
  if (!Number.isSafeInteger(value) || value < 0 || !Number.isFinite(new Date(value).getTime())) throw invalid('CLOCK_INVALID');
  return value;
};
const iso = (deps: Pick<LocalRuntimeGenerationCustodyDependencies, 'now'>) => new Date(clock(deps)).toISOString();
// An inventory proves membership/current bytes, not privacy or reproducibility.
// No original producer role classifier is wired here: only a completely empty
// generation has no unclassified member. Hold every nonempty generation, including
// source, debug capsules, memory files and innocuously named embedded config.
const hasHeldMaterial = (inventory: Pick<LocalRuntimeGenerationFileInventory, 'files' | 'directories' | 'logicalBytes'>) =>
  inventory.logicalBytes !== 0 || inventory.files.length !== 0 || inventory.directories.some(entry => entry.path !== '');
const safeMember = (path: string) => path !== '' && !path.startsWith('/') && !/[\\\r\n\0]/u.test(path) && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');

function parseRecord(text: string, name: string): LocalRuntimeGenerationCustodyRecord {
  const fail = () => invalid('RECORD_INVALID');
  let value: unknown;
  try { value = JSON.parse(text); } catch (cause) { throw invalid('RECORD_INVALID', cause); }
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const object = (v: unknown): Record<string, unknown> => { if (!isRecord(v)) throw fail(); return v; };
  const exact = (v: Record<string, unknown>, required: string[], optional: string[] = []) => {
    const keys = Object.keys(v);
    if (required.some(key => !keys.includes(key)) || keys.some(key => !required.includes(key) && !optional.includes(key))) throw fail();
  };
  const str = (v: unknown) => { if (typeof v !== 'string' || v === '' || /[\r\n\0]/u.test(v)) throw fail(); return v; };
  const int = (v: unknown) => { if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw fail(); return v; };
  const record = object(value);
  exact(record, ['apiVersion', 'name', 'origin', 'recordedAt', 'recordedBy', 'inventory', 'state', 'history'], ['closedRoles', 'recovery']);
  const states = ['recorded', 'retired', 'quarantined', 'deleting', 'deleted'];
  if (![API_VERSION, LEGACY_API_VERSION].includes(String(record.apiVersion)) || record.name !== name || !['created', 'legacy-observed'].includes(str(record.origin))
    || !states.includes(str(record.state))) throw fail();
  const inventory = object(record.inventory);
  const marker = record.apiVersion === LEGACY_API_VERSION && Object.hasOwn(inventory, 'privateMaterial') ? 'privateMaterial' : 'heldMaterial';
  exact(inventory, ['digest', 'logicalBytes', marker, 'directories', 'files']);
  if (!/^sha256:[a-f0-9]{64}$/u.test(str(inventory.digest)) || typeof inventory[marker] !== 'boolean'
    || !Array.isArray(inventory.directories) || !Array.isArray(inventory.files)) throw fail();
  int(inventory.logicalBytes);
  for (const entry of inventory.directories) { const d = object(entry); exact(d, ['path', 'mode']); int(d.mode); if (d.path !== '' && !safeMember(str(d.path))) throw fail(); }
  for (const entry of inventory.files) {
    const f = object(entry); exact(f, ['path', 'mode', 'bytes', 'digest']); int(f.mode); int(f.bytes);
    if (!safeMember(str(f.path)) || !/^sha256:[a-f0-9]{64}$/u.test(str(f.digest))) throw fail();
  }
  const time = (v: unknown) => {
    const text = str(v), milliseconds = Date.parse(text);
    if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== text) throw fail();
    return milliseconds;
  };
  let previous = time(record.recordedAt);
  if (!Array.isArray(record.history) || record.history.length === 0) throw fail();
  for (const entry of record.history) {
    const t = object(entry); exact(t, ['state', 'at'], ['by']);
    const at = time(t.at);
    if (!states.includes(str(t.state)) || at < previous) throw fail();
    if (t.by !== undefined) str(t.by);
    previous = at;
  }
  if (object(record.history[record.history.length - 1]).state !== record.state) throw fail();
  if (record.closedRoles !== undefined) { const c = object(record.closedRoles); exact(c, ['by', 'at']); str(c.by); time(c.at); }
  if (record.recovery !== undefined) {
    const r = object(record.recovery); exact(r, ['allocatedBytes', 'logicalBytes', 'freeBytesBefore', 'freeBytesAfter']);
    for (const key of Object.keys(r)) int(r[key]);
  }
  str(record.recordedAt); str(record.recordedBy);
  // Old records remain unchanged on disk. Reading normalizes the DATA version,
  // retaining every original field/history and conservatively holding old false
  // privacy markers. A later explicit transition writes the new version.
  const normalized = { ...record, apiVersion: API_VERSION, inventory: {
    digest: inventory.digest, logicalBytes: inventory.logicalBytes, heldMaterial: inventory[marker] === true
      || record.apiVersion === LEGACY_API_VERSION || inventory.logicalBytes !== 0
      || inventory.files.length !== 0 || inventory.directories.some(entry => object(entry).path !== ''),
    files: inventory.files, directories: inventory.directories,
  } };
  // typecast: every field and nested member was validated above; JSON.parse yields untyped data.
  return normalized as unknown as LocalRuntimeGenerationCustodyRecord;
}

async function writeRecord(root: string, record: LocalRuntimeGenerationCustodyRecord, exclusive = false): Promise<void> {
  const bytes = Buffer.from(JSON.stringify(record) + '\n');
  if (bytes.length > MAXIMUM_RECORD_BYTES) throw invalid('RECORD_CAPACITY');
  parseRecord(bytes.toString('utf8'), record.name);
  const where = locations(root, record.name);
  try { await mkdir(where.custodyDirectory, { mode: 0o700 }); } catch (cause) { if (errno(cause) !== 'EEXIST') throw cause; }
  await privateDirectory(where.custodyDirectory);
  const temporary = join(where.custodyDirectory, `.${record.name}.${randomUUID()}.tmp`);
  const handle = await open(temporary, 'wx', 0o600);
  let written: Stats | undefined;
  try { await handle.writeFile(bytes); await handle.sync(); written = await handle.stat(); } finally { await handle.close(); }
  if (!written) throw invalid('RECORD_WRITE_UNRESOLVED');
  // Initial publication cannot replace another original record after the exists
  // check. Failed/partial temporary records are preserved, never silently cleaned.
  if (exclusive) {
    try { await link(temporary, where.record); }
    catch (cause) { if (errno(cause) === 'EEXIST') throw invalid('RECORD_EXISTS'); throw cause; }
    try { await unlink(temporary); }
    catch (cause) {
      const failure = invalid('RECORD_PUBLICATION_UNRESOLVED', cause);
      // Owner-private diagnostic context only. Neither message nor code-only
      // warnings expose these paths, digests, original error or descriptor facts.
      // Successful link is known; current path identities have NOT been re-proved.
      Object.defineProperty(failure, 'privatePublication', { value: Object.freeze({
        phase: 'temporary-name-retirement', finalLinkCreated: true,
        generation: record.name, temporaryPath: temporary, recordPath: where.record,
        issuedContentDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
        writtenIdentity: Object.freeze({ dev: written.dev, ino: written.ino, uid: written.uid,
          mode: written.mode, nlink: written.nlink, bytes: written.size, mtimeMs: written.mtimeMs, ctimeMs: written.ctimeMs }),
        currentPathsProved: false,
      }), enumerable: false });
      throw failure;
    }
  } else await rename(temporary, where.record);
}

/** Read and strictly validate one record. A record is data, not authority. */
export async function readLocalRuntimeGenerationCustody(root: string, name: string): Promise<LocalRuntimeGenerationCustodyRecord> {
  checkName(name); await privateDirectory(root);
  try {
    await privateDirectory(locations(root, name).custodyDirectory);
    const path = locations(root, name).record;
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await handle.stat();
      const valid = (s: Stats) => s.isFile() && s.uid === ownUid() && s.nlink === 1 && (s.mode & 0o777) === 0o600;
      if (!valid(before)) throw invalid('RECORD_UNREADABLE');
      if (before.size > MAXIMUM_RECORD_BYTES) throw invalid('RECORD_CAPACITY');
      const bytes = Buffer.alloc(MAXIMUM_RECORD_BYTES + 1);
      let length = 0;
      while (length < bytes.length) {
        const read = await handle.read(bytes, length, bytes.length - length, length);
        if (read.bytesRead === 0) break;
        length += read.bytesRead;
      }
      if (length > MAXIMUM_RECORD_BYTES) throw invalid('RECORD_CAPACITY');
      const after = await handle.stat(), named = await lstat(path);
      const stable = (s: Stats) => valid(s) && s.dev === before.dev && s.ino === before.ino
        && s.size === before.size && s.mtimeMs === before.mtimeMs && s.ctimeMs === before.ctimeMs;
      if (!stable(after) || !stable(named) || named.isSymbolicLink() || length !== before.size || await realpath(path) !== path) throw invalid('RECORD_UNREADABLE');
      return parseRecord(bytes.subarray(0, length).toString('utf8'), name);
    } finally { await handle.close(); }
  }
  catch (cause) {
    if (cause instanceof Error && cause.message.startsWith('LOCAL_RUNTIME_GENERATION_CUSTODY_')) throw cause;
    throw invalid(errno(cause) === 'ENOENT' ? 'RECORD_MISSING' : 'RECORD_UNREADABLE', cause);
  }
}

/** After deletion the per-member lists have no further use; keep digest and totals so records stay small. */
const compact = (record: LocalRuntimeGenerationCustodyRecord): LocalRuntimeGenerationCustodyRecord['inventory'] =>
  ({ digest: record.inventory.digest, logicalBytes: record.inventory.logicalBytes, heldMaterial: record.inventory.heldMaterial, directories: [], files: [] });
const advance = (record: LocalRuntimeGenerationCustodyRecord, state: LocalRuntimeGenerationCustodyState, deps: LocalRuntimeGenerationCustodyDependencies,
  extra: Partial<Pick<LocalRuntimeGenerationCustodyRecord, 'closedRoles' | 'recovery' | 'inventory'>> = {}, by?: string): LocalRuntimeGenerationCustodyRecord => {
  const at = iso(deps), previous = record.history[record.history.length - 1];
  if (!previous || Date.parse(at) < Date.parse(previous.at)) throw invalid('CLOCK_INVALID');
  return Object.freeze({ ...record, ...extra, state, history: [...record.history, { state, at, ...(by ? { by } : {}) }] });
};

const initialRecord = (origin: LocalRuntimeGenerationCustodyRecord['origin'], name: string, at: string, by: string,
  inventory: LocalRuntimeGenerationFileInventory): LocalRuntimeGenerationCustodyRecord => {
  const history: readonly Transition[] = [{ state: 'recorded', at, by }];
  return Object.freeze({ apiVersion: API_VERSION, name, origin, recordedAt: at, recordedBy: by,
    inventory: { digest: inventory.digest, logicalBytes: inventory.logicalBytes, heldMaterial: hasHeldMaterial(inventory),
      directories: inventory.directories, files: inventory.files },
    state: 'recorded', history });
};

/** Record a generation at creation from the owner's retained inventory. The
 * inventory comes from the existing completed-generation capture, so the record
 * states exactly the members the original writer produced. */
export async function recordLocalRuntimeGenerationCustody(root: string, directory: string, inventory: LocalRuntimeGenerationFileInventory,
  recordedBy: string, deps: Pick<LocalRuntimeGenerationCustodyDependencies, 'now'> = {}): Promise<LocalRuntimeGenerationCustodyRecord> {
  await privateDirectory(root);
  const name = basename(directory); checkName(name);
  if (directory !== locations(root, name).runtime || typeof recordedBy !== 'string' || recordedBy === '' || /[\r\n\0]/u.test(recordedBy)) throw invalid('RECORD_REQUEST_INVALID');
  const record = initialRecord('created', name, iso(deps), recordedBy, inventory);
  if (await exists(locations(root, name).record)) throw invalid('RECORD_EXISTS');
  await writeRecord(root, record, true); return record;
}

/** Record an OLDER directory that has no creation-time record, from observed facts
 * only. Observation proves current content, not provenance; `origin` says so. */
export async function observeLegacyLocalRuntimeGenerationCustody(root: string, name: string, observedBy: string,
  deps: LocalRuntimeGenerationCustodyDependencies): Promise<LocalRuntimeGenerationCustodyRecord> {
  checkName(name); await privateDirectory(root);
  if (typeof observedBy !== 'string' || observedBy === '' || /[\r\n\0]/u.test(observedBy)) throw invalid('RECORD_REQUEST_INVALID');
  const where = locations(root, name);
  if (await exists(where.record)) throw invalid('RECORD_EXISTS');
  const inventory = await observeLocalRuntimeGenerationFiles(where.runtime, snapshotLocalRuntimeGenerationInventoryPolicy(deps.inventory));
  const record = initialRecord('legacy-observed', name, iso(deps), observedBy, inventory);
  await writeRecord(root, record, true); return record;
}

type Place = 'runtime' | 'quarantine';
/** Exactly one location must hold the directory; both or neither is refused. */
async function place(root: string, name: string): Promise<Place> {
  const where = locations(root, name);
  const [inRuntime, inQuarantine] = [await exists(where.runtime), await exists(where.quarantine)];
  if (inRuntime === inQuarantine) throw invalid(inRuntime ? 'LOCATION_AMBIGUOUS' : 'DIRECTORY_MISSING');
  return inRuntime ? 'runtime' : 'quarantine';
}
const directoryOf = (root: string, name: string, where: Place) => locations(root, name)[where];

/** Recorded exact members are required; partial removal (`deleting`) may only have fewer. */
async function assertMatchesRecord(record: LocalRuntimeGenerationCustodyRecord, directory: string, deps: LocalRuntimeGenerationCustodyDependencies, allowRemoved: boolean) {
  const now = await observeLocalRuntimeGenerationFiles(directory, snapshotLocalRuntimeGenerationInventoryPolicy(deps.inventory)).catch(cause => { throw invalid('CONTENT_UNPROVEN', cause); });
  if (!allowRemoved) { if (now.digest !== record.inventory.digest) throw invalid('CONTENT_CHANGED'); return; }
  const files = new Map(record.inventory.files.map(file => [file.path, file]));
  const directories = new Map(record.inventory.directories.map(entry => [entry.path, entry]));
  for (const file of now.files) { const was = files.get(file.path); if (!was || was.digest !== file.digest || was.bytes !== file.bytes || was.mode !== file.mode) throw invalid('CONTENT_CHANGED'); }
  for (const entry of now.directories) { const was = directories.get(entry.path); if (!was || was.mode !== entry.mode) throw invalid('CONTENT_CHANGED'); }
}
async function assertNoLiveUse(directory: string, deps: LocalRuntimeGenerationCustodyDependencies) {
  if (await deps.probe.inUse(directory)) throw invalid('IN_USE');
}

/** Retirement additionally needs the real owner's authority decision. There is deliberately no default: without a
 * caller that can establish who may close this run's roles, retirement refuses. */
export interface LocalRuntimeGenerationRetireDependencies extends LocalRuntimeGenerationCustodyDependencies {
  readonly authorizeRoleClosure: (closedBy: string, record: LocalRuntimeGenerationCustodyRecord) => Promise<boolean>;
}
/** The named owner declares the run's current, fallback and recovery roles closed.
 * Nothing else (age, idleness, a tool) can do this, and it is recorded by name. */
export async function retireLocalRuntimeGenerationCustody(root: string, name: string,
  closed: { readonly by: string; readonly roles: { readonly current: true; readonly fallback: true; readonly recovery: true } },
  deps: LocalRuntimeGenerationRetireDependencies): Promise<LocalRuntimeGenerationCustodyRecord> {
  const record = await readLocalRuntimeGenerationCustody(root, name);
  if (record.state !== 'recorded') throw invalid('STATE_REFUSED');
  const roles = closed?.roles;
  if (typeof closed?.by !== 'string' || closed.by === '' || /[\r\n\0]/u.test(closed.by) || !roles || roles.current !== true || roles.fallback !== true || roles.recovery !== true) throw invalid('ROLES_NOT_CLOSED');
  await assertRoleOwner(record, closed.by, deps);
  const directory = directoryOf(root, name, await place(root, name));
  if (!directory.startsWith(join(root, 'runtime') + '/')) throw invalid('STATE_REFUSED');
  await assertMatchesRecord(record, directory, deps, false); await assertNoLiveUse(directory, deps);
  await assertRoleOwner(record, closed.by, deps);
  const next = advance(record, 'retired', deps, { closedRoles: { by: closed.by, at: iso(deps) } }, closed.by);
  await writeRecord(root, next); await assertRoleOwner(next, closed.by, deps); return next;
}

/** This internal prototype has no wired production role owner. A record and
 * point probe are never authority. Held material may not be moved at all here;
 * an empty generation still needs the same owner's current decision at each
 * transition and again after awaited input checks, before any mutation. The
 * caller must keep its actual original lease for the whole operation. */
async function assertRoleOwner(record: LocalRuntimeGenerationCustodyRecord, by: string, deps: LocalRuntimeGenerationRetireDependencies) {
  if (typeof deps.authorizeRoleClosure !== 'function' || await deps.authorizeRoleClosure(by, record) !== true) throw invalid('ROLE_CLOSURE_UNAUTHORIZED');
}
async function assertTransitionOwner(record: LocalRuntimeGenerationCustodyRecord, deps: LocalRuntimeGenerationRetireDependencies) {
  if (record.inventory.heldMaterial || hasHeldMaterial(record.inventory)) throw invalid('MATERIAL_HELD');
  const by = record.closedRoles?.by;
  if (!by) throw invalid('ROLE_CLOSURE_UNAUTHORIZED');
  await assertRoleOwner(record, by, deps);
  if (record.inventory.heldMaterial || hasHeldMaterial(record.inventory)) throw invalid('MATERIAL_HELD');
}

/** One atomic rename of the whole directory into `runtime-quarantine/`. Reversible. */
export async function quarantineLocalRuntimeGenerationCustody(root: string, name: string,
  deps: LocalRuntimeGenerationRetireDependencies): Promise<LocalRuntimeGenerationCustodyRecord> {
  const record = await readLocalRuntimeGenerationCustody(root, name);
  const where = locations(root, name);
  await assertTransitionOwner(record, deps);
  if (record.state !== 'retired') throw invalid('STATE_REFUSED');
  const current = await place(root, name), next = advance(record, 'quarantined', deps);
  await assertMatchesRecord(record, directoryOf(root, name, current), deps, false);
  await assertNoLiveUse(directoryOf(root, name, current), deps);
  await assertTransitionOwner(record, deps);
  if (current === 'runtime') {
    try { await mkdir(join(root, 'runtime-quarantine'), { mode: 0o700 }); } catch (cause) { if (errno(cause) !== 'EEXIST') throw cause; }
    await privateDirectory(join(root, 'runtime-quarantine'));
    await assertTransitionOwner(record, deps);
    await rename(where.runtime, where.quarantine);
  } // else: an earlier call renamed and stopped before writing the record; finish it.
  await assertTransitionOwner(record, deps);
  await writeRecord(root, next); await assertTransitionOwner(record, deps); return next;
}

/** Put a quarantined directory back, after the same exact-content proof. An interrupted earlier
 * call (renamed, record not yet written) is reconciled: the directory is verified where it is. */
export async function restoreLocalRuntimeGenerationCustody(root: string, name: string,
  deps: LocalRuntimeGenerationRetireDependencies): Promise<LocalRuntimeGenerationCustodyRecord> {
  const record = await readLocalRuntimeGenerationCustody(root, name);
  await assertTransitionOwner(record, deps);
  if (record.state !== 'quarantined') throw invalid('STATE_REFUSED');
  const where = locations(root, name), current = await place(root, name), next = advance(record, 'recorded', deps);
  await assertMatchesRecord(record, directoryOf(root, name, current), deps, false);
  await assertNoLiveUse(directoryOf(root, name, current), deps);
  await assertTransitionOwner(record, deps);
  if (current === 'quarantine') await rename(where.quarantine, where.runtime);
  await assertTransitionOwner(record, deps);
  await writeRecord(root, next); await assertTransitionOwner(record, deps); return next;
}

/** Remove exactly the recorded members of a quarantined, grace-elapsed generation. */
export async function deleteQuarantinedLocalRuntimeGenerationCustody(root: string, name: string,
  options: { readonly graceMs: number },
  deps: LocalRuntimeGenerationRetireDependencies): Promise<LocalRuntimeGenerationCustodyRecord> {
  if (!Number.isSafeInteger(options?.graceMs) || options.graceMs < MINIMUM_DELETE_GRACE_MS) throw invalid('GRACE_INVALID');
  let record = await readLocalRuntimeGenerationCustody(root, name);
  if (record.state !== 'quarantined' && record.state !== 'deleting') throw invalid('STATE_REFUSED');
  // Missing/partial effects have no durable owning-deletion receipt. Keep the
  // complete inventory/history, even if neither expected location now exists.
  if (record.state === 'deleting') throw invalid('DELETION_OUTCOME_UNRESOLVED');
  await assertTransitionOwner(record, deps);
  const where = locations(root, name);
  if (await place(root, name) !== 'quarantine') throw invalid('STATE_REFUSED');
  const quarantinedAt = [...record.history].reverse().find(entry => entry.state === 'quarantined')?.at;
  const now = clock(deps), since = quarantinedAt === undefined ? NaN : Date.parse(quarantinedAt);
  if (!Number.isFinite(since) || now < since || now - since < options.graceMs) throw invalid('GRACE_NOT_ELAPSED');
  const deleting = advance(record, 'deleting', deps);
  await assertMatchesRecord(record, where.quarantine, deps, false); await assertNoLiveUse(where.quarantine, deps);

  // Measure before removal: allocation of exactly the files still present.
  const present: string[] = [];
  let allocatedBytes = 0, logicalBytes = 0;
  for (const file of record.inventory.files) {
    const path = join(where.quarantine, file.path);
    if (!(await exists(path))) continue;
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== file.bytes) throw invalid('CONTENT_CHANGED');
    present.push(path); allocatedBytes += info.blocks * 512; logicalBytes += info.size;
  }
  const freeBytesBefore = await freeBytes(root);
  await assertTransitionOwner(record, deps);
  record = deleting; await writeRecord(root, record);
  await assertTransitionOwner(record, deps);
  for (const path of present) {
    await assertTransitionOwner(record, deps);
    try { await unlink(path); } catch (cause) { throw invalid('REMOVE_FAILED', cause); }
  }
  // Exactly the recorded directories, deepest first, then the generation root.
  const directories = record.inventory.directories.map(entry => entry.path).filter(path => path !== '')
    .sort((a, b) => b.split('/').length - a.split('/').length || (a < b ? 1 : -1));
  for (const path of directories) {
    await assertTransitionOwner(record, deps);
    try { await rmdir(join(where.quarantine, path)); } catch (cause) { if (errno(cause) !== 'ENOENT') throw invalid('REMOVE_FAILED', cause); }
  }
  await assertTransitionOwner(record, deps);
  try { await rmdir(where.quarantine); } catch (cause) { throw invalid('UNRECORDED_MEMBERS_REMAIN', cause); }
  const freeBytesAfter = await freeBytes(root);
  const recovery = Object.freeze({ allocatedBytes, logicalBytes, freeBytesBefore, freeBytesAfter });
  const next = advance(record, 'deleted', deps, { recovery, inventory: compact(record) });
  await assertTransitionOwner(record, deps);
  await writeRecord(root, next); await assertTransitionOwner(record, deps); return next;
}
async function freeBytes(path: string): Promise<number> { const info = await statfs(path); return Number(info.bavail) * Number(info.bsize); }

export interface LocalRuntimeGenerationCustodyRow {
  readonly name: string;
  readonly origin: LocalRuntimeGenerationCustodyRecord['origin'];
  readonly state: LocalRuntimeGenerationCustodyState;
  readonly logicalBytes: number;
  readonly heldMaterial: boolean;
}
/** Report-only enumeration of custody records; it reads records and never touches generations. */
export async function listLocalRuntimeGenerationCustody(root: string): Promise<readonly LocalRuntimeGenerationCustodyRow[]> {
  await privateDirectory(root);
  const rows: LocalRuntimeGenerationCustodyRow[] = [];
  let directory: Dir;
  try { directory = await opendir(join(root, 'runtime-custody')); } catch (cause) { if (errno(cause) === 'ENOENT') return []; throw cause; }
  try {
    for (;;) {
      const entry = await directory.read(); if (!entry) break;
      if (!entry.name.endsWith('.json')) continue;
      const record = await readLocalRuntimeGenerationCustody(root, entry.name.slice(0, -'.json'.length));
      rows.push({ name: record.name, origin: record.origin, state: record.state, logicalBytes: record.inventory.logicalBytes, heldMaterial: record.inventory.heldMaterial });
    }
  } finally { await directory.close(); }
  return rows.sort((a, b) => a.name < b.name ? -1 : 1);
}
