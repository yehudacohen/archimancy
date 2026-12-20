import type { ApplicationGraph, ApplicationGraphNode, ApplicationOperationCatalog, ApplicationOperationDescriptor } from '@archimancy/core';
import { applicationAnonymousIntakeAppendOnly } from '@archimancy/deployment-compiler';

type CommandHandlerNode = Extract<ApplicationGraphNode, { kind: 'commandHandler' }>;

/** One anonymous intake command: an append-only `model.create` declared `.public({ anonymous: true })`. */
export interface ApplicationAnonymousIntakeCommand {
  readonly operation: ApplicationOperationDescriptor;
  readonly handler: CommandHandlerNode;
  /** Participant model names the command may read: the anonymously readable ones. Every other participant is create-only. */
  readonly readable: readonly string[];
}

const refuse = (code: string, operation: ApplicationOperationDescriptor, detail: string): never => {
  throw new Error(`${code}: anonymous intake ${operation.id} ${detail}`);
};

/**
 * Every anonymous-capable command operation of the catalog, validated: a
 * `model.create` with no MCP tool, a client-suppliable scalar key, no command
 * sends or query calls, no read of its own model, and reads only of
 * anonymously readable participants. Anything else refuses the compile.
 */
export function applicationAnonymousIntakeCommands(graph: ApplicationGraph, catalog: ApplicationOperationCatalog): readonly ApplicationAnonymousIntakeCommand[] {
  const nodes = new Map<string, ApplicationGraphNode>(graph.nodes.map(node => [node.id, node]));
  const commands: ApplicationAnonymousIntakeCommand[] = [];
  for (const operation of catalog.operations) {
    if (operation.authority.anonymousAccess !== true || operation.kind === 'query') continue;
    if (operation.kind !== 'model.create' || operation.authority.classification !== 'public') {
      refuse('APPLICATION_ANONYMOUS_INTAKE_NOT_APPEND_ONLY', operation, `is a ${operation.kind}; only a public model create can admit anonymous callers (no update, delete or custom operation).`);
    }
    if (operation.authority.approval) refuse('APPLICATION_ANONYMOUS_INTAKE_NOT_APPEND_ONLY', operation, 'requires approval; an anonymous caller cannot approve.');
    if (operation.transports.some(transport => transport.transport === 'mcp')) {
      refuse('APPLICATION_ANONYMOUS_INTAKE_MCP_UNSUPPORTED', operation, 'is exposed as an MCP tool; anonymous intake is offered only to same-origin browsers.');
    }
    const handler = nodes.get(operation.placement.nodeId);
    if (handler?.kind !== 'commandHandler') refuse('APPLICATION_ANONYMOUS_INTAKE_NOT_APPEND_ONLY', operation, 'has no model command handler.');
    // typecast: the refusal above throws unless the placement node is a command handler.
    const command = handler as CommandHandlerNode;
    const model = nodes.get(command.model.nodeId);
    const commandNode = nodes.get(command.command.nodeId);
    const identity = model?.kind === 'model' ? model.common?.identity : undefined;
    const keyField = identity?.encoding === 'scalar' && identity.fields.length === 1 ? identity.fields[0] : undefined;
    const inputProperties = commandNode?.kind === 'command' ? commandNode.contract.input.jsonSchema.properties : undefined;
    const keyProperty = keyField && inputProperties && typeof inputProperties === 'object' && !Array.isArray(inputProperties)
      ? Reflect.get(inputProperties, keyField) : undefined;
    if (!keyField || !keyProperty || typeof keyProperty !== 'object' || Reflect.get(keyProperty, 'type') !== 'string') {
      refuse('APPLICATION_ANONYMOUS_INTAKE_KEY_REQUIRED', operation, 'lacks the key: its model needs one scalar string identity the caller supplies (the idempotency key).');
    }
    if ((command.transaction.commands?.length ?? 0) > 0 || (command.commandBindings?.length ?? 0) > 0) {
      refuse('APPLICATION_ANONYMOUS_INTAKE_PRIVATE_READ', operation, 'sends commands; an anonymous intake only appends rows.');
    }
    if ((command.queryBindings?.length ?? 0) > 0) {
      refuse('APPLICATION_ANONYMOUS_INTAKE_PRIVATE_READ', operation, 'calls queries; it may read only anonymously readable participants.');
    }
    if (command.transaction.selfRead === true) {
      refuse('APPLICATION_ANONYMOUS_INTAKE_PRIVATE_READ', operation, `reads other rows of its own model ${model?.kind === 'model' ? model.name : command.model.nodeId}; remove it from transaction.models.`);
    }
    const appendOnly = applicationAnonymousIntakeAppendOnly(graph, command);
    if (!appendOnly) refuse('APPLICATION_ANONYMOUS_INTAKE_NOT_APPEND_ONLY', operation, 'is not the anonymous create of its model command.');
    commands.push(Object.freeze({ operation, handler: command, readable: appendOnly?.readable ?? [] }));
  }
  return Object.freeze(commands);
}
