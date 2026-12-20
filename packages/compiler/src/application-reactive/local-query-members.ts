import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { resolve } from 'node:path';
import type { Metafile } from 'esbuild';
import type { ApplicationGraph, ApplicationQueryNode } from '@archimancy/core';
import type { ApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { digestLocalRuntimeValue } from '../pipeline/local-runtime-value-digest.js';

/** Named callback entries share one output under the existing file budget. */
const maximumMemberEntries = 256;
export const localQueryMemberOutput = 'members.mjs';
export const localQueryMemberStartup = 'startLocalQueryGateway';
const nativeEmission = new AsyncLocalStorage<true>();

/** The native compiler owns a fresh output generation. Standalone emitters
 * still support caller-managed directories and their original layout. */
export function withLocalQueryMemberEmission<T>(emit: () => Promise<T>): Promise<T> {
  return nativeEmission.run(true, emit);
}

export function localQueryMemberEmissionSelected(): boolean {
  return nativeEmission.getStore() === true;
}

export function localQueryCallbackMembers(queries: readonly ApplicationQueryNode[]): readonly ApplicationQueryNode[] {
  const supported = queries.filter(query => query.database && !query.kubernetes && !query.search && !query.selection
    && !query.workflowObservationBindings?.length);
  return supported.length <= maximumMemberEntries ? supported : [];
}

export function localQueryCallbackModuleName(queryId: string): string {
  return `run-${createHash('sha256').update(queryId).digest('hex').slice(0, 12)}`;
}

export function localQueryMemberExportName(module: string): string {
  return `member_${module.slice('run-'.length)}`;
}

export function localQueryMemberSource(queries: readonly Pick<ApplicationQueryNode, 'id' | 'notificationStatusBindings'>[]): string {
  return queries.map(query => {
    const module = localQueryCallbackModuleName(query.id);
    const name = localQueryMemberExportName(module);
    const callback = query.notificationStatusBindings?.length ? 'createCallback' : 'callback';
    return `export { ${callback} as ${name}, memberArtifactId as ${name}ArtifactId, memberBindings as ${name}Bindings } from './${module}.generated.js';`;
  }).join('\n');
}

/** The entrypoint names the separately addressable program. Bind its digest
 * so serving identity changes when any part of the executable program changes. */
export function localQueryMemberLauncher(program: string): string {
  return `import { ${localQueryMemberStartup} } from './${localQueryMemberOutput}';\nawait ${localQueryMemberStartup}();\n// ${localQueryCallbackArtifactId(program)}\n`;
}

export function assertLocalQueryMemberOutputs(artifactDir: string, members: readonly string[], metafile: Metafile): void {
  const outputPath = resolve(artifactDir, localQueryMemberOutput);
  const output = Object.entries(metafile.outputs).find(([path]) => resolve(path) === outputPath)?.[1];
  const exports = new Set(output?.exports);
  if (!output?.entryPoint || !exports.has(localQueryMemberStartup) || exports.size !== 1 + 3 * members.length || members.some(member => {
    const name = localQueryMemberExportName(member);
    return !exports.has(name) || !exports.has(`${name}ArtifactId`) || !exports.has(`${name}Bindings`);
  })) {
    throw new Error('LOCAL_QUERY_CALLBACK_ARTIFACT_INVALID');
  }
}

export function localQueryCallbackArtifactId(source: string): string {
  return `sha256:${createHash('sha256').update(source).digest('hex')}`;
}

/** The one compatibility identity for a worker's launch seed and an edit's
 * offer: the gateway and the call envelope of each of its query members
 * (contract version, input and output schemas, trusted context, calling
 * convention and selected database name). A cold compile emits from the
 * execution graph, which adds derived nodes and materialized runtime
 * connections; a warm compile emits from the discovered graph. Neither
 * difference changes what an edited callback may be called with, so neither
 * enters this identity. A changed envelope or member set restarts the worker.
 * The member provider is part of the worker launch (its host preload). */
export function localQueryWorkerCompatibility(graph: ApplicationGraph, gatewayId: string): string {
  const gateway = graph.nodes.find(node => node.id === gatewayId && node.kind === 'gateway');
  const members = gateway?.kind === 'gateway' ? gateway.queries.map(reference => {
    const query = graph.nodes.find(node => node.id === reference.nodeId && node.kind === 'query');
    return query?.kind === 'query' ? { id: query.id, version: query.version, input: query.input, output: query.output,
      trustedContext: query.trustedContext, handlerInvocation: query.handlerInvocation ?? null, database: query.database?.name ?? null }
      : { id: reference.nodeId, missing: true };
  }).sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0) : null;
  return digestLocalRuntimeValue({ contract: 'local-query-callback/v4', gatewayId, members });
}

export interface LocalQueryMemberFile {
  readonly memberId: string;
  readonly path: string;
  readonly digest: string;
  readonly exportName: string;
}

/** Projection of the exact compiler/publisher table, with paths relative to
 * its artifact reference. A reference still needs its original byte owner. */
export function localQueryMemberFiles(graph: ApplicationGraph, gatewayId: string,
  executionFiles: ApplicationRuntimeExecutionFiles | undefined): readonly LocalQueryMemberFile[] {
  if (executionFiles?.apiVersion !== 'archimancy.runtimeExecutionFiles/v2alpha1') return [];
  const gateway = graph.nodes.find(node => node.kind === 'gateway' && node.id === gatewayId);
  const entry = executionFiles.files.find(file => file.kind === 'entrypoint');
  if (gateway?.kind !== 'gateway' || !entry || !entry.path.endsWith('/runtime.mjs')) return [];
  const path = entry.path.slice(0, -'runtime.mjs'.length) + localQueryMemberOutput;
  const file = executionFiles.files.find(row => row.kind === 'module' && row.path === path);
  if (!file) return [];
  const ids = new Set(gateway.queries.map(query => query.nodeId));
  const members = localQueryCallbackMembers(graph.nodes.filter((query): query is ApplicationQueryNode =>
    query.kind === 'query' && ids.has(query.id)));
  return members.map(query => Object.freeze({
    memberId: query.id, path, digest: file.digest, exportName: localQueryMemberExportName(localQueryCallbackModuleName(query.id)),
  })).sort((a, b) => a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0);
}
