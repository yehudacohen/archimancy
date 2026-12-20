import type { ApplicationGraph } from '@archimancy/core';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import type { BuildOptions, Plugin } from 'esbuild';
import { collectGeneratedBuildInputs } from '../bundling/generated-build-input.js';
import { compileLocalArtifactWithBuildMemo, localArtifactBuildWorkspace, withLocalArtifactBuildMemoUnit } from '../bundling/local-artifact-build-memo.js';
import { assertLocalDevReactiveWriterWritable, buildReactive, localDevReactiveBuildOwnerIdentity } from '../bundling/local-dev-reactive-build-owner.js';
import { currentOwnedDiscoveryInputDirectories } from '../pipeline/entrypoint-discovery.js';
import { localDevRuntimeFootprintScope } from '../pipeline/local-dev-runtime-footprint-scope.js';

type GatewayBuildOptions = BuildOptions & { readonly metafile: true; readonly outfile: string; readonly entryPoints: string[] };
export type LocalGatewayBuildMemo = (target: string, options: GatewayBuildOptions, metadataPlugin: Plugin, envelope: unknown) =>
  ReturnType<typeof compileLocalArtifactWithBuildMemo>;

/** Startup and warm edits share the same consumed inputs and storage.
 * A warm miss still belongs to the original esbuild context owner. */
export function localGatewayBuildMemoOwner(graph: ApplicationGraph, entrypoint: string) {
  const scope = localDevRuntimeFootprintScope();
  const unit = scope?.compilerUnit;
  const warm = scope?.mode === 'warm';
  const baseDirectories = unit ? currentOwnedDiscoveryInputDirectories(entrypoint) : undefined;
  if (!scope || !unit || !baseDirectories || (warm && !localDevReactiveBuildOwnerIdentity())) return;
  const cwd = process.cwd();
  const workspace = localArtifactBuildWorkspace(entrypoint);
  const prepare = async <T>(produce: () => Promise<T>) => {
    const { value, inputs } = await collectGeneratedBuildInputs(produce);
    const memo: LocalGatewayBuildMemo = (target, options, metadataPlugin, envelope) => compileLocalArtifactWithBuildMemo({
      options, plugins: options.plugins ?? [], metadataPlugin, unit,
      cwd, baseDirectories, readRoots: scope.roots, target,
      envelopeDigest: digestApplicationDeploymentValue({ entrypoint: workspace.entry, envelope }), workspace,
      generatedInputs: inputs, layout: { family: 'reactive', generatedEntry: 'gateway.generated.ts' },
      ...(warm ? {
        emit: selected => buildReactive(selected, graph, entrypoint, true, true),
        assertWritable: assertLocalDevReactiveWriterWritable,
      } : {}),
    });
    return { value, memo };
  };
  return { prepare, run: <T>(build: () => Promise<T>) => withLocalArtifactBuildMemoUnit(unit, build) };
}
