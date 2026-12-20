import {dirname,isAbsolute,relative,resolve} from 'node:path';
import {decodeCompilerPortableExecutionFiles,type CompilerPortableExecutionFiles,type CompilerPortablePackageObservation} from './compiler-portable-execution-files.js';
import type {CompilerExecutionFileManifest} from './compiler-execution-file-seal.js';
import type {CompilerInstallationLayout} from './compiler-installation-layout.js';

/** Build-time publication only; fixed checkpoint+maintained layout are supplied
 * by canonical build, not a consumer. Exact packed package metadata comes from
 * that build's preliminary cohort archives. No inferred workspace substitution,
 * evaluation, process, filesystem write or executable grant occurs here. */
export function publishCompilerPortableExecutionFiles(manifest:CompilerExecutionFileManifest,installationRoot:string,layout:CompilerInstallationLayout,sourceMetadata:readonly CompilerPortablePackageObservation[],packedMetadata:readonly Readonly<{name:string;version:string;bytes:number;sha256:string}>[],node:CompilerPortableExecutionFiles['node']):CompilerPortableExecutionFiles{
 const fail=(check:'root'|'layout'|'member'|'metadata'|'conflict')=>new Error(`COMPILER_PORTABLE_PUBLICATION_UNAVAILABLE check=${check}`);
 const inside=(root:string,path:string)=>{const p=relative(root,path);return p!=='..'&&!p.startsWith('../')&&!isAbsolute(p);};
 if(!isAbsolute(installationRoot)||resolve(installationRoot)!==installationRoot||installationRoot==='/'||manifest.layoutDigest!==layout.digest)throw fail('root');
 const metadata=new Map<string,CompilerPortablePackageObservation>();
 for(const row of sourceMetadata){if(metadata.has(row.root))throw fail('metadata');metadata.set(row.root,row);}
 const packed=new Map<string,Readonly<{bytes:number;sha256:string}>>();
 for(const row of packedMetadata){const key=row.name+'\0'+row.version;if(packed.has(key))throw fail('metadata');packed.set(key,row);}
 const usedRoots=new Set<string>(),metadataRoots=new Set<string>();
 const groups=new Map<string,{name:string;version:string;metadata:Map<string,Readonly<{bytes:number;sha256:string}>>;files:Map<string,CompilerExecutionFileManifest['files'][number]>}>();
 const roots=new Map<string,CompilerInstallationLayout['packages'][number]>();
 for(const pkg of layout.packages){if(roots.has(pkg.root)||!inside(installationRoot,pkg.root))throw fail('layout');roots.set(pkg.root,pkg);}
 for(const file of manifest.files){
  const path=resolve(installationRoot,file.path);if(!inside(installationRoot,path))throw fail('member');
  let parent=dirname(path),pkg:CompilerInstallationLayout['packages'][number]|undefined;
  while(inside(installationRoot,parent)){const found=roots.get(parent);if(found){if(pkg)throw fail('member');pkg=found;}if(parent===installationRoot)break;const next=dirname(parent);if(next===parent)break;parent=next;}if(!pkg)throw fail('member');
  usedRoots.add(pkg.root);const key=pkg.name+'\0'+pkg.version,observed=metadata.get(pkg.root);if(!observed)throw fail('metadata');
  let group=groups.get(key);if(!group){group={name:pkg.name,version:pkg.version,metadata:new Map(),files:new Map()};groups.set(key,group);}
  const addMetadata=(row:Readonly<{bytes:number;sha256:string}>)=>{const old=group.metadata.get(row.sha256);if(old&&old.bytes!==row.bytes)throw fail('metadata');group.metadata.set(row.sha256,{bytes:row.bytes,sha256:row.sha256});};
  addMetadata(observed);if(pkg.name.startsWith('@archimancy/')){const archive=packed.get(key);if(!archive)throw fail('metadata');addMetadata(archive);}
  const local=relative(pkg.root,path);if(local==='package.json'){
   if(file.bytes!==observed.bytes||file.sha256!==observed.sha256||!file.module)throw fail('metadata');metadataRoots.add(pkg.root);continue;
  }
  if(!pkg.contentRoots.some(root=>inside(root.root,path))&&!layout.metadataFiles.includes(path))throw fail('member');
  const member={path:local,bytes:file.bytes,sha256:file.sha256,module:file.module},prior=group.files.get(local);
  if(prior&&JSON.stringify(prior)!==JSON.stringify(member))throw fail('conflict');group.files.set(local,member);
 }
 for(const root of usedRoots)if(!metadataRoots.has(root))throw fail('metadata');
 // No publication-selected path survives. Decoder independently enforces all
 // ceilings, ordering, schema, no native module grants and relative coordinates.
 return decodeCompilerPortableExecutionFiles({schema:'compiler-portable-execution-files/v1',node,packages:[...groups].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([,pkg])=>({name:pkg.name,version:pkg.version,metadata:[...pkg.metadata.values()].sort((a,b)=>a.sha256<b.sha256?-1:a.sha256>b.sha256?1:0),files:[...pkg.files.values()].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)}))});
}
