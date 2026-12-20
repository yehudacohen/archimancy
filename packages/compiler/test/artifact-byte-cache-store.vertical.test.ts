import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import {it} from 'vitest';import{mkdtemp,writeFile,readdir,readFile,stat,rm,chmod,symlink,realpath,mkdir}from'node:fs/promises';import{join}from'node:path';
import {ArtifactWitnessSession,artifactReadFile} from '../src/bundling/artifact-build-witnesses.js';
import{ArtifactBuildByteCache,completeArtifactWitness}from'../src/bundling/artifact-build-cache.js';
import{createPrivateArtifactByteCacheStore}from'../src/bundling/artifact-byte-cache-store.js';
import { createPrivateArtifactOutputPublisher } from '../src/bundling/artifact-output-publisher.js';
it('persists private verified bytes and refuses corruption, quota, foreign locks and symlink custody', async () => {
const root=await mkdtemp(join(tmpdir(), 'archimancy-m1-store-'));let passed=0;
const identity={supplierDigest:'a'.repeat(64),optionsDigest:'b'.repeat(64),generatedInputsDigest:'c'.repeat(64)};
const out={path:join(root,'http.mjs'),mode:0o644,contents:new TextEncoder().encode('export const neutral=1;')};
async function evidence(){const s=new ArtifactWitnessSession();await s.run(()=>artifactReadFile(join(root,'source.ts'),'utf8'));return completeArtifactWitness(s,{configurationClosed:true,resolutionsClosed:true,pluginLoadsClosed:true});}
try{
 await writeFile(join(root,'source.ts'),'export const source=1;');const cacheRoot=join(root,'cache');const store=createPrivateArtifactByteCacheStore(cacheRoot);
 const first=new ArtifactBuildByteCache(store);assert.equal(await first.publish(identity,await evidence(),[out]),true);
 const second=new ArtifactBuildByteCache(createPrivateArtifactByteCacheStore(cacheRoot));assert.equal((await second.lookup(identity,()=>evidence())).hit,true);passed++;
 assert.equal((await stat(cacheRoot)).mode&0o777,0o700);const entries=(await readdir(cacheRoot)).filter(n=>n.endsWith('.json'));assert.equal(entries.length,1);const name=entries[0];if(!name)throw new Error('Missing neutral entry');const entry=join(cacheRoot,name);assert.equal((await stat(entry)).mode&0o777,0o600);assert.equal((await readdir(cacheRoot)).some(n=>n.startsWith('.stage-')||n==='.write-lock'),false);passed++;
 const saved=await readFile(entry);await writeFile(entry,'corrupt',{mode:0o600});assert.equal((await second.lookup(identity,()=>evidence())).hit,false);await writeFile(entry,saved,{mode:0o600});passed++;
 await chmod(entry,0o644);assert.equal((await second.lookup(identity,()=>evidence())).hit,false);await chmod(entry,0o600);passed++;
 await writeFile(join(cacheRoot,'.write-lock'),'foreign-locked',{mode:0o600});assert.equal(await first.publish(identity,await evidence(),[out]),false);assert.equal(await readFile(join(cacheRoot,'.write-lock'),'utf8'),'foreign-locked');await rm(join(cacheRoot,'.write-lock'));passed++;
 const denied=new ArtifactBuildByteCache(createPrivateArtifactByteCacheStore(join(root,'deny'),{maximumEntryBytes:0,maximumStoredBytes:0,maximumEntries:0}));assert.equal(await denied.publish(identity,await evidence(),[out]),false);assert.deepEqual(await readdir(join(root,'deny')),[]);passed++;
 await symlink(cacheRoot,join(root,'alias'));const alias=new ArtifactBuildByteCache(createPrivateArtifactByteCacheStore(join(root,'alias')));assert.equal((await alias.lookup(identity,()=>evidence())).hit,false);passed++;
 console.log(JSON.stringify({fixture:'neutral-M1-private-byte-store',passed,atomicPublication:true,nativeCacheEnabled:false,providerEffects:false}));
}finally{await rm(root,{recursive:true,force:true});}

});

const closure = { configurationClosed: true, resolutionsClosed: true, pluginLoadsClosed: true };
const closedWitness = () => completeArtifactWitness(new ArtifactWitnessSession(), closure);
const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');

it('shares one immutable body between entries and verifies it again across store lifetimes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-artifact-cache-blobs-'));
  try {
    const cacheRoot = join(root, 'cache');
    const policy = { maximumEntryBytes: 64 * 1024, maximumStoredBytes: 48 * 1024, maximumEntries: 2 };
    const reopen = () => new ArtifactBuildByteCache(createPrivateArtifactByteCacheStore(cacheRoot, policy));
    const first = { supplierDigest: 'a'.repeat(64), optionsDigest: 'b'.repeat(64), generatedInputsDigest: 'c'.repeat(64) };
    const second = { ...first, generatedInputsDigest: 'd'.repeat(64) };
    const contents = Buffer.alloc(32 * 1024, 0x5a);
    const firstOutput = { path: join(root, 'first', 'runtime.mjs'), mode: 0o644, contents };
    const secondOutput = { path: join(root, 'second', 'runtime.mjs'), mode: 0o600, contents };
    const blob = join(cacheRoot, digest(contents) + '.blob');

    assert.equal(await reopen().publish(first, closedWitness(), [firstOutput]), true);
    const original = await stat(blob);
    assert.equal(await reopen().publish(second, closedWitness(), [secondOutput]), true);
    const names = await readdir(cacheRoot);
    assert.equal(names.filter(name => name.endsWith('.json')).length, 2);
    assert.deepEqual(names.filter(name => name.endsWith('.blob')), [digest(contents) + '.blob']);
    const retained = await stat(blob);
    assert.equal(retained.ino, original.ino);
    assert.equal(retained.nlink, 1);
    assert.equal(retained.size, contents.byteLength);
    assert.equal(retained.mode & 0o777, 0o600);
    for (const [identity, expected] of [[first, firstOutput], [second, secondOutput]] as const) {
      const result = await reopen().lookup(identity, async () => closedWitness());
      assert.equal(result.hit, true);
      if (!result.hit) throw new Error('Expected a verified cache entry.');
      assert.equal(result.outputs.length, 1);
      assert.equal(result.outputs[0]?.path, expected.path);
      assert.equal(result.outputs[0]?.mode, expected.mode);
      assert.deepEqual(result.outputs[0]?.contents, new Uint8Array(contents));
    }

    // A same-size replacement cannot acquire the original digest's authority.
    const changed = Buffer.alloc(contents.byteLength, 0x59);
    await writeFile(blob, changed);
    let replayed = 0;
    assert.equal((await reopen().lookup(first, async () => { replayed++; return closedWitness(); })).hit, false);
    assert.equal(replayed, 0);
    assert.equal(await reopen().publish(second, closedWitness(), [secondOutput]), false);
    assert.deepEqual(await readFile(blob), changed);
    assert.equal((await readdir(cacheRoot)).includes('.write-lock'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('reuses a path-independent layout in a new cache lifetime and preserves full witness checks', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-artifact-cache-placement-')));
  try {
    const cacheRoot = join(root, 'cache');
    const earlier = { root: join(root, 'original-build'), entrypoint: 'runtime.mjs' };
    const later = { root: join(root, 'later-build'), entrypoint: 'runtime.mjs' };
    const reopen = () => new ArtifactBuildByteCache(createPrivateArtifactByteCacheStore(cacheRoot));
    const identity = { supplierDigest: 'a'.repeat(64), optionsDigest: 'b'.repeat(64), generatedInputsDigest: 'c'.repeat(64) };
    const source = join(root, 'stable-source.ts');
    await writeFile(source, 'export const neutral = 1;');
    const replay = async () => {
      const session = new ArtifactWitnessSession();
      await session.run(() => artifactReadFile(source, 'utf8'));
      return completeArtifactWitness(session, closure);
    };
    const members = [
      { name: 'runtime.mjs', contents: Buffer.from("export { neutral } from './chunks/value.mjs';") },
      { name: 'chunks/value.mjs', contents: Buffer.from('export const neutral = 1;') },
    ];
    const files = (destination: string) => members.map(({ name, contents }) => ({ path: join(destination, name), mode: 0o600, contents }));
    assert.equal(await reopen().publishPlaced(identity, earlier, await replay(), files(earlier.root)), true);
    const lookup = await reopen().lookupPlaced(identity, later, replay);
    assert.equal(lookup.hit, true);
    if (!lookup.hit) throw Error('Expected a placed artifact');
    assert.deepEqual(lookup.outputs.map(({ path, mode, contents }) => ({ path, mode, contents: Buffer.from(contents) })), files(later.root));
    const store = join(root, 'published');
    const publisher = await createPrivateArtifactOutputPublisher(store);
    const initial = await (async () => {
      try {
        const placement = await publisher.publish(earlier.root, join(earlier.root, earlier.entrypoint), files(earlier.root));
        return { placement, inode: (await stat(placement.entrypoint)).ino };
      } finally { await publisher.close(); }
    })();
    const laterPublisher = await createPrivateArtifactOutputPublisher(store);
    try {
      const placement = await laterPublisher.publish(later.root, join(later.root, later.entrypoint), lookup.outputs);
      assert.deepEqual(placement, initial.placement);
      assert.equal((await stat(placement.entrypoint)).ino, initial.inode);
      assert.equal((await readdir(store)).filter(name => name.startsWith('object-')).length, 1);
    } finally { await laterPublisher.close(); }
    assert.equal((await reopen().lookup(identity, replay)).hit, false);
    assert.equal((await reopen().lookupPlaced(identity, { ...later, entrypoint: 'chunks/value.mjs' }, replay)).hit, false);
    assert.equal((await reopen().lookupPlaced(identity, { ...later, root: 'relative' }, replay)).hit, false);
    assert.equal(await reopen().publishPlaced(identity, earlier, await replay(), files(later.root)), false);
    const collision = files(earlier.root);
    collision.push({ path: join(earlier.root, 'runtime.mjs', 'other.mjs'), contents: Buffer.from('export {}'), mode: 0o600 });
    assert.equal(await reopen().publishPlaced(identity, earlier, await replay(), collision), false);
    const ineligible = { ...await replay(), pluginLoadsClosed: false };
    assert.equal((await reopen().lookupPlaced(identity, later, async () => ineligible)).hit, false);
    await writeFile(source, 'export const neutral = 2;');
    assert.deepEqual(await reopen().lookupPlaced(identity, later, replay), { hit: false, reason: 'input-changed' });
    assert.deepEqual((await readdir(cacheRoot)).filter(name => name.endsWith('.blob')).sort(),
      members.map(member => digest(member.contents) + '.blob').sort());
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('reads the old inline-byte format and can rewrite that entry in the file-backed format', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-artifact-cache-legacy-'));
  try {
    const cacheRoot = join(root, 'cache');
    const identity = { supplierDigest: 'a'.repeat(64), optionsDigest: 'b'.repeat(64), generatedInputsDigest: 'c'.repeat(64) };
    const key = digest(JSON.stringify([identity.supplierDigest, identity.optionsDigest, identity.generatedInputsDigest]));
    const store = createPrivateArtifactByteCacheStore(cacheRoot);
    assert.equal(await store.read(key), undefined);
    const path = join(root, 'runtime.mjs'), contents = Buffer.from('export const legacy = true;');
    const outputDigest = digest(contents);
    const body = JSON.stringify({ apiVersion: 'archimancy.artifactByteCache/v2alpha1', identity, witness: closedWitness(),
      outputs: [{ path, mode: 0o644, digest: outputDigest, base64: contents.toString('base64') }] });
    const manifest = join(cacheRoot, key + '.json');
    await writeFile(manifest, JSON.stringify({ body, checksum: digest(body) }), { mode: 0o600 });

    const cache = new ArtifactBuildByteCache(store);
    assert.equal((await cache.lookup(identity, async () => closedWitness())).hit, true);
    assert.equal(await cache.publish(identity, closedWitness(), [{ path, mode: 0o644, contents }]), true);
    assert.deepEqual(await readFile(join(cacheRoot, outputDigest + '.blob')), contents);
    assert.equal((await cache.lookup(identity, async () => closedWitness())).hit, true);

    await rm(join(cacheRoot, outputDigest + '.blob'));
    assert.equal((await cache.lookup(identity, async () => closedWitness())).hit, false);
    await writeFile(path, contents, { mode: 0o600 });
    await symlink(path, join(cacheRoot, outputDigest + '.blob'));
    assert.equal((await cache.lookup(identity, async () => closedWitness())).hit, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('restores a distinct verified inode using a forced filesystem clone when supported', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-artifact-clone-')));
  try {
    const cacheRoot = join(root, 'store'), runtime = join(root, 'runtime');
    await mkdir(runtime, { mode: 0o700 });
    const path = join(runtime, 'runtime.mjs');
    const contents = Buffer.from('export const value = 42;');
    const store = createPrivateArtifactByteCacheStore(cacheRoot);
    const cache = new ArtifactBuildByteCache(store);
    const identity = { supplierDigest: '1'.repeat(64), optionsDigest: '2'.repeat(64), generatedInputsDigest: '3'.repeat(64) };
    const output = { path, contents, mode: 0o644 };
    assert.equal(await cache.publish(identity, closedWitness(), [output]), true);
    const body = join(cacheRoot, digest(contents) + '.blob');
    const cloned = await store.cloneVerifiedOutput(output);
    console.log(JSON.stringify({ fixture: 'forced-artifact-cache-clone', cloned }));
    if (!cloned) {
      await assert.rejects(stat(path), { code: 'ENOENT' });
      return; // Unsupported filesystems keep the usual byte-write fallback.
    }
    const cached = await stat(body), placed = await stat(path);
    assert.notEqual(cached.ino, placed.ino);
    assert.equal(cached.nlink, 1);
    assert.equal(placed.nlink, 1);
    assert.equal(placed.mode & 0o777, 0o644);
    assert.deepEqual(await readFile(path), contents);
    assert.deepEqual(await readdir(runtime), ['runtime.mjs']);
    await writeFile(path, 'independent runtime output');
    assert.equal(await store.cloneVerifiedOutput(output), false);
    assert.equal(await readFile(path, 'utf8'), 'independent runtime output');
    assert.deepEqual(await readFile(body), contents);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
