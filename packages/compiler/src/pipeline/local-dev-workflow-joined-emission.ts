import { createHash } from 'node:crypto';
import { dirname, join, relative, sep } from 'node:path';
import { canonicalJsonV1String } from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { assertCompletedLocalRuntimeGenerationInventoryCurrent, assertCompletedLocalRuntimeGenerationWorkflowDebugSource, completedLocalRuntimeGenerationInventoryWriter, type LocalRuntimeGenerationFileInventory } from './local-runtime-generation-inventory.js';
import type { WorkflowContract } from '../application-workflows/contracts.js';
import { workflowWorkerExecutionUnit } from '../application-workflows/execution-unit.js';
import { isIssuedLocalRuntimeCompilerEmissionResult, localRuntimeCompilerEmissionInput, localRuntimeCompilerGenerationCompletion } from './local-runtime-compiler-process.js';
/** @internal Describe only one exact joined cold writer's qualification output.
 * Origin is checked before inspecting contract/child fields. A decoded candidate
 * cannot recover either the child receipt or parent completion. This function
 * performs no file read and issues no retained/native/currentness/launch grant.
 * Actual native selection must independently reprove the original full byte set,
 * selected authority/private inputs and exact workload under the existing owner. */
export function inspectJoinedLocalDevWorkflowEmission(result: unknown, contract: WorkflowContract) {
  const input = localRuntimeCompilerEmissionInput(result);
  const refused = (check: 'selection' | 'graph' | 'membership') => new Error(`LOCAL_DEV_WORKFLOW_EMISSION_UNCONFIRMED check=${check}`);
  if (!isIssuedLocalRuntimeCompilerEmissionResult(result) || !input.workflowQualificationWorkerId || !result.workflowQualification) throw refused('selection');
  const candidate = result.workflowQualification;
  if (contract.executionTarget !== 'local' || input.workflowQualificationWorkerId !== contract.worker.id
    || candidate.workerId !== contract.worker.id) throw refused('selection');
  if (digestApplicationDeploymentValue(contract.graph) !== input.graphDigest
    || contract.graph.nodes.find(node => node.id === contract.worker.id) !== contract.worker) throw refused('graph');
  const digest = `sha256:${createHash('sha256').update(canonicalJsonV1String(workflowWorkerExecutionUnit(contract))).digest('hex')}`;
  if (digest !== candidate.membershipDigest) throw refused('membership');
  return Object.freeze({ input,candidate });
}

/** @internal Point-in-time bytes under the SAME completed writer, not native
 * authority. Complete-inventory reproof includes unlisted assets/directories;
 * entrypoint and generated-source hashes must both match the child description.
 * Nothing launches, relocates, pins, adopts or reads outside that original set.
 * Native issuer/credential/source/claim checks remain the caller owner's gates. */
export async function inspectCurrentJoinedLocalDevWorkflowEmissionFiles(result: unknown, contract: WorkflowContract,
  inventory: LocalRuntimeGenerationFileInventory) {
  const first = inspectJoinedLocalDevWorkflowEmission(result,contract);
  if (!isIssuedLocalRuntimeCompilerEmissionResult(result)) throw new Error('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
  const writer = localRuntimeCompilerGenerationCompletion(result);
  const directory = completedLocalRuntimeGenerationInventoryWriter(inventory,writer);
  const refused = (check: 'generation' | 'entrypoint' | 'generated-source') => new Error(`LOCAL_DEV_WORKFLOW_EMISSION_UNCONFIRMED check=${check}`);
  if (directory !== first.input.outDir) throw refused('generation');
  await assertCompletedLocalRuntimeGenerationInventoryCurrent(inventory);
  // Re-enter the original graph/roster after the asynchronous complete byte read.
  const current = inspectJoinedLocalDevWorkflowEmission(result,contract);
  const file = (path: string) => inventory.files.find(value => value.path === relative(directory,path).split(sep).join('/'));
  const entry = file(current.candidate.sourcePath);
  if (!entry || entry.digest !== current.candidate.digest || entry.bytes !== current.candidate.sizeBytes) throw refused('entrypoint');
  const generatedPath = relative(directory,join(dirname(current.candidate.sourcePath),'workflow-worker.generated.ts')).split(sep).join('/');
  const generated = inventory.files.find(file => file.path === generatedPath);
  if (generated) {
    if (generated.digest !== current.candidate.generatedSourceDigest) throw refused('generated-source');
    return current;
  }
  await assertCompletedLocalRuntimeGenerationWorkflowDebugSource(inventory,generatedPath,current.candidate.generatedSourceDigest).catch(() => { throw refused('generated-source'); });
  // Retained debug decoding also performs asynchronous complete-inventory I/O.
  return inspectJoinedLocalDevWorkflowEmission(result,contract);
}
