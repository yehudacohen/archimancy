import { applicationOperationId, type ApplicationGraph, type ApplicationOperationCatalog } from '@archimancy/core';
import type { ApplicationPublicInvocationPolicyInput } from '@archimancy/operations';

const unavailable = (): never => { throw new Error('PUBLIC_INVOCATION_NATIVE_CHILD_POLICY_REQUIRED'); };
/** Compiler-private DATA projection. Typed explicit permission selection must
 * equal the actual captured command closure; no inferred/public/principal grant.
 * Deliberately excludes raw Model.edit, private scoped models, cross-database
 * children, external capabilities and additional reads/effects in this first
 * subset. A selected native executor/real SQL proof is still NOT provided. */
export function compileApplicationPublicInvocationNativeChildren(
  graph: ApplicationGraph, catalog: ApplicationOperationCatalog, rootOperationId: string,
): ApplicationPublicInvocationPolicyInput['nativeChildren'] {
  const matches = graph.nodes.flatMap(server => server.kind === 'server' ? server.routes
    .filter(route => route.functionNative?.publicInvocation?.operationId === rootOperationId).map(route => ({ server, route })) : []);
  const match = matches[0];
  if (matches.length !== 1 || !match?.route.functionNative?.publicInvocation || catalog.application !== graph.metadata.name) return unavailable();
  const native = match.route.functionNative, ids = native.publicInvocation?.nativePermissionIds ?? [];
  const bindings = native.operationBindings ?? [];
  // No other authority family is smuggled into this native-command policy.
  if (native.transaction || (native.queryBindings?.length ?? 0) || (native.objectBindings?.length ?? 0)
    || (native.providerBindings?.length ?? 0) || (native.workflowBindings?.length ?? 0) || (native.jobBindings?.length ?? 0)) return unavailable();
  if (ids.length === 0 && bindings.length === 0) return undefined;
  if (ids.length < 1 || ids.length > 32 || bindings.length < 1 || bindings.length > 64 || new Set(ids).size !== ids.length) return unavailable();
  const manifests = graph.nodes.filter(node => node.kind === 'authorityManifest');
  const manifest = manifests[0]?.manifest;
  if (manifests.length !== 1 || !manifest || manifest.application !== graph.metadata.name) return unavailable();
  const required = new Map<string, typeof bindings[number]>();
  for (const binding of bindings) {
    const previous = required.get(binding.operationId);
    if (previous && (previous.command.nodeId !== binding.command.nodeId || previous.handler.nodeId !== binding.handler.nodeId)) return unavailable();
    required.set(binding.operationId, binding);
  }
  if (required.size !== ids.length) return unavailable();
  const selected = ids.map(id => {
    const candidates = manifest.permissions.filter(value => value.id === id), permission = candidates[0];
    if (candidates.length !== 1 || !permission || permission.operationIds.length !== 1) return unavailable();
    return permission;
  });
  const children: NonNullable<ApplicationPublicInvocationPolicyInput['nativeChildren']>[number][] = [];
  let database: string | undefined;
  for (const [id, binding] of required) {
    const permissions = selected.filter(value => value.operationIds[0] === id), permission = permissions[0];
    const operation = catalog.operations.find(value => value.id === id);
    const command = graph.nodes.find(value => value.id === binding.command.nodeId);
    const handler = graph.nodes.find(value => value.id === binding.handler.nodeId);
    if (permissions.length !== 1 || !permission || !operation || command?.kind !== 'command' || handler?.kind !== 'commandHandler'
      || handler.command.nodeId !== command.id || operation.placement.nodeId !== handler.id
      || operation.version !== command.contract.version || operation.authority.classification !== 'assigned'
      || operation.authority.grantable || operation.authority.delegable) return unavailable();
    const model = graph.nodes.find(value => value.id === handler.model.nodeId);
    if (model?.kind !== 'model' || model.database.interface !== 'TransactionalDatabase' || model.common?.access
      || (model.native && model.native.authority !== 'postgres' && model.native.authority !== 'transactional-database')
      || operation.target?.model !== model.name || handler.effectBoundary !== 'transactionSafeOnly'
      || handler.effectEnforcement.sourceAnalysis !== 'closedStructuralAllowlist'
      || handler.effectEnforcement.runtimeMembrane !== 'asyncContextAmbientIo'
      || handler.effectEnforcement.externalEffects !== 'outboxOrTaskOnly') return unavailable();
    const authored = model.common?.operations?.filter(value => value.publicId === command.name) ?? [];
    const authoredOperation = authored[0];
    if (authored.length !== 1 || !authoredOperation || applicationOperationId({ domain: 'models', owner: model.name, operation: authoredOperation.name }) !== id
      || authoredOperation.authority?.classification !== 'assigned' || !authoredOperation.authority.permissionIds.includes(permission.id)) return unavailable();
    // Models share the interface provider node; the selected store is the
    // runtime database and its connection. All children use one store.
    const store = JSON.stringify([model.database.nodeId, model.runtime?.database ?? null, model.runtime?.connectionEnvName ?? null]);
    if (database !== undefined && database !== store) return unavailable();
    database = store;
    // Permission to this exact primary operation is not permission to extra
    // model/history/query/provider/command dependencies. Its own compiler-owned
    // completion fact may stay in the SAME SQL outbox; arbitrary events refuse.
    // A generated native create/update/delete emits its own model lifecycle
    // event (ModelCreated, ModelUpdated, ModelDeleted) for this exact model;
    // that is the compiler-owned completion fact for those operations.
    const lifecycle = nativeModelLifecycleEvent(model.id, authoredOperation.name);
    const ownFact = (nodeId: string, identifier?: string) => nodeId === handler.completionEvent?.nodeId
      || (lifecycle !== undefined && nodeId === lifecycle.nodeId && (identifier === undefined || identifier === lifecycle.identifier));
    if (handler.transaction.models.some(value => value.nodeId !== model.id)
      || handler.transaction.history.some(value => value.nodeId !== model.id)
      || (handler.transaction.commands?.length ?? 0) || (handler.commandBindings?.length ?? 0) || (handler.queryBindings?.length ?? 0)
      || handler.transaction.outbox.some(value => !ownFact(value.nodeId))
      || (handler.eventBindings ?? []).some(value => !ownFact(value.event.nodeId, value.identifier))) return unavailable();
    children.push(Object.freeze({ operationId: operation.id, operationVersion: operation.version,
      authorityManifestRevision: manifest.revision, permission, operationScope: operation.authority.defaultScope }));
  }
  return Object.freeze(children.sort((left, right) => left.operationId < right.operationId ? -1 : left.operationId > right.operationId ? 1 : 0));
}

const lifecycleEvents: Readonly<Record<string, readonly [identifier: string, past: string]>> = Object.freeze({
  create: ['ModelCreated', 'created'], update: ['ModelUpdated', 'updated'], delete: ['ModelDeleted', 'deleted'],
});
function nativeModelLifecycleEvent(modelNodeId: string, operation: string): { readonly nodeId: string; readonly identifier: string } | undefined {
  const selected = Object.hasOwn(lifecycleEvents, operation) ? lifecycleEvents[operation] : undefined;
  if (!selected || !modelNodeId.startsWith('model.')) return undefined;
  return { nodeId: `event.models.${modelNodeId.slice('model.'.length)}.${selected[1]}.v1`, identifier: selected[0] };
}
