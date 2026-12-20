// typecast-file-boundary: Nested operation source builders restore literal discriminants on graph-validated command and event contracts for generated runtime facades.
import { createHash } from 'node:crypto';
import type {
  ApplicationCommandNode,
  ApplicationEventNode,
  ApplicationGraph,
} from '@archimancy/core';
import { applicationNativeModelMethods, isApplicationNativeModelMethod } from '@archimancy/core';

export function nestedApplicationEventDefinition(event: ApplicationEventNode) {
  return {
    kind: 'archimancyEvent' as const,
    id: `${event.contract.name}.${event.contract.version}`,
    name: event.contract.name,
    version: event.contract.version,
    payload: {
      kind: 'jsonSchema' as const,
      ref: {
        kind: 'jsonSchema' as const,
        uri: `generated:${event.id}.payload`,
      },
      schema: event.contract.payload.jsonSchema,
    },
  };
}

export function nestedApplicationCommandDefinition(
  command: ApplicationCommandNode,
) {
  return {
    kind: 'archimancyCommand' as const,
    id: `${command.contract.name}.${command.contract.version}`,
    name: command.contract.name,
    version: command.contract.version,
    input: {
      kind: 'jsonSchema' as const,
      ref: {
        kind: 'jsonSchema' as const,
        uri: `generated:${command.id}.input`,
      },
      schema: command.contract.input.jsonSchema,
    },
    output: {
      kind: 'jsonSchema' as const,
      ref: {
        kind: 'jsonSchema' as const,
        uri: `generated:${command.id}.output`,
      },
      schema: command.contract.output.jsonSchema,
    },
    errors: Object.fromEntries(command.contract.errors.map((error) => [
      error.name,
      {
        kind: 'jsonSchema' as const,
        ref: {
          kind: 'jsonSchema' as const,
          uri: `generated:${command.id}.errors.${error.name}`,
        },
        schema: error.schema.jsonSchema,
      },
    ])),
  };
}

const JS_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const PROPERTY_SEGMENT = /^[A-Za-z_$][A-Za-z0-9_$]*(?:-[A-Za-z0-9_$]+)*$/;

export function nestedApplicationCallbackVariable(
  identifier: string,
  prefix = 'nestedBinding',
): string {
  return JS_IDENTIFIER.test(identifier)
    ? identifier
    : `${prefix}_${createHash('sha256').update(identifier).digest('hex').slice(0, 12)}`;
}

export function nestedApplicationCallbackBindingSegments(
  identifier: string,
  owner: string,
  options?: { readonly allowHyphenatedRoot?: boolean },
): readonly string[] {
  const segments = identifier.split('.').map((segment) => segment.trim());
  const allowHyphenatedRoot = options?.allowHyphenatedRoot === true;
  if (
    segments.length === 0
    || segments.some((segment, index) =>
      index === 0 && !allowHyphenatedRoot
        ? !JS_IDENTIFIER.test(segment)
        : !PROPERTY_SEGMENT.test(segment),
    )
  ) {
    throw new Error(
      `${owner} callback binding ${JSON.stringify(identifier)} is not a serializable property path.`,
    );
  }
  return segments;
}

export function nestedApplicationCallbackBindingRoot(
  identifier: string,
  owner: string,
): string {
  const root = identifier.split('.')[0]?.trim();
  if (!root || !JS_IDENTIFIER.test(root)) {
    throw new Error(
      `${owner} callback binding ${JSON.stringify(identifier)} does not have a serializable root identifier.`,
    );
  }
  return root;
}

export function nestedApplicationCallbackBindingRoots(
  identifiers: readonly string[],
  owner?: string,
): readonly string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  for (const identifier of identifiers) {
    const root = owner
      ? nestedApplicationCallbackBindingRoot(identifier, owner)
      : identifier.split('.')[0]?.trim();
    if (!root || !JS_IDENTIFIER.test(root) || seen.has(root)) continue;
    seen.add(root);
    roots.push(root);
  }
  return roots;
}

export interface NestedApplicationCallbackObjectSourceOptions {
  /** When set, invalid property paths throw instead of being skipped. */
  readonly validateOwner?: string;
  /** When true, throws if two entries target the same path with different values. */
  readonly rejectDuplicateValues?: boolean;
  /** When true, wraps non-root nested binding objects in `Object.freeze({ ... })`. */
  readonly freezeNested?: boolean;
  /** When true, permits hyphenated root segments (e.g. `my-actor.v1.enqueue`) as quoted object keys. */
  readonly allowHyphenatedRoot?: boolean;
}

export function nestedApplicationCallbackObjectSource(
  entries: readonly { readonly path: string; readonly value: string }[],
  options?: NestedApplicationCallbackObjectSourceOptions,
): string {
  interface Node {
    direct?: string;
    readonly children: Map<string, Node>;
  }
  const validateOwner = options?.validateOwner;
  const rejectDuplicateValues = options?.rejectDuplicateValues === true;
  const freezeNested = options?.freezeNested === true;
  const allowHyphenatedRoot = options?.allowHyphenatedRoot === true;
  const root: Node = { children: new Map() };
  for (const entry of entries) {
    const segments = validateOwner
      ? nestedApplicationCallbackBindingSegments(entry.path, validateOwner, { allowHyphenatedRoot })
      : entry.path.split('.');
    if (
      !validateOwner
      && (segments.length === 0
        || segments.some((segment, index) =>
          index === 0 && !allowHyphenatedRoot
            ? !JS_IDENTIFIER.test(segment)
            : !PROPERTY_SEGMENT.test(segment),
        ))
    ) {
      continue;
    }
    let current = root;
    for (const segment of segments) {
      const child = current.children.get(segment) ?? {
        children: new Map<string, Node>(),
      };
      current.children.set(segment, child);
      current = child;
    }
    if (
      rejectDuplicateValues
      && current.direct !== undefined
      && current.direct !== entry.value
    ) {
      throw new Error(
        `${validateOwner ?? 'Generated callback binding'} ${entry.path} resolves to multiple runtime values.`,
      );
    }
    current.direct = entry.value;
  }
  const render = (node: Node, depth: number): string => {
    if (node.direct && node.children.size === 0) return node.direct;
    const directSpread = node.direct
      ? [freezeNested && JS_IDENTIFIER.test(node.direct) ? `...${node.direct}` : `...(${node.direct})`]
      : [];
    const values = [
      ...directSpread,
      ...[...node.children.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(
          ([property, child]) => `${JSON.stringify(property)}: ${render(child, depth + 1)}`,
        ),
    ];
    const objectLiteral = `{ ${values.join(', ')} }`;
    return freezeNested && depth > 0
      ? `Object.freeze(${objectLiteral})`
      : objectLiteral;
  };
  return render(root, 0);
}

/**
 * The model handle a generated command, processor or workflow step binds for an authored model reference. It carries
 * the model's whole read surface (`get`, `require`, `find`, `findPage`, `count`, `aggregate`) whatever the handler
 * was seen to call, so a method the authoring type offers is never missing at run time; with `includeWrites` it
 * carries `insert`, `edit` and `delete` too. A participant client without a bounded `findPage`, `count` or
 * `aggregate` refuses the call with a named error rather than a missing method.
 */
export function nestedApplicationReadModelFacadeSource(
  modelName: string,
  options?: { readonly includeWrites?: boolean; readonly readsForEdit?: boolean },
): string {
  const modelKey = JSON.stringify(modelName);
  // A model the handler may write is read for edit, so a read followed by a write of the same row never upgrades.
  const readOptions = options?.readsForEdit ? ', { forEdit: true }' : '';
  const idExpr = '(typeof identity === "object" && identity !== null ? identity : String(identity))';
  const snapshot = '({ identity: value.id, value: value.spec, ...(value.revision ? { revision: value.revision } : {}) })';
  const optionalRead = (method: string, argument: string) => `const client = context.models[${modelKey}];
          if (typeof client.${method} !== "function") throw new Error(${JSON.stringify(`archimancy-command-participant-${method.toLowerCase()}-unsupported: Model ${modelName} client does not support ${method}(...).`)});
          return client.${method}(${argument})`;
  const writeMethods = options?.includeWrites
    ? `
        async insert(value) {
          const created = await context.models[${modelKey}].create({ spec: value });
          return { identity: created.id, value: created.spec, ...(created.revision ? { revision: created.revision } : {}) };
        },
        async edit(identity, handler) {
          const id = ${idExpr};
          const current = await context.models[${modelKey}].get({ id }, { forEdit: true });
          if (!current) throw new Error(${JSON.stringify(`Application model ${modelName} has no object with the requested identity.`)});
          let staged = { ...current.spec };
          let deleted = false;
          let dirty = false;
          const target = new Proxy(staged, {
            get(record, property, receiver) {
              if (property === "identity") return current.id;
              if (property === "value") return staged;
              if (property === "revision") return current.revision;
              if (property === "update" || property === "patch") return async (patch) => { staged = { ...staged, ...patch }; dirty = true; };
              if (property === "delete") return async () => { deleted = true; };
              return Reflect.get(staged, property, receiver);
            },
            set(_record, property, value) {
              staged = { ...staged, [property]: value };
              dirty = true;
              return true;
            },
          });
          const result = await handler(target, context);
          if (deleted) {
            await context.models[${modelKey}].delete({ id });
          } else if (dirty) {
            await context.models[${modelKey}].patch({ id }, { spec: staged });
          }
          return result;
        },
        async delete(input) {
          const identity = input && typeof input === "object" && Object.hasOwn(input, "identity") ? input.identity : input;
          await context.models[${modelKey}].delete({ id: ${idExpr} });
        },`
    : '';
  return `Object.freeze({
        async get(identity) { const value = await context.models[${modelKey}].get({ id: ${idExpr} }${readOptions}); return value ? ${snapshot} : undefined; },
        async require(identity) {
          const value = await context.models[${modelKey}].get({ id: ${idExpr} }${readOptions});
          if (!value) throw new Error(${JSON.stringify(`Application model ${modelName} has no object with the requested identity.`)});
          return ${snapshot};
        },
        async find(options) { const page = await context.models[${modelKey}].query(options); return page.items.map(value => ${snapshot}); },
        async findPage(options) {
          const page = await (async () => { ${optionalRead('findPage', 'options')}; })();
          return { items: page.items.map(value => ${snapshot}), ...(page.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }) };
        },
        async count(options) { ${optionalRead('count', 'options')}; },
        async aggregate(options) { ${optionalRead('aggregate', 'options')}; },${writeMethods}
      })`;
}

/**
 * The models a command handler may write, by node id: those reached through a binding whose access is not
 * read-only. A binding compiled without an access is treated as a possible write.
 */
export function commandHandlerWrittenModels(
  bindings: readonly { readonly model: { readonly nodeId: string }; readonly access?: 'read' | 'write' }[] | undefined,
): ReadonlySet<string> {
  return new Set((bindings ?? []).filter((binding) => binding.access !== 'read').map((binding) => binding.model.nodeId));
}

/**
 * The `editModels` (and optional `createOnlyModels`) properties of an emitted command execution:
 * - `editModels`: participants the handler may mutate (`update` / `delete`), read for edit at runtime.
 * - `createOnlyModels`: participants the handler may only create (`insert` / `create`), whose point reads do not take
 *   exclusive edit locks on existing immutable rows.
 */
export function commandHandlerEditModelsSource(
  editModels: readonly { readonly nodeId: string }[] | undefined,
  participants: readonly { readonly id: string; readonly name: string }[],
  createOnlyModels?: readonly { readonly nodeId: string }[],
): string {
  const resolveNames = (references: readonly { readonly nodeId: string }[] | undefined, label: string) =>
    (references ?? []).map((reference) => {
      const participant = participants.find((candidate) => candidate.id === reference.nodeId);
      if (!participant) throw new Error(`Command handler ${label} model ${reference.nodeId} is not one of its transaction participants.`);
      return participant.name;
    }).sort();
  const edited = resolveNames(editModels, 'edit');
  const createdOnly = resolveNames(createOnlyModels, 'create-only');
  return [
    ...(edited.length > 0 ? [`editModels: ${JSON.stringify(edited)},`] : []),
    ...(createdOnly.length > 0 ? [`createOnlyModels: ${JSON.stringify(createdOnly)},`] : []),
  ].join('\n');
}

export interface LoweredFunctionNativeBindingEntry {
  readonly identifier: string;
  readonly expression: string;
  readonly kind: 'model' | 'event';
  readonly targetId: string;
  readonly modelName?: string;
  readonly method?: string;
}

export interface LowerFunctionNativeTransactionBindingsOptions {
  readonly owner: string;
  readonly modelBindings: readonly {
    readonly identifier: string;
    readonly model: { readonly id: string; readonly name: string };
  }[];
  readonly eventBindings?: readonly {
    readonly identifier: string;
    readonly event: ApplicationEventNode;
  }[];
  /**
   * Direct operation alias paths (for example `Model.delete` or
   * `Model.deleteMany`). Whole-model bindings expand to every native model method;
   * any expanded `.delete` / `.deleteMany` matching one of these aliases is
   * omitted so the explicit operation alias is not collided with.
   */
  readonly operationAliases?: ReadonlySet<string>;
  /**
   * Controls whether explicit `.delete` / `.deleteMany` model bindings (not
   * just whole-model expansions) are also omitted when present in
   * `operationAliases`. Defaults to `'expanded-only'`.
   */
  readonly deleteAliasCollisionPolicy?: 'expanded-only' | 'all';
  readonly modelExpression: (
    model: { readonly id: string; readonly name: string },
    method: string,
  ) => string;
  readonly eventExpression: (event: ApplicationEventNode) => string;
}

export function lowerFunctionNativeTransactionBindings(
  options: LowerFunctionNativeTransactionBindingsOptions,
): readonly LoweredFunctionNativeBindingEntry[] {
  const {
    owner,
    modelBindings,
    eventBindings = [],
    operationAliases,
    deleteAliasCollisionPolicy = 'expanded-only',
    modelExpression,
    eventExpression,
  } = options;
  const bindings = new Map<string, LoweredFunctionNativeBindingEntry>();
  const rawModelIdentifiers = new Set<string>();

  for (const binding of modelBindings) {
    const segments = nestedApplicationCallbackBindingSegments(binding.identifier, owner);
    rawModelIdentifiers.add(binding.identifier);
    const method = segments.at(-1);
    const explicitMethod = isApplicationNativeModelMethod(method);
    const methods: readonly string[] = explicitMethod ? [method] : applicationNativeModelMethods;
    for (const runtimeMethodName of methods) {
      const identifier = explicitMethod
        ? binding.identifier
        : `${binding.identifier}.${runtimeMethodName}`;
      const isDeleteMethod = runtimeMethodName === 'delete' || runtimeMethodName === 'deleteMany';
      if (
        isDeleteMethod
        && operationAliases?.has(identifier)
        && (!explicitMethod || deleteAliasCollisionPolicy === 'all')
      ) {
        continue;
      }
      const existing = bindings.get(identifier);
      if (existing && existing.targetId !== binding.model.id) {
        throw new Error(
          `${owner} callback identifier ${identifier} is ambiguous between ${existing.targetId} and ${binding.model.id}.`,
        );
      }
      bindings.set(identifier, {
        identifier,
        expression: modelExpression(binding.model, runtimeMethodName),
        kind: 'model',
        targetId: binding.model.id,
        modelName: binding.model.name,
        method: runtimeMethodName,
      });
    }
  }

  for (const binding of eventBindings) {
    const segments = nestedApplicationCallbackBindingSegments(binding.identifier, owner);
    if (rawModelIdentifiers.has(binding.identifier)) {
      throw new Error(
        `${owner} callback identifier ${binding.identifier} cannot hydrate as both a model and an event.`,
      );
    }
    const identifier = segments.at(-1) === 'emit'
      ? binding.identifier
      : `${binding.identifier}.emit`;
    const existing = bindings.get(identifier);
    if (existing) {
      if (existing.kind === 'model') {
        throw new Error(
          `${owner} callback identifier ${identifier} cannot hydrate as both a model and an event.`,
        );
      }
      if (existing.targetId !== binding.event.id) {
        throw new Error(
          `${owner} callback identifier ${identifier} is ambiguous between ${existing.targetId} and ${binding.event.id}.`,
        );
      }
    }
    bindings.set(identifier, {
      identifier,
      expression: eventExpression(binding.event),
      kind: 'event',
      targetId: binding.event.id,
      method: 'emit',
    });
  }

  return [...bindings.values()].sort((left, right) =>
    left.identifier.localeCompare(right.identifier),
  );
}

export function requiredApplicationGraphNode<
  TKind extends ApplicationGraph['nodes'][number]['kind'],
>(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  id: string,
  kind: TKind,
  owner: string,
): Extract<ApplicationGraph['nodes'][number], { readonly kind: TKind }> {
  const node = nodes.get(id);
  if (node?.kind !== kind) {
    throw new Error(`${owner} references missing ${kind} ${id}.`);
  }
  // typecast: the runtime discriminant check narrows the graph union.
  return node as Extract<
    ApplicationGraph['nodes'][number],
    { readonly kind: TKind }
  >;
}
