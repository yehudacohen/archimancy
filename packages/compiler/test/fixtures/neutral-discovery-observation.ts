import { lstat, open, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type LocalRuntimeCompilerDiscoveryFailure, localRuntimeCompilerDiscoveryFailure, readCompilerDiscoveryFailure } from '../../src/pipeline/compiler-discovery-failure.js';

export type NeutralDiscoveryScenarioId = 'bundle' | 'reference' | 'malformed' | 'linkage' | 'explicit-syntax' | 'fixed-syntax';
export const neutralDiscoveryScenarioIds:readonly NeutralDiscoveryScenarioId[]=Object.freeze([
  'bundle','reference','malformed','linkage','explicit-syntax','fixed-syntax',
]);
/** Test-only opt-in. Never read an Error property or retain arbitrary errors.
 * Only the already-selected canonical owned0700 tmpdir can receive fixed files.
 * This fixture does not choose a root, evaluator, authority or production path. */
export async function retainNeutralDiscoveryObservation(scenario:Readonly<{
  id:NeutralDiscoveryScenarioId;diagnostic:Readonly<LocalRuntimeCompilerDiscoveryFailure>;
}>,caught:unknown):Promise<void> {
  const requested=process.env.ARCHIMANCY_NEUTRAL_DISCOVERY_OBSERVATIONS;
  if(requested===undefined)return;
  if(requested!=='1')throw Error('NEUTRAL_OBSERVATION_OPT_IN_INVALID');
  if(!neutralDiscoveryScenarioIds.some(id=>id===scenario.id))throw Error('NEUTRAL_OBSERVATION_CASE_INVALID');
  const directory=tmpdir(),canonical=await realpath(directory),metadata=await lstat(directory);
  if(canonical!==directory||!metadata.isDirectory()||metadata.isSymbolicLink()
    ||metadata.uid!==process.geteuid?.()||(metadata.mode&0o777)!==0o700)throw Error('NEUTRAL_OBSERVATION_ROOT_REQUIRED');
  const issued=localRuntimeCompilerDiscoveryFailure(caught);
  const observation=issued===undefined?undefined:readCompilerDiscoveryFailure(issued);
  if(issued!==undefined&&observation===undefined)throw Error('NEUTRAL_OBSERVATION_SCHEMA_REQUIRED');
  const frame={schema:'archimancy.neutral-discovery-observation/v1',caseId:scenario.id,
    observation:observation??null,matchesExpected:JSON.stringify(observation)===JSON.stringify(scenario.diagnostic)};
  const output=await open(join(directory,'neutral-discovery-observation-'+scenario.id+'.json'),'wx',0o600);
  try {await output.writeFile(JSON.stringify(frame)+'\n');await output.sync();}
  finally {await output.close();}
}
