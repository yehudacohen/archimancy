import {snapshotCompilerModuleRootRefusal,type CompilerModuleRootRefusal} from '../src/bundling/compiler-module-root-refusal.js';
// Real bounded witness/file reproof. Loader delegation is explicit and inert:
// no registerHooks(), module evaluation, helper, process or provider executes.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { expect, expectTypeOf, it, vi } from 'vitest';
import { ArtifactWitnessSession, type ArtifactWitnessSnapshot, revalidateArtifactFileWitnesses } from '../src/bundling/artifact-build-witnesses.js';
import { createCompilerModuleLoadWitness } from '../src/bundling/compiler-module-load-witness.js';
import { createCompilerModuleLoadWitnessWithSession } from '../src/bundling/compiler-module-load-witness-core.js';

const resolveContext = () => ({ conditions:['node','import'],importAttributes:{},parentURL:'file:///neutral/entry.mjs' });
const loadContext = (format = 'module') => ({ format,importAttributes:{},conditions:['node','import'] });
async function fixture(source = 'export const value = 1;') {
  const root = await mkdtemp(join(tmpdir(), 'neutral-module-load-witness-')), file = join(root,'module.mjs');
  await writeFile(file,source,{ mode:0o600 });
  const url = pathToFileURL(file).href, witness = createCompilerModuleLoadWitness();
  return { root,file,url,source,witness,close: () => rm(root,{ recursive:true,force:true }) };
}
it('records the exact bytes returned by Node delegation and reuses bounded file reproof', async () => {
  const f = await fixture();
  try {
    let resolves = 0, loads = 0;
    const resolving = resolveContext(), loading = loadContext();
    const resolved = { url:f.url,format:'module' }, loaded = { format:'module',source:f.source };
    expect(f.witness.hooks.resolve('neutral-module',resolving,(specifier,context) => {
      resolves++; expect(specifier).toBe('neutral-module'); expect(context).toBe(resolving); return resolved;
    })).toBe(resolved);
    expect(f.witness.hooks.load(f.url,loading,(url,context) => {
      loads++; expect(url).toBe(f.url); expect(context).toBe(loading); return loaded;
    })).toBe(loaded);
    expect(resolves).toBe(1); expect(loads).toBe(1);
    expect(f.witness.observation()).toMatchObject({ state:'open',resolves:1,loads:1,fileLoads:1,unobservedFileTargets:0,incomplete:false,executionClosureQualified:false });
    expect(f.witness.snapshot().fileWitnesses.files).toEqual([{ path:f.file,realPath:f.file,bytes:Buffer.byteLength(f.source),digest:createHash('sha256').update(f.source).digest('hex') }]);
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBeUndefined();
    expect(JSON.stringify(f.witness.observation())).not.toContain(f.root);
    await writeFile(f.file,f.source.replace('= 1','= 2'));
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBe('input-changed');
  } finally { await f.close(); }
});
it('withholds a resolved file which is never loaded, including a cached module', async () => {
  const f = await fixture();
  try {
    f.witness.hooks.resolve('neutral',resolveContext(),() => ({ url:f.url,format:'commonjs' }));
    expect(f.witness.observation()).toMatchObject({ unobservedFileTargets:1,incomplete:true });
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBe('resolution-unclosed');
    const opaque = { format:'commonjs',source:undefined };
    expect(f.witness.hooks.load(f.url,loadContext('commonjs'),() => opaque)).toBe(opaque);
    expect(f.witness.snapshot().fileWitnesses.files).toEqual([]);
    expect(f.witness.observation()).toMatchObject({ fileLoads:0,unobservedFileTargets:1,incomplete:true });
  } finally { await f.close(); }
});
it.each(['module','commonjs','json'])('records %s source without interpreting it or changing its format', async format => {
  const f = await fixture('123');
  try {
    const value = { format,source:f.source };
    expect(f.witness.hooks.load(f.url,loadContext(format),() => value)).toBe(value);
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBeUndefined();
  } finally { await f.close(); }
});
it.each(['string','buffer','view','array-buffer'])('accepts observed %s bytes without retaining a loader source object', async kind => {
  const f = await fixture();
  try {
    const source = kind === 'string' ? f.source : kind === 'buffer' ? Buffer.from(f.source)
      : kind === 'view' ? Uint8Array.from(Buffer.from(f.source)) : Uint8Array.from(Buffer.from(f.source)).buffer;
    const value = { format:'module',source };
    expect(f.witness.hooks.load(f.url,loadContext(),() => value)).toBe(value);
    expect(f.witness.snapshot().fileWitnesses.files).toHaveLength(1);
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBeUndefined();
  } finally { await f.close(); }
});
it('rejects transformed bytes instead of asserting they were loaded from the observed file', async () => {
  const f = await fixture();
  try {
    const value = { format:'module',source:f.source.replace('= 1','= 9') };
    expect(f.witness.hooks.load(f.url,loadContext(),() => value)).toBe(value);
    expect(f.witness.snapshot().fileWitnesses.ineligible).toContain('input-changed');
    expect(f.witness.observation().incomplete).toBe(true);
  } finally { await f.close(); }
});
it('uses intrinsic typed-view fields without invoking own accessors or toJSON', async () => {
  const f = await fixture(); let reads = 0;
  try {
    const source = Uint8Array.from(Buffer.from(f.source));
    for (const key of ['buffer','byteOffset','byteLength','toJSON']) Object.defineProperty(source,key,{ get() { reads++; throw Error('PRIVATE_ACCESSOR'); } });
    const value = { format:'module',source };
    expect(f.witness.hooks.load(f.url,loadContext(),() => value)).toBe(value);
    expect(reads).toBe(0); expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBeUndefined();
  } finally { await f.close(); }
});
it('refuses shared source memory and opaque/native formats without replacing their load results', async () => {
  const f = await fixture();
  try {
    const shared = new Uint8Array(new SharedArrayBuffer(Buffer.byteLength(f.source))); shared.set(Buffer.from(f.source));
    const value = { format:'module',source:shared };
    expect(f.witness.hooks.load(f.url,loadContext(),() => value)).toBe(value);
    expect(f.witness.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed'); expect(f.witness.snapshot().fileWitnesses.files).toEqual([]);
    const wasm = { format:'wasm',source:Buffer.from(f.source) };
    expect(f.witness.hooks.load(f.url,loadContext('wasm'),() => wasm)).toBe(wasm);
    expect(f.witness.snapshot().fileWitnesses.files).toEqual([]);
  } finally { await f.close(); }
});
it('does not turn builtin-only callbacks into a file-execution proof', () => {
  const witness = createCompilerModuleLoadWitness(), result = { format:'builtin',source:undefined };
  const resolved = { url:'node:fs',format:'builtin' };
  expect(witness.hooks.resolve('fs',resolveContext(),() => resolved)).toBe(resolved);
  expect(witness.hooks.load('node:fs',loadContext('builtin'),() => result)).toBe(result);
  expect(witness.observation()).toMatchObject({ fileLoads:0,unobservedFileTargets:0,incomplete:true,executionClosureQualified:false });
  expect(witness.snapshot().fileWitnesses.ineligible).toEqual(['resolution-unclosed']);
});
it('preserves the exact resolver/load error while retaining no raw error or message', () => {
  const witness = createCompilerModuleLoadWitness(), cause = new Error('PRIVATE_DRIVER_OR_LOADER_VALUE');
  expect(() => witness.hooks.resolve('neutral',resolveContext(),() => { throw cause; })).toThrow(cause);
  expect(() => witness.hooks.load('file:///neutral/file.mjs',loadContext(),() => { throw cause; })).toThrow(cause);
  expect(witness.snapshot().fileWitnesses.ineligible).toEqual(['read-indeterminate','resolution-unclosed']);
  expect(JSON.stringify(witness.snapshot())).not.toContain(cause.message);
});
it('records a deterministic not-found as a negative resolution row and keeps other failures unclosed', async () => {
  const f = await fixture(), witness = f.witness;
  witness.hooks.resolve(f.url,resolveContext(),() => ({ url:f.url,format:'module' }));
  witness.hooks.load(f.url,loadContext(),() => ({ format:'module',source:f.source }));
  const missing = Object.assign(new Error('PRIVATE_MISSING_PATH'), { code: 'MODULE_NOT_FOUND' });
  const require = { conditions:['node','require'],importAttributes:{},parentURL:'file:///neutral/vendor/probe.cjs' };
  expect(() => witness.hooks.resolve('neutral-optional',require,() => { throw missing; })).toThrow(missing);
  const snapshot = witness.snapshot().fileWitnesses;
  expect(snapshot.ineligible).toEqual([]);
  const negative = snapshot.resolutions.filter(row => JSON.parse(row.outcome)[0] === null);
  expect(negative).toHaveLength(1);
  expect(JSON.parse(negative[0]?.outcome ?? 'null')).toEqual([null,'unresolved','MODULE_NOT_FOUND']);
  expect(JSON.parse(negative[0]?.query ?? 'null').slice(0,2)).toEqual(['node-resolve','neutral-optional']);
  expect(JSON.stringify(witness.snapshot())).not.toContain('PRIVATE_MISSING_PATH');
  await f.close();
  const other = createCompilerModuleLoadWitness();
  for (const cause of [Object.assign(new Error('x'), { code: 'ERR_INVALID_ARG_VALUE' }), new Error('y')]) {
    expect(() => other.hooks.resolve('neutral',resolveContext(),() => { throw cause; })).toThrow(cause);
  }
  expect(other.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed');
  expect(other.snapshot().fileWitnesses.resolutions).toEqual([]);
});

it('witnesses a required native addon by its own bytes, and only for an owned CommonJS require', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-native-addon-witness-')), outside = await mkdtemp(join(tmpdir(), 'neutral-native-addon-outside-'));
  try {
    const parent = join(root,'index.cjs'), addon = join(root,'addon.node'), foreign = join(outside,'addon.node');
    await writeFile(parent,"module.exports = require('./addon.node');",{ mode:0o600 });
    await writeFile(addon,Buffer.from([0xcf,0xfa,0xed,0xfe,1,2,3]),{ mode:0o600 });
    await writeFile(foreign,Buffer.from([0xcf,0xfa,0xed,0xfe,9]),{ mode:0o600 });
    const run = (target: string, conditions: string[]) => {
      const witness = createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[root]);
      const parentURL = pathToFileURL(parent).href, targetURL = pathToFileURL(target).href;
      witness.hooks.resolve(parentURL,{ conditions,importAttributes:{},parentURL:undefined },() => ({ url:parentURL,format:'commonjs' }));
      witness.hooks.load(parentURL,{ conditions,importAttributes:{},format:'commonjs' },() => ({ format:'commonjs',source:"module.exports = require('./addon.node');" }));
      // Node dlopens the addon: a resolution with no load-hook call.
      witness.hooks.resolve('./addon.node',{ conditions,importAttributes:{},parentURL },() => ({ url:targetURL,format:undefined }));
      return witness.snapshot();
    };
    const owned = run(addon,['node','require']);
    expect(owned.unobservedFileTargets).toBe(0);
    expect(owned.fileWitnesses.ineligible).toEqual([]);
    expect(owned.fileWitnesses.files.map(row => row.path).sort()).toEqual([addon,parent].sort());
    expect(owned.diagnostics?.targets.find(row => row.kind === 'native')).toEqual({ kind:'native',loaded:1,unobserved:0 });
    // An import-context addon, or one outside the owned roots, is not witnessed.
    for (const [target, conditions] of [[addon,['node','import']],[foreign,['node','require']]] as const) {
      const snapshot = run(target,[...conditions]);
      expect(snapshot.unobservedFileTargets).toBe(1);
      expect(snapshot.fileWitnesses.ineligible).toContain('resolution-unclosed');
    }
  } finally { await rm(root,{ recursive:true,force:true }); await rm(outside,{ recursive:true,force:true }); }
});

it('keeps condition and import-attribute choices distinct and records changed outcomes for the same query', async () => {
  const f = await fixture();
  try {
    const first = resolveContext(), second = { ...resolveContext(),conditions:['node','require'] };
    f.witness.hooks.resolve('neutral',first,() => ({ url:f.url,format:'module' }));
    f.witness.hooks.resolve('neutral',second,() => ({ url:f.url,format:'module' }));
    f.witness.hooks.resolve('neutral',{ ...first,importAttributes:{ type:'json' } },() => ({ url:f.url,format:'json' }));
    expect(f.witness.snapshot().fileWitnesses.resolutions).toHaveLength(3);
    f.witness.hooks.resolve('neutral',first,() => ({ url:'file:///neutral/other.mjs',format:'module' }));
    expect(f.witness.snapshot().fileWitnesses.ineligible).toContain('resolution-changed');
  } finally { await f.close(); }
});
it('refuses mutation of input context during delegation and never changes its values back', () => {
  const witness = createCompilerModuleLoadWitness(), input = resolveContext();
  const result = { url:'file:///neutral/file.mjs',format:'module' };
  expect(witness.hooks.resolve('neutral',input,() => { input.conditions.push('changed'); return result; })).toBe(result);
  expect(input.conditions).toEqual(['node','import','changed']);
  expect(witness.snapshot().fileWitnesses.ineligible).toEqual(['resolution-unclosed']);
});
it('does not invoke metadata accessors, proxies or format serialization hooks', () => {
  const witness = createCompilerModuleLoadWitness(); let reads = 0, calls = 0;
  const source = { get format() { reads++; throw Error('PRIVATE_FORMAT'); },source:'' };
  const proxy = new Proxy({}, { get() { reads++; throw Error('PRIVATE_PROXY'); },getPrototypeOf() { reads++; throw Error('PRIVATE_PROXY'); },ownKeys() { reads++; throw Error('PRIVATE_PROXY'); } });
  const hooked = { format:{ toJSON() { reads++; throw Error('PRIVATE_JSON'); } },source:'' };
  for (const value of [source,proxy,hooked]) {
    expect(Reflect.apply(witness.hooks.load,undefined,['file:///neutral/file.mjs',loadContext(),() => { calls++; return value; }])).toBe(value);
  }
  const withAccessor = { ...resolveContext(),get parentURL(): string { reads++; throw Error('PRIVATE_PARENT'); } };
  const result = { url:'node:fs',format:'builtin' };
  expect(witness.hooks.resolve('fs',withAccessor,() => { calls++; return result; })).toBe(result);
  expect(reads).toBe(0); expect(calls).toBe(4);
  expect(witness.snapshot().fileWitnesses.files).toEqual([]); expect(witness.observation().incomplete).toBe(true);
});
it.each(['data:text/javascript,export default 1','https://neutral.invalid/module.mjs','file:///neutral/bad%2Fname.mjs','node:unknown-module'])('withholds unsupported loader location %s', url => {
  const witness = createCompilerModuleLoadWitness(), result = { url,format:'module' };
  expect(witness.hooks.resolve('neutral',resolveContext(),() => result)).toBe(result);
  expect(witness.observation().incomplete).toBe(true);
  expect(witness.snapshot().fileWitnesses.ineligible).toEqual(['resolution-unclosed']);
});
it('keeps callbacks transparent after close while making the witness unusable', async () => {
  const f = await fixture();
  try {
    f.witness.hooks.load(f.url,loadContext(),() => ({ format:'module',source:f.source }));
    f.witness.close(); let calls = 0;
    const result = { url:'node:fs',format:'builtin' };
    expect(f.witness.hooks.resolve('fs',resolveContext(),() => { calls++; return result; })).toBe(result);
    expect(calls).toBe(1); expect(f.witness.snapshot().fileWitnesses.ineligible).toEqual(['supplier-changed']);
    expect(f.witness.observation()).toMatchObject({ state:'closed',resolves:0,loads:1,incomplete:true });
  } finally { await f.close(); }
});

it('bounds retained loader metadata separately from observed source bytes and keeps delegation transparent at exhaustion', () => {
  const witness = createCompilerModuleLoadWitness(), result = { url:'node:fs',format:'builtin' }; let calls = 0;
  for (let index = 0; index < 256; index++) {
    const specifier = `${'n'.repeat(32700)}${index}`;
    expect(witness.hooks.resolve(specifier,resolveContext(),() => { calls++; return result; })).toBe(result);
  }
  expect(calls).toBe(256); expect(witness.snapshot().fileWitnesses.ineligible).toContain('witness-bound');
  expect(witness.observation().metadataBytes).toBeLessThanOrEqual(witness.observation().maximumMetadataBytes);
  expect(witness.observation().resolves).toBeLessThan(256);
});

it('keeps a cached dependency unproved even when another file in the same trace was captured', async () => {
  const f = await fixture();
  try {
    f.witness.hooks.resolve('observed',resolveContext(),() => ({ url:f.url,format:'module' }));
    f.witness.hooks.load(f.url,loadContext(),() => ({ format:'module',source:f.source }));
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBeUndefined();
    f.witness.hooks.resolve('cached',resolveContext(),() => ({ url:pathToFileURL(join(f.root,'cached.mjs')).href,format:'module' }));
    expect(f.witness.observation()).toMatchObject({ fileLoads:1,unobservedFileTargets:1,incomplete:true });
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBe('resolution-unclosed');
  } finally { await f.close(); }
});

it('distinguishes unspecified and explicit-null format hints during a delegated load', async () => {
  const f = await fixture();
  try {
    const supplied: Parameters<typeof f.witness.hooks.load>[1] = { ...loadContext(),format:undefined };
    const result = { format:'module',source:f.source };
    expect(f.witness.hooks.load(f.url,supplied,() => { supplied.format = null; return result; })).toBe(result);
    expect(f.witness.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed');
    expect(f.witness.snapshot().fileWitnesses.files).toEqual([]);
  } finally { await f.close(); }
});

it('keeps loader observations structurally separate from byte-cache witness inputs', () => {
  const witness = createCompilerModuleLoadWitness(), observation = witness.snapshot();
  expectTypeOf<typeof observation>().not.toMatchTypeOf<ArtifactWitnessSnapshot>();
  expect(observation.executionClosureQualified).toBe(false);
  expect(observation).not.toHaveProperty('files'); expect(observation).not.toHaveProperty('resolutions');
});

it('observes Node class-shaped contexts using own descriptors without touching inherited traps', async () => {
  const f = await fixture(); let reads = 0;
  try {
    const prototype = new Proxy({}, { get() { reads++; throw Error('PRIVATE_PROTOTYPE'); }, getPrototypeOf() { reads++; throw Error('PRIVATE_PROTOTYPE'); } });
    const resolving = Object.assign(Object.create(prototype),resolveContext());
    const loading = Object.assign(Object.create(prototype),loadContext());
    const resolved = { url:f.url,format:'module' }, loaded = { format:'module',responseURL:f.url,source:f.source };
    expect(f.witness.hooks.resolve('neutral',resolving,() => resolved)).toBe(resolved);
    expect(f.witness.hooks.load(f.url,loading,() => loaded)).toBe(loaded);
    expect(reads).toBe(0); expect(f.witness.observation().incomplete).toBe(false);
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBeUndefined();
  } finally { await f.close(); }
});
it('withholds inherited or accessor context fields and unknown own metadata without invoking them', async () => {
  const f = await fixture(); let reads = 0;
  try {
    for (const context of [Object.create(resolveContext()),
      Object.defineProperty({ ...resolveContext() },'conditions',{ enumerable:true,get() { reads++; throw Error('PRIVATE_CONTEXT'); } }),
      { ...resolveContext(),unknown:'private' }]) {
      const witness = createCompilerModuleLoadWitness(), result = { url:f.url,format:'module' };
      expect(witness.hooks.resolve('neutral',context,() => result)).toBe(result);
      expect(witness.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed');
    }
    expect(reads).toBe(0);
  } finally { await f.close(); }
});
it('withholds changed or accessor response URLs without reading any redirected target', async () => {
  const f = await fixture(); let reads = 0;
  try {
    for (const responseURL of ['file:///neutral/other.mjs','data:text/javascript,export const value = 1',null]) {
      const witness = createCompilerModuleLoadWitness(), result = { format:'module',source:f.source,responseURL };
      expect(witness.hooks.load(f.url,loadContext(),() => result)).toBe(result);
      expect(witness.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed');
      expect(witness.snapshot().fileWitnesses.files).toEqual([]);
    }
    const result = Object.defineProperty({ format:'module',source:f.source },'responseURL',{ enumerable:true,get() { reads++; throw Error('PRIVATE_RESPONSE_URL'); } });
    expect(f.witness.hooks.load(f.url,loadContext(),() => result)).toBe(result);
    expect(f.witness.observation().witness.incomplete).toBe(true);
    expect(f.witness.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed'); expect(reads).toBe(0);
  } finally { await f.close(); }
});

it('refuses individually inherited optional hints instead of recording an unspecified context', async () => {
  const f = await fixture(); let reads = 0;
  try {
    const resolving = Object.assign(Object.create({ get parentURL() { reads++; throw Error('PRIVATE_INHERITED_PARENT'); } }),
      { conditions:['node','import'],importAttributes:{} });
    const loading = Object.assign(Object.create({ get format() { reads++; throw Error('PRIVATE_INHERITED_FORMAT'); } }),
      { conditions:['node','import'],importAttributes:{} });
    const resolveWitness = createCompilerModuleLoadWitness(), resolved = { url:f.url,format:'module' };
    const loaded = { format:'module',responseURL:f.url,source:f.source };
    // Start complete: no empty-file or unresolved-target fallback may supply
    // this reason if the resolve guard itself is accidentally removed.
    expect(resolveWitness.hooks.load(f.url,loadContext(),() => loaded)).toBe(loaded);
    expect(resolveWitness.observation()).toMatchObject({ fileLoads:1,incomplete:false,witness:{ incomplete:false } });
    expect(resolveWitness.hooks.resolve('neutral',resolving,() => resolved)).toBe(resolved);
    expect(resolveWitness.observation().witness.incomplete).toBe(true);
    expect(resolveWitness.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed');
    expect(f.witness.hooks.load(f.url,loading,() => loaded)).toBe(loaded);
    expect(f.witness.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed');
    expect(f.witness.snapshot().fileWitnesses.files).toEqual([]); expect(reads).toBe(0);
  } finally { await f.close(); }
});

it.each(['string','buffer','view','array-buffer'])('accepts only Node own-source addition matching returned %s bytes', async kind => {
  const f = await fixture();
  try {
    const source = kind === 'string' ? f.source : kind === 'buffer' ? Buffer.from(f.source)
      : kind === 'view' ? Uint8Array.from(Buffer.from(f.source)) : Uint8Array.from(Buffer.from(f.source)).buffer;
    class LoaderContext { conditions = ['node','import']; importAttributes = {}; format = 'module'; }
    const loading = new LoaderContext(), result = { format:'module',source };
    expect(f.witness.hooks.load(f.url,loading,(url,supplied) => {
      expect(url).toBe(f.url); expect(supplied).toBe(loading);
      if (!supplied) throw Error('NEUTRAL_CONTEXT_MISSING');
      Object.assign(supplied,{ source }); return result;
    })).toBe(result);
    expect(f.witness.observation()).toMatchObject({ fileLoads:1,incomplete:false,witness:{ incomplete:false } });
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBeUndefined();
    const outcomes = f.witness.snapshot().fileWitnesses.resolutions.filter(row => JSON.parse(row.query)[0] === 'node-load');
    expect(outcomes).toHaveLength(1); const outcome = outcomes[0];
    if (!outcome) throw Error('NEUTRAL_LOAD_OUTCOME_MISSING');
    expect(JSON.parse(outcome.outcome)[3]).toBe(true);
    expect(JSON.stringify(f.witness.snapshot())).not.toContain(f.source);
  } finally { await f.close(); }
});
it.each(['different-source','accessor-source','unknown-field','changed-hint','preexisting-source'])('refuses %s around a delegated source addition', async kind => {
  const f = await fixture(); let reads = 0;
  try {
    const loading = loadContext(), source = Buffer.from(f.source), result = { format:'module',source };
    if (kind === 'preexisting-source') Object.assign(loading,{ source });
    expect(f.witness.hooks.load(f.url,loading,(_url,supplied) => {
      if (!supplied) throw Error('NEUTRAL_CONTEXT_MISSING');
      if (kind === 'accessor-source') Object.defineProperty(supplied,'source',{ enumerable:true,get() { reads++; throw Error('PRIVATE_SOURCE'); } });
      else Object.assign(supplied,{ source:kind === 'different-source' ? Buffer.from(source) : source });
      if (kind === 'unknown-field') Object.assign(supplied,{ privateHint:'private' });
      if (kind === 'changed-hint') supplied.format = 'commonjs';
      return result;
    })).toBe(result);
    expect(f.witness.observation().witness.incomplete).toBe(true);
    expect(f.witness.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed');
    expect(f.witness.snapshot().fileWitnesses.files).toEqual([]); expect(reads).toBe(0);
  } finally { await f.close(); }
});

interface RecordedNodeShape { keys: string[]; types: Record<string, string>; sourceType: string; dataOnly: boolean; }
interface RecordedNodeRow { hook: 'resolve' | 'load'; before: RecordedNodeShape; after: RecordedNodeShape; result: RecordedNodeShape; }
const realNodeShapes: { runtime: string; observedCallbackRows: number; rows: RecordedNodeRow[] } = JSON.parse(
  await readFile(new URL('./fixtures/node22-module-load-shapes.json',import.meta.url),'utf8'));
it.each(realNodeShapes.rows.map((row,index) => ({ row,index })))('accepts recorded Node22 callback shape $index using inert delegates', async ({ row }) => {
  const f = await fixture();
  try {
    const source = row.result.sourceType === 'string' ? f.source : Buffer.from(f.source);
    const format = typeof source === 'string' ? 'commonjs' : 'module';
    const fields = (shape: RecordedNodeShape) => Object.fromEntries(shape.keys.map(key => {
      const tag = shape.types[key]; let value: unknown;
      if (key === 'conditions' && tag === 'array') value = ['node','import'];
      else if (key === 'importAttributes' && ['object','undefined'].includes(tag ?? '')) value = tag === 'undefined' ? undefined : {};
      else if (key === 'format' && ['string','undefined'].includes(tag ?? '')) value = tag === 'undefined' ? undefined : format;
      else if (['url','parentURL'].includes(key) && tag === 'string') value = f.url;
      else if (key === 'source' && ['string','buffer'].includes(tag ?? '')) value = source;
      else throw Error('NEUTRAL_RECORDED_SHAPE_UNSUPPORTED');
      return [key,value];
    }));
    expect(realNodeShapes.runtime).toBe('v22.22.1'); expect(realNodeShapes.observedCallbackRows).toBe(14);
    expect([row.before.dataOnly,row.after.dataOnly,row.result.dataOnly]).toEqual([true,true,true]);
    if (row.hook === 'resolve') {
      const context = Object.assign(resolveContext(),fields(row.before));
      const result = Object.assign({ url:f.url },fields(row.result));
      f.witness.hooks.load(f.url,loadContext(),() => ({ format:'module',source:f.source }));
      expect(f.witness.observation().incomplete).toBe(false);
      expect(f.witness.hooks.resolve('neutral-recorded',context,(_arg,supplied) => {
        expect(supplied).toBe(context); Object.assign(context,fields(row.after)); return result;
      })).toBe(result);
      expect(f.witness.snapshot().fileWitnesses.resolutions).toHaveLength(2);
    } else {
      const context = Object.assign(loadContext(format),fields(row.before));
      const result = Object.assign({ format,source },fields(row.result));
      expect(f.witness.hooks.load(f.url,context,(_arg,supplied) => {
        expect(supplied).toBe(context); Object.assign(context,fields(row.after)); return result;
      })).toBe(result);
      expect(f.witness.observation().fileLoads).toBe(1);
    }
    expect(f.witness.observation().witness.incomplete).toBe(false);
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBeUndefined();
  } finally { await f.close(); }
});

it('keeps own unspecified import attributes distinct from an empty attribute map', () => {
  const witness = createCompilerModuleLoadWitness(), result = { url:'node:fs',format:'builtin' };
  for (const importAttributes of [undefined,{}]) {
    const context = Object.assign(resolveContext(),{ importAttributes });
    expect(witness.hooks.resolve('node:fs',context,() => result)).toBe(result);
  }
  const resolutions = witness.snapshot().fileWitnesses.resolutions;
  expect(resolutions).toHaveLength(2); expect(new Set(resolutions.map(row => row.query)).size).toBe(2);
  expect(witness.observation().witness.incomplete).toBe(false);
});
it.each(['resolve-undefined-to-empty','resolve-empty-to-undefined','load-undefined-to-empty','load-empty-to-undefined'])('withholds %s attribute drift during delegation', async kind => {
  const f = await fixture();
  try {
    const startsUndefined = kind.includes('undefined-to-empty'), before = startsUndefined ? undefined : {}, after = startsUndefined ? {} : undefined;
    if (kind.startsWith('resolve')) {
      const context = Object.assign(resolveContext(),{ importAttributes:before }), result = { url:f.url,format:'module' };
      expect(f.witness.hooks.resolve('neutral',context,() => { Object.assign(context,{ importAttributes:after }); return result; })).toBe(result);
    } else {
      const context = Object.assign(loadContext(),{ importAttributes:before }), result = { format:'module',source:f.source };
      expect(f.witness.hooks.load(f.url,context,() => { Object.assign(context,{ importAttributes:after }); return result; })).toBe(result);
    }
    expect(f.witness.observation().witness.incomplete).toBe(true);
    expect(f.witness.snapshot().fileWitnesses.files).toEqual([]);
  } finally { await f.close(); }
});
it.each([null,0,false,'',1,'value',[]])('refuses malformed own attribute value %j', async importAttributes => {
  const f = await fixture();
  try {
    const context = loadContext(), result = { format:'module',source:f.source };
    Object.assign(context,{ importAttributes });
    expect(f.witness.hooks.load(f.url,context,() => result)).toBe(result);
    expect(f.witness.observation().witness.incomplete).toBe(true);
    expect(f.witness.snapshot().fileWitnesses.files).toEqual([]);
  } finally { await f.close(); }
});
it.each(['shared','shared-view','proxy-view','boxed-string','opaque'])('refuses unsupported %s source in an exact four-key post-load context', async kind => {
  const f = await fixture(); let reads = 0;
  const file = vi.spyOn(ArtifactWitnessSession.prototype,'file');
  try {
    const source = kind === 'shared' ? new SharedArrayBuffer(8) : kind === 'shared-view' ? new Uint8Array(new SharedArrayBuffer(8))
      : kind === 'proxy-view' ? new Proxy(Uint8Array.of(1),{ get() { reads++; throw Error('PRIVATE_SOURCE_PROXY'); },getPrototypeOf() { reads++; throw Error('PRIVATE_SOURCE_PROXY'); } })
      : kind === 'boxed-string' ? Object(f.source) : Object.defineProperty({},Symbol.toPrimitive,{ get() { reads++; throw Error('PRIVATE_SOURCE_COERCION'); } });
    const context = loadContext(), result = { format:'module',source };
    expect(f.witness.hooks.load(f.url,context,(_url,supplied) => {
      if (!supplied) throw Error('NEUTRAL_CONTEXT_MISSING');
      Object.assign(supplied,{ source }); return result;
    })).toBe(result);
    expect(f.witness.observation().witness.incomplete).toBe(true);
    expect(f.witness.snapshot().fileWitnesses.files).toEqual([]); expect(reads).toBe(0);
    expect(file).not.toHaveBeenCalled();
  } finally { file.mockRestore(); await f.close(); }
});
it.each(['substituted-fourth-key','dropped-original-hint'])('withholds %s instead of accepting a source addition', async kind => {
  const f = await fixture();
  try {
    const context = loadContext(), result = { format:'module',source:f.source };
    expect(f.witness.hooks.load(f.url,context,(_url,supplied) => {
      if (!supplied) throw Error('NEUTRAL_CONTEXT_MISSING');
      if (kind === 'substituted-fourth-key') Object.assign(supplied,{ alternateSource:f.source });
      else { Reflect.deleteProperty(supplied,'format'); Object.assign(supplied,{ source:f.source }); }
      return result;
    })).toBe(result);
    expect(f.witness.observation().witness.incomplete).toBe(true);
    expect(f.witness.snapshot().fileWitnesses.files).toEqual([]);
  } finally { await f.close(); }
});
it('refuses a source string above the remaining read budget before UTF-8 sizing or file verification', async () => {
  const f = await fixture(); let sourceSizing = 0;
  // A V8 rope is not flattened by this test. A forbidden sizing call throws
  // before materialization, including in the physical guard-removal control.
  const source = 'x'.repeat(f.witness.observation().witness.maximumReadBytes + 1);
  const original = Buffer.byteLength, sizing = vi.spyOn(Buffer,'byteLength').mockImplementation((value,encoding) => {
    if (value === source) { sourceSizing++; throw Error('NEUTRAL_SOURCE_SIZING_REACHED'); }
    return original(value,encoding);
  });
  try {
    const context = loadContext(), result = { format:'module',source };
    expect(f.witness.hooks.load(f.url,context,(_url,supplied) => {
      if (!supplied) throw Error('NEUTRAL_CONTEXT_MISSING');
      Object.assign(supplied,{ source }); return result;
    })).toBe(result);
    expect(f.witness.snapshot().fileWitnesses.ineligible).toContain('witness-bound');
    expect(f.witness.observation()).toMatchObject({ fileLoads:0,metadataBytes:0,witness:{ observedBytes:0,incomplete:true } });
    expect(sourceSizing).toBe(0);
  } finally { sizing.mockRestore(); await f.close(); }
});


// Captured from the claimed, fixed seven-case Node22 child. Values are replayed
// verbatim; only neutral file URLs and bytes are substituted. No real hooks run.
interface RecordedNodeValues extends RecordedNodeShape {
  values: {
    conditions?: string[];
    format?: { state: 'unspecified' } | { state: 'value'; value: string };
    importAttributes?: { state: 'unspecified' } | { state: 'value'; entries: [string, string][] };
  };
}
interface RecordedValueRow {
  case: string;
  hook: 'resolve' | 'load';
  before: RecordedNodeValues;
  after: RecordedNodeValues;
  result: RecordedNodeValues;
  sourceAdded?: boolean;
  sameReturnedSource?: boolean;
}
const realNodeValues: { runtime: string; observedCallbackRows: number; fixedCases: string[]; rows: RecordedValueRow[] } = JSON.parse(
  await readFile(new URL('./fixtures/node22-module-load-values.json',import.meta.url),'utf8'));
it.each(realNodeValues.rows.map((row,index) => ({ row,index })))('replays actual Node22 values for callback $index without inferring format from source type', async ({ row }) => {
  const f = await fixture('123');
  try {
    const load = row.hook === 'load' ? row : realNodeValues.rows.find(candidate => candidate.hook === 'load' && candidate.case === row.case);
    if (!load) throw Error('NEUTRAL_RECORDED_LOAD_MISSING');
    const source = load.result.sourceType === 'string' ? f.source : Buffer.from(f.source);
    expect(['string','buffer']).toContain(load.result.sourceType);
    const fields = (shape: RecordedNodeValues) => Object.fromEntries(shape.keys.map(key => {
      let value: unknown;
      if (key === 'conditions') {
        expect(shape.types[key]).toBe('array'); expect(shape.values.conditions).toBeDefined(); value = shape.values.conditions;
      } else if (key === 'importAttributes') {
        const tag = shape.values.importAttributes;
        if (!tag) throw Error('NEUTRAL_RECORDED_ATTRIBUTES_MISSING');
        value = tag.state === 'unspecified' ? undefined : Object.fromEntries(tag.entries);
        expect(shape.types[key]).toBe(tag.state === 'unspecified' ? 'undefined' : 'object');
      } else if (key === 'format') {
        const tag = shape.values.format;
        if (!tag) throw Error('NEUTRAL_RECORDED_FORMAT_MISSING');
        value = tag.state === 'unspecified' ? undefined : tag.value;
        expect(shape.types[key]).toBe(tag.state === 'unspecified' ? 'undefined' : 'string');
      } else if (['url','parentURL'].includes(key)) value = f.url;
      else if (key === 'source') value = source;
      else throw Error('NEUTRAL_RECORDED_VALUE_UNSUPPORTED');
      return [key,value];
    }));
    expect(realNodeValues.runtime).toBe('v22.22.1'); expect(realNodeValues.observedCallbackRows).toBe(18);
    expect(realNodeValues.fixedCases).toHaveLength(7);
    expect([row.before.dataOnly,row.after.dataOnly,row.result.dataOnly]).toEqual([true,true,true]);
    const context = Object.assign(loadContext(),fields(load.before)), result = Object.assign({ format:'module',source },fields(load.result));
    expect(f.witness.hooks.load(f.url,context,(_arg,supplied) => {
      expect(supplied).toBe(context); Object.assign(context,fields(load.after)); return result;
    })).toBe(result);
    expect(f.witness.observation()).toMatchObject({ fileLoads:1,incomplete:false,witness:{ incomplete:false } });
    if (row.hook === 'resolve') {
      const resolving = Object.assign(resolveContext(),fields(row.before)), resolved = Object.assign({ url:f.url },fields(row.result));
      expect(f.witness.hooks.resolve('neutral-recorded-value',resolving,(_arg,supplied) => {
        expect(supplied).toBe(resolving); Object.assign(resolving,fields(row.after)); return resolved;
      })).toBe(resolved);
    }
    expect(f.witness.observation().witness.incomplete).toBe(false);
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBeUndefined();
    expect(f.witness.snapshot().executionClosureQualified).toBe(false);
  } finally { await f.close(); }
});
it.each([
  { name:'cjs-via-import',format:'commonjs',attributes:{ state:'value',entries:[] },conditions:['node','import','module-sync','node-addons'] },
  { name:'esm-via-require',format:'module',attributes:{ state:'unspecified' },conditions:['require','node','node-addons','module-sync'] },
])('keeps the captured $name attributes independent of format and distinct from the opposite tag', async ({ name,format,attributes,conditions }) => {
  const row = realNodeValues.rows.find(candidate => candidate.case === name && candidate.hook === 'load');
  if (!row) throw Error('NEUTRAL_RECORDED_INTEROP_MISSING');
  expect(row.before.values).toEqual({ conditions,format:{ state:'value',value:format },importAttributes:attributes });
  const f = await fixture('123');
  try {
    const result = { format,source:f.source };
    for (const importAttributes of [undefined,{}]) {
      // Node22's observed own undefined is narrower in @types/node. Keep the
      // runtime value intact while extending the existing typed context.
      const context = Object.assign(loadContext(format),{ conditions,importAttributes });
      expect(f.witness.hooks.load(f.url,context,() => result)).toBe(result);
      expect(f.witness.observation().incomplete).toBe(false);
    }
    const resolutions = f.witness.snapshot().fileWitnesses.resolutions;
    expect(resolutions).toHaveLength(2); expect(new Set(resolutions.map(row => row.query)).size).toBe(2);
    expect(await revalidateArtifactFileWitnesses(f.witness.snapshot().fileWitnesses)).toBeUndefined();
    expect(f.witness.snapshot().executionClosureQualified).toBe(false);
  } finally { await f.close(); }
});

it.each([['x.mjs','javascript'],['x.json','json'],['x.node','native'],['x.wasm','wasm'],['x.txt','other']] as const)('counts unresolved %s by closed target class without disclosing the URL', (file,kind)=>{
  const witness=createCompilerModuleLoadWitness(),url=`file:///private/neutral-secret/${file}`;
  witness.hooks.resolve('neutral',resolveContext(),()=>({url,format:'module'}));
  const diagnostics=witness.snapshot().diagnostics;
  expect(diagnostics?.targets.find(row=>row.kind===kind)).toEqual({kind,loaded:0,unobserved:1});
  expect(diagnostics?.checks).toEqual([{code:'no-file-load',count:1},{code:'resolve-without-load',count:1}]);
  expect(diagnostics?.misses).toEqual([{code:'resolution-unclosed',count:1}]);
  expect(JSON.stringify(diagnostics)).not.toContain('neutral-secret');
  expect(Object.isFrozen(diagnostics?.checks)).toBe(true);
});
it('keeps the first observer check and miss counts stable across snapshots; source failure does not alter the delegated value',()=>{
  const witness=createCompilerModuleLoadWitness(),result={format:'module',source:undefined};
  expect(witness.hooks.load('file:///neutral/opaque.mjs',loadContext(),()=>result)).toBe(result);
  const first=witness.snapshot().diagnostics;
  expect(first?.checks).toEqual([{code:'no-file-load',count:1},{code:'source-unavailable',count:1}]);
  expect(first?.misses).toEqual([{code:'resolution-unclosed',count:1}]);
  expect(witness.snapshot().diagnostics).toEqual(first);
});

// One rejected root latches the observer. Pending resolves need not denote
// separate cached-module failures: subsequent loads still delegate unchanged.
it('keeps thirteen pending resolutions after one root refusal without claiming thirteen independent loader defects',async()=>{
 const f=await fixture();
 try{
  const witness=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root]);
  const returned={format:'module',source:f.source};
  expect(witness.hooks.load(f.url,loadContext(),()=>returned)).toBe(returned);
  // The outside pathname is metadata only: the lexical root guard refuses
  // before realpath/file witness IO. Other URLs use the same real fixture.
  const urls=Array.from({length:13},(_,index)=>index===0?pathToFileURL(join(f.root,'..','neutral-outside-not-read.mjs')).href:`${f.url}?pending=${index}`);
  for(const url of urls)witness.hooks.resolve(url,resolveContext(),()=>({url,format:'module'}));
  let delegated=0;
  for(const url of urls)expect(witness.hooks.load(url,loadContext(),()=>{delegated++;return returned;})).toBe(returned);
  expect(delegated).toBe(13);
  expect(witness.observation()).toMatchObject({fileLoads:1,unobservedFileTargets:13,incomplete:true});
  const snapshot=witness.snapshot();
  expect(snapshot.diagnostics?.checks).toEqual([{code:'resolve-without-load',count:13},{code:'root',count:1},{code:'root-lexical',count:1}]);
  expect(snapshot.diagnostics?.misses).toEqual([{code:'configuration-unclosed',count:1},{code:'resolution-unclosed',count:1}]);
  expect(snapshot.fileWitnesses.files.map(row=>row.path)).toEqual([f.file]);
  expect(JSON.stringify(snapshot.diagnostics)).not.toContain(f.root);
 }finally{await f.close();}
});

const rootRefusalKinds:readonly('normalization'|'lexical'|'physical')[]=['normalization','lexical','physical'];
it.each(rootRefusalKinds)('reports only the first closed %s root predicate while retaining the same refusal and delegated bytes',async kind=>{
 const f=await fixture(),other=await fixture();
 try{
  const witness=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root]);
  const link=join(f.root,'linked.mjs');
  if(kind==='physical')await symlink(other.file,link);
  const url=kind==='normalization'?`${pathToFileURL(f.root).href}//module.mjs`:kind==='lexical'?other.url:pathToFileURL(link).href;
  const returned={format:'module',source:f.source};let delegated=0;
  expect(witness.hooks.load(url,loadContext(),()=>{delegated++;return returned;})).toBe(returned);
  expect(delegated).toBe(1);
  const snapshot=witness.snapshot();
  expect(snapshot.diagnostics?.checks).toEqual([{code:'no-file-load',count:1},{code:'root',count:1},{code:`root-${kind}`,count:1}]);
  expect(snapshot.fileWitnesses.files).toEqual([]);
  expect(snapshot.fileWitnesses.ineligible).toEqual(['configuration-unclosed','resolution-unclosed']);
  expect(witness.observation().incomplete).toBe(true);
  const encoded=JSON.stringify(snapshot.diagnostics);expect(encoded).not.toContain(f.root);expect(encoded).not.toContain(other.root);
 }finally{await f.close();await other.close();}
});

it('does not mislabel an unobserved physical path as an observed containment failure',async()=>{
 const f=await fixture();
 try{
  const witness=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root]);
  const returned={format:'module',source:f.source},url=pathToFileURL(join(f.root,'missing-owned.mjs')).href;
  expect(witness.hooks.load(url,loadContext(),()=>returned)).toBe(returned);
  const snapshot=witness.snapshot();
  expect(snapshot.diagnostics?.checks).toEqual([{code:'no-file-load',count:1},{code:'read',count:1}]);
  expect(snapshot.diagnostics?.misses).toEqual([{code:'read-indeterminate',count:1},{code:'resolution-unclosed',count:1}]);
  expect(snapshot.fileWitnesses.files).toEqual([]);
 }finally{await f.close();}
});


const rootSuffixCases:readonly Readonly<{value:string;kind:CompilerModuleRootRefusal['suffix']}>[]=[{value:'',kind:'none'},{value:'?PRIVATE_QUERY',kind:'query'},{value:'#PRIVATE_FRAGMENT',kind:'fragment'},{value:'?PRIVATE_QUERY#PRIVATE_FRAGMENT',kind:'query-and-fragment'},{value:'?',kind:'query'},{value:'#',kind:'fragment'},{value:'?#',kind:'query-and-fragment'}];
it.each(rootSuffixCases)('captures the first lexical root relation and resolution class without outside-root IO or public operands ($kind)',async({value,kind})=>{
 const f=await fixture();try{
  const witness=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],undefined,[{role:'source',root:f.root}]);
  const outside=pathToFileURL(join(f.root,'..','neutral-unread-root-target.mjs')).href+value;
  const context={...resolveContext(),parentURL:f.url},result={format:'module',source:f.source};let delegated=0;
  witness.hooks.resolve('../neutral-unread-root-target.mjs',context,()=>({url:outside,format:'module'}));
  expect(witness.hooks.load(outside,loadContext(),()=>{delegated++;return result;})).toBe(result);
  const first=witness.snapshot().diagnostics?.rootRefusal;
  expect(first).toEqual({predicate:'lexical',target:'javascript',format:'module',targetStore:'other',suffix:kind,unitRelation:'other',parent:'selected-root',specifier:'relative',roots:[{role:'source',up:1}]});
  expect(witness.snapshot().fileWitnesses.files).toEqual([]);
  witness.hooks.load('file:///neutral/another-outside.mjs',loadContext(),()=>{delegated++;return result;});
  expect(witness.snapshot().diagnostics?.rootRefusal).toEqual(first);expect(delegated).toBe(2);
  expect(witness.snapshot().diagnostics?.checks).toContainEqual({code:'root-lexical',count:1});
  expect(JSON.stringify(first)).not.toContain(f.root);expect(JSON.stringify(first)).not.toContain('neutral-unread-root-target');expect(JSON.stringify(first)).not.toContain('PRIVATE_QUERY');expect(JSON.stringify(first)).not.toContain('PRIVATE_FRAGMENT');
 }finally{await f.close();}
});
it('strictly bounds root-refusal DATA and never invokes private getters or proxy traps',()=>{
 const value={predicate:'lexical',target:'javascript',format:'module',targetStore:'other',suffix:'none',unitRelation:'other',parent:'selected-root',specifier:'bare',roots:[{role:'source',up:1}]};
 expect(snapshotCompilerModuleRootRefusal(value)).toEqual(value);const copied=snapshotCompilerModuleRootRefusal(value);
 expect(Object.isFrozen(copied.roots)).toBe(true);expect(Object.isFrozen(copied.roots[0])).toBe(true);
 const getter=vi.fn(()=>'/PRIVATE_ROOT'),trap=vi.fn(()=>{throw Error('PRIVATE_TRAP');});
 for(const invalid of [{...value,path:'/PRIVATE_ROOT'},{...value,roots:[{role:'source',up:129}]},{...value,roots:[{role:'source',up:1},{role:'source',up:2}]},{...value,roots:[{role:'unknown',up:1}]},Object.defineProperty({...value},'target',{enumerable:true,get:getter}),new Proxy(value,{ownKeys:trap})])expect(()=>snapshotCompilerModuleRootRefusal(invalid)).toThrow('COMPILER_MODULE_ROOT_REFUSAL_INVALID');
 expect(getter).not.toHaveBeenCalled();expect(trap).not.toHaveBeenCalled();
});


it('marks distinct resolutions to the rejected load as ambiguous instead of inventing its causal parent',async()=>{
 const f=await fixture();try{
  const witness=createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(),[f.root],undefined,[{role:'source',root:f.root}]),outside=pathToFileURL(join(f.root,'..','neutral-unread-ambiguous.mjs')).href;
  witness.hooks.resolve('../neutral-unread-ambiguous.mjs',{...resolveContext(),parentURL:f.url},()=>({url:outside,format:'module'}));
  witness.hooks.resolve('neutral-vendor',{...resolveContext(),parentURL:'file:///neutral/other-parent.mjs'},()=>({url:outside,format:'module'}));
  const result={format:'module',source:f.source};expect(witness.hooks.load(outside,loadContext(),()=>result)).toBe(result);
  expect(witness.snapshot().diagnostics?.rootRefusal).toMatchObject({predicate:'lexical',parent:'ambiguous',specifier:'ambiguous',roots:[{role:'source',up:1}]});
  expect(witness.snapshot().fileWitnesses.files).toEqual([]);
 }finally{await f.close();}
});

it('witnesses Node 22 ambiguous .js require loads when real source bytes are returned, while still refusing opaque or non-require loads', async () => {
  const f = await fixture();
  try {
    const cjsFile = join(f.root, 'neutral-cjs.js'), cjsUrl = pathToFileURL(cjsFile).href, cjsSource = 'module.exports = { ok: true };\n';
    await writeFile(cjsFile, cjsSource);
    const witness = createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(), [f.root]);
    const requireResolve = { conditions: ['require', 'node', 'node-addons', 'module-sync'], importAttributes: {}, parentURL: f.url };
    const requireLoad = { conditions: ['require', 'node', 'node-addons', 'module-sync'], importAttributes: {}, format: undefined };
    witness.hooks.resolve('./neutral-cjs.js', requireResolve, () => ({ url: cjsUrl, format: undefined }));
    const loaded = { format: undefined, source: cjsSource };
    expect(witness.hooks.load(cjsUrl, requireLoad, () => loaded)).toBe(loaded);
    expect(witness.observation()).toMatchObject({ fileLoads: 1, unobservedFileTargets: 0, incomplete: false });
    expect(witness.snapshot().fileWitnesses.ineligible).toEqual([]);
    expect(await revalidateArtifactFileWitnesses(witness.snapshot().fileWitnesses)).toBeUndefined();

    // Opaque (missing source) ambiguous require MUST still refuse with format-unsupported.
    const opaqueWitness = createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(), [f.root]);
    opaqueWitness.hooks.load(cjsUrl, requireLoad, () => ({ format: undefined, source: undefined }));
    expect(opaqueWitness.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed');
    expect(opaqueWitness.snapshot().diagnostics?.checks).toContainEqual({ code: 'format-unsupported', count: 1 });

    // Non-require (ESM import) with undefined format MUST still refuse even when source bytes exist.
    const importWitness = createCompilerModuleLoadWitnessWithSession(new ArtifactWitnessSession(), [f.root]);
    importWitness.hooks.load(cjsUrl, { ...loadContext(), format: undefined }, () => ({ format: undefined, source: cjsSource }));
    expect(importWitness.snapshot().fileWitnesses.ineligible).toContain('resolution-unclosed');
    expect(importWitness.snapshot().diagnostics?.checks).toContainEqual({ code: 'format-unsupported', count: 1 });
  } finally { await f.close(); }
});
