import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { type } from 'arktype';
import { app, applicationGraphFor } from '../src/index.js';
import { createApplicationHttpServer, type ApplicationHttpRouteDeclaration } from '../src/application-http.js';
import { applicationRouteSourceDependencies, inspectApplicationCallbackDependencyPreparation, verifyApplicationCallbackDependencyPreparation } from '../src/application-route-source.js';

it('keys exact source and resolution context without turning a key into authority', () => {
  const root = mkdtempSync(join(tmpdir(), 'neutral-dependency-context-'));
  try {
    const file = join(root, 'helpers.ts');
    const source = "function left(v: string): string { return 'l' + v; }\nfunction right(v: string): string { return 'r' + v; }";
    writeFileSync(file, source);
    const handler = '(v) => left(v) + right(v)';
    const route = { id: 'neutral.context', method: 'POST' as const, path: '/neutral', handlerSource: handler,
      handlerSourceKind: 'source' as const, handlerSourceLocation: { file, line: 1, column: 1 } };
    const first = applicationRouteSourceDependencies(route, ['left', 'right'], new Set(), []);
    if (!first) throw new Error('Missing neutral closure');
    expect(Object.isFrozen(first)).toBe(true);
    expect(applicationRouteSourceDependencies(route, ['left', 'right'], new Set(), [])).toEqual(first);
    expect(applicationRouteSourceDependencies(route, ['right', 'left'], new Set(), [])?.preparationKey).not.toBe(first.preparationKey);
    expect(applicationRouteSourceDependencies(route, ['left', 'right'], new Set(['unused']), [])?.preparationKey).not.toBe(first.preparationKey);
    expect(applicationRouteSourceDependencies(route, ['left', 'right'], new Set(), ['provider.unused'])?.preparationKey).not.toBe(first.preparationKey);
    expect(applicationRouteSourceDependencies({ ...route, handlerSource: handler + ' ' }, ['left', 'right'], new Set(), [])?.preparationKey).not.toBe(first.preparationKey);
    const callback = { source: handler, location: route.handlerSourceLocation, dependencies: first };
    expect(verifyApplicationCallbackDependencyPreparation(callback)).toEqual(first);
    expect(() => verifyApplicationCallbackDependencyPreparation({ ...callback, dependencies: {
      ...first, analysisSource: 'const left = () => process.env.PRIVATE_VALUE;',
    } })).toThrow('APPLICATION_CALLBACK_DEPENDENCY_PREPARATION_INVALID');
    writeFileSync(file, source + '\n// exact source changed');
    expect(verifyApplicationCallbackDependencyPreparation(callback)).toBeUndefined();
    rmSync(file);
    expect(verifyApplicationCallbackDependencyPreparation(callback)).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('distinguishes empty, resolved and unresolved preparation', () => {
  const root = mkdtempSync(join(tmpdir(), 'neutral-preparation-inspection-'));
  try {
    const file = join(root, 'helpers.ts');
    writeFileSync(file, 'throw Error("MUST_NOT_EVALUATE"); function helper(value) { return value + 1; }');
    expect(inspectApplicationCallbackDependencyPreparation('(value) => value + 1', file)).toEqual({ kind: 'no-dependencies' });
    expect(inspectApplicationCallbackDependencyPreparation('(value) => missing(value)', file)).toEqual({ kind: 'unresolved' });
    const resolved = inspectApplicationCallbackDependencyPreparation('(value) => helper(value)', file);
    expect(resolved.kind).toBe('resolved');
    if (resolved.kind !== 'resolved') throw new Error('NEUTRAL_HELPER_NOT_RESOLVED');
    expect(resolved.dependencies.source).toContain('function helper');
    expect(resolved).not.toHaveProperty('authority'); expect(Object.isFrozen(resolved)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('independently re-proves ordered injected context and rejects changed or malformed terms', () => {
  const root = mkdtempSync(join(tmpdir(), 'neutral-bound-dependency-context-'));
  try {
    const file = join(root, 'helpers.tsx');
    writeFileSync(file, "const unrelated = <aside />; function helper(v: string): string { return v + '-ready'; }");
    const handler = '(v) => helper(v) + injected';
    const route = { id: 'neutral.bound', method: 'POST' as const, path: '/neutral', handlerSource: handler,
      handlerSourceKind: 'source' as const, handlerSourceLocation: { file, line: 1, column: 1 } };
    const dependencies = applicationRouteSourceDependencies(route, ['helper'], new Set(['injected']), ['provider.neutral']);
    if (!dependencies?.preparationInput) throw new Error('MISSING_BOUND_PREPARATION');
    const callback = { source: handler, location: route.handlerSourceLocation, dependencies };
    expect(verifyApplicationCallbackDependencyPreparation(callback)).toEqual(dependencies);
    // Warm syntax preparation must use the same ordered resolver inputs that
    // the compiler retained, rather than trying to materialize injected handles.
    expect(Reflect.apply(inspectApplicationCallbackDependencyPreparation, undefined,
      [handler, file, dependencies.preparationInput])).toEqual({ kind: 'resolved', dependencies });
    expect(inspectApplicationCallbackDependencyPreparation(handler, file)).toEqual({ kind: 'unresolved' });
    expect(dependencies.source).not.toContain('aside');
    expect(Object.isFrozen(dependencies.preparationInput)).toBe(true);
    expect(Object.isFrozen(dependencies.preparationInput.bindingNames)).toBe(true);
    for (const preparationInput of [
      { bindingNames: [], providerNodeIds: ['provider.neutral'] },
      { bindingNames: ['injected'], providerNodeIds: [] },
      { bindingNames: ['injected', 'extra'], providerNodeIds: ['provider.neutral'] },
      { bindingNames: ['injected', 'injected'], providerNodeIds: ['provider.neutral'] },
      { bindingNames: ['injected'], providerNodeIds: ['provider.neutral'], extra: true },
      { bindingNames: new Array(1), providerNodeIds: ['provider.neutral'] },
    ]) {
      expect(verifyApplicationCallbackDependencyPreparation({ ...callback,
        dependencies: { ...dependencies, preparationInput } })).toBeUndefined();
    }
    let reads = 0;
    const accessor = Object.defineProperty({}, 'bindingNames', { enumerable: true, get() { reads++; throw Error('MUST_NOT_READ'); } });
    Object.defineProperty(accessor, 'providerNodeIds', { enumerable: true, value: ['provider.neutral'] });
    for (const preparationInput of [accessor, new Proxy({}, { ownKeys() { reads++; throw Error('MUST_NOT_READ'); } })]) {
      // Deliberately pass untyped hostile DATA to the actual decoder boundary.
      expect(Reflect.apply(verifyApplicationCallbackDependencyPreparation, undefined, [{ ...callback, dependencies: { ...dependencies,
        preparationInput } }])).toBeUndefined();
      expect(Reflect.apply(inspectApplicationCallbackDependencyPreparation, undefined,
        [handler, file, preparationInput])).toEqual({ kind: 'unresolved' });
    }
    expect(reads).toBe(0);
    expect(() => verifyApplicationCallbackDependencyPreparation({ ...callback,
      dependencies: { ...dependencies, source: 'const helper = () => "forged";' } })).toThrow('APPLICATION_CALLBACK_DEPENDENCY_PREPARATION_INVALID');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('rejects malformed preparation context before even an empty callback can bypass its decoder', () => {
  for (const context of [
    { bindingNames: ['bound', 'bound'], providerNodeIds: [] },
    { bindingNames: new Array(1), providerNodeIds: [] },
    { bindingNames: [], providerNodeIds: ['provider.one', 'provider.one'] },
    { bindingNames: [], providerNodeIds: [], extra: true },
    { bindingNames: [], providerNodeIds: undefined },
  ]) {
    expect(Reflect.apply(inspectApplicationCallbackDependencyPreparation, undefined,
      ['() => 1', '/neutral/not-read.ts', context])).toEqual({ kind: 'unresolved' });
  }
});


it.each(['post', 'webhook'] as const)('preserves the full %s handler and policy dependency contract through the public graph', kind => {
  const root = mkdtempSync(join(tmpdir(), 'neutral-http-dependency-roundtrip-'));
  try {
    const file = join(root, 'callbacks.ts');
    writeFileSync(file, "throw new Error('MODULE_MUST_NOT_EVALUATE'); function reply(value: string): string { return value + '-http'; } function allowed(): boolean { return true; } function eventId(): string { return 'neutral-event'; }");
    function reply(value: string): string { return value + '-http'; }
    function allowed(): boolean { return true; }
    function eventId(): string { return 'neutral-event'; }
    const handler = async () => ({ value: reply('neutral') });
    const authorize = () => allowed();
    const authenticate = async () => ({ id: eventId() });
    const mark = <T extends (...args: never[]) => unknown>(callback: T, source: string, property: string): T => {
      Object.defineProperty(callback, Symbol.for('archimancy.applicationCallbackSource'), { value: {
        file, line: 1, column: 1, source,
        registrar: kind === 'post' ? 'app.http' : 'app.http.webhook',
        argumentIndex: property === 'handler' ? 3 : 2, property,
      } });
      return callback;
    };
    mark(handler, "async () => ({ value: reply('neutral') })", 'handler');
    mark(authorize, '() => allowed()', 'authorize');
    mark(authenticate, 'async () => ({ id: eventId() })', 'authenticate');
    const declarations: ApplicationHttpRouteDeclaration[] = [];
    const declaration = createApplicationHttpServer('api', route => declarations.push(route));
    const application = app('neutral-http-dependency-' + kind);
    const actual = application.http('api');
    for (const server of [declaration, actual]) {
      if (kind === 'post') server.post('read', '/read', { input: type({}), output: type({ value: 'string' }), authorize }, handler);
      else server.webhook('read', '/read', { event: type({ id: 'string' }), output: type({ value: 'string' }), authenticate }, handler);
    }
    const graph = applicationGraphFor(application.composition);
    const node = graph?.nodes.find(node => node.kind === 'server' && node.name === 'api');
    const route = node?.kind === 'server' ? node.routes[0]?.functionNative : undefined;
    const declared = declarations[0];
    if (!route || !declared?.handlerDependencies) throw new Error('MISSING_NEUTRAL_HTTP_DEPENDENCY_RECORD');
    expect(route.handler.dependencies).toEqual(declared.handlerDependencies);
    const policy = kind === 'post' ? route.authorize : route.webhookAuthentication;
    expect(policy?.dependencies).toEqual(kind === 'post' ? declared.authorizeDependencies : declared.webhookAuthentication?.dependencies);
    for (const callback of [route.handler, policy]) {
      const dependencies = callback?.dependencies;
      if (!callback || !dependencies) throw new Error('MISSING_NEUTRAL_HTTP_POLICY_RECORD');
      expect(dependencies.preparationKey).toMatch(/^[a-f0-9]{64}$/);
      expect(dependencies.analysisSource).toBeTruthy();
      expect(dependencies.preparationInput).toEqual({ bindingNames: [], providerNodeIds: [] });
      expect(verifyApplicationCallbackDependencyPreparation(callback)).toEqual(dependencies);
      expect(() => verifyApplicationCallbackDependencyPreparation({ ...callback, dependencies: {
        ...dependencies, analysisSource: 'const forged = true;',
      } })).toThrow('APPLICATION_CALLBACK_DEPENDENCY_PREPARATION_INVALID');
      expect(verifyApplicationCallbackDependencyPreparation({ ...callback, dependencies: {
        ...dependencies, preparationInput: { bindingNames: ['foreign'], providerNodeIds: [] },
      } })).toBeUndefined();
    }
    writeFileSync(file, '// source changed after the graph roundtrip');
    expect(verifyApplicationCallbackDependencyPreparation(route.handler)).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});


it('retains deferred HTTP unresolved syntax without making it replay eligible', () => {
  const root = mkdtempSync(join(tmpdir(), 'neutral-http-unresolved-contract-'));
  try {
    const file = join(root, 'callbacks.ts');
    writeFileSync(file, '// unavailable helper is deliberately absent');
    const unavailable = (value: string) => value;
    const handler = async () => ({ value: unavailable('neutral') });
    Object.defineProperty(handler, Symbol.for('archimancy.applicationCallbackSource'), { value: {
      file, line: 1, column: 1, source: "async () => ({ value: unavailable('neutral') })",
      registrar: 'app.http', argumentIndex: 3, property: 'handler',
    } });
    const declarations: ApplicationHttpRouteDeclaration[] = [];
    createApplicationHttpServer('api', route => declarations.push(route)).post('read', '/read', {
      input: type({}), output: type({ value: 'string' }), authorize: () => false,
    }, handler);
    const route = declarations[0];
    if (!route?.handlerUnresolved) throw new Error('MISSING_DEFERRED_HTTP_RECORD');
    expect(route.handlerUnresolved).toEqual(['unavailable']);
    expect(route.handlerDependencies).toBeUndefined();
    expect(verifyApplicationCallbackDependencyPreparation({ source: route.handlerSource,
      ...(route.handlerLocation ? { location: route.handlerLocation } : {}), unresolved: route.handlerUnresolved })).toBeUndefined();
    const application = app('neutral-http-unresolved');
    application.http('api').post('read', '/read', {
      input: type({}), output: type({ value: 'string' }), authorize: () => false,
    }, handler);
    const graph = applicationGraphFor(application.composition);
    const server = graph?.nodes.find(node => node.kind === 'server' && node.name === 'api');
    const projected = server?.kind === 'server' ? server.routes[0]?.functionNative?.handler : undefined;
    if (!projected) throw new Error('MISSING_DEFERRED_HTTP_GRAPH_RECORD');
    expect(projected.unresolved).toEqual(route.handlerUnresolved);
    expect(projected.dependencies).toBeUndefined();
    expect(verifyApplicationCallbackDependencyPreparation(projected)).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
