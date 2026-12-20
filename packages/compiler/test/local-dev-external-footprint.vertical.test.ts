// Real descriptor/hash/currentness reads of owned neutral files. No child,
// esbuild helper, module evaluation, loader registration or provider selection.
import { mkdtemp, mkdir, readFile, rename, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { captureLocalDevExternalFootprint } from '../src/pipeline/local-dev-external-footprint.js';

const owned: { root: string; close: () => Promise<void> }[] = [];
const imported = (path: string, kind = 'import-statement') => ({ path: pathToFileURL(path).href, kind, external: true });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'neutral-external-footprint-'));
  const file = join(root,'entry.mjs'), next = join(root,'next.mjs');
  await writeFile(file,'throw Error("MUST_NOT_EVALUATE"); export const value = 1;');
  await writeFile(next,'export const value = 2;');
  const imports = [imported(file)], owner = await captureLocalDevExternalFootprint(imports);
  owned.push({ root, close: owner.close });
  return { root, file, next, imports, owner };
}
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  for (const item of owned.splice(0)) { await item.close(); await rm(item.root,{recursive:true,force:true}); }
});

it('captures direct bytes without evaluation, rechecks them and exposes only closed counters', async () => {
  const f = await fixture();
  await f.owner.assertCurrent(f.imports);
  expect(f.owner.observation()).toEqual({ executionClosureQualified:false,state:'open',entries:1,files:1,
    bytes:Buffer.byteLength(await readFile(f.file,'utf8')),checks:1,busy:false,checkpointRequired:false,
    maximumChecks:2049,maximumEntries:2048,maximumFileBytes:16*1024*1024,maximumBytes:128*1024*1024 });
});
it('allows a subset and Node builtins but still rechecks removed baseline files', async () => {
  const f = await fixture();
  await f.owner.assertCurrent([{path:'node:fs',kind:'require-call',external:true},{path:'path',kind:'import-statement',external:true}]);
  await writeFile(f.file,'changed after removal');
  await expect(f.owner.assertCurrent([])).rejects.toThrow('check=file-currentness');
});
it('refuses a changed vendor file and latches refusal even after its content is restored', async () => {
  const f = await fixture(), before = await readFile(f.file);
  await writeFile(f.file,'changed');
  await expect(f.owner.assertCurrent(f.imports)).rejects.toThrow('check=file-currentness');
  await writeFile(f.file,before);
  await expect(f.owner.assertCurrent(f.imports)).rejects.toThrow('check=file-currentness');
  expect(f.owner.observation().checkpointRequired).toBe(true);
});
it('refuses a new external before it can be accepted as part of the baseline', async () => {
  const f = await fixture();
  await expect(f.owner.assertCurrent([...f.imports,imported(f.next)])).rejects.toThrow('check=new-external');
});
it('rechecks the shared file set once for two bounded import tables and refuses a new edited external', async () => {
  const f = await fixture();
  await f.owner.assertCurrent(f.imports, f.imports);
  expect(f.owner.observation().checks).toBe(1);
  await expect(f.owner.assertCurrent(f.imports, [imported(f.next)])).rejects.toThrow('check=new-external');
  expect(f.owner.observation().checks).toBe(1);
});
it('refuses a changed import kind even when the file is identical', async () => {
  const f = await fixture();
  await expect(f.owner.assertCurrent([imported(f.file,'require-call')])).rejects.toThrow('check=new-external');
});
it('refuses a changed symlink resolution even when both files have identical bytes', async () => {
  const f = await fixture(), link = join(f.root,'entry-link.mjs');
  await writeFile(f.next,await readFile(f.file)); await symlink(f.file,link);
  const owner = await captureLocalDevExternalFootprint([imported(link)]); owned.push({root:f.root,close:owner.close});
  const replacement = join(f.root,'replacement-link.mjs'); await symlink(f.next,replacement); await rename(replacement,link);
  await expect(owner.assertCurrent([imported(link)])).rejects.toThrow('check=file-currentness');
});
it('refuses file replacement without relying only on content equality', async () => {
  const f = await fixture(); await writeFile(f.next,await readFile(f.file)); await rename(f.next,f.file);
  await expect(f.owner.assertCurrent(f.imports)).rejects.toThrow('check=file-currentness');
});
it('refuses a resolution environment change without disclosing it', async () => {
  const f = await fixture(); vi.stubEnv('NODE_PATH','/neutral/changed-resolution');
  await expect(f.owner.assertCurrent(f.imports)).rejects.toThrow('check=environment');
});
it.each(['a-package','file:///neutral/entry.mjs?variant=1','file:///neutral/entry.mjs#variant','https://neutral.invalid/a.mjs','/neutral/../entry.mjs'])('refuses unsupported external specifier %s', async path => {
  await expect(captureLocalDevExternalFootprint([{path,kind:'import-statement',external:true}])).rejects.toThrow('check=specifier');
});
it('bounds file count before reading any path', async () => {
  await expect(captureLocalDevExternalFootprint(Array.from({length:2049},()=>imported('/never/read.mjs')))).rejects.toThrow('check=capacity');
});
it('bounds a sparse file before allocating its contents', async () => {
  const f = await fixture(); await truncate(f.next,16*1024*1024+1);
  await expect(captureLocalDevExternalFootprint([imported(f.next)])).rejects.toThrow('check=file-size');
});
it('refuses directories and missing paths with a closed diagnostic', async () => {
  const f = await fixture(); await mkdir(join(f.root,'directory'));
  await expect(captureLocalDevExternalFootprint([imported(join(f.root,'directory'))])).rejects.toThrow('check=file-type');
  await expect(captureLocalDevExternalFootprint([imported(join(f.root,'missing.mjs'))])).rejects.toThrow('check=file-currentness');
});
it('always joins accepted reads on close and refuses later reads', async () => {
  const f = await fixture(); const current = f.owner.assertCurrent(f.imports); void current.catch(()=>{});
  await expect(f.owner.assertCurrent(f.imports)).rejects.toThrow('check=busy');
  const closing = f.owner.close(); expect(f.owner.close()).toBe(closing);
  await expect(current).rejects.toThrow('check=closed'); await closing;
  expect(f.owner.observation().state).toBe('closed');
  await expect(f.owner.assertCurrent(f.imports)).rejects.toThrow('check=closed');
});
it('does not mistake direct files plus a Node tuple for a transitive execution proof', async () => {
  const f = await fixture();
  // entry imports child. Hashing entry cannot witness a child mutation. This is
  // why the observer has no execution-qualified receipt and the production
  // discovery closure must KEEP refusing non-builtin externals.
  const child = join(f.root,'child.mjs'); await writeFile(child,'export const value = 1;');
  await writeFile(f.file,'export { value } from "./child.mjs";');
  const owner = await captureLocalDevExternalFootprint(f.imports); owned.push({root:f.root,close:owner.close});
  await writeFile(child,'export const value = 9;'); await owner.assertCurrent(f.imports);
  expect(owner.observation().executionClosureQualified).toBe(false);
});
it('does not trust restored mtime as content evidence', async () => {
  const f = await fixture(); await writeFile(f.file,'different bytes'); await utimes(f.file,1,1);
  await expect(f.owner.assertCurrent(f.imports)).rejects.toThrow('check=file-currentness');
});

it('does not invoke proxy or accessor hooks in external rows', async () => {
  let reads = 0;
  const value = { path:'node:fs',kind:'import-statement',external:true };
  const proxy = new Proxy(value,{get(){reads++;throw Error('MUST_NOT_READ');}});
  const accessor = { get path(){reads++;return 'node:fs';},kind:'import-statement',external:true };
  for (const row of [proxy,accessor]) await expect(captureLocalDevExternalFootprint([row])).rejects.toThrow('check=input');
  expect(reads).toBe(0);
});
