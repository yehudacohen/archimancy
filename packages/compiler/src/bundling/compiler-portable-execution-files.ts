import {isAbsolute,relative,resolve} from 'node:path';
import {types} from 'node:util';
import type {CompilerExecutionFileManifest} from './compiler-execution-file-seal.js';
import type {CompilerInstallationLayout} from './compiler-installation-layout.js';

/** Supplier publication DATA. Coordinates do not grant a module load. A private
 * fixed-location owner must prove package metadata, original installation layout,
 * exact file seal, loaded bytes and before/after currentness before using it. */
export interface CompilerPortableExecutionFile {readonly path:string;readonly bytes:number;readonly sha256:string;readonly module:boolean;}
export interface CompilerPortableExecutionPackage {
 readonly name:string;readonly version:string;
 readonly metadata:readonly Readonly<{bytes:number;sha256:string}>[];
 readonly files:readonly CompilerPortableExecutionFile[];
}
export interface CompilerPortableExecutionFiles {
 readonly schema:'compiler-portable-execution-files/v1';
 readonly node:Readonly<{version:string;modules:string;v8:string;platform:string;arch:string}>;
 readonly packages:readonly CompilerPortableExecutionPackage[];
}
export interface CompilerPortablePackageObservation {readonly root:string;readonly bytes:number;readonly sha256:string;}
const maximumFiles=16384,maximumBytes=256*1024*1024,maximumMetadata=4*1024*1024;
const hashes=/^sha256:[a-f0-9]{64}$/u;
const fail=(check:'input'|'capacity'|'toolchain'|'package'|'metadata'|'member'|'duplicate')=>new Error(`COMPILER_PORTABLE_EXECUTION_FILES_UNAVAILABLE check=${check}`);
function fields(value:unknown,keys:readonly string[]){
 if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Reflect.ownKeys(value).length!==keys.length)throw fail('input');
 const row:Record<string,unknown>=Object.create(null);
 for(const key of keys){const d=Object.getOwnPropertyDescriptor(value,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))throw fail('input');row[key]=d.value;}return row;
}
function array(value:unknown,maximum:number,minimum=1):readonly unknown[]{
 if(!Array.isArray(value)||types.isProxy(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length<minimum||value.length>maximum||Reflect.ownKeys(value).length!==value.length+1)throw fail('input');
 const rows:unknown[]=[];for(let index=0;index<value.length;index++){const d=Object.getOwnPropertyDescriptor(value,String(index));if(!d||!Object.hasOwn(d,'value'))throw fail('input');rows.push(d.value);}return rows;
}
function text(value:unknown,maximum=256){if(typeof value!=='string'||!value||value.length>maximum||/[\0\r\n]/u.test(value))throw fail('input');return value;}
function size(value:unknown,maximum:number){if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>maximum)throw fail('input');return value;}
function hash(value:unknown){if(typeof value!=='string'||!hashes.test(value))throw fail('input');return value;}
const packageKey=(name:string,version:string)=>`${name}\0${version}`;
const inside=(root:string,path:string)=>{const p=relative(root,path);return p!=='..'&&!p.startsWith('../')&&!isAbsolute(p);};
function member(value:unknown){const path=text(value,32768);if(isAbsolute(path)||/[\\\0\r\n]/u.test(path)||path.split('/').some(p=>!p||p==='.'||p==='..'||p==='node_modules'||/^\.env(?:\.|$)/iu.test(p)))throw fail('member');return path;}
/** Unknown fields/accessors/proxies/sparse arrays, ambiguous package identities,
 * arbitrary roots and over-budget publication data refuse before filesystem use.
 * Finite alternate metadata hashes bind exact workspace vs packed package.json;
 * they are supplied by publication, never inferred from a running consumer. */
export function decodeCompilerPortableExecutionFiles(value:unknown):CompilerPortableExecutionFiles{
 const data=fields(value,['schema','node','packages']);if(data.schema!=='compiler-portable-execution-files/v1')throw fail('input');
 const node=fields(data.node,['version','modules','v8','platform','arch']);
 const tuple=Object.freeze({version:text(node.version),modules:text(node.modules),v8:text(node.v8),platform:text(node.platform),arch:text(node.arch)});
 let previous='',files=0,bytes=0,metadata=0;
 const packages=array(data.packages,1024).map(value=>{
  const row=fields(value,['name','version','metadata','files']),name=text(row.name),version=text(row.version),key=packageKey(name,version);
  if(!/^(?:@[A-Za-z0-9_.-]+\/)?[A-Za-z0-9_.-]+$/u.test(name)||['.','..','node_modules'].includes(name)||key<=previous)throw fail('package');previous=key;
  let priorMetadata='';const variants=array(row.metadata,2).map(value=>{
   const data=fields(value,['bytes','sha256']),bytes=size(data.bytes,1024*1024),sha256=hash(data.sha256);
   if(sha256<=priorMetadata)throw fail('duplicate');priorMetadata=sha256;return Object.freeze({bytes,sha256});
  });
  files++;if(files>maximumFiles)throw fail('capacity');
  bytes+=Math.max(...variants.map(row=>row.bytes));if(bytes>maximumBytes)throw fail('capacity');
  metadata+=Buffer.byteLength(name)+Buffer.byteLength(version)+variants.length*128;if(metadata>maximumMetadata)throw fail('capacity');
  let priorFile='';const members=array(row.files,maximumFiles,0).map(value=>{
   const data=fields(value,['path','bytes','sha256','module']),path=member(data.path),sizeBytes=size(data.bytes,maximumBytes),sha256=hash(data.sha256);
   if(path==='package.json'||path<=priorFile||typeof data.module!=='boolean'||data.module&&!/\.(?:[cm]?js|json)$/u.test(path))throw fail('member');priorFile=path;
   files++;if(files>maximumFiles)throw fail('capacity');
   bytes+=sizeBytes;if(bytes>maximumBytes)throw fail('capacity');
   metadata+=Buffer.byteLength(path)+Buffer.byteLength(name)+Buffer.byteLength(version)+256;if(metadata>maximumMetadata)throw fail('capacity');
   return Object.freeze({path,bytes:sizeBytes,sha256,module:data.module});
  });return Object.freeze({name,version,metadata:Object.freeze(variants),files:Object.freeze(members)});
 });
 return Object.freeze({schema:'compiler-portable-execution-files/v1',node:tuple,packages:Object.freeze(packages)});
}
/** Pure coordinate materialization only. The owning loader separately supplies
 * its actual descriptor-proved layout and package.json observations. This never
 * reads, evaluates, resolves a module, writes, signals or adopts a new baseline.
 * Every physical duplicate of an exact name/version/metadata identity receives
 * the SAME finite member contract; shadow resolution is still bound by layout.
 * Unrelated extra dependencies are not qualified by mere installation. */
export function materializeCompilerPortableExecutionFiles(input:unknown,installationRoot:string,layout:CompilerInstallationLayout,observations:readonly CompilerPortablePackageObservation[],node:CompilerPortableExecutionFiles['node']):CompilerExecutionFileManifest{
 const publication=decodeCompilerPortableExecutionFiles(input);
 if(publication.node.version!==node.version||publication.node.modules!==node.modules||publication.node.v8!==node.v8||publication.node.platform!==node.platform||publication.node.arch!==node.arch)throw fail('toolchain');
 if(!isAbsolute(installationRoot)||resolve(installationRoot)!==installationRoot||installationRoot==='/')throw fail('member');
 const metadata=new Map<string,CompilerPortablePackageObservation>();
 for(const row of observations){if(metadata.has(row.root))throw fail('duplicate');metadata.set(row.root,row);}
 const files:CompilerExecutionFileManifest['files'][number][]=[];const selected=new Set<string>();let byteCount=0;
 for(const pkg of publication.packages){
  const matches=layout.packages.filter(row=>row.name===pkg.name&&row.version===pkg.version);if(!matches.length)throw fail('package');
  for(const actual of matches){
   if(selected.has(actual.root))throw fail('duplicate');if(!inside(installationRoot,actual.root))throw fail('member');selected.add(actual.root);
   const observation=metadata.get(actual.root);if(!observation||!pkg.metadata.some(expected=>expected.bytes===observation.bytes&&expected.sha256===observation.sha256))throw fail('metadata');
   const packageJson=resolve(actual.root,'package.json');if(!layout.metadataFiles.includes(packageJson))throw fail('metadata');
   files.push({path:relative(installationRoot,packageJson),bytes:observation.bytes,sha256:observation.sha256,module:true});byteCount+=observation.bytes;if(files.length>maximumFiles||byteCount>maximumBytes)throw fail('capacity');
   for(const file of pkg.files){
    const path=resolve(actual.root,file.path);if(!inside(actual.root,path)||file.path!=='package.json'&&!actual.contentRoots.some(member=>inside(member.root,path))&&!layout.metadataFiles.includes(path))throw fail('member');
    // Relativity here is derived from the actual fixed installation, not a
    // publication-selected root. Fixed-location owner supplies this boundary.
    files.push({path:relative(installationRoot,path),bytes:file.bytes,sha256:file.sha256,module:file.module});
    if(files.length>maximumFiles)throw fail('capacity');byteCount+=file.bytes;if(byteCount>maximumBytes)throw fail('capacity');
   }
  }
 }
 files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 for(let index=1;index<files.length;index++)if(files[index]?.path===files[index-1]?.path)throw fail('duplicate');
 // The result retains the existing relative v1 contract and actual layout
 // digest. Its owner must still validate/seal every descriptor and reprove.
 return Object.freeze({schema:'compiler-execution-files/v1',layoutDigest:layout.digest,files:Object.freeze(files.map(row=>Object.freeze(row)))});
}
