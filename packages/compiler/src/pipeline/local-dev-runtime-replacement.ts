import { digestLocalRuntimeValue as digestApplicationDeploymentValue } from './local-runtime-value-digest.js';
import { applicationRuntimeArtifactId,
  type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';

import type { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
type Workloads = ReturnType<typeof compileLocalRuntimeWorkloadContributions>;
type Check = 'membership' | 'unchanged-process' | 'topology';
const same = (left: unknown, right: unknown) => digestApplicationDeploymentValue(left) === digestApplicationDeploymentValue(right);

/** @internal Pure comparison of two already-lowered complete roots, not an
 * issuer, credential adoption, source/byte proof or permission to execute.
 * The maintained lowerer still creates every node. Only selected executable
 * bytes/placement and their exact provenance may differ; siblings stay equal. */
export function localDevRuntimeReplacementCheck(previous: Workloads,
  next: Workloads, artifacts: readonly ApplicationRuntimeArtifact[], changedIds: readonly string[],
  nextGraphDigest: string = previous.graphDigest): Check | undefined {
  if (!changedIds.length || new Set(changedIds).size !== changedIds.length || next.processes.length !== previous.processes.length
    || new Set(next.processes.map(row => row.nodeId)).size !== previous.processes.length) return 'membership';
  const changedNodes = new Map<string, Workloads['processes'][number]>();
  for (const process of next.processes) {
    const original = previous.processes.find(row => row.nodeId === process.nodeId);
    if (!original || applicationRuntimeArtifactId(original.artifact) !== applicationRuntimeArtifactId(process.artifact)) return 'membership';
    const changed = changedIds.includes(applicationRuntimeArtifactId(process.artifact));
    if (!changed && process !== original && !same(process,original)) return 'unchanged-process';
    if (changed) {
      const artifact = artifacts.find(row => applicationRuntimeArtifactId(row) === applicationRuntimeArtifactId(process.artifact));
      if (!artifact || !same(artifact,process.artifact) || process.props.args.length !== 1 || process.props.args[0] !== artifact.source
        || process.props.sourceArtifact?.path !== artifact.source || process.props.sourceArtifact.digest !== artifact.digest) return 'membership';
      const { artifact:_oldArtifact,props:_oldProps,...oldMetadata } = original;
      const { artifact:_newArtifact,props:_newProps,...newMetadata } = process;
      const { args:_oldArgs,cwd:_oldCwd,configurationDigest:_oldDigest,sourceArtifact:_oldSource,...oldProps } = original.props;
      const { args:_newArgs,cwd:_newCwd,configurationDigest:_newDigest,sourceArtifact:_newSource,...newProps } = process.props;
      if (!same(oldMetadata,newMetadata) || !same(oldProps,newProps)) return 'topology';
      changedNodes.set(process.nodeId,process);
    }
  }
  if (changedNodes.size !== changedIds.length) return 'membership';
  const { processes:_oldProcesses,contribution:oldContribution,...oldRuntime } = previous;
  const { processes:_newProcesses,contribution:newContribution,...newRuntime } = next;
  const connections = oldRuntime.connections.map(connection => ({ ...connection,consumers:connection.consumers.map(consumer => {
    const changed = changedIds.includes(consumer.artifactId) ? artifacts.find(artifact => applicationRuntimeArtifactId(artifact) === consumer.artifactId) : undefined;
    return changed ? { ...consumer,artifactDigest:changed.digest } : consumer;
  }) }));
  // Preserve the changed process's provider/lifecycle/scope too. Only the
  // lowerer's exact executable source, configuration digest and props advance.
  const nodes = oldContribution.nodes.map(node => {
    const process = changedNodes.get(node.id); if (!process) return node;
    return { ...node,source:{ ...node.source,artifactPath:process.artifact.source },configurationDigest:process.props.configurationDigest,
      spec:{ ...node.spec,configuration:process.props } };
  });
  if (!same({ ...oldRuntime,graphDigest:nextGraphDigest,connections },newRuntime) || !same({ ...oldContribution,nodes },newContribution)) return 'topology';
  return undefined;
}
