// Data selector only; never resolves/imports/invokes an executable or package.
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,chmod,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import { tmpdir } from 'node:os';
import {compilerExecutionToolchainAssets,assertCompilerExecutionToolchainAsset} from '../src/bundling/compiler-execution-toolchain-assets.js';
const resolution=vi.hoisted(()=>({api:'/neutral/api',binary:'/neutral/platform',owned:false,proofs:0}));
vi.mock('../src/bundling/compiler-owned-api-port.js',()=>({currentCompilerOwnedApiPort:()=>resolution.owned?Object.freeze({neutral:true}):undefined,compilerOwnedApiCheckpointAssets:()=>{resolution.proofs++;return Object.freeze(['/neutral/original-source-DATA']);}}));
vi.mock('node:module',()=>({createRequire:()=>({resolve:(name:string)=>name==='esbuild/package.json'?join(resolution.api,'package.json'):join(resolution.binary,'package.json')})}));
import type {CompilerInstallationLayout} from '../src/bundling/compiler-installation-layout.js';
let fixtureRoot='/neutral';const roots:string[]=[];
async function fixture(){fixtureRoot=await mkdtemp(join(tmpdir(), 'neutral-toolchain-policy-'));roots.push(fixtureRoot);resolution.binary=join(fixtureRoot,'platform');await mkdir(join(fixtureRoot,'platform/bin'),{recursive:true});const binary=join(fixtureRoot,'platform/bin/esbuild');await writeFile(binary,'not executed',{mode:0o700});return binary;}
function layout(version='1'):CompilerInstallationLayout{const name=`@esbuild/${process.platform}-${process.arch}`;return {executionClosureQualified:false,digest:`sha256:${'a'.repeat(64)}`,packages:[{name:'esbuild',version:'1',root:'/neutral/api',contentRoots:[]},{name,version,root:join(fixtureRoot,'platform'),contentRoots:[]}],metadataFiles:[],namespaceCount:0,namespaceEntries:0};}
afterEach(async()=>{resolution.owned=false;resolution.proofs=0;vi.unstubAllEnvs();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
it('selects only the exact current platform helper with matching API version',async()=>{const binary=await fixture();expect(compilerExecutionToolchainAssets(layout())).toEqual([binary]);});
it('refuses missing/mismatched platform packages rather than fallback download/execution',()=>{expect(()=>compilerExecutionToolchainAssets({...layout(),packages:[]})).toThrow('check=asset');expect(()=>compilerExecutionToolchainAssets(layout('2'))).toThrow('check=asset');});
it('refuses toolchain overrides even if their filename looks familiar',()=>{vi.stubEnv('ESBUILD_BINARY_PATH','/neutral/must-not-open');expect(()=>compilerExecutionToolchainAssets(layout())).toThrow('check=asset');});

it.each([0o720,0o702,0o777])('refuses writable helper mode %s before invocation without modifying it',async mode=>{const binary=await fixture();await chmod(binary,mode);expect(()=>compilerExecutionToolchainAssets(layout())).toThrow('check=asset');expect(()=>assertCompilerExecutionToolchainAsset(binary)).toThrow('check=asset');});
it('refuses a helper symlink before invocation',async()=>{const binary=await fixture();const link=join(fixtureRoot,'link');await symlink(binary,link);expect(()=>assertCompilerExecutionToolchainAsset(link)).toThrow('check=asset');});

it('selects actual Node-resolved API/helper roots, never the first other installed version',async()=>{const binary=await fixture(),current=layout(),older={name:'esbuild',contentRoots:[],root:'/neutral/older-api',version:'0'},olderBinary={name:`@esbuild/${process.platform}-${process.arch}`,contentRoots:[],root:'/neutral/older-platform',version:'0'};expect(compilerExecutionToolchainAssets({...current,packages:[older,olderBinary,...current.packages]})).toEqual([binary]);});

it('uses the nominal port original DATA membership only after the original ENV override guard',()=>{resolution.owned=true;expect(compilerExecutionToolchainAssets(layout())).toEqual(['/neutral/original-source-DATA']);expect(resolution.proofs).toBe(1);vi.stubEnv('ESBUILD_BINARY_PATH','/neutral/forbidden');expect(()=>compilerExecutionToolchainAssets(layout())).toThrow('check=asset');expect(resolution.proofs).toBe(1);});
