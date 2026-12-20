import {types} from 'node:util';
import {decodeCompilerPortableExecutionFiles,materializeCompilerPortableExecutionFiles,type CompilerPortableExecutionFiles,type CompilerPortablePackageObservation} from './compiler-portable-execution-files.js';
import {decodeCompilerExecutionFileManifest,type CompilerExecutionFileManifest} from './compiler-execution-file-seal.js';
import type {CompilerInstallationLayout} from './compiler-installation-layout.js';

/** Explicit supplier bootstrap DATA. Vendors other than the exact toolchain are
 * discovered by the fixed cold static checkpoint, before application evaluation.
 * This DTO never issues a unit, chooses roots, loads code or permits rebasing. */
export interface InstalledCompilerExecutionPublication {
 readonly schema:'compiler-portable-execution-files/v2';
 readonly initialization:'installed-static-checkpoint/v1';
 readonly node:CompilerPortableExecutionFiles['node'];
 readonly packages:CompilerPortableExecutionFiles['packages'];
}
const fail=(check:'input'|'toolchain'|'bootstrap'|'conflict')=>new Error(`COMPILER_INSTALLED_BOOTSTRAP_UNAVAILABLE check=${check}`);
function fields(value:unknown){
 if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Reflect.ownKeys(value).length!==4)throw fail('input');
 const row:Record<string,unknown>=Object.create(null);for(const key of ['schema','initialization','node','packages']){const d=Object.getOwnPropertyDescriptor(value,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))throw fail('input');row[key]=d.value;}return row;
}
function nativeName(node:CompilerPortableExecutionFiles['node']){
 const names:Readonly<Record<string,string>>={'darwin:arm64':'@esbuild/darwin-arm64','darwin:x64':'@esbuild/darwin-x64','linux:arm64':'@esbuild/linux-arm64','linux:x64':'@esbuild/linux-x64'};
 const name=names[`${node.platform}:${node.arch}`];if(!name)throw fail('toolchain');return name;
}
export function decodeInstalledCompilerExecutionPublication(value:unknown):InstalledCompilerExecutionPublication{
 const row=fields(value);if(row.schema!=='compiler-portable-execution-files/v2'||row.initialization!=='installed-static-checkpoint/v1')throw fail('input');
 const publication=decodeCompilerPortableExecutionFiles({schema:'compiler-portable-execution-files/v1',node:row.node,packages:row.packages}),name=nativeName(publication.node);
 if(publication.packages.some(pkg=>!pkg.name.startsWith('@archimancy/')&&pkg.name!=='esbuild'&&pkg.name!==name))throw fail('bootstrap');
 const compiler=publication.packages.filter(pkg=>pkg.name==='@archimancy/compiler'),apis=publication.packages.filter(pkg=>pkg.name==='esbuild'),natives=publication.packages.filter(pkg=>pkg.name===name);
 if(compiler.length!==1||apis.length!==1||natives.length!==1)throw fail('toolchain');
 const own=compiler[0],api=apis[0],native=natives[0];if(!own||!api||!native||api.version!==native.version)throw fail('toolchain');
 for(const entry of ['dist/pipeline/local-runtime-compiler-footprint-entry.js','dist/pipeline/local-dev-query-footprint-entry.js'])if(!own.files.some(file=>file.path===entry&&file.module))throw fail('bootstrap');
 // The initialization closure is one canonical bundled program, not arbitrary
 // installed checkpoint helpers. Its closed loader grants no runtime module skip.
 if(!own.files.some(file=>file.path==='dist/bootstrap/compiler-execution-checkpoint.mjs'&&!file.module&&file.bytes>0&&file.bytes<=32*1024*1024))throw fail('bootstrap');
 if(!api.files.some(file=>file.path==='lib/main.js'&&file.module)||!native.files.some(file=>file.path==='bin/esbuild'&&!file.module&&file.bytes>0))throw fail('toolchain');
 return Object.freeze({schema:'compiler-portable-execution-files/v2',initialization:'installed-static-checkpoint/v1',node:publication.node,packages:publication.packages});
}
/** Pure canonical-producer projection. Exact direct version comes from that
 * producer's published compiler metadata, not an installed consumer override. */
export function publishInstalledCompilerExecutionPublication(input:unknown,toolchainVersion:string):InstalledCompilerExecutionPublication{
 const publication=decodeCompilerPortableExecutionFiles(input);if(typeof toolchainVersion!=='string'||!toolchainVersion||toolchainVersion.length>256)throw fail('toolchain');const name=nativeName(publication.node);
 return decodeInstalledCompilerExecutionPublication({schema:'compiler-portable-execution-files/v2',initialization:'installed-static-checkpoint/v1',node:publication.node,packages:publication.packages.filter(pkg=>pkg.name.startsWith('@archimancy/')||(pkg.name==='esbuild'||pkg.name===name)&&pkg.version===toolchainVersion)});
}
/** All published bootstrap bytes remain required. This materialization never
 * requires the builder's unrelated vendor identities in an actual installation. */
export function materializeInstalledCompilerBootstrap(input:unknown,root:string,layout:CompilerInstallationLayout,metadata:readonly CompilerPortablePackageObservation[],node:CompilerPortableExecutionFiles['node']){
 const publication=decodeInstalledCompilerExecutionPublication(input);
 return materializeCompilerPortableExecutionFiles({schema:'compiler-portable-execution-files/v1',node:publication.node,packages:publication.packages},root,layout,metadata,node);
}
/** Preserve every bootstrap hash, but ONLY the actual fixed checkpoint may
 * qualify a module. A supplier publication is not a module/root exemption. */
export function joinInstalledCompilerCheckpoint(bootstrapInput:unknown,checkpointInput:unknown):CompilerExecutionFileManifest{
 const bootstrap=decodeCompilerExecutionFileManifest(bootstrapInput),checkpoint=decodeCompilerExecutionFileManifest(checkpointInput);if(bootstrap.layoutDigest!==checkpoint.layoutDigest)throw fail('conflict');
 const members=new Map<string,CompilerExecutionFileManifest['files'][number]>(bootstrap.files.map(row=>[row.path,Object.freeze({...row,module:false})]));
 for(const row of checkpoint.files){const prior=members.get(row.path);if(prior&&(prior.bytes!==row.bytes||prior.sha256!==row.sha256))throw fail('conflict');members.set(row.path,row);}
 return decodeCompilerExecutionFileManifest({schema:'compiler-execution-files/v1',layoutDigest:checkpoint.layoutDigest,files:[...members.values()].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)});
}
