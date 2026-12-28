import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { ApplicationGraph, ApplicationGraphNode, ApplicationServerNode } from '@archimancy/core';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { applicationLocalMemberUpdateRegistration, maximumApplicationLocalCallbackBytes } from '@archimancy/runtime/member-slot';
import type { Metafile } from 'esbuild';
import { localDevBodyHasClosedLinkScope } from './pipeline/local-dev-body-scope.js';
import { digestLocalRuntimeValue } from './pipeline/local-runtime-value-digest.js';
import { generatedCallbackFactoryMember } from './application-callback-module.js';
import { commandBeforeCommitModuleOptions } from './application-processors/index.js';
import { functionNativeModelBindingNames } from './application-native-edit-lifecycle.js';
import { generatedHandlerModuleOptions } from './application-workflows/source.js';

/** A command handler without a before-commit callback is inlined into its
 * processor as a closed body; other callbacks are generated factory modules. */
export function localWorkerMember(workerId: string, node: ApplicationGraphNode, graph: ApplicationGraph): LocalWorkerMember | undefined {
  const suffix = createHash('sha256').update(node.id).digest('hex').slice(0, 12);
  const member = (convention: string, callback: Readonly<{ module: string; digest: string; bindingNames: readonly string[] }>, imports = '') =>
    Object.freeze({ id: node.id, variable: `slot_${suffix}`, exportName: `member_${suffix}`,
      // The factory's imports are fixed for the life of the worker; any other change to them replaces the process.
      compatibilityId: digestLocalRuntimeValue(['Local callback factory', workerId, node.id, convention, imports]), callback });
  if (node.kind === 'commandHandler' && !node.beforeCommit && !node.handlerCallback) {
    if (Buffer.byteLength(node.handlerSource) > maximumApplicationLocalCallbackBytes
      || !localDevBodyHasClosedLinkScope(node.handlerSource, [])) return;
    const module = `export default () => () => (${node.handlerSource});\n`;
    if (Buffer.byteLength(module) > maximumApplicationLocalCallbackBytes) return;
    return member('commandHandler', { module, digest: `sha256:${createHash('sha256').update(module).digest('hex')}`, bindingNames: [] });
  }
  let callback: ReturnType<typeof generatedCallbackFactoryMember>;
  // A callback this graph cannot generate has no member; its emission reports why.
  try {
    // Workflow orchestration (a task that waits for signals) keeps the worker's compiled generation.
    const options = node.kind === 'commandHandler' ? commandBeforeCommitModuleOptions(node)
      : node.kind === 'taskHandler' && !node.signalBindings?.length
        ? generatedHandlerModuleOptions(
          node,
          (node.capabilities ?? []).map(reference => {
            const provider = graph.nodes.find(candidate => candidate.id === reference.nodeId);
            return provider?.kind === 'provider' ? provider.interface : '';
          }),
          functionNativeModelBindingNames(new Map(graph.nodes.map(candidate => [candidate.id, candidate])), node.functionNativeTransaction),
        ) : undefined;
    if (!options || options.injectedIdentifiers.some(name => !name)) return;
    callback = generatedCallbackFactoryMember(options);
  } catch { return; }
  if (!callback) return;
  return member(node.kind === 'commandHandler' ? 'before-commit' : node.kind,
    { module: callback.module, digest: callback.digest, bindingNames: callback.bindingNames }, callback.imports);
}

export function localWorkerArtifactMembers(graph: ApplicationGraph, artifact: ApplicationRuntimeArtifact): readonly LocalWorkerMember[] {
  if ((artifact.role !== 'processor' && artifact.role !== 'workflow')
    || !artifact.container?.executionFiles?.files.some(file => file.kind === 'entrypoint')) return [];
  const ids = new Set(artifact.executionNodeIds);
  return graph.nodes.flatMap(node => {
    if (!ids.has(node.id)) return [];
    const member = localWorkerMember(artifact.nodeId, node, graph);
    return member ? [member] : [];
  });
}

/** A typed HTTP route's member id in its worker. */
export function localHttpRouteMemberId(serverId: string, routeId: string): string {
  return `${serverId}:${routeId}`;
}

/** The route members to deliver for an edit to a typed HTTP server's route
 * handlers, or undefined when an edited route cannot be replaced in place.
 * Unchanged routes, and edits that leave a route's detached factory identical,
 * deliver nothing. */
export function localServerRouteMemberChanges(before: ApplicationServerNode, after: ApplicationServerNode,
  previous: readonly LocalWorkerMember[], current: readonly LocalWorkerMember[]): readonly LocalWorkerMember[] | undefined {
  if (before.id !== after.id || before.routes.length !== after.routes.length) return undefined;
  const was = new Map(previous.map(member => [member.id, member])), now = new Map(current.map(member => [member.id, member]));
  const callback = (handler: NonNullable<ApplicationServerNode['routes'][number]['functionNative']>['handler']) =>
    digestLocalRuntimeValue([handler.source, handler.dependencies?.source ?? null, handler.dependencies?.analysisSource ?? null]);
  const changes: LocalWorkerMember[] = [];
  for (const [index, route] of after.routes.entries()) {
    const prior = before.routes[index];
    if (!route.functionNative || !prior?.functionNative || prior.id !== route.id) return undefined;
    if (callback(route.functionNative.handler) === callback(prior.functionNative.handler)) continue;
    const id = localHttpRouteMemberId(after.id, route.id), old = was.get(id), next = now.get(id);
    if (!old || !next || old.compatibilityId !== next.compatibilityId) return undefined;
    if (old.callback.digest !== next.callback.digest) changes.push(next);
  }
  return changes;
}

/** The selected generator exports closed callback factories from its actual
 * executable. Keep the executable in the existing byte table for delivery. */
export function hasLocalWorkerMemberExports(metafile: Metafile, source: string): boolean {
  const output = Object.entries(metafile.outputs).find(([path]) => resolve(path) === source)?.[1];
  return Boolean(output?.exports.some(name => /^member_[a-f0-9]{12}$/u.test(name)));
}

/** One replaceable callback of a generated Local worker. */
export interface LocalWorkerMember {
  readonly id: string;
  readonly variable: string;
  readonly exportName: string;
  readonly compatibilityId: string;
  readonly callback: Readonly<{ module: string; digest: string; bindingNames: readonly string[] }>;
}

/** `bindings` names a `{ names, values }` expression the worker resolves a
 * delivered callback's parameters against; without it the callback takes none. */
export function generatedWorkerMemberSlots(members: readonly {
  member: LocalWorkerMember; factory: string; defineFactory?: string; bindings?: string;
}[]) {
  if (!members.length) return '';
  const definitions = members.map(({ member, factory, bindings }) =>
    `[${JSON.stringify(member.id)}, { compatibilityId: ${JSON.stringify(member.compatibilityId)}, initial: { artifactId: ${JSON.stringify(member.callback.digest)}, generation: 1, handler: ${factory} }, bindings: ${bindings ? `${bindings}.values` : '[]'}, bindingNames: ${bindings ? `${bindings}.names` : '[]'} }]`);
  return `
import { createApplicationMemberSlot, invokeApplicationMember } from '@archimancy/runtime/member-slot';
${members.map(({ defineFactory }) => defineFactory ?? '').join('\n')}
const localMemberDefinitions = new Map([${definitions.join(', ')}]);
const registerLocalMemberSlots = globalThis[Symbol.for(${JSON.stringify(applicationLocalMemberUpdateRegistration)})];
const localMemberSlots = typeof registerLocalMemberSlots === 'function' ? registerLocalMemberSlots(localMemberDefinitions) : undefined;
${members.map(({ member, factory }) => `const ${member.variable} = localMemberSlots?.get(${JSON.stringify(member.id)}) ?? createApplicationMemberSlot(localMemberDefinitions.get(${JSON.stringify(member.id)}));\nexport { ${factory} as ${member.exportName} };`).join('\n')}
`;
}
