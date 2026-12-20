// Claimed lifecycle fixture only. This returns source; importing this module
// never starts a process, reads an artifact, installs handlers or sends signals.
export function localDevQueryParentDriverSource(compilerEntryUrl: string): string {
  const ownerUrl = new URL('./pipeline/local-dev-query-process-owner.js', compilerEntryUrl).href;
  return `import {readFile,writeFile,rename} from 'node:fs/promises';
import {createIsolatedLocalDevQueryOwner} from ${JSON.stringify(ownerUrl)};
let owner,closing;
const publish=async(path,row)=>{const pending=path+'.pending';await writeFile(pending,JSON.stringify(row)+'\\n',{mode:0o600,flag:'wx'});await rename(pending,path)};
const finish=()=>closing??=(async()=>{await owner?.close();process.exitCode=0})().catch(()=>{process.exitCode=1});
process.once('SIGTERM',()=>{void finish()});
try {
 const data=JSON.parse(await readFile(process.argv[2],'utf8'));
 owner=createIsolatedLocalDevQueryOwner(data.owner);
 const initialization=owner.initialize();let settled=false;void initialization.finally(()=>{settled=true}).catch(()=>{});
 while(owner.observation().processId===undefined&&!settled)await new Promise(resolve=>setTimeout(resolve,25));
 const compilerPid=owner.observation().processId;
 if(!Number.isSafeInteger(compilerPid)||compilerPid<=1)throw Error('NEUTRAL_COMPILER_PID_MISSING');
 await publish(process.argv[3]+'.started',{kind:'started',token:data.token,driverPid:process.pid,compilerPid});
 await initialization;
 await publish(process.argv[3],{kind:'ready',token:data.token,driverPid:process.pid,compilerPid});
 // The owned child's IPC/parent pipe keeps this fixture alive. There is no
 // independent interval or scheduler to mask an unexpected child exit.
 await new Promise(()=>{});
} catch {await finish();process.exitCode=1}
`;
}
