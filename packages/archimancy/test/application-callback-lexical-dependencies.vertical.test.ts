import { app } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { expandApplicationCallbackDependencies } from '../src/application-callback.js';
import { type ApplicationHttpRouteDeclaration, createApplicationHttpServer } from '../src/application-http.js';
import { bindApplicationCallableDependencies } from '../src/application-provider-dependencies.js';
import { applicationQueryBindingForOperation, bindFrameworkApplicationQueryOperation } from '../src/application-queries.js';
import { applicationModelCommandBindingForOperation, bindApplicationModelCommandOperation } from '../src/native-models.js';
import { check as checkLeft } from './fixtures/callback-lexical-left.js';
import { check as checkRight } from './fixtures/callback-lexical-right.js';

function helper(value: unknown, identifier = 'schema.allows', awaited = false) {
  return bindApplicationCallableDependencies(() => undefined, [
    { identifier, value, awaited, returned: false },
  ]);
}

function expandPair(left: unknown, right: unknown) {
  return expandApplicationCallbackDependencies({
    bindings: { left: helper(left), right: helper(right) },
  });
}

describe('helper-local callback dependency aliases', () => {
  it('retains two actual ArkType validators under their own lexical helpers during HTTP registration', async () => {
    const handler = bindApplicationCallableDependencies(
      async () => ({ left: checkLeft('x'), right: checkRight('x') }),
      [{ identifier: 'left', value: checkLeft }, { identifier: 'right', value: checkRight }],
    );
    const routes: ApplicationHttpRouteDeclaration[] = [];
    const http = createApplicationHttpServer('neutral', route => routes.push(route));
    http.post('check', '/check', {
      input: type({}), output: type({ left: 'boolean', right: 'boolean' }),
    }, handler);
    const route = routes[0];
    if (!route) throw new Error('Expected registered neutral route');
    expect(await handler()).toEqual({ left: true, right: false });
    expect(checkLeft('xy')).toBe(true);
    expect(checkRight('xy')).toBe(true);
    expect(route.handler).toBe(handler);
    expect(route.handlerSource).not.toContain('__archimancyLexicalDependency');
    expect(route.handlerDependencyGraph.calls).toHaveLength(2);
    expect(route.handlerDependencyGraph.calls[0]).not.toBe(route.handlerDependencyGraph.calls[1]);
    expect(Object.values(route.handlerDependencyGraph.bindings))
      .toEqual(route.handlerDependencyGraph.calls);
    expect(route.handlerDependencyGraph.providerBindings).toEqual([]);
    expect(route.handlerDependencyGraph.callables).toEqual([]);
    expect(route.handlerDependencyGraph.provenance.map(entry => entry.helperPath))
      .toContainEqual(['generatedCall1', 'left', 'schema.allows']);
    expect(route.handlerDependencyGraph.provenance.map(entry => entry.helperPath))
      .toContainEqual(['generatedCall1', 'right', 'schema.allows']);
  });

  it('retains awaited attribution and every original value without synthesizing a callable', () => {
    const first = () => 'first';
    const second = async () => 'second';
    const expanded = expandApplicationCallbackDependencies({
      bindings: { left: helper(first, 'validate', true), right: helper(second, 'validate') },
    });
    expect(expanded.calls).toEqual([first, second]);
    expect(Object.values(expanded.bindings)).toEqual([first, second]);
    expect(Object.values(expanded.awaited)).toEqual([first]);
    expect(Object.keys(expanded.bindings)).not.toContain('validate');
    expect(Object.isFrozen(expanded.bindings)).toBe(true);
    expect(Object.isFrozen(expanded.awaited)).toBe(true);
    expect(Object.isFrozen(expanded.calls)).toBe(true);
  });

  it('keeps ordinary noncolliding and equal-value aliases byte-for-byte', () => {
    const shared = () => true;
    const expanded = expandPair(shared, shared);
    expect(expanded.bindings).toEqual({ 'schema.allows': shared });
    expect(expanded.calls).toEqual([shared]);
  });

  it('uses deterministic graph-only keys and cannot overwrite an existing source identifier', () => {
    const first = () => true;
    const second = () => false;
    const explicit = () => 'explicit';
    const options = { bindings: {
      left: helper(first), right: helper(second),
      '__archimancyLexicalDependency1.schema.allows': explicit,
    } };
    const firstGraph = expandApplicationCallbackDependencies(options);
    const secondGraph = expandApplicationCallbackDependencies(options);
    expect(Object.keys(firstGraph.bindings)).toEqual(Object.keys(secondGraph.bindings));
    expect(firstGraph.bindings['__archimancyLexicalDependency1.schema.allows']).toBe(explicit);
    expect(Object.values(firstGraph.bindings)).toContain(first);
    expect(Object.values(firstGraph.bindings)).toContain(second);
  });

  it('does not resolve ambiguity inside one lexical scope', () => {
    const candidate = () => undefined;
    Object.defineProperty(candidate, Symbol.for('archimancy.applicationCallbackDependencies'), {
      value: [
        { identifier: 'check', value: () => true, awaited: false, returned: false },
        { identifier: 'check', value: () => false, awaited: false, returned: false },
      ],
    });
    expect(() => expandApplicationCallbackDependencies({ calls: [candidate] }))
      .toThrow('identifier check resolves to multiple values');
  });

  it('does not resolve ambiguity against an explicitly supplied root binding', () => {
    const first = () => true;
    const second = () => false;
    expect(() => expandApplicationCallbackDependencies({
      bindings: { 'schema.allows': first, nested: helper(second) },
    })).toThrow('identifier schema.allows resolves to multiple values');
  });

  it('does not collapse undefined into an absent binding during conflict detection and reports a TDZ hint', () => {
    expect(() => expandPair(undefined, () => true))
      .toThrow(/resolves to multiple values.*temporal dead zone \(TDZ\).*declare schema\.allows before every callback registration/u);
    const fn = () => undefined;
    expect(() =>
      bindApplicationCallableDependencies(fn, [
        { identifier: 'deferredBinding', value: undefined },
        { identifier: 'deferredBinding', value: () => true },
      ]),
    ).toThrow(/resolves to multiple values.*temporal dead zone \(TDZ\).*declare deferredBinding before every callback registration/u);
    // Distinct initialized values still report a plain conflict without a spurious TDZ hint.
    let distinctError = '';
    try {
      expandPair({ id: 'a' }, { id: 'b' });
    } catch (error) {
      distinctError = error instanceof Error ? error.message : String(error);
    }
    expect(distinctError).toContain('resolves to multiple values');
    expect(distinctError).not.toContain('temporal dead zone');
  });

  it('retains the existing recursive-cycle refusal', () => {
    const first = () => undefined;
    const second = () => undefined;
    bindApplicationCallableDependencies(first, [{ identifier: 'second', value: second }]);
    bindApplicationCallableDependencies(second, [{ identifier: 'first', value: first }]);
    expect(() => expandApplicationCallbackDependencies({ calls: [first] }))
      .toThrow('contains a cycle');
  });

  it('does not namespace aliases required by a maintained runtime factory', () => {
    const first = () => true;
    const second = () => false;
    const maintained = bindApplicationCallableDependencies(
      () => undefined, [{ identifier: 'schema.allows', value: first }],
      { id: 'notifications.request.v1' },
    );
    expect(() => expandApplicationCallbackDependencies({
      bindings: { maintained, right: helper(second) },
    })).toThrow('resolves to multiple values');
  });

  it('does not namespace an object-operation authority observation', () => {
    const first = () => true;
    const second = () => false;
    const left = () => undefined;
    Object.defineProperty(left, Symbol.for('archimancy.applicationCallbackDependencies'), {
      value: [{ identifier: 'schema.allows', value: first,
        awaited: false, returned: false, objectOperations: ['get'] }],
    });
    expect(() => expandApplicationCallbackDependencies({
      bindings: { left, right: helper(second) },
    })).toThrow('resolves to multiple values');
  });

  for (const marker of ['kind', 'operation', 'provider']) {
    it('refuses decorated aliases carrying the ' + marker + ' property', () => {
      const first = () => true;
      Object.defineProperty(first, marker, { value: 'neutral-marker' });
      expect(() => expandPair(first, () => false)).toThrow('resolves to multiple values');
    });
  }

  it('refuses symbol-decorated and custom-prototype callables', () => {
    const first = () => true;
    Object.defineProperty(first, Symbol.for('@archimancy/application-operation'), { value: {} });
    expect(() => expandPair(first, () => false)).toThrow('resolves to multiple values');
    const inherited = () => true;
    Object.setPrototypeOf(inherited, Object.create(Function.prototype));
    expect(() => expandPair(inherited, () => false)).toThrow('resolves to multiple values');
  });

  it('does not evaluate an unrelated own getter to classify a collision', () => {
    let reads = 0;
    const first = () => true;
    Object.defineProperty(first, 'metadata', { get: () => { reads += 1; return 'unused'; } });
    expect(() => expandPair(first, () => false)).toThrow('resolves to multiple values');
    expect(reads).toBe(0);
  });

  it('retains noncallable value conflicts', () => {
    expect(() => expandPair({ id: 'one' }, { id: 'two' }))
      .toThrow('resolves to multiple values');
  });

  for (const identifier of ['__proto__', 'constructor', 'toString']) {
    it('retains the own source binding named ' + identifier + ' without prototype mutation', () => {
      const value = () => true;
      const expanded = expandApplicationCallbackDependencies({
        bindings: { [identifier]: value },
      });
      expect(Object.hasOwn(expanded.bindings, identifier)).toBe(true);
      expect(expanded.bindings[identifier]).toBe(value);
      expect(Object.getPrototypeOf(expanded.bindings)).toBe(Object.prototype);
    });
  }

  it('retains collisions for actual model/query handles and nominal-only registrations', () => {
    const records = pgTable('neutral_lexical_records', { id: text('id').primaryKey() });
    const application = app('neutral-lexical-capabilities');
    const database = application.database.postgres('main', { schema: { records } });
    const Record = application.model(records, { name: 'Record', database });
    const Exists = Record.view({
      input: type({ id: 'string' }), output: type({ exists: 'boolean' }),
      database, reads: [Record], authorize: () => false,
    }, async function recordExists(input) { return { exists: input.id.length > 0 }; });
    expect(() => expandPair(Record.create, Exists)).toThrow('resolves to multiple values');
    const modelBinding = applicationModelCommandBindingForOperation(Record.create);
    const queryBinding = applicationQueryBindingForOperation(Exists);
    if (!modelBinding || !queryBinding) throw new Error('Expected genuine neutral model/query metadata');
    const bareModel = () => undefined;
    const bareQuery = () => undefined;
    bindApplicationModelCommandOperation(bareModel, modelBinding);
    bindFrameworkApplicationQueryOperation(bareQuery, queryBinding);
    expect(Reflect.ownKeys(bareModel)).toEqual(['length', 'name']);
    expect(Reflect.ownKeys(bareQuery)).toEqual(['length', 'name']);
    expect(() => expandPair(bareModel, () => true)).toThrow('resolves to multiple values');
    expect(() => expandPair(bareQuery, () => true)).toThrow('resolves to multiple values');
  });
});
