
/**
 * Private discovery storage within the original API-owned compiler lifetime.
 *
 * Issuer: the original API-owned output-reuse lifetime. Fixed
 * reader: its fixed, fully nonce/binding-decoded cold/warm child. The parent must prove parent nominal origin before dispatch and keep
 * the same issued descriptor for both cold and warm. A decoded descriptor
 * is only directory correspondence, never application/loader/Ready authority.
 *
 * This module does not install hooks, load modules, choose a profile, close
 * application resources or delete any path. Its owner closes only after ALL
 * original compiler users join. No historic directory can be adopted.
 */
import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { types } from 'node:util';
import { type LocalRuntimeGenerationInventoryPolicy, snapshotLocalRuntimeGenerationInventoryPolicy } from './local-runtime-generation-inventory.js';
import { type LocalRuntimeGenerationAllocation, assertAllocatedLocalRuntimeGenerationWritable } from './local-runtime-generation-directory.js';

interface Identity {
  readonly device: number; readonly inode: number;
  readonly mode: number; readonly uid: number; readonly gid: number;
}
export interface RuntimeDiscoveryRootDescriptor {
  readonly kind: 'archimancy.privateRuntimeDiscoveryRoot/v3';
  readonly privateRoot: string; readonly directory: string;
  readonly privateRootIdentity: Identity; readonly runtimeRootIdentity: Identity; readonly directoryIdentity: Identity;
  readonly inventory: Readonly<LocalRuntimeGenerationInventoryPolicy>;
}
export interface RuntimeDiscoveryRootOwner { readonly kind: 'runtime-discovery-root-owner'; }
export interface RuntimeDiscoveryRootReader { readonly kind: 'runtime-discovery-root-reader'; }

const fail = () => new Error('LOCAL_RUNTIME_DISCOVERY_ROOT_UNISSUED');
const discoveryStorageKey = createHash('sha256').update('archimancy.private-runtime-discovery-storage/v1').digest('hex');
const parentRecords = new WeakMap<RuntimeDiscoveryRootOwner, {
  readonly descriptor: RuntimeDiscoveryRootDescriptor; readonly assertOwner: () => Promise<void>;
  readonly allocation: LocalRuntimeGenerationAllocation;
  state: 'open' | 'closed';
}>();
const readerRecords = new WeakMap<RuntimeDiscoveryRootReader, {
  readonly descriptor: RuntimeDiscoveryRootDescriptor; state: 'open' | 'closed';
}>();
const coordinate = (value: string) => isAbsolute(value) && resolve(value) === value
  && value !== dirname(value) && value.length <= 32768 && !/[\\\0\r\n]/u.test(value);
const identity = (s: Stats): Identity => Object.freeze({
  device: s.dev, inode: s.ino, mode: s.mode, uid: s.uid, gid: s.gid,
});
const same = (a: Identity, b: Identity) => a.device === b.device && a.inode === b.inode
  && a.mode === b.mode && a.uid === b.uid && a.gid === b.gid;
async function directory(path: string, expected?: Identity): Promise<Identity> {
  try {
    if (!coordinate(path)) throw fail();
    const s = await lstat(path);
    if (!s.isDirectory() || s.isSymbolicLink()
      || s.uid !== process.geteuid?.() || (s.mode & 0o777) !== 0o700
      || await realpath(path) !== path) throw fail();
    const actual = identity(s); if (expected && !same(actual, expected)) throw fail();
    return actual;
  } catch { throw fail(); } // No private filesystem path/error payload escapes. 
}
async function current(d: RuntimeDiscoveryRootDescriptor): Promise<void> {
  await directory(d.privateRoot, d.privateRootIdentity);
  await directory(join(d.privateRoot, 'runtime'), d.runtimeRootIdentity);
  await directory(d.directory, d.directoryIdentity);
  await directory(join(d.privateRoot, 'runtime'), d.runtimeRootIdentity);
  await directory(d.privateRoot, d.privateRootIdentity);
  await directory(d.directory, d.directoryIdentity);
}
/** One exclusive new directory per original issuer, then one retained token.
 * Never call on each child/request: that would change cold/warm allowed roots.
 * Its fully bound parent is existing API-private storage, not request input.
 * An I/O/cancellation failure latches; it cannot trigger a second mkdir.
 * Pre/post pathname identity reproof follows the existing generation allocator;
 * it is not a sandbox against an arbitrary same-UID filesystem adversary. */
export function createRuntimeDiscoveryRootPreparation(privateRoot: string,
  suppliedInventory: LocalRuntimeGenerationInventoryPolicy,
  reserve: (key: string) => Promise<LocalRuntimeGenerationAllocation>,
  assertOwner: () => Promise<void>) {
  const inventory = snapshotLocalRuntimeGenerationInventoryPolicy(suppliedInventory);
  if (typeof privateRoot !== 'string' || !coordinate(privateRoot)
    || typeof reserve !== 'function' || types.isProxy(reserve)
    || typeof assertOwner !== 'function' || types.isProxy(assertOwner)) throw fail();
  let state: 'open' | 'closing' | 'closed' = 'open';
  let pending: Promise<RuntimeDiscoveryRootOwner> | undefined;
  let result: RuntimeDiscoveryRootOwner | undefined, closing: Promise<void> | undefined;
  let reservationAttempted = false;
  const open = () => { if (state !== 'open') throw fail(); };
  return Object.freeze({
    prepare(): Promise<RuntimeDiscoveryRootOwner> {
      if (state !== 'open') return Promise.reject(fail());
      pending ??= (async () => {
        open(); await assertOwner(); open();
        const parent = await directory(privateRoot);
        reservationAttempted = true;
        // The ONLY fixed caller is original generations.allocate, which
        // charges its full EXISTING inventory maximum before filesystem IO.
        // No new quota, free-space inference, refund, retry or completed root.
        const allocation = await reserve(discoveryStorageKey);
        open();
        const path = allocation.directory;
        await assertAllocatedLocalRuntimeGenerationWritable(allocation, discoveryStorageKey, path);
        if (dirname(path) !== join(privateRoot,'runtime')) throw fail();
        const runtime = await directory(join(privateRoot,'runtime'));
        const child = await directory(path);
        await directory(privateRoot,parent); open();
        const descriptor: RuntimeDiscoveryRootDescriptor = Object.freeze({
          kind:'archimancy.privateRuntimeDiscoveryRoot/v3',
          privateRoot,directory:path,privateRootIdentity:parent,
          runtimeRootIdentity:runtime,directoryIdentity:child,inventory,
        });
        await current(descriptor); await assertOwner(); open();
        await assertAllocatedLocalRuntimeGenerationWritable(allocation, discoveryStorageKey, path);
        const token: RuntimeDiscoveryRootOwner = Object.freeze({kind:'runtime-discovery-root-owner'});
        parentRecords.set(token,{descriptor,allocation,assertOwner,state:'open'});
        result=token;return token;
      })();
      return pending;
    },
    observation: () => Object.freeze({state,reservationAttempted,
      preparationStarted:pending!==undefined,issued:result!==undefined,
      diagnosticOnly:true,classificationAuthoritative:false}),
    close(): Promise<void> {
      if (closing) return closing;
      state='closing';
      closing=(async()=>{
        await pending?.catch(()=>{});
        if(result){const record=parentRecords.get(result);if(record)record.state='closed';}
        state='closed';
      })();return closing;
    },
  });
}
export async function currentRuntimeDiscoveryRootOwner(value: RuntimeDiscoveryRootOwner):
Promise<RuntimeDiscoveryRootDescriptor> {
  const record = value && parentRecords.get(value); if (record?.state !== 'open') throw fail();
  await record.assertOwner();
  await assertAllocatedLocalRuntimeGenerationWritable(record.allocation,discoveryStorageKey,record.descriptor.directory);
  await current(record.descriptor);
  if (record.state !== 'open') throw fail(); await record.assertOwner();
  if (record.state !== 'open') throw fail(); return record.descriptor;
}

function fields(value: unknown, names: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || types.isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw fail();
  const keys = Reflect.ownKeys(value);
  if (keys.length !== names.length || keys.some(key => typeof key !== 'string' || !names.includes(key))) throw fail();
  const copy: Record<string, unknown> = Object.create(null);
  for (const name of names) {
    const d = Object.getOwnPropertyDescriptor(value, name);
    if (!d?.enumerable || !Object.hasOwn(d, 'value')) throw fail();
    copy[name] = d.value;
  }
  return copy;
}
function snapshotIdentity(value: unknown): Identity {
  const row = fields(value, ['device', 'inode', 'mode', 'uid', 'gid']);
  const number = (name: string): number => {
    const n = row[name]; if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw fail();
    return n;
  };
  const result = Object.freeze({ device: number('device'), inode: number('inode'),
    mode: number('mode'), uid: number('uid'), gid: number('gid') });
  if ((result.mode & 0o170000) !== 0o040000 || (result.mode & 0o777) !== 0o700
    || result.mode > 0o177777 || result.uid !== process.geteuid?.()) throw fail();
  return result;
}
function snapshotReaderInventory(value: unknown): Readonly<LocalRuntimeGenerationInventoryPolicy> {
  const row=fields(value,['maximumEntries','maximumBytes','maximumDepth']);
  const number=(key:string):number=>{
    const value=row[key];
    if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)throw fail();
    return value;
  };
  return snapshotLocalRuntimeGenerationInventoryPolicy({
    maximumEntries:number('maximumEntries'),maximumBytes:number('maximumBytes'),
    maximumDepth:number('maximumDepth'),
  });
}
/** Bounded DATA copying only. No mkdir, lookup or positive owner origin.
 * It must be integrated into the ORIGINAL compiler input's full binding,
 * and that input must retain the genuine parent token out of band.
 * Its caller cannot use a returned descriptor as permission to dispatch. */
export function snapshotRuntimeDiscoveryRoot(value: unknown): RuntimeDiscoveryRootDescriptor {
  const row = fields(value, ['kind', 'privateRoot', 'directory', 'privateRootIdentity', 'runtimeRootIdentity', 'directoryIdentity', 'inventory']);
  if (row.kind !== 'archimancy.privateRuntimeDiscoveryRoot/v3'
    || typeof row.privateRoot !== 'string' || !coordinate(row.privateRoot)
    || typeof row.directory !== 'string' || !coordinate(row.directory)
    || dirname(row.directory) !== join(row.privateRoot,'runtime')
    || !new RegExp(`^${discoveryStorageKey}-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$`,'u').test(basename(row.directory))) throw fail();
  const parent = snapshotIdentity(row.privateRootIdentity), runtime = snapshotIdentity(row.runtimeRootIdentity), child = snapshotIdentity(row.directoryIdentity);
  if (parent.device !== child.device || runtime.device !== child.device
    || parent.inode === child.inode || runtime.inode === child.inode || parent.inode === runtime.inode) throw fail();
  return Object.freeze({ kind: 'archimancy.privateRuntimeDiscoveryRoot/v3',
    privateRoot: row.privateRoot, directory: row.directory,
    privateRootIdentity: parent, runtimeRootIdentity: runtime, directoryIdentity: child,
    inventory: snapshotReaderInventory(row.inventory) });
}
/** Private fixed child directory correspondence only, after original IPC
 * nonce/binding validation. Exact parent-generation geometry is necessary,
 * but does not replace parent nominal origin/currentness before dispatch.
 * Unknown parent/role identity refuses before adding any witness root.
 * This is not application/loader/Ready authority and performs no import. */
export async function openRuntimeDiscoveryRootReader(
  input: unknown, boundGenerationDirectory: string): Promise<RuntimeDiscoveryRootReader> {
  const d = snapshotRuntimeDiscoveryRoot(input);
  if (typeof boundGenerationDirectory !== 'string' || !coordinate(boundGenerationDirectory)
    || boundGenerationDirectory === d.directory
    || dirname(dirname(boundGenerationDirectory)) !== d.privateRoot
    || basename(dirname(boundGenerationDirectory)) !== 'runtime'
    || !/^[a-f0-9]{64}-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(basename(boundGenerationDirectory))) throw fail();
  // Existence/identity of this generation remains the original allocation and
  // compiler writer contract; this reader never opens/adopts its contents.
  await current(d);
  const token: RuntimeDiscoveryRootReader = Object.freeze({ kind: 'runtime-discovery-root-reader' });
  readerRecords.set(token, { descriptor: d, state: 'open' });
  return token;
}
export async function currentRuntimeDiscoveryRootReader(value: RuntimeDiscoveryRootReader):
Promise<string> {
  const record = value && readerRecords.get(value); if (record?.state !== 'open') throw fail();
  await current(record.descriptor);
  if (record.state !== 'open') throw fail(); return record.descriptor.directory;
}
export function closeRuntimeDiscoveryRootReader(value: RuntimeDiscoveryRootReader): void {
  const record = value && readerRecords.get(value); if (!record) throw fail();
  record.state = 'closed';
}

/** Nominal ORIGINAL parent input association. This remains internal:
 * the original issuer, not an API DTO/callback, supplies the original token.
 * Copies of an emission descriptor cannot borrow another dispatch's proof. */
const dispatchRoots = new WeakMap<object, RuntimeDiscoveryRootOwner>();
function generationMatches(d: RuntimeDiscoveryRootDescriptor, path: string): boolean {
  return typeof path === 'string' && coordinate(path) && path !== d.directory
    && dirname(dirname(path)) === d.privateRoot
    && basename(dirname(path)) === 'runtime'
    && /^[a-f0-9]{64}-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(basename(path));
}
export async function bindRuntimeDiscoveryRootToOriginalInput(input: object,
  owner: RuntimeDiscoveryRootOwner, boundGenerationDirectory: string): Promise<RuntimeDiscoveryRootDescriptor> {
  if (!input || typeof input !== 'object' || types.isProxy(input)) throw fail();
  const prior = dispatchRoots.get(input);
  if (prior && prior !== owner) throw fail();
  const descriptor = await currentRuntimeDiscoveryRootOwner(owner);
  if (!generationMatches(descriptor, boundGenerationDirectory)) throw fail();
  // Reprove after checking the exact future input geometry. A data hash,
  // valid existing path or copied token is never sufficient for this map.
  const final = await currentRuntimeDiscoveryRootOwner(owner);
  if (final !== descriptor) throw fail();
  dispatchRoots.set(input, owner); return descriptor;
}
export async function assertOriginalInputRuntimeDiscoveryRoot(input: object,
  value: unknown, boundGenerationDirectory: string): Promise<void> {
  // Origin is negative-only and precedes any input-field inspection or I/O.
  const owner = input && typeof input === 'object' ? dispatchRoots.get(input) : undefined;
  if (!owner) throw fail();
  const actual = await currentRuntimeDiscoveryRootOwner(owner);
  const copied = snapshotRuntimeDiscoveryRoot(value);
  if (!generationMatches(actual, boundGenerationDirectory)
    || JSON.stringify(copied) !== JSON.stringify(actual)) throw fail();
  if (await currentRuntimeDiscoveryRootOwner(owner) !== actual) throw fail();
}


/** Fixed child policy DATA from its genuine reader. Parent must bind this exact
 * original host reservation/policy to input; a snapshot is never that proof. */
export async function runtimeDiscoveryRootReaderInventoryPolicy(
  value: RuntimeDiscoveryRootReader): Promise<Readonly<LocalRuntimeGenerationInventoryPolicy>> {
  await currentRuntimeDiscoveryRootReader(value);
  const record = readerRecords.get(value);
  if (record?.state !== 'open') throw fail();
  const policy = record.descriptor.inventory;
  await currentRuntimeDiscoveryRootReader(value);
  if (record.state !== 'open') throw fail();
  return policy;
}
