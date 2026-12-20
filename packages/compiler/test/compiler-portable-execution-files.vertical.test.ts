// Pure publication DATA controls only: no filesystem, module resolver, load hook,
// application, Worker, child, package archive or runtime authority is selected.
import {expect,it} from 'vitest';
import {decodeCompilerPortableExecutionFiles,materializeCompilerPortableExecutionFiles} from '../src/bundling/compiler-portable-execution-files.js';
import {publishCompilerPortableExecutionFiles} from '../src/bundling/compiler-portable-execution-publication.js';
import type {CompilerExecutionFileManifest} from '../src/bundling/compiler-execution-file-seal.js';
import type {CompilerInstallationLayout} from '../src/bundling/compiler-installation-layout.js';
function first<T>(rows:readonly T[]):T{const value=rows[0];if(value===undefined)throw new Error('NEUTRAL_FIXTURE_MEMBER_MISSING');return value;}
const h=(digit:string)=>`sha256:${digit.repeat(64)}`;
const node=Object.freeze({version:'22.22.1',modules:'127',v8:'12',platform:'linux',arch:'x64'});
function publication(){return {schema:'compiler-portable-execution-files/v1',node,packages:[{name:'@archimancy/compiler',version:'1.0.0',metadata:[{bytes:100,sha256:h('a')},{bytes:101,sha256:h('b')}],files:[{path:'dist/index.js',bytes:20,sha256:h('c'),module:true},{path:'dist/native.bin',bytes:10,sha256:h('d'),module:false}]}]};}
function fixture(root='/neutral-install'){
 const packageRoot=`${root}/packages/compiler`,metadata={root:packageRoot,bytes:100,sha256:h('a')};
 const layout:CompilerInstallationLayout={executionClosureQualified:false,digest:h('e'),packages:[{name:'@archimancy/compiler',version:'1.0.0',root:packageRoot,contentRoots:[{root:`${packageRoot}/dist`,name:'@archimancy/compiler:dist',version:'1.0.0'}]}],metadataFiles:[`${packageRoot}/package.json`],namespaceCount:1,namespaceEntries:1};
 const manifest:CompilerExecutionFileManifest={schema:'compiler-execution-files/v1',layoutDigest:layout.digest,files:[{path:'packages/compiler/dist/index.js',bytes:20,sha256:h('c'),module:true},{path:'packages/compiler/dist/native.bin',bytes:10,sha256:h('d'),module:false},{path:'packages/compiler/package.json',bytes:100,sha256:h('a'),module:true}]};
 return {root,packageRoot,metadata,layout,manifest};
}
it('publishes exact source and packed metadata variants without checkout coordinates',()=>{
 const f=fixture();const result=publishCompilerPortableExecutionFiles(f.manifest,f.root,f.layout,[f.metadata],[{name:'@archimancy/compiler',version:'1.0.0',bytes:101,sha256:h('b')}],node);
 expect(result).toEqual(publication());expect(JSON.stringify(result)).not.toContain(f.root);
 expect(Object.isFrozen(result)).toBe(true);expect(Object.isFrozen(result.packages[0]?.files[0])).toBe(true);
});
it('materializes the same closed contract at an unrelated installation root with an exact synthetic packed-metadata variant',()=>{
 const f=fixture('/elsewhere-installed');const actual={...f.metadata,bytes:101,sha256:h('b')};
 const result=materializeCompilerPortableExecutionFiles(publication(),f.root,f.layout,[actual],node);
 expect(result).toEqual({...f.manifest,files:f.manifest.files.map(row=>row.path.endsWith('package.json')?{...row,bytes:101,sha256:h('b')}:row)});
});
it('keeps metadata-only dependencies in the finite contract',()=>{
 const p=publication();first(p.packages).files=[];expect(decodeCompilerPortableExecutionFiles(p).packages[0]?.files).toEqual([]);
 const f=fixture();const result=publishCompilerPortableExecutionFiles({...f.manifest,files:f.manifest.files.filter(row=>row.path.endsWith('package.json'))},f.root,f.layout,[f.metadata],[{name:'@archimancy/compiler',version:'1.0.0',bytes:100,sha256:h('a')}],node);
 expect(result.packages[0]?.files).toEqual([]);expect(materializeCompilerPortableExecutionFiles(result,f.root,f.layout,[f.metadata],node).files).toHaveLength(1);
});
it('gives each exact physical duplicate the same file contract without inferring a load',()=>{
 const f=fixture(),duplicate={...first(f.layout.packages),root:'/neutral-install/store/compiler',contentRoots:[{root:'/neutral-install/store/compiler/dist',name:'@archimancy/compiler:dist',version:'1.0.0'}]};
 const layout={...f.layout,packages:[...f.layout.packages,duplicate],metadataFiles:[...f.layout.metadataFiles,`${duplicate.root}/package.json`]};
 const result=materializeCompilerPortableExecutionFiles(publication(),f.root,layout,[f.metadata,{...f.metadata,root:duplicate.root}],node);
 expect(result.files).toHaveLength(6);expect(result.files.filter(row=>row.module)).toHaveLength(4);
});
it.each(['../outside.js','/outside.js','dist/../../outside.js','dist//index.js','dist/./index.js','dist/node_modules/a.js','dist/.env','dist/.env.local','dist\\index.js','package.json','dist/native.node'])('refuses ambiguous, private or native module coordinate %s',path=>{
 const p=publication();first(p.packages).files=[{path,bytes:1,sha256:h('c'),module:true}];expect(()=>decodeCompilerPortableExecutionFiles(p)).toThrow('COMPILER_PORTABLE_EXECUTION_FILES_UNAVAILABLE');
});
it.each([-1,1.5,NaN,Infinity,268435457])('refuses invalid file size %s',bytes=>{
 const p=publication();first(first(p.packages).files).bytes=bytes; expect(()=>decodeCompilerPortableExecutionFiles(p)).toThrow('COMPILER_PORTABLE_EXECUTION_FILES_UNAVAILABLE');
});
it('allows an exactly declared empty file without inventing executable bytes',()=>{const p=publication();first(first(p.packages).files).bytes=0;expect(decodeCompilerPortableExecutionFiles(p).packages[0]?.files[0]?.bytes).toBe(0);});
it('refuses hooks, proxies, unknown keys and sparse vectors without invoking supplied code',()=>{
 let calls=0;const bad=[{...publication(),extra:1},new Proxy(publication(),{ownKeys(){calls++;throw Error('PRIVATE');}}),{get schema(){calls++;return 'compiler-portable-execution-files/v1';},node,packages:[]}];
 const sparse=publication();delete sparse.packages[0];bad.push(sparse);
 for(const input of bad)expect(()=>decodeCompilerPortableExecutionFiles(input)).toThrow('check=input');expect(calls).toBe(0);
});
it('refuses repeated or out-of-order package/file/metadata records',()=>{
 const repeatedPackage=publication();repeatedPackage.packages.push(first(repeatedPackage.packages));
 const repeatedFile=publication();first(repeatedFile.packages).files.push(first(first(repeatedFile.packages).files));
 const repeatedMetadata=publication();first(repeatedMetadata.packages).metadata=[first(first(repeatedMetadata.packages).metadata),first(first(repeatedMetadata.packages).metadata)];
 for(const p of [repeatedPackage,repeatedFile,repeatedMetadata])expect(()=>decodeCompilerPortableExecutionFiles(p)).toThrow('COMPILER_PORTABLE_EXECUTION_FILES_UNAVAILABLE');
});
it('refuses toolchain, missing metadata, changed metadata and missing package identities',()=>{
 const f=fixture();for(const check of [()=>materializeCompilerPortableExecutionFiles(publication(),f.root,f.layout,[f.metadata],{...node,version:'22.0.0'}),()=>materializeCompilerPortableExecutionFiles(publication(),f.root,f.layout,[],node),()=>materializeCompilerPortableExecutionFiles(publication(),f.root,f.layout,[{...f.metadata,sha256:h('f')}],node),()=>materializeCompilerPortableExecutionFiles(publication(),f.root,{...f.layout,packages:[]},[f.metadata],node)])expect(check).toThrow('COMPILER_PORTABLE_EXECUTION_FILES_UNAVAILABLE');
});
it('refuses source/packed metadata guesses, missing metadata members and layout digest substitution',()=>{
 const f=fixture();const packed=[{name:'@archimancy/compiler',version:'1.0.0',bytes:101,sha256:h('b')}];
 for(const check of [()=>publishCompilerPortableExecutionFiles(f.manifest,f.root,f.layout,[f.metadata],[],node),()=>publishCompilerPortableExecutionFiles({...f.manifest,layoutDigest:h('f')},f.root,f.layout,[f.metadata],packed,node),()=>publishCompilerPortableExecutionFiles({...f.manifest,files:f.manifest.files.filter(row=>!row.path.endsWith('package.json'))},f.root,f.layout,[f.metadata],packed,node)])expect(check).toThrow('COMPILER_PORTABLE_PUBLICATION_UNAVAILABLE');
});
it('refuses an entry escaping the actual selected package content boundary',()=>{
 const f=fixture(),p=publication();first(first(p.packages).files).path='private/index.js';expect(()=>materializeCompilerPortableExecutionFiles(p,f.root,f.layout,[f.metadata],node)).toThrow('check=member');
});
it('keeps total file/byte limits when physical duplication expands the portable vector',()=>{
 const f=fixture(),p=publication();first(first(p.packages).files).bytes=268435450;expect(()=>materializeCompilerPortableExecutionFiles(p,f.root,f.layout,[f.metadata],node)).toThrow('check=capacity');
});
