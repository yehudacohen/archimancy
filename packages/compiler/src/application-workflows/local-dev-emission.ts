import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { canonicalJsonV1String } from '@archimancy/core';
import type { WorkflowContract } from './contracts.js';
import { workflowWorkerExecutionUnit } from './execution-unit.js';
import type { GeneratedApplicationWorkflowArtifact } from './types.js';
import { localDevWorkflowQualificationWorkerId, type LocalDevWorkflowEmissionData } from './local-dev-emission-data.js';
const hash = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
interface Scope { readonly contract: WorkflowContract; readonly graph: WorkflowContract['graph']; readonly membership: string; used: boolean; }
interface Preparation { readonly scope: Scope; sourceDigest?: string; completed: boolean; }
export interface LocalDevWorkflowEmissionPreparation { readonly kind: 'private-workflow-emission-preparation'; }
const scope = new AsyncLocalStorage<Scope>(), preparations = new WeakMap<object,Preparation>();
const artifacts = new WeakMap<object,Readonly<LocalDevWorkflowEmissionData>>();
const refused = (check: 'selection' | 'membership' | 'preparation' | 'source' | 'output' | 'artifact') => new Error(`LOCAL_DEV_WORKFLOW_EMISSION_UNCONFIRMED check=${check}`);
const membership = (contract: WorkflowContract) => hash(canonicalJsonV1String(workflowWorkerExecutionUnit(contract)));
/** @internal One exact Local worker in a source-owned scope. No package export,
 * profile/env selector, native currentness, filesystem custody or launch grant. */
export function withLocalDevWorkflowQualificationEmission<T>(contract: WorkflowContract, run: () => T): T {
  if (contract.executionTarget !== 'local' || !workflowWorkerExecutionUnit(contract).declarations.length) throw refused('selection');
  return scope.run({ contract,graph:contract.graph,membership:membership(contract),used:false },run);
}
/** Refuse selection before the maintained emitter starts filesystem effects. */
export function captureLocalDevWorkflowEmission(entries: readonly { readonly contract: WorkflowContract }[], target: string): LocalDevWorkflowEmissionPreparation | undefined {
  const selected = scope.getStore(); if (!selected) return undefined;
  if (selected.used || target !== 'local' || entries.length !== 1 || entries[0]?.contract !== selected.contract) throw refused('selection');
  if (selected.contract.graph !== selected.graph || membership(selected.contract) !== selected.membership) throw refused('membership');
  selected.used = true;
  const token = Object.freeze({ kind:'private-workflow-emission-preparation' as const }); preparations.set(token,{ scope:selected,completed:false }); return token;
}
function inspect(token: LocalDevWorkflowEmissionPreparation, contract: WorkflowContract): Preparation {
  const prepared = preparations.get(token);
  if (!prepared || prepared.completed || scope.getStore() !== prepared.scope || prepared.scope.contract !== contract) throw refused('preparation');
  if (contract.graph !== prepared.scope.graph || membership(contract) !== prepared.scope.membership) throw refused('membership');
  return prepared;
}
export function bindLocalDevWorkflowEmissionSource(token: LocalDevWorkflowEmissionPreparation, contract: WorkflowContract, source: string): void {
  const prepared = inspect(token,contract);
  if (prepared.sourceDigest !== undefined || typeof source !== 'string' || !source.length) throw refused('source');
  prepared.sourceDigest = hash(source);
}
/** Called by maintained finalize ONLY after packing and output checks. This
 * receipt says which exact artifact the compiler emitted, never whether the
 * filesystem/current generation/provider is still authoritative. Not persisted. */
export function recordLocalDevWorkflowEmission(token: LocalDevWorkflowEmissionPreparation, contract: WorkflowContract,
  artifact: GeneratedApplicationWorkflowArtifact, generatedSource: string, output: string): GeneratedApplicationWorkflowArtifact {
  const prepared = inspect(token,contract);
  if (!prepared.sourceDigest || hash(generatedSource) !== prepared.sourceDigest) throw refused('source');
  if (!isAbsolute(artifact.sourcePath) || resolve(artifact.sourcePath) !== artifact.sourcePath || !artifact.sourcePath.endsWith('.mjs')
    || !output.length || artifact.workerId !== contract.worker.id || artifact.digest !== hash(output) || artifact.sizeBytes !== Buffer.byteLength(output)) throw refused('output');
  const candidate = Object.freeze({ kind:'qualification-emission-candidate' as const,workerId:artifact.workerId,sourcePath:artifact.sourcePath,
    digest:artifact.digest,sizeBytes:artifact.sizeBytes,generatedSourceDigest:prepared.sourceDigest,membershipDigest:prepared.scope.membership });
  prepared.completed = true; Object.freeze(artifact); artifacts.set(artifact,candidate); return artifact;
}
export function inspectLocalDevWorkflowEmission(artifact: GeneratedApplicationWorkflowArtifact) {
  const candidate = artifacts.get(artifact); if (!candidate) throw refused('artifact'); return candidate;
}

interface Selection { readonly workerId: string; used: boolean; candidate?: Readonly<LocalDevWorkflowEmissionData>; }
const selection = new AsyncLocalStorage<Selection>();
/** @internal True while a local workflow qualification selection scope is active. */
export function localDevWorkflowQualificationSelectionActive(): boolean {
  return selection.getStore() !== undefined;
}

/** @internal Fixed compiler-child corridor only. No public option/profile/env
 * switch. Missing/duplicate emission refuses instead of returning ordinary bytes
 * under a qualification label. The returned candidate is data, not authority. */
export async function withLocalDevWorkflowQualificationSelection<T>(workerId: string, run: () => Promise<T>) {
  const selected: Selection = { workerId:localDevWorkflowQualificationWorkerId(workerId),used:false };
  return selection.run(selected,async () => {
    const value = await run();
    if (!selected.used || !selected.candidate) throw refused('selection');
    return Object.freeze({ value,candidate:selected.candidate });
  });
}
/** Select one genuine freshly-created contract in the maintained family emitter.
 * Ordinary compilation takes the original one-call path without inspecting its
 * entries here. Other workers remain ordinary and keep their declared order. */
export async function emitSelectedLocalDevWorkflowEntries(
  entries: readonly { readonly contract: WorkflowContract; readonly ownsProvider: boolean }[], target: string,
  emit: (entries: readonly { readonly contract: WorkflowContract; readonly ownsProvider: boolean }[]) => Promise<readonly GeneratedApplicationWorkflowArtifact[]>,
): Promise<readonly GeneratedApplicationWorkflowArtifact[]> {
  const selected = selection.getStore(); if (!selected) return emit(entries);
  const matching = entries.filter(entry => entry.contract.worker.id === selected.workerId);
  if (selected.used || target !== 'local' || matching.length !== 1 || new Set(entries.map(entry => entry.contract.worker.id)).size !== entries.length) throw refused('selection');
  const chosen = matching[0]; if (!chosen) throw refused('selection');
  selected.used = true;
  const qualified = await withLocalDevWorkflowQualificationEmission(chosen.contract,() => emit([chosen]));
  if (qualified.length !== 1 || !qualified[0]) throw refused('artifact');
  const candidate = inspectLocalDevWorkflowEmission(qualified[0]);
  if (candidate.workerId !== selected.workerId) throw refused('artifact');
  const rest = entries.filter(entry => entry !== chosen);
  const ordinary = rest.length ? await emit(rest) : [];
  if (ordinary.length !== rest.length || ordinary.some((artifact,index) => artifact.workerId !== rest[index]?.contract.worker.id)) throw refused('artifact');
  selected.candidate = candidate;
  const byWorker = new Map([...qualified,...ordinary].map(artifact => [artifact.workerId,artifact]));
  if (byWorker.size !== entries.length) throw refused('artifact');
  return entries.map(entry => { const artifact = byWorker.get(entry.contract.worker.id); if (!artifact) throw refused('artifact'); return artifact; });
}
