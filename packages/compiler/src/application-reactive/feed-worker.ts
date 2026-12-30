// The generated worker of one `application.feed`.
//
// The worker is the feed's only executable owner: it hydrates the feed's
// serialized source adapter and handler, binds the models the handler reaches
// to the feed transaction, runs the PostgreSQL feed store over its own
// `ARCHIMANCY_FEED_DATABASE_URL`, and serves the private feed boundary that the
// feed's poll schedule, webhook routes and `.poll()` callers reach.

import type { ApplicationFeedNode, ApplicationGraph, ApplicationSerializedCallbackContract } from '@archimancy/core';
import { isApplicationNativeModelMethod } from '@archimancy/core';
import { generatedCallbackFactoryModule } from '../application-callback-module.js';
import { applicationGraphStringValue } from '../application-installation-values.js';
import { functionNativeDeleteDatabase, functionNativeDeleteOperationsSource, functionNativeDeleteRegistrations } from '../application-native-delete-operations.js';
import { nativeEditLifecycleEvents, nativeModelChangeLogGranularity, nativeModelWriteRecordSnapshotOptions } from '../application-native-edit-lifecycle.js';
import { applicationNativeOperationCallbackFiles, generatedApplicationNativeOperationsSource } from '../application-native-operation-registration.js';
import { compileApplicationOperationCatalog } from '../application-operations/index.js';
import { generatedApplicationProviderOperationValue } from '../application-provider-telemetry-source.js';
import { managedPrivateProviderEffects, type WorkflowPrivateProviderEffectsContract } from '../application-workflows/contracts.js';
import { privateProviderBranchVariable, privateProviderConstructorModuleFile, privateProviderValidatorModuleFile } from '../application-workflows/provider-private-runtime.js';
import { generatedWorkflowPrivateProviderSource, privateProviderBindingSource, workflowPrivateProviderModules } from '../application-workflows/source.js';
import { generatedBufferedWebRequestServerSource, generatedCloseServerSource, generatedListenHttpServerSource, generatedMainModuleEnteredSource, generatedRequiredEnvSource, generatedShutdownSource } from '../generated-worker-prelude.js';
import { kubernetesName } from './artifact-paths.js';

export const APPLICATION_FEED_WORKER_PORT = 8080;

export function applicationFeedWorkerName(graph: ApplicationGraph, feed: ApplicationFeedNode): string {
  return kubernetesName(`${graph.metadata.name}-feed-${feed.definition.id}`);
}

export function applicationFeedWorkerServiceUrl(
  graph: ApplicationGraph,
  feed: ApplicationFeedNode,
  namespace = applicationGraphStringValue(graph.metadata.namespace) ?? 'default',
): string {
  return `http://${applicationFeedWorkerName(graph, feed)}.${namespace}.svc:${APPLICATION_FEED_WORKER_PORT}`;
}


/** The selected private runtimes the feed's source adapter reaches, constructed in the feed worker as a route's are. */
export function applicationFeedPrivateProviderEffects(graph: ApplicationGraph, feed: ApplicationFeedNode, namespace: string): WorkflowPrivateProviderEffectsContract | undefined {
  const bindings = feed.providerBindings ?? [];
  if (bindings.length === 0) return undefined;
  for (const binding of bindings) {
    if (!binding.privateRuntime || !binding.operation) {
      throw Object.assign(new Error(`Feed ${feed.definition.id} provider binding ${binding.identifier} is not a selected provider-private operation.`), { code: 'APPLICATION_FEED_PROVIDER_BINDING_UNSUPPORTED' });
    }
  }
  const effects = managedPrivateProviderEffects(graph, new Map(graph.nodes.map(node => [node.id, node])),
    [{ handler: { id: feed.id, providerBindings: bindings } }], namespace, { id: feed.id });
  if (!effects) throw new Error(`Feed ${feed.definition.id} reaches provider-private operations but no private runtime is selected.`);
  return effects;
}

/** The generated worker's modules: one factory per serialized callback, and the entry. */
export function generatedApplicationFeedWorkerFiles(
  graph: ApplicationGraph,
  feed: ApplicationFeedNode,
  privateProviderEffects?: WorkflowPrivateProviderEffectsContract,
): Readonly<Record<string, string>> {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const transaction = feed.functionNativeTransaction;
  const models = (transaction?.models ?? []).map((reference) => {
    const model = nodes.get(reference.nodeId);
    if (model?.kind !== 'model' || !model.runtime) {
      throw new Error(`Feed ${feed.definition.id} reaches ${reference.nodeId}, which has no PostgreSQL model runtime.`);
    }
    return model;
  });
  const written = new Set((transaction?.modelBindings ?? []).filter(binding => binding.access === 'write').map(binding => binding.model.nodeId));
  // A binding `Items`, `Items.edit` or `models.Items.edit` hydrates the model handle at its object path.
  const tree: Record<string, unknown> = {};
  for (const binding of transaction?.modelBindings ?? []) {
    const segments = binding.identifier.split('.');
    if (segments.some(segment => !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(segment))) {
      throw new Error(`Feed ${feed.definition.id} binding ${JSON.stringify(binding.identifier)} is not a serializable property path.`);
    }
    const path = segments.length > 1 && isApplicationNativeModelMethod(segments.at(-1)) ? segments.slice(0, -1) : segments;
    const model = models.find(candidate => candidate.id === binding.model.nodeId);
    if (!model?.runtime) throw new Error(`Feed ${feed.definition.id} binding ${binding.identifier} names a model outside its transaction.`);
    let cursor = tree;
    for (const segment of path.slice(0, -1)) {
      const next = cursor[segment];
      if (next !== undefined && (typeof next !== 'object' || next === null || 'model' in next)) {
        throw new Error(`Feed ${feed.definition.id} binding ${binding.identifier} is ambiguous.`);
      }
      cursor[segment] ??= {};
      // typecast: the guard above proved this path segment is absent or a nested record of the binding tree.
      cursor = cursor[segment] as Record<string, unknown>;
    }
    const leaf = path.at(-1) ?? '';
    const existing = cursor[leaf];
    if (existing !== undefined && (typeof existing !== 'object' || existing === null || Reflect.get(existing, 'model') !== model.runtime.name)) {
      throw new Error(`Feed ${feed.definition.id} binding ${binding.identifier} is ambiguous.`);
    }
    cursor[leaf] = { model: model.runtime.name };
  }
  const bindingsSource = (value: Record<string, unknown>): string => `{ ${Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}: ${entry && typeof entry === 'object' && typeof Reflect.get(entry, 'model') === 'string'
      ? `createApplicationNativeModelHandle(${JSON.stringify(Reflect.get(entry, 'model'))})`
      // typecast: every non-leaf node of the binding tree is a nested record built above.
      : bindingsSource(entry as Record<string, unknown>)}`).join(', ')} }`;
  const injected = Object.keys(tree).sort();
  // The source adapter's provider-private operations, bound to the selected runtime this worker constructs. Each
  // replaces its captured authoring placeholder, so the provider's application setup is never replayed here.
  const sourceTree: Record<string, unknown> = {};
  for (const binding of feed.providerBindings ?? []) {
    if (!privateProviderEffects) throw new Error(`Feed ${feed.definition.id} binding ${binding.identifier} has no selected private runtime.`);
    const value = privateProviderBindingSource({ privateProviderEffects }, binding);
    if (!value) throw new Error(`Feed ${feed.definition.id} binding ${binding.identifier} has no selected runtime projection.`);
    const boundValue = binding.operation
      ? generatedApplicationProviderOperationValue(binding, value)
      : value;
    const segments = binding.identifier.split('.');
    if (segments.some(segment => !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(segment))) {
      throw new Error(`Feed ${feed.definition.id} binding ${JSON.stringify(binding.identifier)} is not a serializable property path.`);
    }
    let cursor = sourceTree;
    for (const segment of segments.slice(0, -1)) {
      cursor[segment] ??= {};
      const next = cursor[segment];
      if (typeof next !== 'object' || next === null) throw new Error(`Feed ${feed.definition.id} binding ${binding.identifier} is ambiguous.`);
      // typecast: the guard above proved this path segment is a nested record of the source binding tree.
      cursor = next as Record<string, unknown>;
    }
    const leaf = segments.at(-1) ?? '';
    if (cursor[leaf] !== undefined && cursor[leaf] !== boundValue) throw new Error(`Feed ${feed.definition.id} binding ${binding.identifier} is ambiguous.`);
    cursor[leaf] = boundValue;
  }
  const hasSourceProviderOperations = (feed.providerBindings ?? []).some((binding) => Boolean(binding.operation));
  const sourceBindingsSource = (value: Record<string, unknown>): string => `{ ${Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
    .map(([key, entry]) => `${JSON.stringify(key)}: ${typeof entry === 'string'
      ? entry
      // typecast: every non-leaf node of the source binding tree is a nested record built above.
      : sourceBindingsSource(entry as Record<string, unknown>)}`).join(', ')} }`;
  const sourceInjected = Object.keys(sourceTree).sort();
  const files: Record<string, string> = {};
  const factory = (role: string, callback: ApplicationSerializedCallbackContract, identifiers: readonly string[], replaced: readonly string[] = []) => {
    // A callback that still names an identifier no module declares, and that this worker does not bind, would fail
    // with a ReferenceError on its first call. Refuse it here, naming the identifiers.
    const unresolved = (callback.unresolved ?? []).filter(identifier => !identifiers.includes(identifier));
    if (unresolved.length > 0) {
      throw Object.assign(new Error(`Feed ${feed.definition.id} ${role} callback captures ${unresolved.map(identifier => JSON.stringify(identifier)).join(', ')}, which no module declares and the feed worker does not bind. Write the feed's callbacks in the feed(...) options object, where their imports and the enclosing function's JSON parameters are captured, or move the values to module scope.`), { code: 'APPLICATION_FEED_CALLBACK_UNRESOLVED' });
    }
    files[`feed-${role}.generated.ts`] = generatedCallbackFactoryModule({
      source: callback.source,
      ...(callback.dependencies ? { dependencies: callback.dependencies } : {}),
      injectedIdentifiers: identifiers,
      ...(replaced.length > 0 ? { replacedCapturedIdentifiers: replaced } : {}),
      exportName: 'createCallback',
    });
    return `import { createCallback as create_${role.replace(/-/gu, '_')} } from './feed-${role}.generated.js';`;
  };
  const imports = [
    factory('key', feed.key, []),
    ...(feed.entity && feed.version ? [factory('entity', feed.entity, []), factory('version', feed.version, [])] : []),
    factory('fetch', feed.fetch, sourceInjected, sourceInjected),
    factory('resync-page', feed.resyncPage, sourceInjected, sourceInjected),
    ...(feed.resyncComplete ? [factory('resync-complete', feed.resyncComplete, injected)] : []),
    ...(feed.resyncRetire ? [factory('resync-retire', feed.resyncRetire, injected)] : []),
    ...(feed.pageState ? [factory('page-state', feed.pageState, [])] : []),
    ...(feed.pageComplete ? [factory('page-complete', feed.pageComplete, injected)] : []),
    factory('handle', feed.handler, injected),
  ];
  for (const [file, source] of Object.entries(privateProviderEffects ? workflowPrivateProviderModules({ privateProviderEffects }) : {})) files[file] = source;
  const privateProviderImports = (privateProviderEffects?.providers ?? []).flatMap(provider => provider.branches.flatMap(branch => branch.runtime || branch.callbackRuntime ? [
    `import { createConstructor as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'construct')} } from ${JSON.stringify(`./${privateProviderConstructorModuleFile(provider.provider.id, branch.variant)}`)};`,
    `import { createValidator as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'validate')} } from ${JSON.stringify(`./${privateProviderValidatorModuleFile(provider.provider.id, branch.variant)}`)};`,
  ] : []));
  const privateProvider = privateProviderEffects
    ? generatedWorkflowPrivateProviderSource({ privateProviderEffects, worker: { deployment: { taskSlots: 2 } } }, { role: 'reactive', nodeId: feed.id })
    : undefined;
  // Model.delete/deleteMany run each deleted model's own delete command, nested in the page's transaction.
  const deletes = functionNativeDeleteRegistrations(graph, () => compileApplicationOperationCatalog(graph), feed.id, transaction);
  Object.assign(files, applicationNativeOperationCallbackFiles(deletes));
  const deleteSource = deletes.length > 0 ? generatedApplicationNativeOperationsSource(graph, { database: functionNativeDeleteDatabase(deletes) }, deletes) : '';
  const workerModels = models.map(model => ({
    runtime: model.runtime,
    ...(written.has(model.id) ? {
      lifecycleEvents: nativeEditLifecycleEvents(nodes, model, graph.edges),
      ...(() => {
        const granularity = model.runtime ? nativeModelChangeLogGranularity(nodes, graph.edges, model.runtime.name) : 'row';
        return granularity !== 'row' ? { changeLogGranularity: granularity } : {};
      })(),
      ...nativeModelWriteRecordSnapshotOptions(nodes, model),
    } : {}),
  }));
  files['feed-worker.generated.ts'] = `${generatedMainModuleEnteredSource}
import { createServer } from 'node:http';
import { createApplicationFeedWorker } from '@archimancy/archimancy/feed-runtime';
${hasSourceProviderOperations ? "import { instrumentApplicationProviderOperation, withApplicationProviderBindings } from '@archimancy/archimancy/provider-telemetry-runtime';\n" : ''}${injected.length > 0 ? "import { createApplicationNativeModelHandle } from '@archimancy/archimancy/stream-worker-runtime';\n" : ''}${deletes.some(({ handler }) => handler.beforeCommit) ? "import { runApplicationModelBeforeCommit } from '@archimancy/archimancy/processor-runtime';\n" : ''}${imports.join('\n')}
${[...(privateProviderEffects ? ["import { readFile } from 'node:fs/promises';"] : []), ...privateProviderImports, ...(privateProvider?.imports ? [privateProvider.imports] : [])].join('\n')}

${generatedRequiredEnvSource}
${privateProvider?.initialization ?? ''}

${deleteSource}
const bindings = ${bindingsSource(tree)};
const sourceBindings = ${sourceBindingsSource(sourceTree)};${hasSourceProviderOperations ? '\nconst rawFetch = create_fetch(sourceBindings);\nconst rawResyncPage = create_resync_page(sourceBindings);' : ''}
const definition = Object.freeze({
  id: ${JSON.stringify(feed.definition.id)},
  item: { kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: ${JSON.stringify(`generated:${feed.definition.id}.item`)} }, schema: ${JSON.stringify(feed.definition.item.jsonSchema)} },
  key: create_key(),
  ${feed.entity && feed.version ? 'entity: create_entity(),\n  version: create_version(),' : ''}
  fetch: ${hasSourceProviderOperations ? '(...args: Parameters<typeof rawFetch>) => withApplicationProviderBindings(sourceBindings, () => rawFetch(...args))' : 'create_fetch(sourceBindings)'},
  resyncPage: ${hasSourceProviderOperations ? '(...args: Parameters<typeof rawResyncPage>) => withApplicationProviderBindings(sourceBindings, () => rawResyncPage(...args))' : 'create_resync_page(sourceBindings)'},
  ${feed.resyncComplete ? 'resyncComplete: create_resync_complete(bindings),' : ''}
  ${feed.resyncRetire ? 'resyncRetire: create_resync_retire(bindings),' : ''}
  handle: create_handle(bindings),
  ${feed.pageState ? 'pageState: create_page_state(),' : ''}
  ${feed.pageComplete ? 'pageComplete: create_page_complete(bindings),' : ''}
  handledRetentionSeconds: ${feed.definition.handledRetentionSeconds},
  maximumPagesPerPoll: ${feed.definition.maximumPagesPerPoll},
  ${feed.definition.maximumPollSeconds === undefined ? '' : `maximumPollSeconds: ${feed.definition.maximumPollSeconds},`}
  ${feed.definition.startFromFeed === undefined ? '' : `startFromFeed: ${JSON.stringify(feed.definition.startFromFeed)},`}
  resyncBudget: ${JSON.stringify(feed.definition.resyncBudget)},
  ${feed.definition.automaticResync === undefined ? '' : `automaticResync: ${JSON.stringify(feed.definition.automaticResync)},`}
  ${feed.definition.allowScheduledDeliveriesWhilePaused ? 'allowScheduledDeliveriesWhilePaused: true,' : ''}
});
void bindings;
const worker = createApplicationFeedWorker({
  definition,
  databaseUrl: requiredEnv('ARCHIMANCY_FEED_DATABASE_URL'),
  models: ${JSON.stringify(workerModels)},${deletes.length > 0 ? `\n  deleteOperations: ${functionNativeDeleteOperationsSource(deletes, [{ variable: 'functionNativeOperations', list: deletes }])},` : ''}
  internalSecret: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),${workerModels.length ? "\n  contextSecret: requiredEnv('ARCHIMANCY_CONTEXT_SECRET')," : ''}
});
${generatedBufferedWebRequestServerSource({
  origin: 'http://feed-worker',
  maximumBodyBytes: 4_194_304,
  handlerExpression: 'worker.handle',
  errorResponse: { logLabel: 'Archimancy feed worker request failed', errorCode: 'feed_worker_failed' },
})}
${generatedListenHttpServerSource({ portExpression: "Number(process.env.ARCHIMANCY_HEALTH_PORT ?? process.env.PORT ?? '8080')" })}
let stopping = false;
${generatedShutdownSource(`${generatedCloseServerSource('server')} await worker.close();${privateProviderEffects ? ' for (const watch of privateProviderFileWatches.values()) clearInterval(watch); await Promise.all(providerPrivateSqlClients.map(client => client.end({ timeout: 5 })));' : ''}`, { setNotReady: false })}
`;
  return files;
}
