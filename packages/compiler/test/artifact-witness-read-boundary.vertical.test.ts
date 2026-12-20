// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Real private-file and descriptor I/O; wrappers only count bounded reads and
// schedule a neutral owned mutation. No compiler helper, module evaluation,
// process/provider effect or cache authority is supplied.
import { createHash } from 'node:crypto';
import { appendFile, chmod, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { ArtifactWitnessSession, revalidateArtifactFileWitnesses } from '../src/bundling/artifact-build-witnesses.js';
import { ArtifactBuildByteCache, completeArtifactWitness } from '../src/bundling/artifact-build-cache.js';
import { createPrivateArtifactByteCacheStore } from '../src/bundling/artifact-byte-cache-store.js';

const probe = vi.hoisted(() => ({ sync: [] as number[], async: [] as number[], consumed: 0,
  during: undefined as undefined | (() => Promise<void>) })); // typecast: inert numeric descriptor observation only.
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual, readSync(...args: unknown[]) {
    if (typeof args[3] === 'number') probe.sync.push(args[3]); return Reflect.apply(actual.readSync,undefined,args);
  } };
});
vi.mock('../src/bundling/artifact-cache-wire.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-cache-wire.js')>();
  return { ...actual, visitArtifactCacheWire: async (...args: Parameters<typeof actual.visitArtifactCacheWire>) => {
    let first = true;
    return actual.visitArtifactCacheWire(args[0],args[1],async (buffer,length) => {
      probe.async.push(length); const count = await args[2](buffer,length); probe.consumed += count;
      if (first) { first = false; await probe.during?.(); } return count;
    },args[3]);
  } };
});
afterEach(() => { probe.sync.length = 0; probe.async.length = 0; probe.consumed = 0; probe.during = undefined; });
async function fixture(contents = 'x'.repeat(140000)) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-witness-descriptor-')), file = join(root,'input.ts');
  await writeFile(file,contents,{ mode: 0o600 }); const session = new ArtifactWitnessSession(); session.file(file,contents);
  probe.async.length = 0; probe.consumed = 0;
  return { root,file,contents,session,snapshot: session.snapshot(), close: () => rm(root,{ recursive: true, force: true }) };
}
it('captures length and hashes through bounded synchronous and asynchronous descriptor reads', async () => {
  const f = await fixture();
  try {
    expect(f.snapshot.files[0]?.bytes).toBe(Buffer.byteLength(f.contents));
    expect(Math.max(...probe.sync)).toBeLessThanOrEqual(65536); expect(probe.sync.at(-1)).toBe(1);
    expect(await revalidateArtifactFileWitnesses(f.snapshot)).toBeUndefined();
    expect(Math.max(...probe.async)).toBeLessThanOrEqual(65536); expect(probe.async.at(-1)).toBe(1);
    expect(probe.consumed).toBe(Buffer.byteLength(f.contents));
  } finally { await f.close(); }
});
it('does not bless caller bytes which differ from the actual captured file', async () => {
  const f = await fixture('ab');
  try {
    const session = new ArtifactWitnessSession(); session.file(f.file,'cd');
    expect(session.snapshot().ineligible).toEqual(['input-changed']); expect(session.snapshot().files).toEqual([]);
  } finally { await f.close(); }
});
it('refuses a changed named length before the verification capture consumes descriptor bytes', async () => {
  const f = await fixture('ab');
  try {
    await appendFile(f.file,'grown'); probe.sync.length = 0;
    const session = new ArtifactWitnessSession(); session.file(f.file,'ab');
    expect(session.snapshot().ineligible).toEqual(['read-indeterminate']); expect(probe.sync).toEqual([]);
  } finally { await f.close(); }
});
it('refuses post-capture growth before starting any asynchronous source read', async () => {
  const f = await fixture('ab');
  try {
    await appendFile(f.file,Buffer.alloc(1024 * 1024,88));
    expect(await revalidateArtifactFileWitnesses(f.snapshot)).toBe('input-changed'); expect(probe.async).toEqual([]);
  } finally { await f.close(); }
});
it('stops growth during revalidation at the captured byte length plus one probe', async () => {
  const f = await fixture();
  try {
    probe.during = () => appendFile(f.file,Buffer.alloc(1024 * 1024,88));
    expect(await revalidateArtifactFileWitnesses(f.snapshot)).toBe('read-indeterminate');
    expect(probe.consumed).toBe(Buffer.byteLength(f.contents) + 1);
  } finally { await f.close(); }
});
it.each(['time','mode'])('refuses a %s change during a matching descriptor read', async kind => {
  const f = await fixture();
  try {
    probe.during = () => kind === 'time' ? utimes(f.file,1000,1000) : chmod(f.file,0o644);
    expect(await revalidateArtifactFileWitnesses(f.snapshot)).toBe('input-changed');
  } finally { await f.close(); }
});
it.each([undefined,-1,NaN,Infinity,256 * 1024 * 1024 + 1])('refuses an invalid or over-budget captured length %s without reading', async bytes => {
  const f = await fixture('ab');
  try {
    const invalid = JSON.parse(JSON.stringify(f.snapshot)); invalid.files[0].bytes = bytes;
    expect(await revalidateArtifactFileWitnesses(invalid)).toBe('witness-bound'); expect(probe.async).toEqual([]);
  } finally { await f.close(); }
});
it('refuses the legacy private codec instead of accepting its missing byte-bound contract', async () => {
  const f = await fixture('export const value=1;');
  try {
    const identity = { supplierDigest:'a'.repeat(64),optionsDigest:'b'.repeat(64),generatedInputsDigest:'c'.repeat(64) };
    const directory = join(f.root,'cache'), store = createPrivateArtifactByteCacheStore(directory), cache = new ArtifactBuildByteCache(store);
    const evidence = completeArtifactWitness(f.session,{ configurationClosed:true,resolutionsClosed:true,pluginLoadsClosed:true });
    expect(await cache.publish(identity,evidence,[{ path:join(f.root,'output.mjs'),mode:0o600,contents:Buffer.from('export{}') }])).toBe(true);
    const name = (await readdir(directory)).find(name => name.endsWith('.json')); if (!name) throw Error('NEUTRAL_CACHE_ENTRY');
    const file = join(directory,name), envelope = JSON.parse(await readFile(file,'utf8')), body = JSON.parse(envelope.body);
    expect(body.apiVersion).toBe('archimancy.artifactByteCache/v3alpha1');
    for (const omitBytes of [false,true]) {
      const legacy = structuredClone(body); legacy.apiVersion = 'archimancy.artifactByteCache/v1alpha1';
      if (omitBytes) for (const row of legacy.witness.snapshot.files) delete row.bytes;
      envelope.body = JSON.stringify(legacy); envelope.checksum = createHash('sha256').update(envelope.body).digest('hex');
      await writeFile(file,JSON.stringify(envelope));
      expect(await cache.lookup(identity,async () => evidence)).toEqual({ hit:false,reason:'read-indeterminate' });
    }
  } finally { await f.close(); }
});
