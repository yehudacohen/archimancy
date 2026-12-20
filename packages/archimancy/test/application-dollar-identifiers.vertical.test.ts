import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { serializeApplicationCallback } from '../src/application-callback.js';
import { analyzeApplicationServerRouteSource, applicationRouteSourceDependencies, extractApplicationCallArgumentSource, normalizeSerializableFunctionSource, routeAnalysisCallsMethod, routeDynamicBindingAccesses, unsupportedRouteFreeIdentifiers } from '../src/application-route-source.js';

it('serializes complete dollar-prefixed, trailing-dollar and lone-dollar local names', () => {
  const callback = ($input: number) => {
    const $Y = $input + 1;
    const $$Z = $Y + 1;
    const result$ = $$Z;
    const $ = result$;
    return $;
  };
  const serialized = serializeApplicationCallback({ registrar: 'neutral-dollar', argumentIndex: 0, property: 'handler',
    label: 'Neutral local dollar callback', callback, extractCallsite: false });
  expect(serialized.unresolved).toBeUndefined();
  expect(callback(1)).toBe(3);
});

it('refuses free dollar names instead of aliasing them to allowed globals', () => {
  const $process = { value: 'neutral-private-value' };
  const $globalThis = { value: 'neutral-private-value' };
  // typecast: Keep the neutral test's fixed name/callback pairs as literal tuples.
  for (const [name, callback] of [
    ['$process', () => $process.value], ['$globalThis', () => $globalThis.value],
  ] as const) {
    expect(() => serializeApplicationCallback({ registrar: 'neutral-dollar', argumentIndex: 0, property: name,
      label: 'Neutral free dollar callback', callback, extractCallsite: false })).toThrow(name);
  }
});

it('preserves literal/comment/property offsets and complete computed, spread and template names', () => {
  const free = (source: string) => unsupportedRouteFreeIdentifiers(analyzeApplicationServerRouteSource(source), new Set());
  expect(free("($input) => ({ literal: '$missing', /* $comment */ value: $input.$field, optional: $input?.$method() })")).toEqual([]);
  expect(free('input => input[$key]')).toEqual(['$key']);
  expect(free('() => ({ ...$value })')).toEqual(['$value']);
  expect(free('() => `${$outside}`')).toEqual(['$outside']);
  expect(free('() => process.version')).toEqual([]);
  expect(free('() => missing.value')).toEqual(['missing']);
});


it('keeps dollar receivers, helper calls and bound method aliases as complete names', () => {
  const analysis = analyzeApplicationServerRouteSource(`($store$, $helper$, input) => {
    const $direct$ = $store$.$get$;
    const { $get$: $$alias$ } = $store$;
    $store$.$get$(input); $direct$(input); $$alias$(input); $helper$(input);
  }`);
  expect(analysis.memberCalls).toContainEqual({ objectName: '$store$', methodName: '$get$' });
  expect(analysis.methodAliases).toEqual([
    { aliasName: '$direct$', objectName: '$store$', methodName: '$get$' },
    { aliasName: '$$alias$', objectName: '$store$', methodName: '$get$' },
  ]);
  expect([...analysis.functionCalls]).toEqual(['$direct$', '$$alias$', '$helper$']);
  expect(routeAnalysisCallsMethod(analysis, '$store$', '$get$')).toBe(true);
  expect(routeAnalysisCallsMethod(analysis, 'store', '$get$')).toBe(false);
  expect(unsupportedRouteFreeIdentifiers(analysis, new Set())).toEqual([]);
});

it('does not declare arguments to keyword-lookalike or keyword-named member calls', () => {
  for (const source of [
    '($function) => $function($outside)', '($catch) => $catch($outside)',
    '(input) => input.function($outside)', '(input) => input . catch($outside)',
  ]) {
    expect(unsupportedRouteFreeIdentifiers(analyzeApplicationServerRouteSource(source), new Set())).toEqual(['$outside']);
  }
});

it('retains real dollar declarations in functions, catch, for, classes and destructuring', () => {
  const analysis = analyzeApplicationServerRouteSource(`($input) => {
    function $function$($arg$) { return $arg$; }
    class $Box$ { $field$ = 1; $value$() { return this.$field$; } }
    const { value: $value$ } = $input;
    for (const $item$ of $input.items) { $function$($item$); }
    try { throw $value$; } catch ($error$) { $function$($error$); }
    return new $Box$();
  }`);
  for (const name of ['$input', '$function$', '$arg$', '$Box$', '$value$', '$field$', '$item$', '$error$']) {
    expect(analysis.declaredIdentifiers.has(name)).toBe(true);
  }
  expect(unsupportedRouteFreeIdentifiers(analysis, new Set())).toEqual([]);
});


it('refuses complete computed dollar bindings without matching embedded identifier fragments', () => {
  for (const name of ['$store', 'store$', '$store$', 'a$b', '$']) {
    const analysis = analyzeApplicationServerRouteSource(`key => ${name}[key]`);
    expect(routeDynamicBindingAccesses(analysis, new Set([name]))).toEqual([name]);
  }
  const embedded = analyzeApplicationServerRouteSource('key => a$store[key] + store$[key] + a$b[key]');
  expect(routeDynamicBindingAccesses(embedded, new Set(['$store', 'store', 'a', 'b']))).toEqual([]);
  expect(routeDynamicBindingAccesses(embedded, new Set(['a$store', 'store$', 'a$b']))).toEqual(['a$b', 'a$store', 'store$']);
  expect(routeDynamicBindingAccesses(analyzeApplicationServerRouteSource('key => $store?.[key]'), new Set(['$store']))).toEqual(['$store']);
  const literal = analyzeApplicationServerRouteSource(`() => "$store[key]" /* a$b[key] */`);
  expect(routeDynamicBindingAccesses(literal, new Set(['$store', 'a$b']))).toEqual([]);
});

it('specializes complete dollar factory names and properties without admitting unused factory branches', () => {
  const file = new URL('./fixtures/application-dollar-factory.ts', import.meta.url).pathname;
  const dependencies = applicationRouteSourceDependencies({ id: 'neutral-dollar-factory', method: 'POST', path: '/neutral',
    handlerSource: 'function $handler$(key) { return $coordinator$.get(key); }', handlerSourceKind: 'source',
    handlerSourceLocation: { file, line: 17, column: 3 },
  }, ['$coordinator$'], new Set(['$store$']));
  expect(dependencies?.source).toContain('const $coordinator$ = Object.freeze({');
  expect(dependencies?.source).toContain('($store$).get(key)');
  expect(dependencies?.source).not.toContain('$input$');
  expect(dependencies?.source).not.toContain('unsafe()');
  expect(dependencies?.source).not.toContain('$create$');
  expect(dependencies?.source).not.toContain('unused-branch');
  if (!dependencies) throw new Error('Missing specialized dollar factory');
  expect(runInNewContext(dependencies.source + '; $coordinator$.get(\"key\")', {
    $store$: { get: (key: string) => key + '-value' },
  })).toBe('key-value-suffix');
});

it('executes a fully minified bundle with actual dollar identifiers and refuses its computed binding accesses', async () => {
  // Enough live bindings require the minifier to use its full identifier alphabet.
  const parameters = Array.from({ length: 80 }, (_, index) => `store${index}`);
  const result = await build({ stdin: { contents: `export function callback(key, ${parameters.join(',')}) {
    return [${parameters.map(name => `${name}[key]`).join(',')}];
  }`, sourcefile: 'neutral-dollar-minified.ts', loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', minify: true, write: false });
  const output = result.outputFiles?.[0]?.text;
  if (!output) throw new Error('Missing actual minified bundle');
  const module = { exports: {} };
  runInNewContext(output, { module, exports: module.exports });
  const callback = Reflect.get(module.exports, 'callback');
  if (typeof callback !== 'function') throw new Error('Missing actual minified callback');
  expect(callback('field', ...parameters.map((_, field) => ({ field })))).toEqual(parameters.map((_, index) => index));
  const analysis = analyzeApplicationServerRouteSource(callback.toString());
  const dollarBindings = [...analysis.declaredIdentifiers].filter(name => name.includes('$'));
  expect(dollarBindings.length).toBeGreaterThan(0);
  expect(routeDynamicBindingAccesses(analysis, new Set(dollarBindings))).toEqual(dollarBindings.sort());
});


function $registrar$(_callback: (value: number) => number) {
  return extractApplicationCallArgumentSource('$registrar$', 0);
}

it('extracts a bare dollar registrar through the public callsite source boundary', () => {
  const captured = $registrar$((value: number) => value + 17);
  expect(captured?.source).toContain('value + 17');
  if (!captured) throw new Error('Missing dollar registrar source');
  const callback = runInNewContext('(' + captured.source + ')');
  expect(callback(3)).toBe(20);
});

it('normalizes a keyword-lookalike dollar method as a complete executable function', () => {
  const normalized = normalizeSerializableFunctionSource('function$($input) { return $input + 1; }');
  expect(normalized).toBe('function function$($input) { return $input + 1; }');
  expect(runInNewContext('(' + normalized + ')')(4)).toBe(5);
});


it('normalizes an async method shorthand as an async function expression', async () => {
  const normalized = normalizeSerializableFunctionSource('async complete($input) { return $input + 1; }');
  expect(normalized).toBe('async function complete($input) { return $input + 1; }');
  expect(await runInNewContext('(' + normalized + ')')(4)).toBe(5);
  expect(normalizeSerializableFunctionSource('async value => value')).toBe('async value => value');
});

it('captures and executes exact dollar module helpers, classes and handler names', () => {
  const file = new URL('./fixtures/application-dollar-module-dependencies.ts', import.meta.url).pathname;
  const handlerSource = 'function handler$(value) { return new $Box$().read($(helper$(value))); }';
  const dependencies = applicationRouteSourceDependencies({ id: 'neutral-dollar-module', method: 'POST', path: '/neutral-module',
    handlerSource, handlerSourceKind: 'source', handlerSourceLocation: { file, line: 15, column: 3 },
  }, ['$Box$', '$', 'helper$'], new Set());
  if (!dependencies) throw new Error('Missing actual dollar module dependencies');
  expect(dependencies.source).toContain('class $Box$');
  expect(dependencies.source).toContain('function helper$');
  expect(dependencies.source).toContain('function $');
  expect(dependencies.source).not.toContain('function helper(');
  expect(dependencies.source).not.toContain('-wrong');
  expect(runInNewContext(dependencies.source + '; ' + handlerSource + '; handler$("value")')).toBe('value-helper-lone-box');
});


it('keeps literal dollar prefixes separate from template interpolation identifiers', () => {
  const analyze = (source: string) => analyzeApplicationServerRouteSource(source);
  expect(unsupportedRouteFreeIdentifiers(analyze('() => `$${x}`'), new Set())).toEqual(['x']);
  expect(unsupportedRouteFreeIdentifiers(analyze('() => `${$a}`'), new Set())).toEqual(['$a']);
  expect(unsupportedRouteFreeIdentifiers(analyze('($a) => `${$a}`'), new Set())).toEqual([]);
  expect(routeDynamicBindingAccesses(analyze('key => `$${$store[key]}`'), new Set(['$store']))).toEqual(['$store']);
  expect(routeDynamicBindingAccesses(analyze('() => "$${$store[key]}"'), new Set(['$store']))).toEqual([]);
});
