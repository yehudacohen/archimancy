import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
if (process.argv[2] !== '--run') throw new Error('Explicit --run in clean owned worktree under heavy claim required.');
const root=process.cwd(), bun=process.env.BUN_EXECUTABLE;
if(!bun || spawnSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).stdout.trim()) throw new Error('Clean checkout and maintained Bun required.');
const file=resolve(root,'packages/compiler/src/pipeline/application-graph-discovery.ts'), original=readFileSync(file,'utf8');
const anchor='if (options.profile !== undefined) {\n        const plan = isolated.value.selectedImplementationPlan;';
if(original.split(anchor).length!==2) throw new Error('Unique owned-worker restoration anchor required.');
let result;
try {
 writeFileSync(file,original.replace(anchor,'if (false) {\n        const plan = isolated.value.selectedImplementationPlan;'));
 result=spawnSync(bun,['--no-env-file','run','vitest','run','--maxWorkers=1','packages/compiler/test/isolated-discovery.vertical.test.ts','packages/vite/test/vite-local-identity-authority.vertical.test.ts','-t','retains the genuine selected identity branch|emits the actual selected'],{cwd:root,encoding:'utf8',timeout:180000,maxBuffer:1024*1024});
} finally {writeFileSync(file,original);}
const output=(result.stdout??'')+'\n'+(result.stderr??'');
if(result.error || result.status===0 || !output.includes('3 failed') || !output.includes('AssertionError')) throw new Error('Noncausal restoration control:\n'+output);
if(readFileSync(file,'utf8')!==original) throw new Error('Exact source not restored');
console.log(JSON.stringify({control:'isolated-selected-assembly-restoration',failedTests:3,failedAsExpected:true,sourceRestored:true,workerArtifact:'canonical worker unchanged; control is parent-only'},null,2));
