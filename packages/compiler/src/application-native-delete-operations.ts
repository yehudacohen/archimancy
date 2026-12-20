// typecast-file-boundary: graph nodes are narrowed by their kind discriminants before their delete commands are registered.
// `Model.delete` and `Model.deleteMany` reached through a compiler-bound model handle (a feed page, an agent tool,
// a record passed to a helper in any callback): each deleted model's own delete command, emitted into the worker
// as a nested operation so the trigger's transaction runtime runs it with its `beforeCommit` and deleted event.
import type { ApplicationFunctionNativeTransactionContract, ApplicationGraph, ApplicationModelNode, ApplicationOperationCatalog, ApplicationStreamProcessorNode } from '@archimancy/core';
import { applicationOperationId, isApplicationNativeModelMethod } from '@archimancy/core';
import { applicationNativeOperationContracts, type ApplicationNativeOperationRegistration } from './application-native-operation-registration.js';

/**
 * The models a transaction may delete through its model handles: a model whose `delete` or `deleteMany` the
 * callback captured (`Items.delete`), or a whole model it writes through a captured record (`models.Items`), whose
 * helpers may call any method.
 */
export function functionNativeDeletedModels(graph: ApplicationGraph, transaction: ApplicationFunctionNativeTransactionContract | undefined): readonly (ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> })[] {
  const ids = new Set((transaction?.modelBindings ?? []).filter(binding => {
    if (binding.access !== 'write') return false;
    const method = binding.identifier.split('.').at(-1) ?? '';
    return method === 'delete' || method === 'deleteMany' || !isApplicationNativeModelMethod(method);
  }).map(binding => binding.model.nodeId));
  return graph.nodes.filter((node): node is ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> } =>
    node.kind === 'model' && ids.has(node.id) && node.runtime !== undefined).sort((left, right) => left.id.localeCompare(right.id));
}

/** The delete command registrations of the models a transaction may delete, as nested operations of `ownerId`. */
export function functionNativeDeleteRegistrations(
  graph: ApplicationGraph,
  /** The canonical catalog, or its constructor: compiled only when the transaction deletes. */
  operationCatalog: ApplicationOperationCatalog | (() => ApplicationOperationCatalog),
  ownerId: string,
  transaction: ApplicationFunctionNativeTransactionContract | undefined,
): readonly ApplicationNativeOperationRegistration[] {
  const models = functionNativeDeletedModels(graph, transaction);
  const [primary] = models;
  if (!primary) return [];
  const catalog = typeof operationCatalog === 'function' ? operationCatalog() : operationCatalog;
  // A model without a delete command in the catalog (a read-only or managed model) gets no delete binding: its
  // handle's delete refuses at runtime as an undeclared write, as before.
  const operationBindings = models.flatMap((model) => {
    const command = graph.nodes.find(node => node.kind === 'command' && node.contract.name === `models.${model.name}.delete`);
    const handler = command ? graph.nodes.find(node => node.kind === 'commandHandler' && node.command.nodeId === command.id && node.model.nodeId === model.id) : undefined;
    const operationId = applicationOperationId({ domain: 'models', owner: model.name, operation: 'delete' });
    if (!command || !handler || !catalog.operations.some(operation => operation.id === operationId)) return [];
    return [{
      identifier: `${model.name}.delete`,
      operationId,
      operation: { apiVersion: 'archimancy.operation/v1alpha1' as const, kind: 'applicationOperation' as const, id: `${model.name}.delete`,
        model: model.name, name: 'delete', operation: 'delete' as const, transport: 'command' as const },
      command: { nodeId: command.id },
      handler: { nodeId: handler.id },
    }];
  });
  if (operationBindings.length === 0) return [];
  // One transaction authority: a deleted model on another database is refused by the registration.
  return applicationNativeOperationContracts(graph, { id: ownerId, database: { ...primary.runtime, name: primary.runtime.authorityName ?? primary.runtime.database },
    operationBindings }, catalog);
}

/** Each delete command once, for one nested operation list shared by the triggers of a worker. */
export function functionNativeDeleteOperationList(
  registrations: readonly (readonly ApplicationNativeOperationRegistration[])[],
): readonly ApplicationNativeOperationRegistration[] {
  return [...new Map(registrations.flat().map(registration => [registration.handler.id, registration])).values()]
    .sort((left, right) => left.handler.id.localeCompare(right.handler.id));
}

/**
 * `deleteOperations` for one trigger's transaction runtime: each model it deletes, with that model's operation in
 * the first emitted nested operation list (`variable`, holding `list`) that has its delete command, and its key.
 */
export function functionNativeDeleteOperationsSource(
  registrations: readonly ApplicationNativeOperationRegistration[],
  lists: readonly { readonly variable: string; readonly list: readonly Pick<ApplicationNativeOperationRegistration, 'handler'>[] }[],
): string {
  return `Object.freeze({ ${registrations.map((registration) => {
    const located = lists.flatMap(({ variable, list }) => {
      const index = list.findIndex(candidate => candidate.handler.id === registration.handler.id);
      return index < 0 ? [] : [`${variable}[${index}]`];
    })[0];
    if (!located) throw new Error(`No emitted nested operation list has the delete command ${registration.handler.id}.`);
    return `${JSON.stringify(registration.model.name)}: Object.freeze({ operation: ${located}, key: (${registration.handler.key.source}) })`;
  }).join(', ')} })`;
}

/** The transaction database of a delete list: its first model's authority (registration refused any other). */
export function functionNativeDeleteDatabase(list: readonly ApplicationNativeOperationRegistration[]): ApplicationStreamProcessorNode['database'] {
  const [first] = list;
  if (!first) throw new Error('A delete operation list needs at least one operation.');
  return { ...first.model.runtime, name: first.model.runtime.authorityName ?? first.model.runtime.database };
}
