import {currentCompilerOwnedApiPort,compilerOwnedApiCheckpointAssets} from './compiler-owned-api-port.js';
import {dirname,join} from 'node:path';
import {createRequire} from 'node:module';
import {constants,lstatSync,openSync,fstatSync,closeSync,realpathSync} from 'node:fs';
import type {CompilerInstallationLayout} from './compiler-installation-layout.js';
/** Closed maintained esbuild native helper contract. No executable/env override,
 * guessing, invocation or fallback download. Unknown platforms/layouts stay cold. */
export function compilerExecutionToolchainAssets(layout:CompilerInstallationLayout):readonly string[]{
 if(Object.keys(process.env).some(key=>key.startsWith('ESBUILD_')))throw new Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=asset');
 const owned=currentCompilerOwnedApiPort();if(owned)return compilerOwnedApiCheckpointAssets(owned,layout);
 const {name,apiRoot,binaryRoot,path}=installedCompilerEsbuildNativeAsset(import.meta.url);
 const api=layout.packages.find(pkg=>pkg.name==='esbuild'&&pkg.root===apiRoot),binary=layout.packages.find(pkg=>pkg.name===name&&pkg.root===binaryRoot);
 if(!api||!binary||api.version!==binary.version)throw new Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=asset');
 assertCompilerExecutionToolchainAsset(path);return Object.freeze([path]);
}

/** Fixed platform dependency resolution shared by the compiler and parser. */
export function installedCompilerEsbuildNativeAsset(from: string | URL) {
 const key=`${process.platform}:${process.arch}`;
 const names:Readonly<Record<string,string>>={'darwin:arm64':'@esbuild/darwin-arm64','darwin:x64':'@esbuild/darwin-x64','linux:arm64':'@esbuild/linux-arm64','linux:x64':'@esbuild/linux-x64'};
 let apiRoot:string,binaryRoot:string;const name=names[key];
 try{const require=createRequire(from);apiRoot=dirname(require.resolve('esbuild/package.json'));if(!name)throw Error();binaryRoot=dirname(createRequire(join(apiRoot,'package.json')).resolve(`${name}/package.json`));}catch{throw new Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=asset');}
 return {name,apiRoot,binaryRoot,path:join(binaryRoot,'bin','esbuild')};
}

/** Fixed default toolchain inputs to a cross-run byte proof. The result carries
 * no execution grant. The installed unit owns its separate native policy. */
export function compilerExecutionToolchainContentFiles() {
 if (Object.keys(process.env).some(key => key.startsWith('ESBUILD_'))) throw new Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=asset');
 const {apiRoot,binaryRoot,path}=installedCompilerEsbuildNativeAsset(import.meta.url);
 return { files:[join(apiRoot,'package.json'),join(apiRoot,'lib','main.js'),join(binaryRoot,'package.json')], executable:path };
}

/** Read-only pre-spawn policy for the exact selected native helper. Never repairs
 * shared inputs or treats a manifest digest as permission to run writable code. */
export function assertCompilerExecutionToolchainAsset(path:string):void{
 let fd:number|undefined;
 try{
  const before=lstatSync(path);
  if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.geteuid?.()||(before.mode&0o022)!==0||realpathSync(path)!==path)throw Error();
  fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);const opened=fstatSync(fd),after=lstatSync(path);
  const same=(a:typeof before,b:typeof before)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
  if(!same(before,opened)||!same(opened,after)||realpathSync(path)!==path)throw Error();
 }catch{throw new Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=asset');}finally{if(fd!==undefined)closeSync(fd);}
}
