import assert from 'node:assert/strict';
import { it } from 'vitest';
import {mkdtemp,writeFile,rm,symlink,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import { tmpdir } from 'node:os';
import {ArtifactWitnessSession,artifactReadFile,artifactAccess,revalidateArtifactFileWitnesses} from '../src/bundling/artifact-build-witnesses.js';
import {ArtifactBuildByteCache,createMemoryArtifactByteCacheStore,completeArtifactWitness} from '../src/bundling/artifact-build-cache.js';
it('refuses stale bytes, changed resolution/plugin witnesses, symlink retargets and corrupt cached outputs', async () => {
const root=await mkdtemp(join(tmpdir(), 'archimancy-m1-unit-'));let passed=0;
const identity={supplierDigest:'a'.repeat(64),optionsDigest:'b'.repeat(64),generatedInputsDigest:'c'.repeat(64)};
const closure={configurationClosed:true,resolutionsClosed:true,pluginLoadsClosed:true};
const output={path:join(root,'http.mjs'),mode:0o644,contents:new TextEncoder().encode('export const neutral=1;')};
async function fresh(variants: {virtual?: string; resolution?: string} = {}){const s=new ArtifactWitnessSession();await s.run(()=>artifactReadFile(join(root,'source.ts'),'utf8'));s.transformed('neutral-plugin',variants.virtual ?? 'neutral');s.resolution('neutral-import',variants.resolution ?? 'neutral-target');return completeArtifactWitness(s,closure);}
try{
 await writeFile(join(root,'source.ts'),'export const value=1;');
 const store=createMemoryArtifactByteCacheStore();const cache=new ArtifactBuildByteCache(store);
 assert.equal(await cache.publish(identity,await fresh(),[output]),true);
 let hit=await cache.lookup(identity,()=>fresh());assert.equal(hit.hit,true);if (!hit.hit) throw new Error('Missing neutral cache hit'); assert.deepEqual(hit.outputs[0]?.contents,output.contents);passed++;
 output.contents[0]=0;hit=await cache.lookup(identity,()=>fresh());assert.equal(hit.hit,true);if (!hit.hit) throw new Error('Missing neutral cache hit'); assert.equal(hit.outputs[0]?.contents[0],101);passed++;
 await writeFile(join(root,'source.ts'),'export const value=2;');assert.deepEqual(await cache.lookup(identity,()=>fresh()),{hit:false,reason:'input-changed'});passed++;
 await writeFile(join(root,'source.ts'),'export const value=1;');
 assert.deepEqual(await cache.lookup(identity,()=>fresh({virtual:'changed'})),{hit:false,reason:'virtual-changed'});passed++;
 assert.deepEqual(await cache.lookup(identity,()=>fresh({resolution:'preferred-new-target'})),{hit:false,reason:'resolution-changed'});passed++;
 assert.equal((await cache.lookup({...identity,supplierDigest:'d'.repeat(64)},()=>fresh())).hit,false);passed++;
 assert.equal(await cache.publish(identity,{...(await fresh()),configurationClosed:false},[output]),false);passed++;
 const absent=new ArtifactWitnessSession();await absent.run(async()=>{try{await artifactAccess(join(root,'preferred.ts'));}catch{}});assert.equal(await revalidateArtifactFileWitnesses(absent.snapshot()),undefined);await writeFile(join(root,'preferred.ts'),'export{}');assert.equal(await revalidateArtifactFileWitnesses(absent.snapshot()),'probe-changed');passed++;
 await writeFile(join(root,'a.ts'),'same');await writeFile(join(root,'b.ts'),'same');await symlink(join(root,'a.ts'),join(root,'link.ts'));const linked=new ArtifactWitnessSession();await linked.run(()=>artifactReadFile(join(root,'link.ts'),'utf8'));await unlink(join(root,'link.ts'));await symlink(join(root,'b.ts'),join(root,'link.ts'));assert.equal(await revalidateArtifactFileWitnesses(linked.snapshot()),'symlink-changed');passed++;
 let corrupt: Awaited<ReturnType<ReturnType<typeof createMemoryArtifactByteCacheStore>['read']>>;const injected={async read(){return corrupt},async write(_key: string,entry: NonNullable<typeof corrupt>){corrupt=entry}};const unsafe=new ArtifactBuildByteCache(injected);assert.equal(await unsafe.publish(identity,await fresh(),[{...output,contents:new TextEncoder().encode('export{}')}]),true);if (!corrupt?.outputs[0]) throw new Error('Missing neutral cached output');
const bytes = corrupt.outputs[0].contents; bytes[0] = (bytes[0] ?? 0) ^ 1;assert.deepEqual(await unsafe.lookup(identity,()=>fresh()),{hit:false,reason:'output-corrupt'});passed++;
 const bound=new ArtifactWitnessSession({maximumWitnesses:0,maximumReadBytes:0});await bound.run(()=>artifactReadFile(join(root,'source.ts'),'utf8'));assert.deepEqual(bound.snapshot().ineligible,['witness-bound']);passed++;
 console.log(JSON.stringify({fixture:'neutral-M1-window-free-core',passed,realEsbuildResolverTested:false,productionCacheHitsEnabled:false}));
}finally{await rm(root,{recursive:true,force:true});}

});
