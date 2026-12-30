import type { ApplicationFunctionNativeTransactionContract, ApplicationGraph, ApplicationModelNode } from '@archimancy/core';

const AUTO_GENERATED_MODEL_LIFECYCLE_EVENT = /^models\.[^.]+\.(?:created|updated|deleted|[^.]+\.completed)\.v1$/;

/**
 * Returns every `<contract.name>.<contract.version>` that has a consumer in the
 * compiled application graph (declared streams and logical event-catalog
 * selections, lakehouse publications, workflow signal bindings, or non-emission
 * graph edges targeting or originating from an event node).
 */
export function consumedApplicationEventContracts(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  edges?: readonly ApplicationGraph['edges'][number][],
): ReadonlySet<string> {
  const consumed = new Set<string>();
  const markEventNode = (nodeId: string): void => {
    const node = nodes.get(nodeId);
    if (node?.kind === 'event') {
      consumed.add(`${node.contract.name}.${node.contract.version}`);
    }
  };
  for (const node of nodes.values()) {
    if (node.kind === 'stream') {
      consumed.add(`${node.name}.${node.version}`);
      if (node.signal) consumed.add(`${node.signal.name}.${node.signal.version}`);
      for (const source of node.catalog?.sources ?? []) {
        consumed.add(`${source.contract.name}.${source.contract.version}`);
      }
      continue;
    }
    if (node.kind === 'lakehousePublication') {
      consumed.add(`${node.sourceContract.name}.${node.sourceContract.version}`);
      if (node.sourceEventId) consumed.add(node.sourceEventId);
      continue;
    }
    if (node.kind === 'workflowHandler') {
      for (const signal of node.signalBindings ?? []) {
        consumed.add(`${signal.name}.${signal.version}`);
      }
    }
  }
  for (const edge of edges ?? []) {
    if (edge.relationship !== 'emits' && edge.relationship !== 'owns') {
      markEventNode(edge.to.nodeId);
    }
    markEventNode(edge.from.nodeId);
  }
  return consumed;
}

/**
 * Framework-emitted model lifecycle/completion events that have no consumer in
 * the compiled graph can skip outbox and public-stream writes while keeping
 * their event contract declared in the graph for future adoption.
 * User-declared domain events are never suppressed.
 */
export function suppressedUnconsumedModelLifecycleEvents(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  edges: readonly ApplicationGraph['edges'][number][] | undefined,
  candidateEventIds: readonly string[],
): readonly string[] {
  const consumed = consumedApplicationEventContracts(nodes, edges);
  return [...new Set(candidateEventIds)]
    .filter((id) => AUTO_GENERATED_MODEL_LIFECYCLE_EVENT.test(id) && !consumed.has(id))
    .sort();
}

/**
 * Models targeted by a search/index projection read row-level identities from
 * `archimancy_model_changes`. Models with no index projection only drive
 * live-query invalidation (`query-gateway`), so multiple writes to the same
 * `(model, context_digest)` in one transaction coalesce into one invalidation
 * entry (`changeLogGranularity: 'invalidation'`).
 */
export function rowChangeTrackedModelNames(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  edges?: readonly ApplicationGraph['edges'][number][],
): ReadonlySet<string> {
  const tracked = new Set<string>();
  const indexIds = new Set<string>();
  const markModel = (nodeId: string): void => {
    const node = nodes.get(nodeId);
    if (node?.kind === 'model') tracked.add(node.runtime?.name ?? node.name);
  };
  for (const node of nodes.values()) {
    if (node.kind !== 'index') continue;
    indexIds.add(node.id);
    if ('nodeId' in node.source) markModel(node.source.nodeId);
    for (const frontier of node.search?.sourceFrontiers ?? []) {
      tracked.add(frontier.model);
    }
  }
  if (indexIds.size > 0) {
    for (const edge of edges ?? []) {
      if (indexIds.has(edge.from.nodeId)) markModel(edge.to.nodeId);
      if (indexIds.has(edge.to.nodeId)) markModel(edge.from.nodeId);
    }
  }
  return tracked;
}

export type NativeModelChangeLogGranularity = 'row' | 'invalidation' | 'none';

/**
 * Models read by any public/non-internal query gateway (`gateway.inference !== 'http-query-dependencies'`
 * and `gateway.visibility !== 'internal'`) need coarse invalidation entries in
 * `archimancy_model_changes` to drive live SSE query subscriptions (`query-gateway`).
 * Models read only by internal server-to-server RPC gateways or written with no
 * search/live-query consumer omit change-log writes completely (`'none'`).
 */
export function invalidationChangeTrackedModelNames(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  edges?: readonly ApplicationGraph['edges'][number][],
): ReadonlySet<string> {
  const tracked = new Set<string>();
  const queryIds = new Set<string>();
  const markModel = (nodeId: string): void => {
    const node = nodes.get(nodeId);
    if (node?.kind === 'model') tracked.add(node.runtime?.name ?? node.name);
  };
  for (const node of nodes.values()) {
    if (node.kind !== 'gateway') continue;
    if (node.inference === 'http-query-dependencies' || node.visibility === 'internal') continue;
    for (const ref of node.queries) {
      queryIds.add(ref.nodeId);
      const query = nodes.get(ref.nodeId);
      if (query?.kind !== 'query') continue;
      for (const read of query.reads) markModel(read.model.nodeId);
      if (query.modelOperation) markModel(query.modelOperation.model.nodeId);
      for (const binding of query.notificationStatusBindings ?? []) markModel(binding.model.nodeId);
    }
  }
  if (queryIds.size > 0) {
    for (const edge of edges ?? []) {
      if (queryIds.has(edge.from.nodeId)) markModel(edge.to.nodeId);
      if (queryIds.has(edge.to.nodeId)) markModel(edge.from.nodeId);
    }
  }
  return tracked;
}

export function nativeModelChangeLogGranularity(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  edges: readonly ApplicationGraph['edges'][number][] | undefined,
  modelName: string,
): NativeModelChangeLogGranularity {
  if (rowChangeTrackedModelNames(nodes, edges).has(modelName)) return 'row';
  if (invalidationChangeTrackedModelNames(nodes, edges).has(modelName)) return 'invalidation';
  return 'none';
}

/**
 * Native edit and insert use the same declared lifecycle contracts as native
 * CRUD, emitting only the lifecycle events that have a consumer in the graph.
 * Every native-relational model still requires all three declared event nodes
 * in the graph so future consumers can adopt them without changing the schema.
 */
export function nativeEditLifecycleEvents(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  model: ApplicationModelNode,
  edges?: readonly ApplicationGraph['edges'][number][],
): object | undefined {
  if (model.runtime?.storageShape !== 'native-relational') return undefined;
  const consumed = consumedApplicationEventContracts(nodes, edges);
  const kinds: readonly ('created' | 'updated' | 'deleted')[] = ['created', 'updated', 'deleted'];
  const definitions: Array<[string, object | boolean]> = [['consumedOnly', true]];
  for (const kind of kinds) {
    const name = `models.${model.runtime?.name ?? model.name}.${kind}`;
    const matches = [...nodes.values()].filter((node) =>
      node.kind === 'event' && node.contract.name === name && node.contract.version === 'v1');
    const event = matches[0];
    if (matches.length !== 1 || event?.kind !== 'event') {
      throw new Error(`Native edit model ${model.id} requires exactly one declared ${name}.v1 event.`);
    }
    const id = `${name}.v1`;
    if (!consumed.has(id)) continue;
    definitions.push([kind, {
      kind: 'archimancyEvent', id, name, version: 'v1',
      payload: { kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: `generated:${id}.payload` }, schema: event.contract.payload.jsonSchema },
    }]);
  }
  return Object.fromEntries(definitions);
}

/**
 * Resolves `recordSnapshot` opt-outs for function-native `Model.insert` (from the model's `create` command
 * handler) and `Model.edit` (from the model's `update` command handler). Handlers bound by migration recovery
 * always retain `model_snapshot` because backfill requires `model_snapshot IS NOT NULL`.
 */
export function nativeModelWriteRecordSnapshotOptions(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  model: ApplicationModelNode,
): { readonly recordSnapshot?: false; readonly insertRecordSnapshot?: boolean } {
  const modelName = model.runtime?.name;
  if (!modelName) return {};
  const recoveryHandlerIds = new Set<string>();
  for (const node of nodes.values()) {
    if (node.kind !== 'model') continue;
    for (const operation of node.native?.artifact.migrations?.recovery?.operations ?? []) {
      if (operation.handler?.nodeId) recoveryHandlerIds.add(operation.handler.nodeId);
    }
  }
  const allowsLean = (kind: 'create' | 'update'): boolean => {
    const commandName = `models.${modelName}.${kind}`;
    let matched = false;
    for (const node of nodes.values()) {
      if (node.kind !== 'commandHandler' || node.model.nodeId !== model.id) continue;
      const command = nodes.get(node.command.nodeId);
      if (command?.kind !== 'command' || command.contract.name !== commandName) continue;
      matched = true;
      if (recoveryHandlerIds.has(node.id) || node.recordSnapshot !== false) return false;
    }
    return matched;
  };
  const leanInsert = allowsLean('create');
  const leanEdit = allowsLean('update');
  if (leanInsert && leanEdit) return { recordSnapshot: false };
  if (leanInsert) return { insertRecordSnapshot: false };
  if (leanEdit) return { recordSnapshot: false, insertRecordSnapshot: true };
  return {};
}

/**
 * Every model a function-native callback may write (`Model.edit`, `Model.insert`), by runtime name, with its consumed
 * native lifecycle events. The generated runtime runs an edit or insert of any of them as that model's own command;
 * the compiler has already proven they share one transactional database authority.
 */
export function nativeWriteModels(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  transaction: Pick<ApplicationFunctionNativeTransactionContract, 'mode' | 'primaryModel' | 'modelBindings'>,
  edges?: readonly ApplicationGraph['edges'][number][],
): Readonly<Record<string, { readonly lifecycleEvents?: object; readonly changeLogGranularity?: NativeModelChangeLogGranularity; readonly recordSnapshot?: false; readonly insertRecordSnapshot?: boolean; readonly createOnly?: boolean }>> {
  if ((transaction.mode ?? 'write') !== 'write') return {};
  const written = new Set([transaction.primaryModel.nodeId,
    ...transaction.modelBindings.filter(binding => binding.access === 'write').map(binding => binding.model.nodeId)]);
  return Object.fromEntries([...written].sort().map((nodeId) => {
    const model = nodes.get(nodeId);
    if (model?.kind !== 'model' || !model.runtime) throw new Error(`Function-native write model ${nodeId} has no PostgreSQL runtime.`);
    const lifecycleEvents = nativeEditLifecycleEvents(nodes, model, edges);
    const changeLogGranularity = nativeModelChangeLogGranularity(nodes, edges, model.runtime.name);
    const recordSnapshotOptions = nativeModelWriteRecordSnapshotOptions(nodes, model);
    const writeBindings = transaction.modelBindings.filter(
      (binding) => binding.access === 'write' && binding.model.nodeId === nodeId,
    );
    const createOnly = writeBindings.length > 0 && writeBindings.every((binding) => binding.writeMode === 'create');
    return [model.runtime.name, {
      ...(lifecycleEvents ? { lifecycleEvents } : {}),
      ...(changeLogGranularity !== 'row' ? { changeLogGranularity } : {}),
      ...recordSnapshotOptions,
      ...(createOnly ? { createOnly: true } : {}),
    }];
  }));
}

/**
 * Maps each compiler-bound model identifier path (for example `Child.edit`, `Parent.get`, or `models.Child`)
 * to its runtime model name for per-edit write-scope narrowing. Only populated for write-mode transactions.
 */
export function functionNativeModelBindingNames(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  transaction: Pick<ApplicationFunctionNativeTransactionContract, 'mode' | 'modelBindings'> | undefined,
): Readonly<Record<string, string>> | undefined {
  if (!transaction || (transaction.mode ?? 'write') !== 'write') return undefined;
  const entries: [string, string][] = [];
  for (const binding of transaction.modelBindings) {
    const model = nodes.get(binding.model.nodeId);
    if (model?.kind === 'model' && model.runtime?.name) {
      entries.push([binding.identifier, model.runtime.name]);
    }
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
