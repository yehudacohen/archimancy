// Actual plugin wrapper/read witnesses; only esbuild callback registration is
// inert. No resolver/helper, module evaluation or execution authority exists.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { OnLoadArgs, OnResolveArgs, Plugin, PluginBuild } from 'esbuild';
import { expect, it } from 'vitest';
import { ArtifactWitnessSession, artifactExistsSync, artifactReadFile, currentArtifactWitnessSession, revalidateArtifactFileWitnesses } from '../src/bundling/artifact-build-witnesses.js';
import { nativeDiscoveryResolutionMarker } from '../src/pipeline/entrypoint-native-resolution-witness.js';
import { requireCompilerDiscoveryWitnessCapacity, witnessCompilerDiscoveryPlugin } from '../src/pipeline/entrypoint-discovery-witnesses.js';

async function registration(plugin: Plugin, witness: ArtifactWitnessSession, required = false) {
  const resolves: Parameters<PluginBuild['onResolve']>[1][] = [], loads: Parameters<PluginBuild['onLoad']>[1][] = [];
  const starts: Parameters<PluginBuild['onStart']>[0][] = [], ends: Parameters<PluginBuild['onEnd']>[0][] = [];
  const observed = witnessCompilerDiscoveryPlugin(plugin,witness);
  await (required ? requireCompilerDiscoveryWitnessCapacity(observed,witness) : observed).setup({
    onResolve(_options,callback) { resolves.push(callback); }, onLoad(_options,callback) { loads.push(callback); },
    onStart(callback) { starts.push(callback); }, onEnd(callback) { ends.push(callback); },
    // static-import-exception: loaded inside this test's isolated scope.
    initialOptions: {}, onDispose() {}, resolve: async () => { throw Error('NEUTRAL_RESOLVE_NOT_SELECTED'); }, esbuild: await import('esbuild'),
  });
  const resolve = resolves[0], load = loads[0]; if (!resolve || !load) throw Error('NEUTRAL_REGISTRATION');
  return { resolve,load,starts,ends };
}
const resolveArgs = (pluginData?: unknown): OnResolveArgs => ({ path:'neutral-package',importer:'/neutral/source.ts',namespace:'file',resolveDir:'/neutral',kind:'import-statement',pluginData,with:{} });
const loadArgs: OnLoadArgs = { path:'/neutral/source.ts',namespace:'file',suffix:'',pluginData:undefined,with:{} };
it('restores the bound session for callbacks invoked after setup outside any async-local scope', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-discovery-witness-')), file = join(root,'package.json'), missing = join(root,'closer','package.json');
  try {
    await writeFile(file,'{"name":"neutral"}'); const witness = new ArtifactWitnessSession();
    const p = await registration({ name:'neutral-owned-plugin',setup(build) {
      build.onResolve({ filter:/.*/ },async () => {
        expect(currentArtifactWitnessSession()).toBe(witness); artifactExistsSync(missing); await artifactReadFile(file,'utf8');
        return { path:'/neutral/selected.ts',namespace:'file',external:false };
      });
      build.onLoad({ filter:/.*/ },async () => ({ contents:'export const value = 1;',loader:'js' }));
    } },witness);
    expect(currentArtifactWitnessSession()).toBeUndefined(); await p.resolve(resolveArgs()); await p.load(loadArgs);
    expect(currentArtifactWitnessSession()).toBeUndefined();
    expect(witness.observation()).toMatchObject({ files:1,probes:1,virtual:1,resolutions:1,incomplete:false });
    expect(await revalidateArtifactFileWitnesses(witness.snapshot())).toBeUndefined();
    await writeFile(file,'{"name":"changed"}'); expect(await revalidateArtifactFileWitnesses(witness.snapshot())).toBe('input-changed');
  } finally { await rm(root,{ recursive:true,force:true }); }
});
it('records a missing closer manifest so appearance invalidates the cached path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-discovery-probe-')), missing = join(root,'package.json');
  try {
    const witness = new ArtifactWitnessSession();
    const p = await registration({ name:'neutral-probe',setup(build) {
      build.onResolve({ filter:/.*/ },() => { artifactExistsSync(missing); return undefined; });
      build.onLoad({ filter:/.*/ },() => undefined);
    } },witness);
    await p.resolve(resolveArgs()); expect(await revalidateArtifactFileWitnesses(witness.snapshot())).toBeUndefined();
    await writeFile(missing,'{}'); expect(await revalidateArtifactFileWitnesses(witness.snapshot())).toBe('probe-changed');
  } finally { await rm(root,{ recursive:true,force:true }); }
});
it('distinguishes supplier recursion fallthrough from the outer resolved outcome', async () => {
  const witness = new ArtifactWitnessSession();
  const p = await registration({ name:'neutral-recursion',setup(build) {
    build.onResolve({ filter:/.*/ },args => args.pluginData?.__archimancyAbsoluteExternalResolution ? undefined : { path:'/neutral/result.ts',external:false });
    build.onLoad({ filter:/.*/ },() => undefined);
  } },witness);
  await p.resolve(resolveArgs({ __archimancyAbsoluteExternalResolution:true })); await p.resolve(resolveArgs());
  expect(witness.observation()).toMatchObject({ resolutions:2,incomplete:false });
});
it('records changed resolution and transformed bytes without claiming native resolution closure', async () => {
  const witness = new ArtifactWitnessSession(); let changed = false;
  const p = await registration({ name:'neutral-observed-outcome',setup(build) {
    build.onResolve({ filter:/.*/ },() => ({ path:changed ? '/neutral/next.ts' : '/neutral/first.ts' }));
    build.onLoad({ filter:/.*/ },() => ({ contents:changed ? 'export const value=2;' : 'export const value=1;',loader:'js' }));
  } },witness);
  await p.resolve(resolveArgs()); await p.load(loadArgs); changed = true; await p.resolve(resolveArgs()); await p.load(loadArgs);
  expect(witness.snapshot().ineligible).toEqual(['resolution-changed','virtual-changed']);
});
it('does not inspect or serialize unknown plugin-data values or accessors', async () => {
  const witness = new ArtifactWitnessSession(); let reads = 0;
  const p = await registration({ name:'neutral-private-data',setup(build) {
    build.onResolve({ filter:/.*/ },() => undefined); build.onLoad({ filter:/.*/ },() => undefined);
  } },witness);
  await p.resolve(resolveArgs({ get privateValue() { reads++; return 'MUST_NOT_LEAK'; } }));
  expect(reads).toBe(0); expect(witness.snapshot().ineligible).toEqual(['plugin-unclosed']);
  expect(JSON.stringify(witness.snapshot())).not.toContain('MUST_NOT_LEAK');
});
it('carries setup/start/end scopes while leaving the original callback results intact', async () => {
  const witness = new ArtifactWitnessSession(), reached: string[] = [];
  const p = await registration({ name:'neutral-lifecycle',setup(build) {
    expect(currentArtifactWitnessSession()).toBe(witness); reached.push('setup');
    build.onStart(() => { expect(currentArtifactWitnessSession()).toBe(witness); reached.push('start'); return { warnings:[] }; });
    build.onEnd(() => { expect(currentArtifactWitnessSession()).toBe(witness); reached.push('end'); return { warnings:[] }; });
    build.onResolve({ filter:/.*/ },() => undefined); build.onLoad({ filter:/.*/ },() => undefined);
  } },witness);
  expect(await p.starts[0]?.()).toEqual({ warnings:[] });
  expect(await p.ends[0]?.({ errors:[],warnings:[],mangleCache:undefined,outputFiles:undefined,metafile:undefined })).toEqual({ warnings:[] });
  expect(reached).toEqual(['setup','start','end']); expect(currentArtifactWitnessSession()).toBeUndefined();
});

it('recognizes the source-owned native observer recursion marker without admitting unknown plugin data', async () => {
  const witness = new ArtifactWitnessSession();
  const p = await registration({ name:'neutral-native-recursion',setup(build) {
    build.onResolve({ filter:/.*/ },() => undefined); build.onLoad({ filter:/.*/ },() => undefined);
  } },witness);
  await p.resolve(resolveArgs({ [nativeDiscoveryResolutionMarker]:true }));
  expect(witness.snapshot().ineligible).toEqual([]);
  expect(witness.snapshot().resolutions).toHaveLength(1);
});


it.each(['load', 'resolve'])('required proof stops after a %s capacity miss and prevents subsequent callback work', async kind => {
  const witness = new ArtifactWitnessSession({ maximumWitnesses: 0, maximumReadBytes: 1024 }); let calls = 0;
  const p = await registration({ name:'neutral-required-proof', setup(build) {
    build.onResolve({ filter:/.*/ },() => { calls++; return { path:'/neutral/result.ts' }; });
    build.onLoad({ filter:/.*/ },() => { calls++; return { contents:'export const value=1;', loader:'js' }; });
  } },witness,true);
  if(kind==='load') await expect(p.load(loadArgs)).rejects.toThrow('CAPACITY_REQUIRED');
  else await expect(p.resolve(resolveArgs())).rejects.toThrow('CAPACITY_REQUIRED');
  expect(calls).toBe(1);
  await expect(p.resolve(resolveArgs())).rejects.toThrow('CAPACITY_REQUIRED');
  await expect(p.load(loadArgs)).rejects.toThrow('CAPACITY_REQUIRED');
  expect(calls).toBe(1);
});

it('required proof preserves original callback errors and still joins original end fencing after exhaustion', async () => {
  const witness = new ArtifactWitnessSession(); const original = Error('NEUTRAL_ORIGINAL'); let ended = 0;
  const p = await registration({ name:'neutral-join-required-proof', setup(build) {
    build.onResolve({ filter:/.*/ },() => { throw original; }); build.onLoad({ filter:/.*/ },() => undefined);
    build.onEnd(async () => { await Promise.resolve(); ended++; });
  } },witness,true);
  await expect(p.resolve(resolveArgs())).rejects.toBe(original);
  witness.bound('session-count',16384,1,16384);
  await expect(p.ends[0]?.({ errors:[],warnings:[],mangleCache:undefined,outputFiles:undefined,metafile:undefined })).rejects.toThrow('CAPACITY_REQUIRED');
  expect(ended).toBe(1);
});
