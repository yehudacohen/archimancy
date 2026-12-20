import { actor, createApplicationActor, type } from '@archimancy/archimancy';
import { applicationNativeModelMethods, type ApplicationEventNode } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { createApplicationNativeModelHandle, createApplicationNativeModelReadHandle } from '../../archimancy/src/native-model-execution.js';
import {
  lowerFunctionNativeTransactionBindings,
  nestedApplicationCallbackBindingRoots,
  nestedApplicationCallbackBindingSegments,
  nestedApplicationCallbackObjectSource,
  nestedApplicationCallbackVariable,
  commandHandlerWrittenModels,
  nestedApplicationReadModelFacadeSource,
} from '../src/application-nested-operation-source.js';

function neutralEvent(id: string, name: string): ApplicationEventNode {
  return {
    id,
    kind: 'event',
    name,
    stability: 'stable',
    contract: {
      name,
      version: 'v1',
      payload: {
        kind: 'declared',
        runtime: 'arktype',
        jsonSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      },
    },
  };
}

describe('application-nested-operation-source unified binding lowering', () => {
  it('expands whole-model bindings to every native model method and guards delete/deleteMany alias collisions', () => {
    const model = { id: 'model.item', name: 'Item' };
    const createdEvent = neutralEvent('event.item.created', 'item.created');

    const full = lowerFunctionNativeTransactionBindings({
      owner: 'Local agent tool manageItems',
      modelBindings: [{ identifier: 'models.Item', model }],
      eventBindings: [{ identifier: 'events.ItemCreated', event: createdEvent }],
      modelExpression: (m, method) => `localToolModelHandle(${JSON.stringify(m.name)})[${JSON.stringify(method)}]`,
      eventExpression: (e) => `eventHandle(${JSON.stringify(e.name)}).emit`,
    });

    expect(full.filter((entry) => entry.kind === 'model').map((entry) => entry.method)).toEqual(
      [...applicationNativeModelMethods].sort(),
    );
    expect(full.find((entry) => entry.kind === 'event')).toEqual({
      identifier: 'events.ItemCreated.emit',
      expression: 'eventHandle("item.created").emit',
      kind: 'event',
      targetId: 'event.item.created',
      method: 'emit',
    });

    // Whole-model expansion must omit delete/deleteMany when those exact paths are bound as explicit operation aliases.
    const guarded = lowerFunctionNativeTransactionBindings({
      owner: 'Local agent tool manageItems',
      modelBindings: [{ identifier: 'models.Item', model }],
      eventBindings: [{ identifier: 'events.ItemCreated', event: createdEvent }],
      operationAliases: new Set(['models.Item.delete', 'models.Item.deleteMany']),
      modelExpression: (m, method) => `localToolModelHandle(${JSON.stringify(m.name)})[${JSON.stringify(method)}]`,
      eventExpression: (e) => `eventHandle(${JSON.stringify(e.name)}).emit`,
    });
    expect(guarded.filter((entry) => entry.kind === 'model').map((entry) => entry.identifier)).toEqual([
      'models.Item.aggregate',
      'models.Item.count',
      'models.Item.edit',
      'models.Item.find',
      'models.Item.findPage',
      'models.Item.get',
      'models.Item.insert',
      'models.Item.require',
    ]);

    // Default 'expanded-only' keeps an explicit Item.delete model binding (so stream processors catch explicit
    // model-vs-operation collisions), while 'all' omits it (for workflow callback tables that bind operations separately).
    const explicitKept = lowerFunctionNativeTransactionBindings({
      owner: 'Stream processor cleanup',
      modelBindings: [{ identifier: 'Item.delete', model }],
      operationAliases: new Set(['Item.delete']),
      modelExpression: (m, method) => `handle(${JSON.stringify(m.name)})[${JSON.stringify(method)}]`,
      eventExpression: (e) => `eventHandle(${JSON.stringify(e.name)}).emit`,
    });
    expect(explicitKept.map((entry) => entry.identifier)).toEqual(['Item.delete']);

    const explicitOmitted = lowerFunctionNativeTransactionBindings({
      owner: 'Workflow task cleanup',
      modelBindings: [{ identifier: 'Item.delete', model }],
      operationAliases: new Set(['Item.delete']),
      deleteAliasCollisionPolicy: 'all',
      modelExpression: (m, method) => `handle(${JSON.stringify(m.name)})[${JSON.stringify(method)}]`,
      eventExpression: (e) => `eventHandle(${JSON.stringify(e.name)}).emit`,
    });
    expect(explicitOmitted).toEqual([]);
  });

  it('rejects ambiguous model/event paths and model-event collisions uniformly', () => {
    const firstModel = { id: 'model.first', name: 'First' };
    const secondModel = { id: 'model.second', name: 'Second' };
    const createdEvent = neutralEvent('event.item.created', 'item.created');

    expect(() => lowerFunctionNativeTransactionBindings({
      owner: 'Local agent tool collision',
      modelBindings: [
        { identifier: 'Item', model: firstModel },
        { identifier: 'Item.get', model: secondModel },
      ],
      modelExpression: (m, method) => `handle(${JSON.stringify(m.name)})[${JSON.stringify(method)}]`,
      eventExpression: (e) => `eventHandle(${JSON.stringify(e.name)}).emit`,
    })).toThrow(/is ambiguous between model\.first and model\.second/u);

    expect(() => lowerFunctionNativeTransactionBindings({
      owner: 'Local agent tool collision',
      modelBindings: [{ identifier: 'Shared', model: firstModel }],
      eventBindings: [{ identifier: 'Shared', event: createdEvent }],
      modelExpression: (m, method) => `handle(${JSON.stringify(m.name)})[${JSON.stringify(method)}]`,
      eventExpression: (e) => `eventHandle(${JSON.stringify(e.name)}).emit`,
    })).toThrow(/cannot hydrate as both a model and an event/u);

    expect(() => lowerFunctionNativeTransactionBindings({
      owner: 'Local agent tool invalid',
      modelBindings: [{ identifier: 'not-valid.Item', model: firstModel }],
      modelExpression: (m, method) => `handle(${JSON.stringify(m.name)})[${JSON.stringify(method)}]`,
      eventExpression: (e) => `eventHandle(${JSON.stringify(e.name)}).emit`,
    })).toThrow(/is not a serializable property path/u);
  });

  it('builds deterministic callback object trees, preserves direct spreads, freezes nested objects when requested, and rejects duplicates', () => {
    expect(nestedApplicationCallbackObjectSource([
      { path: 'Child', value: 'Child' },
      { path: 'Child.create', value: 'callbackBinding_0123456789ab' },
      { path: 'Nested.Deep.leaf', value: 'leafValue' },
    ], { freezeNested: true })).toBe(
      '{ "Child": Object.freeze({ ...Child, "create": callbackBinding_0123456789ab }), "Nested": Object.freeze({ "Deep": Object.freeze({ "leaf": leafValue }) }) }',
    );

    expect(nestedApplicationCallbackObjectSource([
      { path: 'Model', value: 'modelBase' },
      { path: 'Model.edit', value: 'editFn' },
    ], { validateOwner: 'Local agent tool test', rejectDuplicateValues: true })).toBe(
      '{ "Model": { ...(modelBase), "edit": editFn } }',
    );

    expect(() => nestedApplicationCallbackObjectSource([
      { path: 'Model.delete', value: 'firstFn' },
      { path: 'Model.delete', value: 'secondFn' },
    ], { validateOwner: 'Local agent tool test', rejectDuplicateValues: true })).toThrow(/resolves to multiple runtime values/u);

    expect(nestedApplicationCallbackBindingRoots(['Item.edit', 'Item.delete', 'Events.Created'], 'Local agent tool test')).toEqual([
      'Item',
      'Events',
    ]);
    expect(nestedApplicationCallbackVariable('Simple')).toBe('Simple');
    expect(nestedApplicationCallbackVariable('Models.Item', 'callbackBinding')).toMatch(/^callbackBinding_[a-f0-9]{12}$/u);
  });

  it('binds every read method the authored model offers, whatever the handler was seen to call', async () => {
    // The authoring read surface: a generated handle that lacks one of these fails at run time on a call the
    // type checker accepted (a step calling Model.aggregate threw "aggregate is not a function").
    const authoredReads = Object.keys(createApplicationNativeModelReadHandle('Item')).sort();
    // The compiler binds a captured Model.<method> call by the same names the runtime handle carries.
    expect(Object.keys(createApplicationNativeModelHandle('Item')).sort()).toEqual([...applicationNativeModelMethods].sort());
    const captured = lowerFunctionNativeTransactionBindings({
      owner: 'Workflow step tally',
      modelBindings: [{ identifier: 'Item.count', model: { id: 'model.item', name: 'Item' } },
        { identifier: 'Item.aggregate', model: { id: 'model.item', name: 'Item' } }],
      modelExpression: (m, method) => `handle(${JSON.stringify(m.name)})[${JSON.stringify(method)}]`,
      eventExpression: (e) => `eventHandle(${JSON.stringify(e.name)}).emit`,
    });
    // Lowered bindings come back in identifier order.
    expect(captured.map((entry) => [entry.identifier, entry.expression])).toEqual([
      ['Item.aggregate', 'handle("Item")["aggregate"]'],
      ['Item.count', 'handle("Item")["count"]'],
    ]);
    const calls: string[] = [];
    const client = {
      get: async () => ({ id: 'a', spec: { id: 'a', group: 'g' }, revision: '1' }),
      query: async () => ({ items: [{ id: 'a', spec: { id: 'a', group: 'g' } }] }),
      findPage: async () => ({ items: [{ id: 'a', spec: { id: 'a', group: 'g' } }], nextCursor: 'next' }),
      count: async (options: unknown) => { calls.push(`count ${JSON.stringify(options)}`); return 3; },
      aggregate: async (options: unknown) => { calls.push(`aggregate ${JSON.stringify(options)}`); return [{ key: { group: 'g' }, count: 3 }]; },
    };
    const bind = (source: string, models: Record<string, object>): Record<string, (...args: unknown[]) => Promise<unknown>> =>
      new Function('context', `return ${source};`)({ models });
    for (const options of [{}, { includeWrites: true }, { includeWrites: true, readsForEdit: true }]) {
      const handle = bind(nestedApplicationReadModelFacadeSource('Item', options), { Item: client });
      expect(Object.keys(handle).filter((key) => authoredReads.includes(key)).sort()).toEqual(authoredReads);
    }
    const handle = bind(nestedApplicationReadModelFacadeSource('Item'), { Item: client });
    expect(await handle.aggregate?.({ groupBy: ['group'] })).toEqual([{ key: { group: 'g' }, count: 3 }]);
    expect(await handle.count?.({ where: { group: 'g' } })).toBe(3);
    expect(calls).toEqual(['aggregate {"groupBy":["group"]}', 'count {"where":{"group":"g"}}']);
    expect(await handle.findPage?.({ limit: 1 })).toEqual({ items: [{ identity: 'a', value: { id: 'a', group: 'g' } }], nextCursor: 'next' });
    expect(await handle.require?.('a')).toEqual({ identity: 'a', value: { id: 'a', group: 'g' }, revision: '1' });

    // A participant client without a bounded read refuses by name, never with a missing method.
    const bare = bind(nestedApplicationReadModelFacadeSource('Item'), { Item: { get: client.get, query: client.query } });
    await expect(bare.aggregate?.({})).rejects.toThrow(/archimancy-command-participant-aggregate-unsupported: Model Item/u);
    await expect(bare.count?.({})).rejects.toThrow(/archimancy-command-participant-count-unsupported: Model Item/u);
    await expect(bare.findPage?.({ limit: 1 })).rejects.toThrow(/archimancy-command-participant-findpage-unsupported: Model Item/u);
  });

  it('reads a model the handler may write for edit, and leaves a read-only model shared', () => {
    const written = commandHandlerWrittenModels([
      { model: { nodeId: 'model.item' }, access: 'write' },
      { model: { nodeId: 'model.limit' }, access: 'read' },
      { model: { nodeId: 'model.legacy' } },
    ]);
    expect([...written].sort()).toEqual(['model.item', 'model.legacy']);
    const forEdit = nestedApplicationReadModelFacadeSource('Item', { includeWrites: true, readsForEdit: true });
    expect(forEdit.match(/\.get\(\{ id: [^}]*\}, \{ forEdit: true \}\)/gu)).toHaveLength(2);
    const shared = nestedApplicationReadModelFacadeSource('Limit');
    expect(shared).not.toContain('forEdit');
  });

  it('maintains hyphen parity between createApplicationActor IDs and workflow callback binding paths', () => {
    const dottedHyphenActor = createApplicationActor('app.my-actor.v1', {
      key: type('string'),
      state: type({ count: 'number' }),
      protocol: {
        enqueue: actor.command({ input: type({ itemId: 'string' }), output: type({ accepted: 'boolean' }) }),
      },
    });
    const rootHyphenActor = createApplicationActor('my-actor.v1', {
      key: type('string'),
      state: type({ count: 'number' }),
      protocol: {
        enqueue: actor.command({ input: type({ itemId: 'string' }), output: type({ accepted: 'boolean' }) }),
      },
    });
    expect(dottedHyphenActor.id).toBe('app.my-actor.v1');
    expect(rootHyphenActor.id).toBe('my-actor.v1');

    // Non-root hyphenated segments (e.g. app.my-actor.v1.enqueue) are accepted directly.
    expect(nestedApplicationCallbackBindingSegments('app.my-actor.v1.enqueue', 'Workflow task')).toEqual([
      'app',
      'my-actor',
      'v1',
      'enqueue',
    ]);
    // Both dotted-hyphen and root-hyphen actor IDs serialize cleanly into quoted JS object keys for workflow callbacks.
    expect(nestedApplicationCallbackObjectSource([
      { path: 'app.my-actor.v1.enqueue', value: 'invokeDotted' },
      { path: 'my-actor.v1.enqueue', value: 'invokeRoot' },
    ], {
      validateOwner: 'Generated callback binding',
      rejectDuplicateValues: true,
      allowHyphenatedRoot: true,
    })).toBe(
      '{ "app": { "my-actor": { "v1": { "enqueue": invokeDotted } } }, "my-actor": { "v1": { "enqueue": invokeRoot } } }',
    );

    // Malformed hyphen placements and punctuation remain strictly rejected.
    expect(() => nestedApplicationCallbackBindingSegments('app.-leading.v1', 'Workflow task'))
      .toThrow(/is not a serializable property path/u);
    expect(() => nestedApplicationCallbackBindingSegments('app.trailing-.v1', 'Workflow task'))
      .toThrow(/is not a serializable property path/u);
    expect(() => nestedApplicationCallbackBindingSegments('app.double--hyphen.v1', 'Workflow task'))
      .toThrow(/is not a serializable property path/u);
    expect(() => nestedApplicationCallbackBindingSegments('app.bad segment.v1', 'Workflow task'))
      .toThrow(/is not a serializable property path/u);
  });
});
