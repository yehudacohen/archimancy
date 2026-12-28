import type {
  ApplicationCommandHandlerNode,
  ApplicationGraph,
} from '@archimancy/core';
import {
  APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS,
  APPLICATION_RUNTIME_INTRINSIC_GLOBALS,
  APPLICATION_RUNTIME_STANDARD_GLOBALS,
} from '@archimancy/core/runtime-allowed-globals';
import {
  analyzeApplicationServerRouteSource,
  unsupportedRouteFreeIdentifiers,
} from '../../archimancy/src/application-route-source.js';
import { describe, expect, it } from 'vitest';
import {
  diagnoseApplicationCommandHandlerClosures,
  findUnsupportedCommandHandlerIdentifiers,
} from '../src/application-processors/command-handler-closure.js';

function makeHandlerNode(
  overrides: Partial<ApplicationCommandHandlerNode> & Pick<ApplicationCommandHandlerNode, 'handlerSource'>,
): ApplicationCommandHandlerNode {
  return {
    id: 'commandHandler:neutral.rename',
    kind: 'commandHandler',
    name: 'neutral.rename',
    stability: 'stable',
    model: { nodeId: 'model:Item' },
    command: { nodeId: 'command:item.rename' },
    key: { kind: 'function', source: '(input) => input.id' },
    ordering: 'serial',
    missing: 'reject',
    transaction: {
      models: [{ nodeId: 'model:Item' }],
      modelBindings: [],
      history: [{ nodeId: 'model:Item' }],
      outbox: [],
      commands: [],
    },
    retry: { mode: 'boundedExponentialBackoff', maxAttempts: 5, initialDelayMs: 100, maxDelayMs: 30_000 },
    retention: {
      replayWindowSeconds: 86_400,
      auditWindowSeconds: 86_400,
      publishedOutboxWindowSeconds: 86_400,
      cleanupIntervalSeconds: 300,
      cleanupBatchSize: 500,
    },
    effectBoundary: 'transactionSafeOnly',
    effectEnforcement: {
      sourceAnalysis: 'closedStructuralAllowlist',
      runtimeMembrane: 'asyncContextAmbientIo',
      externalEffects: 'outboxOrTaskOnly',
    },
    projectionReadiness: {
      submissionAcknowledgement: 'transportOnly',
      durableResultAuthority: 'postgresCommandResults',
      duplicateRecovery: 'idempotentRedelivery',
      correlation: 'commandCorrelationCausation',
      resultRevisionAuthority: 'postgresCommandResults',
      stateRevisionAuthority: 'modelRevision',
      reconciliationLink: 'modelRevisionWhenPresent',
    },
    ...overrides,
  };
}

function makeGraph(handlers: readonly ApplicationCommandHandlerNode[]): ApplicationGraph {
  // typecast: minimal structural ApplicationGraph fixture for closure diagnostics.
  return {
    apiVersion: 'archimancy.applicationGraph/v1alpha1',
    application: 'neutral-command-closure-test',
    nodes: [
      {
        id: 'model:Item',
        kind: 'model',
        name: 'Item',
        stability: 'stable',
        storageShape: 'native-relational',
        database: { nodeId: 'database:primary' },
        runtime: {
          name: 'Item',
          tableName: 'items',
          provider: 'postgres',
          database: 'primary',
          clusterName: 'neutral',
          secretName: 'neutral',
          secretKey: 'uri',
          connectionEnvName: 'NEUTRAL_DB_URL',
          constraints: [],
          indexes: [],
          retention: { mode: 'retain' },
        },
        schema: { type: 'object' },
      },
      {
        id: 'command:item.rename',
        kind: 'command',
        name: 'item.rename',
        stability: 'stable',
        contract: {
          name: 'item.rename',
          version: 'v1',
          input: { name: 'input', jsonSchema: { type: 'object' } },
          output: { name: 'output', jsonSchema: { type: 'object' } },
          errors: [],
        },
      },
      ...handlers,
    ],
    edges: [],
  } as unknown as ApplicationGraph;
}

describe('compile-time model command handler closure validation', () => {
  it('fails with APPLICATION_COMMAND_HANDLER_CLOSURE_INVALID for uncaptured module-scope identifiers', () => {
    const graph = makeGraph([
      makeHandlerNode({
        handlerSource: '(model, input, context) => { model.patch({ label: normalizeLabel(input.label) }); return { ok: true, at: context.now() }; }',
      }),
    ]);

    const diagnostics = diagnoseApplicationCommandHandlerClosures(graph);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      severity: 'error',
      code: 'COMPATIBILITY_FAILED',
    });
    expect(diagnostics[0]?.message).toContain('APPLICATION_COMMAND_HANDLER_CLOSURE_INVALID');
    expect(diagnostics[0]?.message).toContain('Model Item command item.rename handler');
    expect(diagnostics[0]?.message).toContain('normalizeLabel');
  });

  it('catches uncaptured identifiers in destructuring defaults, shorthand properties, and computed keys', () => {
    const unsupported = findUnsupportedCommandHandlerIdentifiers(
      '({ label = defaultLabel, [dynamicKey]: val }) => ({ label, val, extraValue })',
      new Set(),
    );
    expect(unsupported).toEqual(['defaultLabel', 'dynamicKey', 'extraValue']);
  });

  it('allows parameters, local hoisted helpers, standard globals, property keys, type annotations, and declared bindings', () => {
    const graph = makeGraph([
      makeHandlerNode({
        transaction: {
          models: [{ nodeId: 'model:Item' }],
          modelBindings: [{ identifier: 'Related.Item', model: { nodeId: 'model:Item' }, access: 'read' }],
          history: [{ nodeId: 'model:Item' }],
          outbox: [],
          commands: [],
        },
        eventBindings: [{ identifier: 'events.ItemRenamed', event: { nodeId: 'event:item.renamed' } }],
        commandBindings: [{ identifier: 'commands.Audit', command: { nodeId: 'command:audit' } }],
        handlerSource: `async (model, input: { id: string; label: string }, context) => {
          const clean = formatLabel(input.label);
          function formatLabel(raw: string): string {
            return raw.trim().slice(0, Math.min(raw.length, 64));
          }
          const payload = { id: input.id, clean, meta: { missingProp: Date.now() }, note: JSON.stringify(new Map()) };
          const typed = payload as Record<string, unknown>;
          try {
            await Related.Item.get({ id: input.id });
          } catch (err) {
            if (err instanceof Error) console.warn(err.message);
          }
          context.emit(events.ItemRenamed, typed);
          context.send(commands.Audit, { id: input.id });
          return payload;
        }`,
      }),
    ]);

    expect(diagnoseApplicationCommandHandlerClosures(graph)).toEqual([]);
  });

  it('allows beforeCommit internal helpers and queryBindings only when beforeCommit is present', () => {
    const withBeforeCommit = makeGraph([
      makeHandlerNode({
        beforeCommit: {
          source: 'async () => {}',
        },
        queryBindings: [{ identifier: 'findExisting', query: { nodeId: 'query:findExisting' } }],
        handlerSource: 'async (model, input, context) => { await __archimancyRunBeforeCommit(() => __archimancyBeforeCommit(model, input, context)); return findExisting(input); }',
      }),
    ]);
    expect(diagnoseApplicationCommandHandlerClosures(withBeforeCommit)).toEqual([]);

    const withoutBeforeCommit = makeGraph([
      makeHandlerNode({
        queryBindings: [{ identifier: 'findExisting', query: { nodeId: 'query:findExisting' } }],
        handlerSource: 'async (model, input, context) => { return findExisting(input); }',
      }),
    ]);
    const diagnostics = diagnoseApplicationCommandHandlerClosures(withoutBeforeCommit);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('findExisting');
  });

  it('skips command handlers with serialized handlerCallback dependencies', () => {
    const graph = makeGraph([
      makeHandlerNode({
        handlerSource: '(model, input) => ({ label: externalHelper(input.label) })',
        handlerCallback: {
          source: '(model, input) => ({ label: externalHelper(input.label) })',
          dependencies: { source: 'export const externalHelper = (s) => s.trim();', resolveDir: '/neutral' },
        },
      }),
    ]);
    expect(diagnoseApplicationCommandHandlerClosures(graph)).toEqual([]);
  });

  it('rejects uncaptured identifiers in class computed property names evaluated in outer scope', () => {
    const unsupported = findUnsupportedCommandHandlerIdentifiers(
      '(input) => { class Box { [outerKey]() { return input; } } return new Box(); }',
      new Set(),
    );
    expect(unsupported).toEqual(['outerKey']);
  });

  it('allows standard JS/Node error, clone, and DOM event globals', () => {
    const unsupported = findUnsupportedCommandHandlerIdentifiers(
      `(input) => {
        if (!input) throw new TypeError('missing');
        const errors = [RangeError, SyntaxError, ReferenceError, URIError, EvalError, AggregateError];
        const cloned = structuredClone({ errors, fn: Function });
        const target = new EventTarget();
        target.dispatchEvent(new Event('ok'));
        target.dispatchEvent(new CustomEvent('detail', { detail: cloned }));
        return cloned;
      }`,
      new Set(),
    );
    expect(unsupported).toEqual([]);
  });

  it('exempts typeof operands from free-identifier closure checks', () => {
    const unsupported = findUnsupportedCommandHandlerIdentifiers(
      `(input) => (typeof undeclaredRuntimeFlag === 'undefined' ? input : undeclaredRuntimeFlag)`,
      new Set(),
    );
    // The typeof operand is exempt; the bare value reference in the alternate branch is still flagged.
    expect(unsupported).toEqual(['undeclaredRuntimeFlag']);

    expect(
      findUnsupportedCommandHandlerIdentifiers(
        `() => typeof maybeDefinedGlobal === 'object'`,
        new Set(),
      ),
    ).toEqual([]);
  });

  it('treats using and await using declarations as block-scoped instead of hoisted var', () => {
    const unsupported = findUnsupportedCommandHandlerIdentifiers(
      `async (model) => {
        const before = scopedResource;
        {
          using scopedResource = model.acquire();
          void scopedResource;
        }
        return before;
      }`,
      new Set(),
    );
    expect(unsupported).toEqual(['scopedResource']);

    const valid = findUnsupportedCommandHandlerIdentifiers(
      `async (model) => {
        using local = model.acquire();
        return local;
      }`,
      new Set(),
    );
    expect(valid).toEqual([]);
  });

  it('evaluates parameter default initializers against outer scopes and preceding parameters only', () => {
    const unsupported = findUnsupportedCommandHandlerIdentifiers(
      `(a = b, b = bodyVar) => {
        var bodyVar = 1;
        return [a, b, bodyVar];
      }`,
      new Set(),
    );
    expect(unsupported).toEqual(['b', 'bodyVar']);

    const validPreceding = findUnsupportedCommandHandlerIdentifiers(
      `(first, second = first) => [first, second]`,
      new Set(),
    );
    expect(validPreceding).toEqual([]);
  });

  it('shares one allowed-globals set between compile-time and runtime validation (including WeakRef)', () => {
    expect(APPLICATION_RUNTIME_STANDARD_GLOBALS).toContain('WeakRef');
    expect(APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS.has('WeakRef')).toBe(true);
    for (const name of [
      ...APPLICATION_RUNTIME_STANDARD_GLOBALS,
      ...APPLICATION_RUNTIME_INTRINSIC_GLOBALS,
    ]) {
      expect(APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS.has(name)).toBe(true);
    }

    const handlerSource = `(model, input) => {
      const ref = new WeakRef(input);
      const copy = structuredClone(ref.deref() ?? {});
      if (typeof copy !== 'object') throw new TypeError('invalid');
      model.patch({ copy });
      return { ok: true };
    }`;
    const graph = makeGraph([makeHandlerNode({ handlerSource })]);
    expect(diagnoseApplicationCommandHandlerClosures(graph)).toEqual([]);

    const runtimeUnsupported = unsupportedRouteFreeIdentifiers(
      analyzeApplicationServerRouteSource(handlerSource),
      APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS,
    );
    expect(runtimeUnsupported).toEqual([]);

    const failingSource = `(model, input) => {
      const ref = new WeakRef(input);
      return { ok: Boolean(ref.deref()), extra: uncapturedHelper(input) };
    }`;
    expect(findUnsupportedCommandHandlerIdentifiers(failingSource, new Set())).toEqual(['uncapturedHelper']);
    expect(
      unsupportedRouteFreeIdentifiers(
        analyzeApplicationServerRouteSource(failingSource),
        APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS,
      ),
    ).toEqual(['uncapturedHelper']);
  });

  it('exposes genuinely immutable runtime-allowed-globals collections without leaking a mutable Set', () => {
    expect(Object.isFrozen(APPLICATION_RUNTIME_STANDARD_GLOBALS)).toBe(true);
    expect(Object.isFrozen(APPLICATION_RUNTIME_INTRINSIC_GLOBALS)).toBe(true);
    expect(Object.isFrozen(APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS)).toBe(true);
    expect(APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS instanceof Set).toBe(false);
    expect('add' in APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS).toBe(false);
    expect('delete' in APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS).toBe(false);
    expect('clear' in APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS).toBe(false);

    const expected = new Set([
      ...APPLICATION_RUNTIME_STANDARD_GLOBALS,
      ...APPLICATION_RUNTIME_INTRINSIC_GLOBALS,
      'AggregateError',
      'CustomEvent',
      'EvalError',
      'Event',
      'EventTarget',
      'Function',
      'RangeError',
      'ReferenceError',
      'SyntaxError',
      'TypeError',
      'URIError',
      'structuredClone',
    ]);
    expect(APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS.size).toBe(expected.size);
    expect([...APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS]).toEqual([...expected].sort());
    expect([...APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS.keys()]).toEqual([...expected].sort());
    expect([...APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS.values()]).toEqual([...expected].sort());
    expect([...APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS.entries()]).toEqual(
      [...expected].sort().map((name) => [name, name]),
    );

    const seen: string[] = [];
    APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS.forEach((value, value2, setRef) => {
      expect(value).toBe(value2);
      expect(setRef).toBe(APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS);
      seen.push(value);
    });
    expect(seen).toEqual([...expected].sort());

    expect(() => {
      Reflect.set(APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS, 'add', () => undefined);
    }).not.toThrow();
    expect('add' in APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS).toBe(false);
    expect(() => {
      Object.defineProperty(APPLICATION_COMMAND_HANDLER_ALLOWED_GLOBALS, 'injected', { value: true });
    }).toThrow(TypeError);
  });
});
