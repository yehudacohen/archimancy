import { chmod, lstat, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { type LocalRuntimeCompilerDiscoveryFailure, recordCompilerDiscoveryFailureError } from '../src/pipeline/compiler-discovery-failure.js';
import { type NeutralDiscoveryScenarioId, retainNeutralDiscoveryObservation } from './fixtures/neutral-discovery-observation.js';

const fault=vi.hoisted<{phase:'none'|'sync'|'close'}>(()=>({phase:'none'}));
vi.mock('node:fs/promises',async original=>{
  const actual=await original<typeof import('node:fs/promises')>();
  return {...actual,open:async(...args:Parameters<typeof actual.open>)=>{
    const file=await actual.open(...args);
    return {writeFile:file.writeFile.bind(file),
      async sync(){await file.sync();if(fault.phase==='sync')throw Error('NEUTRAL_SYNC_FAILURE');},
      async close(){await file.close();if(fault.phase==='close')throw Error('NEUTRAL_CLOSE_FAILURE');}};
  }};
});
const roots:string[]=[];
const diagnostic:Readonly<LocalRuntimeCompilerDiscoveryFailure>={stage:'entrypoint-evaluation',nativeKind:'error',observedCode:'ERR_MODULE_NOT_FOUND',observedCodeSource:'own-code'};
const scenario:Readonly<{id:NeutralDiscoveryScenarioId;diagnostic:Readonly<LocalRuntimeCompilerDiscoveryFailure>}>={id:'bundle',diagnostic};
async function root(){
  const directory=await mkdtemp(join(tmpdir(),'neutral-observation-control-'));
  roots.push(directory);vi.stubEnv('TMPDIR',directory);vi.stubEnv('ARCHIMANCY_NEUTRAL_DISCOVERY_OBSERVATIONS','1');return directory;
}
function issued(){
  const error=new Error('PRIVATE_NEUTRAL_MESSAGE /private/module');
  recordCompilerDiscoveryFailureError(error,diagnostic);return error;
}
afterEach(async()=>{
  vi.unstubAllEnvs();fault.phase='none';
  for(const directory of roots.splice(0)){await chmod(directory,0o700);await rm(directory,{recursive:true});}
});
it('does nothing without the explicit test-only opt-in',async()=>{
  vi.stubEnv('ARCHIMANCY_NEUTRAL_DISCOVERY_OBSERVATIONS',undefined);
  await expect(retainNeutralDiscoveryObservation(scenario,new Proxy({},{get(){throw Error('PRIVATE_GET');}}))).resolves.toBeUndefined();
});
it('rejects an unexpected opt-in before any file creation',async()=>{
  const directory=await root();vi.stubEnv('ARCHIMANCY_NEUTRAL_DISCOVERY_OBSERVATIONS','true');
  await expect(retainNeutralDiscoveryObservation(scenario,issued())).rejects.toThrow('NEUTRAL_OBSERVATION_OPT_IN_INVALID');
  await expect(lstat(join(directory,'neutral-discovery-observation-bundle.json'))).rejects.toMatchObject({code:'ENOENT'});
});
it('persists only the strict nominal closed observation in an exclusive0600 file',async()=>{
  const directory=await root(),error=issued();let reads=0;
  for(const key of ['message','stack','cause','diagnostic'])Object.defineProperty(error,key,{get(){reads++;throw Error('PRIVATE_GET');}});
  await retainNeutralDiscoveryObservation(scenario,error);
  const path=join(directory,'neutral-discovery-observation-bundle.json'),text=await readFile(path,'utf8');
  expect(JSON.parse(text)).toEqual({schema:'archimancy.neutral-discovery-observation/v1',caseId:'bundle',observation:diagnostic,matchesExpected:true});
  expect(text).not.toMatch(/PRIVATE_NEUTRAL|private\/module|stack|message|cause/);expect(reads).toBe(0);
  expect((await lstat(path)).mode&0o777).toBe(0o600);
});
it('records unavailable for a copied or unknown error without inspecting it',async()=>{
  const directory=await root();let reads=0;
  const unknown={get message(){reads++;throw Error('PRIVATE_GET');}};
  await retainNeutralDiscoveryObservation(scenario,unknown);
  expect(JSON.parse(await readFile(join(directory,'neutral-discovery-observation-bundle.json'),'utf8'))).toMatchObject({observation:null,matchesExpected:false});
  expect(reads).toBe(0);
});
it('refuses a nonprivate tmpdir without changing it',async()=>{
  const directory=await root();await chmod(directory,0o755);
  await expect(retainNeutralDiscoveryObservation(scenario,issued())).rejects.toThrow('NEUTRAL_OBSERVATION_ROOT_REQUIRED');
  expect((await lstat(directory)).mode&0o777).toBe(0o755);
});
it('refuses a symlinked tmpdir without writing to its target',async()=>{
  const directory=await root(),alias=directory+'-alias';await symlink(directory,alias);vi.stubEnv('TMPDIR',alias);
  try{await expect(retainNeutralDiscoveryObservation(scenario,issued())).rejects.toThrow('NEUTRAL_OBSERVATION_ROOT_REQUIRED');}
  finally{await rm(alias);}
  await expect(lstat(join(directory,'neutral-discovery-observation-bundle.json'))).rejects.toMatchObject({code:'ENOENT'});
});
it('never overwrites an existing case observation',async()=>{
  const directory=await root(),path=join(directory,'neutral-discovery-observation-bundle.json');
  await retainNeutralDiscoveryObservation(scenario,issued());const first=await readFile(path);
  await expect(retainNeutralDiscoveryObservation(scenario,issued())).rejects.toMatchObject({code:'EEXIST'});
  expect(await readFile(path)).toEqual(first);
});
it.each<{phase:'sync'|'close'}>([{phase:'sync'},{phase:'close'}])('keeps full-write then %s failure rejected without rewriting retained bytes',async ({phase})=>{
  const directory=await root();fault.phase=phase;
  await expect(retainNeutralDiscoveryObservation(scenario,issued())).rejects.toThrow(phase==='sync'?'NEUTRAL_SYNC_FAILURE':'NEUTRAL_CLOSE_FAILURE');
  const body=await readFile(join(directory,'neutral-discovery-observation-bundle.json'),'utf8');
  expect(JSON.parse(body)).toMatchObject({caseId:'bundle',matchesExpected:true});
});
