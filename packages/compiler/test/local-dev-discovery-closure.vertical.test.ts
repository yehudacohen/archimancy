// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Actual canonical option/plugin factories, syntax candidate and private-file
// reproof. esbuild results are explicit inert seams: no helper or
// authored module evaluation, actual resolver or full closure qualification.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { BuildOptions, Metafile, OnLoadArgs, OnLoadResult, PluginBuild } from 'esbuild';
import { afterEach, expect, it, vi } from 'vitest';
import { compilerDiscoveryBuildOptions } from '../src/pipeline/entrypoint-discovery-build.js';
import { handlerSourceMetadataPlugin } from '../src/pipeline/entrypoint-handler-instrumentation.js';
import { createLocalDevModuleBodyTracker } from '../src/pipeline/local-dev-body-source-tracker.js';
import { createLocalDevDiscoveryClosure } from '../src/pipeline/local-dev-discovery-closure.js';
import {createCompilationObservation} from '../src/pipeline/compilation-observation.js';
import {localDevQueryRequestObservation,readLocalDevQueryRequestObservation} from '../src/pipeline/local-dev-query-request-observation.js';
import type {LocalDevRuntimeFootprintOwner} from '../src/pipeline/local-dev-runtime-footprint.js';
import { maximumLocalDevQueryRequests } from '../src/pipeline/local-dev-query-protocol.js';
import { absoluteExternalPackagePlugin } from '../src/pipeline/runtime-entrypoint.js';

const seam = vi.hoisted(() => ({ footprint:Object.freeze({kind:'cold-runtime-footprint-owner'}),
  footprintChecks: vi.fn(),
  resolverOptions: [] as BuildOptions[], resolverBytes: 'export const stable = true;', resolverExternal: undefined as string | undefined,
  resolverExternalFor: undefined as undefined | ((index: number) => string),
  resolverMember: undefined as string | undefined, missing: false,
  duringResolver: undefined as undefined | (() => Promise<void>) })); // typecast: inert esbuild state only.
vi.mock('../src/bundling/compiler-esbuild-api.js', async original => ({ ...await original<typeof import('../src/bundling/compiler-esbuild-api.js')>(), build: async (options: BuildOptions) => {
  const buildIndex = seam.resolverOptions.length;
  seam.resolverOptions.push(options); await seam.duringResolver?.();
  const entry = Array.isArray(options.entryPoints) ? options.entryPoints[0] : undefined;
  if (typeof entry !== 'string' || !options.outfile) throw Error('NEUTRAL_OPTIONS');
  const inputs: Metafile['inputs'] = seam.missing ? {} : { [entry]: { bytes:100,imports:[] },
    ...(seam.resolverMember ? { [seam.resolverMember]: { bytes:10,imports:[] } } : {}) };
  const external = seam.resolverExternalFor?.(buildIndex) ?? seam.resolverExternal;
  return { metafile: { inputs, outputs: { [options.outfile]: { bytes:seam.resolverBytes.length,inputs:{},
    imports:external ? [{ path:external,external:true,kind:'import-statement' }] : [],exports:[] } } },
    outputFiles:[{ path:options.outfile,contents:Buffer.from(seam.resolverBytes) }] };
}, context: async () => { throw Error('NEUTRAL_DUPLICATE_CONTEXT'); } }));
// Only this exact inert token reaches the paired-build branch. It supplies no
// real footprint/unit/native authority; actual byte modules and codecs remain.
vi.mock('../src/pipeline/local-dev-runtime-footprint.js',async original=>({
 ...await original<typeof import('../src/pipeline/local-dev-runtime-footprint.js')>(),
 isColdLocalDevRuntimeFootprintOwner:(value:unknown)=>value===seam.footprint,
 assertColdLocalDevRuntimeFootprintCurrent:async(value:unknown,digest:unknown,baseline:unknown,edited:unknown)=>{
  if(value!==seam.footprint)throw Error('NEUTRAL_FOOTPRINT_REQUIRED');
  seam.footprintChecks(digest,baseline,edited);
 },
}));
const digest = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
async function fixture(runtimeFootprint?:LocalDevRuntimeFootprintOwner) {
  seam.footprintChecks.mockClear();
  seam.resolverOptions.length = 0; seam.resolverBytes = 'export const stable = true;';
  seam.resolverExternal = undefined; seam.resolverExternalFor = undefined; seam.resolverMember = undefined; seam.duringResolver = undefined; seam.missing = false;
  const root = await mkdtemp(join(tmpdir(), 'neutral-discovery-closure-')), file = join(root, 'application.ts');
  // A non-literal dynamic load makes every warm check run both fresh builds,
  // which these tests exercise; resolver proof reuse has its own tests.
  const source = 'export const run = () => 1;\nexport const load = (path) => import(path);', next = source.replace('=> 1','=> 2'); await writeFile(file, source);
  const tracker = createLocalDevModuleBodyTracker({ sourceName: file, source, callbacks: [{ line: 1, column: 'export const run = '.length + 1 }] });
  if (tracker.kind !== 'captured') throw Error('NEUTRAL_TRACKER');
  const candidate = tracker.inspect(next); if (candidate.kind !== 'body-candidate') throw Error('NEUTRAL_CANDIDATE');
  const owner = createLocalDevDiscoveryClosure({ entrypoint: file, modulePath: file, baselineSource: source, privateRoot: root, sourceBundleDigest: digest(seam.resolverBytes),...(runtimeFootprint?{runtimeFootprint}:{}) });
  return { root, file, source, next, candidate, owner, close: async () => { await owner.close(); await rm(root, { recursive: true, force: true }); } };
}
afterEach(() => { seam.duringResolver = undefined; });

it('uses the same canonical discovery options and plugin order for cold and retained reproof', () => {
  const cold = compilerDiscoveryBuildOptions('/neutral/application.ts','/neutral/discovery.mjs');
  const retained = compilerDiscoveryBuildOptions('/neutral/application.ts','/neutral/discovery.mjs', { path: '/neutral/application.ts', source: 'throw Error("NEVER_EVALUATE")' });
  const { plugins: first, ...plain } = cold, { plugins: second, ...other } = retained;
  expect(plain).toEqual(other); expect(first?.map(p => p.name)).toEqual(second?.map(p => p.name));
  expect(first?.map(p => p.name)).toHaveLength(4); expect(cold).not.toHaveProperty('write');
});
it('checks discovery once per phase using fresh resolver state and no second context', async () => {
  const f = await fixture();
  try {
    await f.owner.initialize(); await writeFile(f.file, f.next); await f.owner.assertCurrent(f.candidate);
    expect(seam.resolverOptions).toHaveLength(2);
    expect(seam.resolverOptions[0]?.plugins?.[0]).not.toBe(seam.resolverOptions[1]?.plugins?.[0]);
    expect(f.owner.observation().resolverChecks).toBe(2);
    expect(seam.resolverOptions[0]).toMatchObject({ write: false, metafile: true });
    expect(f.owner.observation()).toMatchObject({ ready: true, checks: 2, maximumChecks: 2 * maximumLocalDevQueryRequests + 1 });
    await f.owner.close();
    await expect(f.owner.initialize()).rejects.toThrow('check=closed');
  } finally { await f.close(); }
});

it('checks both fresh resolver outputs in one final footprint proof after the opening check', async () => {
  const f = await fixture(seam.footprint);
  try {
    await f.owner.initialize();
    await writeFile(f.file, f.next);
    seam.footprintChecks.mockClear();
    seam.resolverExternalFor = index => index === 1 ? 'node:fs' : 'node:path';
    await f.owner.assertCurrent(f.candidate);
    expect(seam.footprintChecks.mock.calls).toEqual([
      [expect.any(String), [], undefined],
      [expect.any(String), [{path:'node:fs',kind:'import-statement',external:true}], [{path:'node:path',kind:'import-statement',external:true}]],
    ]);
  } finally { await f.close(); }
});

it('runs one complete runtime-footprint proof on the warm resolver-reuse fast path without an extra empty opening check', async () => {
  seam.footprintChecks.mockClear();
  seam.resolverOptions.length = 0; seam.resolverBytes = 'export const stable = true;';
  seam.resolverExternal = 'node:fs'; seam.resolverExternalFor = undefined; seam.resolverMember = undefined; seam.duringResolver = undefined; seam.missing = false;
  const root = await mkdtemp(join(tmpdir(), 'neutral-discovery-closure-reuse-')), file = join(root, 'application.ts');
  const source = 'export const run = () => 1;\n', next = source.replace('=> 1', '=> 2');
  await writeFile(file, source);
  const tracker = createLocalDevModuleBodyTracker({ sourceName: file, source, callbacks: [{ line: 1, column: 'export const run = '.length + 1 }] });
  if (tracker.kind !== 'captured') throw Error('NEUTRAL_TRACKER');
  const candidate = tracker.inspect(next);
  if (candidate.kind !== 'body-candidate') throw Error('NEUTRAL_CANDIDATE');
  const owner = createLocalDevDiscoveryClosure({
    entrypoint: file,
    modulePath: file,
    baselineSource: source,
    privateRoot: root,
    sourceBundleDigest: digest(seam.resolverBytes),
    runtimeFootprint: seam.footprint,
  });
  try {
    // Cold initialize still runs both the opening empty check and closing check.
    await owner.initialize();
    expect(seam.footprintChecks.mock.calls).toEqual([
      [expect.any(String), [], undefined],
      [expect.any(String), [{ path: 'node:fs', kind: 'import-statement', external: true }], undefined],
    ]);
    // Warm body edit keeping module loads reuses the proved resolution and runs
    // only the single complete footprint proof with the reused import table.
    await writeFile(file, next);
    seam.footprintChecks.mockClear();
    await owner.assertCurrent(candidate);
    expect(seam.resolverOptions).toHaveLength(1);
    expect(owner.observation()).toMatchObject({ resolverChecks: 1, reusedResolutions: 1 });
    expect(seam.footprintChecks.mock.calls).toEqual([
      [
        expect.any(String),
        [{ path: 'node:fs', kind: 'import-statement', external: true }],
        [{ path: 'node:fs', kind: 'import-statement', external: true }],
      ],
    ]);
  } finally {
    await owner.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('proves an exact restore with one discovery view and still checks the named source bytes', async () => {
  const f = await fixture(seam.footprint);
  try {
    await f.owner.initialize();
    const tracker = createLocalDevModuleBodyTracker({ sourceName: f.file, source: f.source,
      callbacks: [{ line: 1, column: 'export const run = '.length + 1 }] });
    if (tracker.kind !== 'captured') throw Error('NEUTRAL_TRACKER');
    const restored = tracker.inspectAll(f.source, true);
    if (restored.kind !== 'body-set-candidate' || !restored.bodies[0]) throw Error('NEUTRAL_RESTORE_REQUIRED');
    // An exact restore is the baseline itself: the cold resolver proof is
    // reused (Local warm rule) while the named source bytes are still checked.
    await f.owner.assertCurrent(restored.bodies[0]);
    expect(seam.resolverOptions).toHaveLength(1);
    expect(f.owner.observation()).toMatchObject({ reusedResolutions: 1 });
    await writeFile(f.file, f.next);
    await expect(f.owner.assertCurrent(restored.bodies[0])).rejects.toThrow('check=module');
    expect(seam.resolverOptions).toHaveLength(1);
  } finally { await f.close(); }
});
it('never evaluates baseline source and preserves its bytes even when the instrumenter makes no change', async () => {
  const f = await fixture();
  try {
    const baseline = 'throw Error("MUST_NOT_EVALUATE"); export const retained = 1;';
    const next = baseline.replace('= 1','= 2'); await writeFile(f.file, next);
    let load: ((args: OnLoadArgs) => Promise<OnLoadResult | undefined>) | undefined;
    const plugin = handlerSourceMetadataPlugin(f.file, { discoveryBaseline: { path: f.file, source: baseline } });
    // Only registration is emulated; the actual plugin onLoad and transformer execute.
    plugin.setup({ onLoad(_filter: unknown, callback: typeof load) { load = callback; }, onEnd(_callback: unknown) {} } as Parameters<typeof plugin.setup>[0]); // typecast: exact inert esbuild registration surface, no resolver/helper.
    if (!load) throw Error('NEUTRAL_LOADER');
    const result = await load({ path: f.file, namespace: 'file', suffix: '', pluginData: undefined, with: {} });
    expect(result?.contents).toBe(baseline); expect(await readFile(f.file,'utf8')).toBe(next);
  } finally { await f.close(); }
});
it('refuses structural candidates and proxy hooks before another rebuild', async () => {
  const f = await fixture(); let reads = 0;
  try {
    await f.owner.initialize();
    for (const value of [{ ...f.candidate }, new Proxy(f.candidate, { get() { reads++; throw Error('PRIVATE_HOOK'); } })]) {
      await expect(f.owner.assertCurrent(value)).rejects.toThrow('check=candidate');
    }
    expect(reads).toBe(0); expect(seam.resolverOptions).toHaveLength(1);
  } finally { await f.close(); }
});
it.each(['node:fs', 'path'])('allows the Node builtin external %s without claiming package-footprint proof', async external => {
  const f = await fixture();
  try { seam.resolverExternal = external; await f.owner.initialize(); } finally { await f.close(); }
});
it.each(['a-package', '/neutral/node_modules/a-package/index.js', 'file:///neutral/toolchain.js'])('refuses unproved non-builtin external %s', async external => {
  const f = await fixture();
  try { seam.resolverExternal = external; await expect(f.owner.initialize()).rejects.toThrow('check=external');
    expect(f.owner.observation().failureCheck).toBe('external'); } finally { await f.close(); }
});
it('requires the selected module in the actual result membership', async () => {
  const f = await fixture();
  try { seam.missing = true; await expect(f.owner.initialize()).rejects.toThrow('check=member'); } finally { await f.close(); }
});
it('refuses a selected-module edit while the rebuild is accepted', async () => {
  const f = await fixture();
  try {
    await f.owner.initialize(); await writeFile(f.file, f.next);
    seam.duringResolver = async () => { await writeFile(f.file, f.next.replace('=> 2','=> 9')); };
    await expect(f.owner.assertCurrent(f.candidate)).rejects.toThrow('check=module');
  } finally { await f.close(); }
});
it('withholds raw builder failures and keeps the failed owner checkpoint-required', async () => {
  const f = await fixture();
  try {
    seam.duringResolver = async () => { throw Error('PRIVATE_BUILDER_PATH_OR_VALUE'); };
    await expect(f.owner.initialize()).rejects.toThrow('LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=build');
    expect(f.owner.observation().failureCheck).toBe('build');
    seam.duringResolver = undefined;
    await expect(f.owner.initialize()).rejects.toThrow('check=build'); expect(seam.resolverOptions).toHaveLength(1);
  } finally { await f.close(); }
});
it('refuses a genuine candidate from another module before any rebuild', async () => {
  const f = await fixture();
  try {
    await expect(f.owner.assertCurrent(f.candidate)).rejects.toThrow('check=baseline');
    await f.owner.initialize();
    const tracker = createLocalDevModuleBodyTracker({ sourceName: join(f.root,'other.ts'), source: f.source, callbacks: [{ line: 1, column: 20 }] });
    if (tracker.kind !== 'captured') throw Error('NEUTRAL_TRACKER');
    const other = tracker.inspect(f.next); if (other.kind !== 'body-candidate') throw Error('NEUTRAL_CANDIDATE');
    await expect(f.owner.assertCurrent(other)).rejects.toThrow('check=candidate'); expect(seam.resolverOptions).toHaveLength(1);
  } finally { await f.close(); }
});

it('latches changed fresh resolution even after the bundle returns to its old bytes', async () => {
  const f = await fixture();
  try {
    await f.owner.initialize(); await writeFile(f.file,f.next);
    seam.resolverBytes += '\n// newly preferred resolver result';
    await expect(f.owner.assertCurrent(f.candidate)).rejects.toThrow('check=resolver');
    seam.resolverBytes = 'export const stable = true;';
    await expect(f.owner.assertCurrent(f.candidate)).rejects.toThrow('check=resolver');
    expect(seam.resolverOptions).toHaveLength(2);
  } finally { await f.close(); }
});
it('refuses changed fresh input membership even when output bytes are identical', async () => {
  const f = await fixture();
  try {
    await f.owner.initialize(); await writeFile(f.file,f.next); seam.resolverMember = join(f.root,'preferred.ts');
    await expect(f.owner.assertCurrent(f.candidate)).rejects.toThrow('check=resolver');
    expect(seam.resolverOptions).toHaveLength(2);
  } finally { await f.close(); }
});
it('keeps nonbuiltin externals refused without a cold runtime footprint', async () => {
  const f = await fixture();
  try {
    seam.resolverExternal = '/neutral/outside-package/index.js';
    await expect(f.owner.initialize()).rejects.toThrow('check=external');
    expect(seam.resolverOptions).toHaveLength(1);
  } finally { await f.close(); }
});
it('joins an accepted fresh build on close and refuses its late proof', async () => {
  const f = await fixture(); let release = () => {}, entered = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { entered = resolve; });
  try {
    await f.owner.initialize(); await writeFile(f.file,f.next);
    seam.duringResolver = async () => { entered(); await held; };
    const checking = f.owner.assertCurrent(f.candidate); void checking.catch(() => {}); await reached;
    let closed = false; const closing = f.owner.close().then(() => { closed = true; });
    expect(closed).toBe(false);
    release(); await expect(checking).rejects.toThrow('check=closed'); await closing;
  } finally { release(); await f.close(); }
});
it('retains the original fresh-builder error locally and latches the closed proof failure', async () => {
  const f = await fixture(), original = new Error('PRIVATE_FRESH_BUILDER_TEXT');
  try {
    seam.duringResolver = async () => { throw original; };
    const failure = await f.owner.initialize().then(() => undefined, (cause: unknown) => cause);
    expect(failure).toMatchObject({ message: 'LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=build', cause: original });
    expect(JSON.stringify(failure)).not.toContain(original.message);
    expect(f.owner.observation().failureCheck).toBe('build');
    seam.duringResolver = undefined;
    await expect(f.owner.initialize()).rejects.toBe(failure);
    expect(seam.resolverOptions).toHaveLength(1);
  } finally { await f.close(); }
});

it('does not turn a forged exception message into a supplier-owned closure subcheck', async () => {
  const f = await fixture(); let reads = 0;
  try {
    const forged = new Proxy(new Error('LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=external'), {
      get() { reads++; throw new Error('NEUTRAL_PROXY_GET'); },
      getPrototypeOf() { reads++; throw new Error('NEUTRAL_PROXY_PROTOTYPE'); },
    });
    seam.duringResolver = async () => { throw forged; };
    const failure = await f.owner.initialize().then(() => undefined, (cause: unknown) => cause);
    expect(failure).toBeInstanceOf(Error);
    if (!(failure instanceof Error)) throw new Error('NEUTRAL_PROOF_ERROR_MISSING');
    expect(failure.message).toBe('LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=build');
    expect(Object.is(failure.cause, forged)).toBe(true);
    expect(f.owner.observation().failureCheck).toBe('build');
    expect(reads).toBe(0);
  } finally { await f.close(); }
});

// Policy-composition regression, not a native priming diagnosis: Node resolves
// only a dependency filename; esbuild's final resolution is explicitly injected.
// The real canonical plugin classifies it, then the real closure owner refuses
// that external in the mocked fresh build. No package/bundle is evaluated.
it.each(['arktype', 'drizzle-orm/pg-core'])('keeps canonical vendor external %s ineligible without a footprint proof', async specifier => {
  const f = await fixture();
  try {
    const resolved = createRequire(import.meta.url).resolve(specifier);
    let resolveImport: Parameters<PluginBuild['onResolve']>[1] | undefined;
    const plugin = absoluteExternalPackagePlugin();
    const unexpectedHook = () => { throw Error('NEUTRAL_UNEXPECTED_PLUGIN_HOOK'); };
    plugin.setup({
      // static-import-exception: loaded inside this test's isolated scope.
      initialOptions: {}, esbuild: await import('esbuild'),
      // onStart only clears the plugin's per-build package cache (eccf57d44).
      onStart() {}, onEnd: unexpectedHook, onLoad: unexpectedHook, onDispose: unexpectedHook,
      onResolve(_options, callback) { resolveImport = callback; },
      resolve: async () => ({ path: resolved, namespace: 'file', external: false,
        errors: [], warnings: [], suffix: '', sideEffects: true, pluginData: undefined }),
    }); // Complete inert registration surface; no helper or resolver run.
    if (!resolveImport) throw Error('NEUTRAL_PLUGIN_REGISTRATION_MISSING');
    const result = await resolveImport({ path: specifier, importer: f.file, namespace: 'file',
      resolveDir: dirname(f.file), kind: 'import-statement', pluginData: undefined, with: {} });
    expect(result).toMatchObject({ external: true });
    expect(result?.path).toMatch(/^file:\/\//u);
    seam.resolverExternal = result?.path;
    await expect(f.owner.initialize()).rejects.toThrow('check=external');
    expect(seam.resolverOptions).toHaveLength(1);
    expect(f.owner.observation()).toMatchObject({ ready: false, checkpointRequired: true });
  } finally { await f.close(); }
});

async function rootFixture(){
 const f=await fixture(),file=join(f.root,'second.ts'),source='export const other = () => 3;',next=source.replace('=> 3','=> 4');await writeFile(file,source);
 const tracker=createLocalDevModuleBodyTracker({sourceName:file,source,callbacks:[{line:1,column:'export const other = '.length+1}]});if(tracker.kind!=='captured')throw Error('NEUTRAL_CAPTURE');const change=tracker.inspect(next);if(change.kind!=='body-candidate')throw Error('NEUTRAL_CAPTURE');
 const owner=createLocalDevDiscoveryClosure({entrypoint:f.file,privateRoot:f.root,modules:[{modulePath:f.file,baselineSource:f.source},{modulePath:file,baselineSource:source}],sourceBundleDigest:digest(seam.resolverBytes)});seam.resolverMember=file;
 return{f,file,source,next,change,owner,close:async()=>{await owner.close();await f.close();}};
}
it('reproves both edited modules in one fresh cold-template build',async()=>{const r=await rootFixture();try{await r.owner.initialize();await writeFile(r.f.file,r.f.next);await writeFile(r.file,r.next);await r.owner.assertCurrent([r.f.candidate,r.change]);expect(r.owner.observation()).toMatchObject({checks:2,resolverChecks:2});expect(seam.resolverOptions).toHaveLength(2);}finally{await r.close();}});
it('refuses an omitted unchanged module, duplicate-only module list and proxy/accessor lists without invoking hooks',async()=>{const r=await rootFixture();try{await r.owner.initialize();let hooks=0;await expect(r.owner.assertCurrent([r.f.candidate])).rejects.toThrow('check=candidate');await expect(r.owner.assertCurrent([r.f.candidate,r.f.candidate])).rejects.toThrow('check=candidate');await expect(r.owner.assertCurrent(new Proxy([r.f.candidate,r.change],{get(){hooks++;throw Error('PRIVATE');}}))).rejects.toThrow('check=candidate');const values=[r.f.candidate,r.change];Object.defineProperty(values,'1',{enumerable:true,get(){hooks++;throw Error('PRIVATE');}});await expect(r.owner.assertCurrent(values)).rejects.toThrow('check=candidate');expect(hooks).toBe(0);expect(seam.resolverOptions).toHaveLength(1);}finally{await r.close();}});
it('requires every fixed masked module in the resolver inventory',async()=>{const r=await rootFixture();try{seam.resolverMember=undefined;await expect(r.owner.initialize()).rejects.toThrow('check=member');expect(r.owner.observation().failureCheck).toBe('member');}finally{await r.close();}});
it('latches a source change in an earlier edited module during a later composite proof',async()=>{const r=await rootFixture();try{await r.owner.initialize();await writeFile(r.f.file,r.f.next);await writeFile(r.file,r.next);seam.duringResolver=async()=>{await writeFile(r.f.file,r.f.next+'\n');};await expect(r.owner.assertCurrent([r.f.candidate,r.change])).rejects.toThrow('check=module');seam.duringResolver=undefined;await writeFile(r.f.file,r.f.next);await expect(r.owner.assertCurrent([r.f.candidate,r.change])).rejects.toThrow('check=module');}finally{await r.close();}});
it('the real onLoad transform masks both fixed modules but leaves an unrelated module on actual bytes',async()=>{const r=await rootFixture();try{let load:((args:OnLoadArgs)=>Promise<OnLoadResult|undefined>)|undefined;const plugin=handlerSourceMetadataPlugin(r.f.file,{discoveryBaseline:[{path:r.f.file,source:r.f.source},{path:r.file,source:r.source}]});
 plugin.setup({onLoad(_filter:unknown,callback:typeof load){load=callback;},onEnd(_callback:unknown){}}as Parameters<typeof plugin.setup>[0]); // typecast: exact inert registration surface, no resolver/helper.
 if(!load)throw Error('NEUTRAL_LOADER');await writeFile(r.f.file,r.f.next);await writeFile(r.file,r.next);
 for(const[file,source,edited]of [[r.f.file,r.f.source,r.f.next],[r.file,r.source,r.next]]){if(!file||!source||!edited)throw Error('NEUTRAL_ROW');const result=await load({path:file,namespace:'file',suffix:'',pluginData:undefined,with:{}});for(const line of source.split('\n'))expect(result?.contents).toContain(line);expect(result?.contents).not.toContain(edited.split('\n')[0]);}
 const unknown=join(r.f.root,'outside.ts');await writeFile(unknown,'export const outside = 7;');expect(await load({path:unknown,namespace:'file',suffix:'',pluginData:undefined,with:{}})).toBeUndefined();
}finally{await r.close();}});


it('carries actual closure subphases through the complete warm observation codec without private paths',async()=>{
 const f=await fixture(),observer=createCompilationObservation();
 const expected={nonce:'a'.repeat(64),binding:'sha256:'+'b'.repeat(64),revision:1,sourceDigest:'sha256:'+'c'.repeat(64)};
 try{
  await observer.run(async()=>{await f.owner.initialize();await writeFile(f.file,f.next);await f.owner.assertCurrent(f.candidate);});
  const packet=localDevQueryRequestObservation(expected,observer.snapshot());
  expect(readLocalDevQueryRequestObservation(JSON.parse(JSON.stringify(packet)),expected)).toEqual(packet);
  for(const phase of ['query-discovery-resolver-pair','query-discovery-baseline-build']){
   expect(packet.observation.phases.find(row=>row.phase===phase)).toMatchObject({calls:2,active:0,failures:0});
  }
  expect(packet.observation.phases.find(row=>row.phase==='query-discovery-witness')).toMatchObject({calls:5,active:0,failures:0});
  expect(packet.observation.phases.some(row=>row.phase==='query-discovery-edited-build')).toBe(false);
  expect(JSON.stringify(packet)).not.toContain(f.root);expect(seam.resolverOptions).toHaveLength(2);
 }finally{await f.close();}
});
it('records a failed fresh-build span while retaining the closed failure and joining its observer',async()=>{
 const f=await fixture(),observer=createCompilationObservation();
 try{
  seam.duringResolver=async()=>{throw Error('PRIVATE_RESOLVER_FAILURE');};
  await expect(observer.run(()=>f.owner.initialize())).rejects.toThrow('check=build');
  const snapshot=observer.snapshot();expect(snapshot.state).toBe('failed');
  for(const phase of ['query-discovery-resolver-pair','query-discovery-baseline-build']){
   expect(snapshot.phases.find(row=>row.phase===phase)).toMatchObject({calls:1,active:0});
  }
  expect(snapshot.phases.find(row=>row.phase==='query-discovery-baseline-build')?.failures).toBe(1);
  // allSettled itself completed; the enclosing owner rejects after both join.
  expect(snapshot.phases.find(row=>row.phase==='query-discovery-resolver-pair')?.failures).toBe(0);
  expect(JSON.stringify(snapshot)).not.toContain('PRIVATE_RESOLVER_FAILURE');
 }finally{await f.close();}
});
it('keeps the two fresh proofs overlapping and joins the held sibling after the other fails',async()=>{
 // Exact inert footprint token exercises scheduling only, never an issued runtime owner.
 const f=await fixture(seam.footprint),observer=createCompilationObservation();
 let release=()=>{},entered=()=>{},settled=false,calls=0;
 const held=new Promise<void>(resolve=>{release=resolve;}),both=new Promise<void>(resolve=>{entered=resolve;});
 try{
  await f.owner.initialize();await writeFile(f.file,f.next);
  seam.duringResolver=async()=>{const index=calls++;if(calls===2)entered();if(index===0)await held;else throw Error('PRIVATE_EDITED_FAILURE');};
  const work=observer.run(()=>f.owner.assertCurrent(f.candidate));void work.then(()=>{settled=true;},()=>{settled=true;});
  await both;await Promise.resolve();
  expect(calls).toBe(2);expect(settled).toBe(false);
  const active=observer.snapshot();
  expect(active.phases.find(row=>row.phase==='query-discovery-resolver-pair')?.active).toBe(1);
  expect(active.phases.find(row=>row.phase==='query-discovery-baseline-build')?.active).toBe(1);
  release();await expect(work).rejects.toThrow('check=build');
  for(const phase of ['query-discovery-resolver-pair','query-discovery-baseline-build','query-discovery-edited-build']){
   expect(observer.snapshot().phases.find(row=>row.phase===phase)).toMatchObject({calls:1,active:0});
  }
  expect(seam.resolverOptions).toHaveLength(3);
  await f.owner.close();
 }finally{release();await f.close();}
});


it('retains first-bound counters from the resolver witness', async () => {
  const f = await fixture();
  const mark = async (options: BuildOptions | undefined) => {
    const plugin = options?.plugins?.find(row => row.name === 'archimancy-native-discovery-resolution-witness');
    if (!plugin) throw Error('NEUTRAL_OBSERVER_REQUIRED');
    let invoke: Parameters<PluginBuild['onResolve']>[1] | undefined;
    const build = { onResolve: (_: unknown, use: Parameters<PluginBuild['onResolve']>[1]) => { invoke = use; },
      resolve: async () => { throw Error('BOUND_MUST_PRECEDE_RESOLVE'); },
      initialOptions: options ?? {}, onStart() {}, onEnd() {}, onLoad() {}, onDispose() {}, esbuild: { version: 'neutral' } };
    // Full registrar shape; no cast can stand in for a missing global/API member.
    // static-import-exception: loaded inside this test's isolated scope.
    plugin.setup({ ...build, esbuild: await import('esbuild') });
    if (!invoke) throw Error('NEUTRAL_CALLBACK_REQUIRED');
    await invoke({ path: 'x'.repeat(17000), importer: f.file, namespace: 'file', resolveDir: f.root, kind: 'import-statement', pluginData: undefined, with: {} });
  };
  seam.duringResolver = () => mark(seam.resolverOptions.at(-1));
  try {
    await expect(f.owner.initialize()).rejects.toThrow('check=witness');
    const first = f.owner.observation();
    expect(first.witnessFailure).toBe('witness-bound');
    expect(first.witness?.bound?.limit).toBe('native-resolution-query-bytes');
    expect(first.witnessBound).toMatchObject({ origin: 'resolver', limit: 'native-resolution-query-bytes', observed: 0, maximum: 16384 });
    expect(first.witnessBound?.incoming).toBeGreaterThan(17000);
    expect(JSON.stringify(first)).not.toContain(f.root);
    await expect(f.owner.initialize()).rejects.toThrow('check=witness');
    expect(f.owner.observation().witnessBound).toEqual(first.witnessBound);
    expect(seam.resolverOptions).toHaveLength(1);
  } finally { await f.close(); }
});
