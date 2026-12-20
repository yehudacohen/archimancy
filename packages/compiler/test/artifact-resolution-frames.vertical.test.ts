import { decodeArtifactResolutionFrame } from '../src/bundling/artifact-resolution-frame-codec.js';
import { expect,it } from 'vitest';
import type { OnResolveArgs,Plugin,PluginBuild } from 'esbuild';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
import { discoveryResolutionQuery } from '../src/pipeline/entrypoint-resolution-witness-query.js';
import { witnessCompilerDiscoveryPlugin } from '../src/pipeline/entrypoint-discovery-witnesses.js';
import { nativeCompilerDiscoveryResolutionPlugin } from '../src/pipeline/entrypoint-native-resolution-witness.js';
const args = (path = './neutral.ts'): OnResolveArgs => ({ path,importer:'/neutral/main.ts',resolveDir:'/neutral',namespace:'file',kind:'import-statement',pluginData:undefined,with:{} });
async function wrapper(session: ArtifactWitnessSession, name: string, order: number, callback: Parameters<PluginBuild['onResolve']>[1]) {
  const callbacks: Parameters<PluginBuild['onResolve']>[1][] = [];
  const plugin: Plugin = { name,setup(build) { build.onResolve({ filter:/.*/ },callback); } };
  await witnessCompilerDiscoveryPlugin(plugin,session,order).setup({
    onResolve(_options,use) { callbacks.push(use); },onLoad() {},onStart() {},onEnd() {},onDispose() {},initialOptions:{},
    // static-import-exception: loaded inside this test's isolated scope.
    resolve:async () => { throw Error('NEUTRAL_NATIVE_NOT_SELECTED'); },esbuild:await import('esbuild'),
  });
  const run = callbacks[0]; if (!run) throw Error('NEUTRAL_NO_CALLBACK'); return run;
}
it('keeps every participant but spends one shared session slot per identical query', async () => {
  const session = new ArtifactWitnessSession({ maximumWitnesses:1,maximumReadBytes:32 });
  const one = await wrapper(session,'neutral-one',0,() => undefined);
  const two = await wrapper(session,'neutral-two',1,() => ({ path:'/neutral/result.ts',external:false }));
  await one(args()); await two(args());
  expect(session.observation()).toMatchObject({ resolutions:1,incomplete:false });
  const parts = frameParts(session);
  expect(parts).toHaveLength(2);
  expect(JSON.parse(parts[0]?.[1] ?? '')).toEqual({ fallthrough:true });
  expect(JSON.parse(parts[1]?.[1] ?? '')).toEqual({ path:'/neutral/result.ts',external:false,errors:0 });
  await one(args('./new.ts'));
  expect(session.observation().bound).toEqual({ limit:'session-count',observed:1,incoming:1,maximum:1 });
});
it('the native outcome joins the exact same frame without omitting original flags', async () => {
  const session = new ArtifactWitnessSession({ maximumWitnesses:1,maximumReadBytes:32 });
  const one = await wrapper(session,'neutral-one',0,() => undefined); await one(args());
  let run: Parameters<PluginBuild['onResolve']>[1] | undefined;
  const returned = { path:'/neutral/result.ts',namespace:'file',external:false,sideEffects:true,suffix:'?v',errors:[],warnings:[],pluginData:undefined };
  nativeCompilerDiscoveryResolutionPlugin(session).setup({ onResolve(_options,use) { run=use; },resolve:async () => returned });
  if (!run) throw Error('NEUTRAL_NO_CALLBACK'); expect(await run(args())).toBe(returned);
  expect(session.observation()).toMatchObject({ resolutions:1,incomplete:false });
  const parts = frameParts(session);
  expect(parts).toHaveLength(2); expect(JSON.parse(parts[1]?.[1] ?? '')).toMatchObject({ sideEffects:true,suffix:'?v' });
});
it('does not merge recursion presence/false/true or distinct import attributes', () => {
  const session = new ArtifactWitnessSession();
  const variants = [args(),{ ...args(),pluginData:{ __archimancyAbsoluteExternalResolution:false } },
    { ...args(),pluginData:{ __archimancyAbsoluteExternalResolution:true } },{ ...args(),with:{ type:'json' } }];
  for (const value of variants) { const row=discoveryResolutionQuery(value,session); if (!row) throw Error('NEUTRAL_QUERY'); session.resolutionPart(row.query,'participant','fallthrough'); }
  expect(session.observation()).toMatchObject({ resolutions:4,incomplete:false });
});
it('compares all outcomes and retains the first value when one participant changes', () => {
  const session = new ArtifactWitnessSession(); session.resolutionPart('query','one','original'); session.resolutionPart('query','two','original');
  const original=session.snapshot(); session.resolutionPart('query','one','changed');
  expect(session.snapshot().ineligible).toContain('resolution-changed');
  expect(session.snapshot().resolutions).toEqual(original.resolutions);
});
it('completed callback scheduling is irrelevant but participant identity/order and missing cells remain visible', () => {
  const capture=(parts: readonly string[]) => { const session=new ArtifactWitnessSession(); for(const part of parts)session.resolutionPart('query',part,'same'); return session.snapshot(); };
  expect(capture(['0:first','1:second'])).toEqual(capture(['1:second','0:first']));
  expect(capture(['0:first','1:second'])).not.toEqual(capture(['0:second','1:first']));
  expect(capture(['0:first','1:second'])).not.toEqual(capture(['0:first']));
});
it('bounded asynchronous callbacks can complete in either order without dropping either result', async () => {
  const session = new ArtifactWitnessSession({ maximumWitnesses:1,maximumReadBytes:32 }); let finish: (()=>void)|undefined;
  const wait=new Promise<void>(resolve => { finish=resolve; });
  const one=await wrapper(session,'neutral-first',0,async () => { await wait; return { path:'/neutral/first.ts' }; });
  const two=await wrapper(session,'neutral-second',1,() => ({ path:'/neutral/second.ts' }));
  const pending=one(args()); await two(args()); if(!finish)throw Error('NEUTRAL_LATCH'); finish(); await pending;
  expect(session.observation()).toMatchObject({ resolutions:1,incomplete:false });
  expect(frameParts(session)).toHaveLength(2);
});
it('keeps the participant cap finite, sticky and first-bound preserving', () => {
  const session=new ArtifactWitnessSession();
  for(let index=0;index<16;index++)session.resolutionPart('query',String(index),'outcome');
  expect(session.snapshot().ineligible).toEqual([]); session.resolutionPart('query','16','outcome');
  expect(session.observation().bound).toEqual({ limit:'resolution-frame-parts',observed:16,incoming:1,maximum:16 });
  session.resolutionPart('query','17','outcome'); expect(frameParts(session)).toHaveLength(16);
});
it('refuses an oversized encoded frame before storing the extra participant', () => {
  const session=new ArtifactWitnessSession(); session.resolutionPart('query','one','a'.repeat(9000));session.resolutionPart('query','two','b'.repeat(9000));
  expect(session.observation().bound?.limit).toBe('resolution-frame-bytes');
  expect(frameParts(session)).toHaveLength(1);
});
it('accepts resolution metadata above four MiB and enforces an aggregate sixteen-MiB budget without storing the refused row', () => {
  const session=new ArtifactWitnessSession();
  for(let index=0;index<500;index++)session.resolutionPart('query-'+index,'one','a'.repeat(10000));
  expect(session.observation().bound).toBeUndefined();
  expect(session.observation().resolutions).toBe(500);
  expect(session.snapshot().ineligible).toEqual([]);
  for(let index=500;index<1800;index++)session.resolutionPart('query-'+index,'one','a'.repeat(10000));
  expect(session.observation().bound?.limit).toBe('resolution-frame-metadata-bytes');
  expect(session.observation().bound?.maximum).toBe(16 * 1024 * 1024);
  expect(session.observation().resolutions).toBeLessThan(1800);
});
it('does not alias generic resolution rows with participant frames in either direction', () => {
  const one=new ArtifactWitnessSession(); one.resolution('query','original');one.resolutionPart('query','one','new');
  expect(one.snapshot().ineligible).toContain('resolution-unclosed');expect(one.snapshot().resolutions[0]?.outcome).toBe('original');
  const two=new ArtifactWitnessSession();two.resolutionPart('query','one','original');const before=two.snapshot();two.resolution('query','new');
  expect(two.snapshot().ineligible).toContain('resolution-unclosed');expect(two.snapshot().resolutions).toEqual(before.resolutions);
});
it('unknown query properties stay unobserved, accessors are not invoked and original callbacks still run', async () => {
  const session=new ArtifactWitnessSession();let reads=0,calls=0;
  const one=await wrapper(session,'neutral-one',0,() => { calls++;return undefined; });
  await one({ ...args(),pluginData:{ get privateSecret() { reads++;return 'SECRET'; } } });
  expect(calls).toBe(1);expect(reads).toBe(0);expect(session.snapshot().resolutions).toHaveLength(0);
  expect(session.snapshot().ineligible).toEqual(['plugin-unclosed']);
});
it('all shared query coordinates remain part of identity', () => {
  const session=new ArtifactWitnessSession(), base=args(), keys=new Set<string>();
  const variants: OnResolveArgs[]=[base,{ ...base,path:'./other.ts' },{ ...base,importer:'/neutral/other.ts' },{ ...base,resolveDir:'/other' },
    { ...base,namespace:'other' },{ ...base,kind:'dynamic-import' }];
  for(const value of variants) { const row=discoveryResolutionQuery(value,session);if(!row)throw Error('NEUTRAL_QUERY');keys.add(row.query); }
  expect(keys.size).toBe(6);
});

function frameParts(session: ArtifactWitnessSession): readonly (readonly [string,string])[] {
  const snapshot=session.snapshot(),row=snapshot.resolutions[0];
  const decoded=row && snapshot.resolutionEncoding ? decodeArtifactResolutionFrame(row,snapshot.resolutionEncoding) : undefined;
  if (!decoded) throw Error('NEUTRAL_FRAME_DECODE'); return decoded.parts;
}
