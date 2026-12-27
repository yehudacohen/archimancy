// typecast-file-boundary: Graph references are discriminator-checked before generated native-operation contracts regain their literal types.
import { applicationAnonymousIntakeAppendOnly } from '@archimancy/deployment-compiler';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ApplicationCommandHandlerNode, ApplicationCommandNode, ApplicationGraph, ApplicationModelNode, ApplicationOperationCatalog, ApplicationStreamProcessorNode } from '@archimancy/core';
import { generatedCallbackFactoryModule } from './application-callback-module.js';
import { nativeModelChangeLogGranularity, suppressedUnconsumedModelLifecycleEvents } from './application-native-edit-lifecycle.js';
import {
  nestedApplicationCallbackObjectSource as nestedCallbackObjectSource,
  nestedApplicationCallbackVariable as nestedCallbackVariable,
  nestedApplicationCommandDefinition as nestedCommandDefinition,
  nestedApplicationEventDefinition as nestedEventDefinition,
  commandHandlerEditModelsSource,
  commandHandlerWrittenModels,
  nestedApplicationReadModelFacadeSource as nestedReadModelFacadeSource,
  requiredApplicationGraphNode as requiredNode,
} from './application-nested-operation-source.js';
import { settleCompilerEmissions } from './emission-settlement.js';

function graphNodes(graph: ApplicationGraph): ReadonlyMap<string, ApplicationGraph['nodes'][number]> {
  return new Map(graph.nodes.map(node => [node.id, node]));
}

function sameDatabaseAuthority(
  model: NonNullable<ApplicationModelNode['runtime']>,
  database: ApplicationStreamProcessorNode['database'],
): boolean {
  return model.provider === 'postgres'
    && model.connectionEnvName === database.connectionEnvName
    && (model.providerNodeId ?? model.clusterName) === (database.providerNodeId ?? database.clusterName)
    && (model.authorityName ?? model.database) === database.name
    && (model.connectionKind ?? 'kubernetes-secret') === (database.connectionKind ?? 'kubernetes-secret');
}

/** @internal Compiler registration only. No migration or execution authority is issued here. */
export interface ApplicationNativeOperationRegistration {
  readonly identifier: string;
  readonly operationId: string;
  readonly runtimeOperationId?: string;
  readonly operation: NonNullable<ApplicationStreamProcessorNode['operationBindings']>[number]['operation'];
  readonly handler: ApplicationCommandHandlerNode;
  readonly command: ApplicationCommandNode;
  readonly model: ApplicationModelNode & {
    readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
  };
}

export function applicationNativeOperationContracts(
  graph: ApplicationGraph,
  processor: Pick<ApplicationStreamProcessorNode, 'id' | 'database' | 'operationBindings'>,
  operationCatalog: ApplicationOperationCatalog,
): readonly ApplicationNativeOperationRegistration[] {
  const nodes = graphNodes(graph);
  return (processor.operationBindings ?? []).map((binding) => {
    const command = requiredNode(
      nodes,
      binding.command.nodeId,
      'command',
      processor.id,
    );
    const handler = requiredNode(
      nodes,
      binding.handler.nodeId,
      'commandHandler',
      processor.id,
    );
    const model = requiredNode(nodes, handler.model.nodeId, 'model', handler.id);
    if (!model.runtime) {
      throw new Error(
        `Generated stream processor ${processor.id} operation ${binding.operationId} has no PostgreSQL model runtime.`,
      );
    }
    if (!sameDatabaseAuthority(model.runtime, processor.database)) {
      throw new Error(
        `Generated stream processor ${processor.id} cannot atomically call ${binding.operationId}: the source transaction uses ${processor.database.connectionEnvName}, while ${model.name} uses ${model.runtime.connectionEnvName}. Use a workflow or post-commit event handler across database authorities.`,
      );
    }
    const canonical = operationCatalog.operations.find(operation => operation.id === binding.operationId);
    if (!canonical) {
      throw new Error(
        `Generated stream processor ${processor.id} operation ${binding.operationId} is absent from the canonical operation catalog.`,
      );
    }
    if (canonical.placement.nodeId !== handler.id
      || canonical.kind !== `model.${binding.operation.operation}`
      || handler.command.nodeId !== command.id
      || binding.operation.model !== model.name) {
      throw new Error(`Generated native operation ${binding.operationId} does not match its canonical operation binding.`);
    }
    return {
      identifier: binding.identifier,
      operationId: binding.operationId,
      ...(binding.runtimeOperationId
        ? { runtimeOperationId: binding.runtimeOperationId }
        : {}),
      operation: binding.operation,
      command,
      handler,
      model: model as ApplicationModelNode & {
        readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
      },
    };
  });
}

export function generatedApplicationNativeOperationsSource(
  graph: ApplicationGraph,
  processor: Pick<ApplicationStreamProcessorNode, 'database'>,
  operations: readonly ApplicationNativeOperationRegistration[],
  variable = 'functionNativeOperations',
  emitJson: (value: unknown) => string = JSON.stringify,
): string {
  const nodes = graphNodes(graph);
  const imports = operations.flatMap(({ handler }) => {
    const suffix = createHash('sha256').update(handler.id).digest('hex').slice(0, 12);
    const lines: string[] = [];
    if (handler.beforeCommit) {
      lines.push(
        `import { createCallback as createNestedBeforeCommit_${suffix} } from './nested-before-commit-${suffix}.generated.js';`,
      );
    }
    if (handler.handlerCallback) {
      lines.push(
        `import { createCallback as createNestedHandler_${suffix} } from './nested-command-handler-${suffix}.generated.js';`,
      );
    }
    if (handler.initializeCallback) {
      lines.push(
        `import { createCallback as createNestedInit_${suffix} } from './nested-command-init-${suffix}.generated.js';`,
      );
    }
    return lines;
  });
  const sources = operations.map((operation) => {
    const { handler, command, model } = operation;
    const eventBindings = (handler.eventBindings ?? []).map((binding) => {
      const event = requiredNode(nodes, binding.event.nodeId, 'event', handler.id);
      return {
        identifier: binding.identifier,
        event,
        variable: nestedCallbackVariable(binding.identifier),
      };
    });
    const commandBindings = (handler.commandBindings ?? []).map((binding) => {
      const nestedCommand = requiredNode(nodes, binding.command.nodeId, 'command', handler.id);
      const owner = graph.nodes.find(
        (candidate): candidate is ApplicationCommandHandlerNode =>
          candidate.kind === 'commandHandler'
          && candidate.command.nodeId === nestedCommand.id,
      );
      return {
        identifier: binding.identifier,
        command: nestedCommand,
        owner,
        variable: nestedCallbackVariable(binding.identifier),
      };
    });
    const modelBindings = (handler.transaction.modelBindings ?? []).map((binding) => {
      const participant = requiredNode(nodes, binding.model.nodeId, 'model', handler.id);
      if (!participant.runtime) {
        throw new Error(
          `Generated nested operation ${operation.operationId} model binding ${binding.identifier} has no PostgreSQL runtime.`,
        );
      }
      return {
        identifier: binding.identifier,
        model: participant,
        variable: nestedCallbackVariable(binding.identifier),
      };
    });
    const participantModels = handler.transaction.models.map((reference) => {
      const participant = requiredNode(nodes, reference.nodeId, 'model', handler.id);
      if (!participant.runtime) {
        throw new Error(
          `Generated nested operation ${operation.operationId} participant ${participant.id} has no PostgreSQL runtime.`,
        );
      }
      if (!sameDatabaseAuthority(participant.runtime, processor.database)) {
        throw new Error(
          `Generated nested operation ${operation.operationId} participant ${participant.name} crosses from ${processor.database.connectionEnvName} to ${participant.runtime.connectionEnvName}. Use a workflow or post-commit event handler across database authorities.`,
        );
      }
      return participant;
    });
    const eventDeclarations = eventBindings.map(({ event, variable }) =>
      `const ${variable}Contract = Object.freeze(${emitJson(nestedEventDefinition(event))});\n      const ${variable} = Object.freeze({ ...${variable}Contract, emit: payload => context.emit(${variable}Contract, payload) });`,
    ).join('\n      ');
    const writtenModels = commandHandlerWrittenModels(handler.transaction.modelBindings);
    const modelDeclarations = modelBindings.map(({ model: participant, variable }) =>
      `const ${variable} = ${nestedReadModelFacadeSource(participant.name, { includeWrites: true,
        readsForEdit: writtenModels.has(participant.id) })};`,
    ).join('\n      ');
    const commandDeclarations = commandBindings.map(({ command: nestedCommand, owner, variable }) => {
      if (!owner) {
        return `const ${variable} = () => { throw new Error(${JSON.stringify(`Nested operation ${operation.operationId} references outbound command ${nestedCommand.id} without a local owning handler.`)}); };`;
      }
      return `const ${variable}Contract = Object.freeze(${emitJson(nestedCommandDefinition(nestedCommand))});
      const ${variable} = Object.assign(
        input => {
          const idempotencyKey = ${owner.idempotencyKey ? `(${owner.idempotencyKey.source})(input)` : `context.id(${JSON.stringify(`nested-command:${nestedCommand.id}`)})`};
          context.send(${variable}Contract, input, { targetKey: (${owner.key.source})(input, undefined, idempotencyKey), idempotencyKey });
        },
        ${variable}Contract,
      );`;
    }).join('\n      ');
    const bindingEntries = [
      ...modelBindings.map(({ identifier, variable }) => ({ path: identifier, value: variable })),
      ...eventBindings.map(({ identifier, variable }) => ({ path: identifier, value: variable })),
      ...commandBindings.map(({ identifier, variable }) => ({ path: identifier, value: variable })),
    ];
    const suffix = createHash('sha256').update(handler.id).digest('hex').slice(0, 12);
    const beforeCommit = handler.beforeCommit
      ? `const __archimancyBeforeCommit = createNestedBeforeCommit_${suffix}(${nestedCallbackObjectSource(bindingEntries)});`
      : '';
    const nestedHandlerFactory = handler.handlerCallback
      ? `const __archimancyCommandHandler = createNestedHandler_${suffix}(${nestedCallbackObjectSource(bindingEntries)});`
      : '';
    const nestedHandlerInvocation = handler.handlerCallback
      ? '(__archimancyCommandHandler)(model, input, context)'
      : `(${handler.handlerSource})(model, input, context)`;
    const outbox = handler.transaction.outbox.map((reference) => {
      const event = requiredNode(nodes, reference.nodeId, 'event', handler.id);
      return nestedEventDefinition(event);
    });
    const completionEvent = handler.completionEvent
      ? nestedEventDefinition(requiredNode(nodes, handler.completionEvent.nodeId, 'event', handler.id))
      : undefined;
    const suppressedEvents = suppressedUnconsumedModelLifecycleEvents(
      nodes,
      graph.edges,
      [...outbox.map((event) => event.id), ...(completionEvent ? [completionEvent.id] : [])],
    );
    const changeLogGranularity = nativeModelChangeLogGranularity(nodes, graph.edges, model.runtime.name);
    return `Object.freeze({
      operationId: ${JSON.stringify(operation.runtimeOperationId ?? operation.operationId)},
      bindingId: ${JSON.stringify(handler.name)},
      operation: ${JSON.stringify(nestedModelOperation(operation))},
      command: ${JSON.stringify({ name: command.contract.name, version: command.contract.version })},
      errors: ${JSON.stringify(command.contract.errors.map(({ name }) => name))},
      schemas: ${emitJson({
        input: command.contract.input.jsonSchema,
        output: command.contract.output.jsonSchema,
        errors: Object.fromEntries(command.contract.errors.map((error) => [error.name, error.schema.jsonSchema])),
        events: Object.fromEntries(eventBindings.map(({ event }) => [`${event.contract.name}.${event.contract.version}`, event.contract.payload.jsonSchema])),
        commands: Object.fromEntries(commandBindings.map(({ command: nestedCommand }) => [`${nestedCommand.contract.name}.${nestedCommand.contract.version}`, nestedCommand.contract.input.jsonSchema])),
      })},
      model: ${emitJson(model.runtime)},
      models: ${emitJson(participantModels.map(({ runtime }) => runtime))},
      selfRead: ${String(handler.transaction.selfRead === true)},
      ${commandHandlerEditModelsSource(handler.transaction.editModels, participantModels, handler.transaction.createOnlyModels)}
      ${(() => { const appendOnly = applicationAnonymousIntakeAppendOnly(graph, handler); return appendOnly ? `appendOnly: ${JSON.stringify(appendOnly)},` : ''; })()}
      historyModels: ${JSON.stringify(handler.transaction.history.map((reference) => participantModels.find(({ id }) => id === reference.nodeId)?.name).filter(Boolean))},
      retry: ${emitJson(handler.retry)},
      history: ${String(handler.transaction.history.some((reference) => reference.nodeId === model.id))},
      outbox: ${emitJson(outbox)},
      ${changeLogGranularity !== 'row' ? `changeLogGranularity: ${JSON.stringify(changeLogGranularity)},` : ''}
      ${suppressedEvents.length > 0 ? `suppressedEvents: ${emitJson(suppressedEvents)},` : ''}
      ${completionEvent ? `completionEvent: ${emitJson(completionEvent)},` : ''}
      commands: ${emitJson(commandBindings.map(({ command: nestedCommand }) => nestedCommandDefinition(nestedCommand)))},
      ordering: ${JSON.stringify(handler.ordering)},
      ${handler.recordSnapshot === false ? 'recordSnapshot: false,' : ''}
      ${handler.missing === 'allow' ? "missing: 'allow'," : ''}
      ${handler.missingRoute ? `missingRoute: ${JSON.stringify(handler.missingRoute)},` : ''}
      ${handler.initializeCallback
        ? `initialize: createNestedInit_${suffix}({}),`
        : handler.initializeSource
          ? `initialize: (${handler.initializeSource}),`
          : ''}
      handler: async (model, input, context) => {
        ${eventDeclarations}
        ${modelDeclarations}
        ${commandDeclarations}
        ${handler.beforeCommit ? 'const __archimancyRunBeforeCommit = runApplicationModelBeforeCommit;' : ''}
        ${beforeCommit}
        ${nestedHandlerFactory}
        return ${nestedHandlerInvocation};
      },
    })`;
  });
  return `${imports.join('\n')}
const ${variable} = Object.freeze([${sources.join(',\n')}]);`;
}

function nestedModelOperation(
  operation: ApplicationNativeOperationRegistration,
): 'create' | 'update' | 'delete' | 'custom' {
  if (operation.operation.operation === 'create') return 'create';
  if (operation.operation.operation === 'update') return 'update';
  if (operation.operation.operation === 'delete') return 'delete';
  return 'custom';
}

/** @internal Shared inert before-commit factories; never starts a workload. */
/** The `beforeCommit` callback module of each registered operation that has one, by file name. */
export function applicationNativeOperationCallbackFiles(
  operations: readonly ApplicationNativeOperationRegistration[],
): Readonly<Record<string, string>> {
  return Object.fromEntries(operations.flatMap(({ handler }) => {
    const suffix = createHash('sha256').update(handler.id).digest('hex').slice(0, 12);
    const injectedIdentifiers = [
      ...(handler.transaction.modelBindings ?? []).map(({ identifier }) => identifier),
      ...(handler.eventBindings ?? []).map(({ identifier }) => identifier),
      ...(handler.commandBindings ?? []).map(({ identifier }) => identifier),
    ]
      .map((identifier) => identifier.split('.')[0] ?? identifier)
      .filter(
        (identifier, index, values) =>
          /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(identifier)
          && values.indexOf(identifier) === index,
      );
    const entries: [string, string][] = [];
    if (handler.beforeCommit) {
      entries.push([`nested-before-commit-${suffix}.generated.ts`, generatedCallbackFactoryModule({
        source: handler.beforeCommit.source,
        ...(handler.beforeCommit.dependencies ? { dependencies: handler.beforeCommit.dependencies } : {}),
        injectedIdentifiers,
        exportName: 'createCallback',
      })]);
    }
    if (handler.handlerCallback) {
      entries.push([`nested-command-handler-${suffix}.generated.ts`, generatedCallbackFactoryModule({
        source: handler.handlerCallback.source,
        ...(handler.handlerCallback.dependencies ? { dependencies: handler.handlerCallback.dependencies } : {}),
        injectedIdentifiers,
        exportName: 'createCallback',
      })]);
    }
    if (handler.initializeCallback) {
      entries.push([`nested-command-init-${suffix}.generated.ts`, generatedCallbackFactoryModule({
        source: handler.initializeCallback.source,
        ...(handler.initializeCallback.dependencies ? { dependencies: handler.initializeCallback.dependencies } : {}),
        injectedIdentifiers: [],
        exportName: 'createCallback',
      })]);
    }
    return entries;
  }));
}

export async function writeApplicationNativeOperationCallbacks(
  directory: string,
  operations: readonly ApplicationNativeOperationRegistration[],
): Promise<void> {
  await settleCompilerEmissions(Object.entries(applicationNativeOperationCallbackFiles(operations)),
    ([file, source]) => writeFile(join(directory, file), source));
}
