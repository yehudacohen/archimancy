import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { serializeApplicationCallback as AliasedSerializeCallback } from '../src/application-callback';
import { applicationCallbackSourceMatchesRuntime } from '../src/application-callback-source-equivalence';
import { analyzeApplicationServerRouteSource, applicationRouteSourceDependencies, applicationRouteSourceReferencesMethod, extractApplicationCallArgumentSource, extractApplicationCallObjectFunctionSource, transpileApplicationCallbackExpression, unsupportedRouteFreeIdentifiers } from '../src/application-route-source';
import { authoredOptimizerShapeSource, optimizerShape } from './fixtures/application-callback-bun-optimizer-shape';

const sourceRegistrar = {
  register(_options: unknown) {
    return extractApplicationCallObjectFunctionSource('register', 0, 'deployment.authenticate');
  },
};

const constructorPolicy = Object.freeze({ limit: 4 });
function constructWithModulePolicy(runtime: { readonly value: number }) {
  return runtime.value + constructorPolicy.limit;
}
const constructorRegistrar = {
  register(options: { readonly construct: (runtime: { readonly value: number }) => number }) {
    return AliasedSerializeCallback({
      registrar: 'register', argumentIndex: 0, property: 'construct',
      label: 'Fixture private constructor', callback: options.construct,
    });
  },
};

const aliasedHttpRegistrar = {
  post(_name: string, _path: string, _contract: unknown, _handler: unknown) {
    return extractApplicationCallObjectFunctionSource('app.http', 2, 'authorize');
  },
};

function workflowSource(
  _id: string,
  _contract: object,
  _options: object,
  _handler: (...args: never[]) => unknown,
) {
  return extractApplicationCallArgumentSource('workflowSource', 3);
}

describe('application callback lexical analysis', () => {
  it('finds privileged method references across supported static access and binding syntax', () => {
    const sources = [
      `async (_payload, context) => context.admitDestinationScope(request, verify)`,
      `async (_payload, context) => context['admitDestinationScope'](request, verify)`,
      `async (_payload, context) => { const admit = context['admitDestinationScope']; return admit(request, verify); }`,
      `async (_payload, context) => { const { admitDestinationScope: admit = fallback, workflows } = context; return admit(request, verify); }`,
      `async (_payload, context) => { let admit; ({ admitDestinationScope: admit } = context); return admit(request, verify); }`,
      `async (_payload, context) => { let admitDestinationScope; ({ admitDestinationScope } = context); return admitDestinationScope(request, verify); }`,
      `async (_payload, context) => { const { ['admitDestinationScope']: admit } = context; return admit(request, verify); }`,
      `async (_payload: unknown, context: Context) => context?.admitDestinationScope(request, verify)`,
    ];
    for (const source of sources) {
      expect(applicationRouteSourceReferencesMethod(source, 'admitDestinationScope')).toBe(true);
    }
    expect(applicationRouteSourceReferencesMethod(
      `() => 'admitDestinationScope is not invoked'`,
      'admitDestinationScope',
    )).toBe(false);
  });

  it('resolves a named module constructor and its module policy from the authored callsite', () => {
    const serialized = constructorRegistrar.register({ construct: constructWithModulePolicy });
    expect(serialized.source).toContain('constructWithModulePolicy');
    expect(serialized.dependencies?.source).toContain('constructorPolicy');
    expect(serialized.unresolved).toBeUndefined();
  });

  it.each([
    "() => { if (action === 'start') { execute(); } }",
    '() => { while (remaining) { execute(); } }',
    '() => { switch (selection) { default: execute(); } }',
  ])('does not treat control-flow conditions as method parameters: %s', source => {
    const analysis = analyzeApplicationServerRouteSource(source);
    const expected = source.includes('action') ? 'action' : source.includes('remaining') ? 'remaining' : 'selection';
    expect(analysis.freeIdentifiers).toContain(expected);
    expect(analysis.declaredIdentifiers.has(expected)).toBe(false);
  });

  it('preserves actual keyword-named methods and their destructured parameters', () => {
    const analysis = analyzeApplicationServerRouteSource('() => ({ if({ item }) { return item + external; }, while(value) { return value; } })');
    expect(analysis.freeIdentifiers).toContain('external');
    expect(analysis.freeIdentifiers).not.toContain('item');
    expect(analysis.freeIdentifiers).not.toContain('value');
  });
  it.each([
    'input => ({ ...projectIntent(input) })',
    'input => ({ ... /* spread */ projectIntent(input) })',
    'input => [...projectIntent(input)]',
    'input => combine(...projectIntent(input))',
  ])('captures spread operands instead of treating them as member names: %s', source => {
    expect(analyzeApplicationServerRouteSource(source).freeIdentifiers).toContain('projectIntent');
  });

  it.each([
    `async ({ input }) => { const { id, mode = 'all' } = input; return [id, mode]; }`,
    `async ({ input }) => { const { id: key, nested: { mode = 'all' } = {} } = input; return [key, mode]; }`,
    `async ({ input }) => { const [id, mode = 'all'] = input; return [id, mode]; }`,
    `async ({ id, mode = 'all' }) => [id, mode]`,
  ])('declares destructured names that carry defaults: %s', source => {
    const analysis = analyzeApplicationServerRouteSource(source);
    for (const name of ['id', 'key', 'mode']) expect(analysis.freeIdentifiers).not.toContain(name);
  });

  it('keeps ordinary and optional member names out of closure dependencies', () => {
    const analysis = analyzeApplicationServerRouteSource('input => ({ title: input.title, value: input?.projectIntent() })');
    expect(analysis.freeIdentifiers).not.toContain('title');
    expect(analysis.freeIdentifiers).not.toContain('projectIntent');
  });

  it('accepts only the intrinsic Error constructor normalization', () => {
    const authored = 'async input => { if (!input.ok) throw new Error("missing"); return input; }';
    const runtime = 'async input => { if (!input.ok) throw Error("missing"); return input; }';

    expect(applicationCallbackSourceMatchesRuntime(authored, runtime)).toBe(true);
    expect(applicationCallbackSourceMatchesRuntime(
      authored.replace('new Error', 'new Date'),
      runtime.replace('Error', 'Date'),
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      authored.replace('new Error', 'new DomainError'),
      runtime.replace('Error', 'DomainError'),
    )).toBe(false);
  });

  it('matches finite numeric products folded by the consumer runtime without changing strings', () => {
    const authored = 'async input => { const timeout = 10 * 60_000; if (input) throw new Error("10*60000"); return timeout; }';
    const runtime = 'async input => { const timeout = 600000; if (input) throw Error("10*60000"); return timeout; }';

    expect(applicationCallbackSourceMatchesRuntime(authored, runtime)).toBe(true);
    expect(applicationCallbackSourceMatchesRuntime(
      authored,
      runtime.replace('600000', '600001'),
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      authored,
      runtime.replace('"10*60000"', '"600000"'),
    )).toBe(false);
  });

  it('matches Bun direct-import joined array declarations without weakening record access', () => {
    const authored = 'async input => { const scope = input.scope; const [domain, source, evidence, mapping] = await Promise.all([scope.domain(), scope.source(), scope.evidence(), scope.mapping()]); return { domain, source, evidence, mapping }; }';
    const runtime = 'async input => { const scope = input.scope, [domain, source, evidence, mapping] = await Promise.all([scope.domain(), scope.source(), scope.evidence(), scope.mapping()]); return { domain, source, evidence, mapping }; }';
    expect(applicationCallbackSourceMatchesRuntime(authored, runtime)).toBe(true);
    expect(applicationCallbackSourceMatchesRuntime(
      authored,
      runtime.replace('scope.mapping()', 'hostile(scope)'),
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      authored,
      runtime.replace('input.scope', 'input.untrustedScope'),
    )).toBe(false);
  });

  it('does not equate one destructuring base read with repeated member reads', () => {
    const authored = 'input => { const { x, y } = input.record; return { x, y }; }';
    const runtime = 'input => { const x = input.record.x; const y = input.record.y; return { x, y }; }';
    expect(applicationCallbackSourceMatchesRuntime(authored, runtime)).toBe(false);
    let reads = 0;
    const input = { get record() { reads += 1; return { x: 1, y: 2 }; } };
    const destructured = Function(`return (${authored})`)()(input);
    expect(reads).toBe(1);
    reads = 0;
    const repeated = Function(`return (${runtime})`)()(input);
    expect(reads).toBe(2);
    expect(destructured).toEqual(repeated);
  });

  it('keeps joined-array optimizer siblings fail-closed', () => {
    const authored = 'async input => { const scope = input.scope; const [domain, source] = await Promise.all([scope.domain(), scope.source()]); return { domain, source }; }';
    const joined = 'async input => { const scope = input.scope, [domain, source] = await Promise.all([scope.domain(), scope.source()]); return { domain, source }; }';
    expect(applicationCallbackSourceMatchesRuntime(authored, joined)).toBe(true);
    for (const [name, hostile] of [
      ['changed helper', joined.replace('scope.source()', 'scope.otherSource()')],
      ['unresolved', joined.replace('input.scope', 'unresolvedScope')],
      ['dynamic member', joined.replace('scope.domain()', 'scope[field]()')],
      ['default', joined.replace('[domain, source]', '[domain = fallback(), source]')],
      ['rest', joined.replace('[domain, source]', '[domain, ...source]')],
      ['nested', joined.replace('[domain, source]', '[[domain], source]')],
      ['call reordering', joined.replace('[scope.domain(), scope.source()]', '[scope.source(), scope.domain()]')],
      ['property reordering', joined.replace('return { domain, source }', 'return { source, domain }')],
    ]) expect(applicationCallbackSourceMatchesRuntime(authored, hostile ?? ''), name ?? '').toBe(false);
  });

  it('authenticates and executes the complete optimizer shape from a direct Bun module import', async () => {
    const runtime = Function.prototype.toString.call(optimizerShape);
    expect(applicationCallbackSourceMatchesRuntime(authoredOptimizerShapeSource, runtime)).toBe(true);
    await expect(optimizerShape({ scope: {
      domain: async () => 'domain', source: async () => 'source', mapping: async () => 'mapping',
      evidence: async () => ({ value: { objectKey: 'key', size: 7, mediaType: 'text/plain', verified: true } }),
    } })).resolves.toEqual({ domain: 'domain', source: 'source', mapping: 'mapping', digest: 'key:7:text/plain:true' });
    expect(applicationCallbackSourceMatchesRuntime(
      authoredOptimizerShapeSource,
      runtime.replace('contentType', 'hostileContentType'),
    )).toBe(false);
  });

  it('matches ordered lexical-local aliases in separate and joined Bun declarations only', () => {
    const authored = 'input => { const local = input.local; const red = local.blue; const green = local.yellow; return { red, green }; }';
    const separate = 'input => { const local = input.local; const { blue: red, yellow: green } = local; return { red, green }; }';
    const joined = 'input => { const local = input.local, { blue: red, yellow: green } = local; return { red, green }; }';
    expect(applicationCallbackSourceMatchesRuntime(authored, separate)).toBe(true);
    expect(applicationCallbackSourceMatchesRuntime(authored, joined)).toBe(true);
    for (const hostile of [
      joined.replace('{ blue: red, yellow: green }', '{ yellow: green, blue: red }'),
      joined.replace('{ blue: red, yellow: green }', '{ blue: red = fallback(), yellow: green }'),
      joined.replace('{ blue: red, yellow: green }', '{ ...rest }'),
      joined.replace('{ blue: red, yellow: green }', '{ blue: { red }, yellow: green }'),
      joined.replace('{ blue: red, yellow: green }', '{ [dynamic]: red, yellow: green }'),
      joined.replace('local; return', 'input.local; return'),
    ]) expect(applicationCallbackSourceMatchesRuntime(authored, hostile)).toBe(false);
  });

  it('matches a comparison ternary folded to a boolean conjunction by the consumer runtime', () => {
    const authored = 'input => input.state === "draft" ? input.allowed : false';
    const runtime = 'input => input.state === "draft" && input.allowed';

    expect(applicationCallbackSourceMatchesRuntime(authored, runtime)).toBe(true);
    expect(applicationCallbackSourceMatchesRuntime(
      authored,
      runtime.replace('input.allowed', 'input.denied'),
    )).toBe(false);
  });

  it('does not fold numeric products inside regex program text', () => {
    const authored = 'value => /10*60000/.test(value)';
    const runtime = 'value => /600000/.test(value)';

    expect(applicationCallbackSourceMatchesRuntime(authored, runtime)).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      'value => /10*60000/g.test(value)',
      'value => /600000/g.test(value)',
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(authored, authored)).toBe(true);
    expect(applicationCallbackSourceMatchesRuntime(runtime, runtime)).toBe(true);
  });

  it('does not fold numeric products inside template text and keeps division executable', () => {
    expect(applicationCallbackSourceMatchesRuntime(
      'input => `10*60000`',
      'input => `600000`',
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.total / input.count',
      'input => input.total / input.count',
    )).toBe(true);
  });

  it('requires the whole false-ternary condition to be provably boolean', () => {
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.x === 1 && input.n ? input.y : false',
      'input => input.x === 1 && input.n && input.y',
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.ok ? input.y : false',
      'input => input.ok && input.y',
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.a === 1 || input.b ? input.y : false',
      'input => (input.a === 1 || input.b) && input.y',
    )).toBe(false);
  });

  it('still folds a conjunction of comparisons to a boolean conjunction', () => {
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.a === 1 && input.b === 2 ? input.y : false',
      'input => input.a === 1 && input.b === 2 && input.y',
    )).toBe(true);
  });

  it('requires every leading false-ternary operand to be provably boolean', () => {
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.n && input.x === 1 ? input.y : false',
      'input => input.n && input.x === 1 && input.y',
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.n || input.x === 1 ? input.y : false',
      'input => input.n || input.x === 1 && input.y',
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.f() && input.x === 1 ? input.y : false',
      'input => input.f() && input.x === 1 && input.y',
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.n[0] && input.x === 1 ? input.y : false',
      'input => input.n[0] && input.x === 1 && input.y',
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => (input.a === 1 || input.b) && input.x === 1 ? input.y : false',
      'input => (input.a === 1 || input.b) && input.x === 1 && input.y',
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.a === 1 && (input.b === 2 || input.c) ? input.y : false',
      'input => input.a === 1 && (input.b === 2 || input.c) && input.y',
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.x === 1 && input.f() ? input.y : false',
      'input => input.x === 1 && input.f() && input.y',
    )).toBe(false);
  });

  it('still folds a false ternary whose leading operands are provably boolean', () => {
    expect(applicationCallbackSourceMatchesRuntime(
      'input => !input.n && input.x === 1 ? input.y : false',
      'input => !input.n && input.x === 1 && input.y',
    )).toBe(true);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.n > 0 && input.x === 1 ? input.y : false',
      'input => input.n > 0 && input.x === 1 && input.y',
    )).toBe(true);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => (input.a === 1 || input.b === 2) && input.x === 1 ? input.y : false',
      'input => (input.a === 1 || input.b === 2) && input.x === 1 && input.y',
    )).toBe(true);
  });

  it('rejects bitwise conditions whose numeric falsy result differs from false', () => {
    const cases = [
      [
        'input => input.n & input.x === 1 ? input.y : false',
        'input => input.n & input.x === 1 && input.y',
      ],
      [
        'input => input.a === 1 & input.b === 2 ? input.y : false',
        'input => input.a === 1 & input.b === 2 && input.y',
      ],
      [
        'input => input.a === 1 | input.b === 2 ? input.y : false',
        'input => input.a === 1 | input.b === 2 && input.y',
      ],
      [
        'input => !input.n & input.x === 1 ? input.y : false',
        'input => !input.n & input.x === 1 && input.y',
      ],
      [
        'input => (input.a === 1 & input.b === 2) ? input.y : false',
        'input => (input.a === 1 & input.b === 2) && input.y',
      ],
      [
        'input => !((input.a === 1 | input.b === 2)) ? input.y : false',
        'input => !((input.a === 1 | input.b === 2)) && input.y',
      ],
    ] as const;
    for (const [authored, runtime] of cases) {
      expect(applicationCallbackSourceMatchesRuntime(authored, runtime)).toBe(false);
    }
  });

  it('keeps parentheses around a folded side carrying a top-level alternative', () => {
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.a === 1 || input.b === 2 ? input.y : false',
      'input => (input.a === 1 || input.b === 2) && input.y',
    )).toBe(true);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.a === 1 || input.b === 2 ? input.y : false',
      'input => input.a === 1 || input.b === 2 && input.y',
    )).toBe(false);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.x === 1 ? input.a || input.b : false',
      'input => input.x === 1 && (input.a || input.b)',
    )).toBe(true);
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.x === 1 ? input.a || input.b : false',
      'input => input.x === 1 && input.a || input.b',
    )).toBe(false);
  });

  it('matches a comparison ternary whose string literal contains ternary-like text', () => {
    expect(applicationCallbackSourceMatchesRuntime(
      'input => input.s === "a?b" ? input.y : false',
      'input => input.s === "a?b" && input.y',
    )).toBe(true);
  });

  it('does not invoke a build-tool transform for already-valid runtime JavaScript', () => {
    expect(transpileApplicationCallbackExpression(
      'async input => ({ id: input.id })',
    )).toBe('async input => ({ id: input.id })');
  });

  it('erases authored TypeScript callback annotations on the authoring host', () => {
    const transpiled = transpileApplicationCallbackExpression(
      'async (input: { id: string }): Promise<string> => input.id',
    );
    expect(transpiled).toContain('async');
    expect(transpiled).toContain('input.id');
    expect(transpiled).not.toContain(': string');
    expect(() => Function(`return (${transpiled});`)).not.toThrow();
  });

  it('treats captured class members and constructor parameters as declarations', () => {
    const analysis = analyzeApplicationServerRouteSource(`
class DeliveryError extends Error {
  outcome;
  constructor(outcome, message, options) {
    super(message, options);
    this.name = 'DeliveryError';
    this.outcome = outcome;
  }
}
`);

    expect(unsupportedRouteFreeIdentifiers(analysis, new Set())).toEqual([]);
  });

  it('keeps local array/object destructuring and standard collection use inside the generated closure', () => {
    const source = `async ({ context, input }) => {
      const [followed, blocked, muted] = await Promise.all([load(input)]);
      const hidden = new Set([...blocked, ...muted].map(({ id }) => id));
      const counts = new Map(followed.map(({ id }) => [id, 1]));
      const weak = new WeakMap();
      const seen = new WeakSet();
      const authors = followed.map(({ id: accountId }) => accountId).filter((id) => !hidden.has(id));
      return context.read(authors, counts, weak, seen);
    }`;
    expect(unsupportedRouteFreeIdentifiers(analyzeApplicationServerRouteSource(source), new Set())).toEqual(['load']);
  });

  it('treats dynamic import as syntax rather than a captured identifier', () => {
    const source = `async request => {
      const runtime = await import('@archimancy/start-agentic/identity-runtime');
      return runtime.authenticateAgenticProfileRequest(request, 'dedicated');
    }`;
    expect(
      unsupportedRouteFreeIdentifiers(
        analyzeApplicationServerRouteSource(source),
        new Set(),
      ),
    ).toEqual([]);
  });

  it('keeps exact global symbol brands inside generated closures', () => {
    const source = `(candidate) => Reflect.get(
      candidate,
      Symbol.for('TypeKro.CelExpression'),
    ) === true`;
    expect(
      unsupportedRouteFreeIdentifiers(
        analyzeApplicationServerRouteSource(source),
        new Set(),
      ),
    ).toEqual([]);
  });

  it('keeps parameters of nested function declarations inside captured handle registrations', () => {
    const source = `const finalize = workflow(
      'review.finalize.v1',
      {},
      async function persistDecision(input, { receipt }) {
        return { id: input.id, receipt };
      },
    );`;

    expect(
      unsupportedRouteFreeIdentifiers(
        analyzeApplicationServerRouteSource(source),
        new Set(),
      ),
    ).toEqual(['workflow']);
  });

  it('captures typed transitive helpers whose function signatures contain object defaults', () => {
    const source = 'async (request) => authenticateWithHelpers(request)';
    const dependencies = applicationRouteSourceDependencies({
      id: 'identity', method: 'POST', path: '/IdentityProvider/authenticate',
      handlerSource: source,
      handlerSourceKind: 'source',
      handlerSourceLocation: {
        file: new URL('./fixtures/identity-provider-helpers.ts', import.meta.url).pathname,
        line: 6,
        column: 1,
      },
    }, ['authenticateWithHelpers'], new Set());

    expect(dependencies?.source).toContain('async function authenticateWithHelpers(request, options = {})');
    expect(dependencies?.source).toContain('async function fetchIdentity');
    expect(dependencies?.source).toContain('function normalizeIdentity');
    expect(dependencies?.source).toContain('AbortSignal.timeout');
    expect(dependencies?.source).not.toContain('IdentityOptions');
    expect(dependencies?.resolveDir).toBe(new URL('./fixtures', import.meta.url).pathname.replace(/\/$/, ''));
  });

  it('recovers later top-level helpers without promoting template or regex text', () => {
    const file = new URL(
      './fixtures/application-route-late-helper.ts',
      import.meta.url,
    ).pathname;
    const dependencies = applicationRouteSourceDependencies({
      id: 'late-helper',
      method: 'POST',
      path: '/late-helper',
      handlerSource: 'async input => routeCallback(input)',
      handlerSourceKind: 'source',
      handlerSourceLocation: { file, line: 6, column: 1 },
    }, ['routeCallback'], new Set());

    expect(dependencies?.source).toContain('function routeCallback');
    expect(dependencies?.source).toContain('function lateHelper');
    expect(dependencies?.source).not.toContain('function notARealHelper');
    expect(dependencies?.source).not.toContain('function alsoNotARealHelper');
  });

  it('captures later shared helpers for multiple direct named model views', () => {
    const file = new URL(
      '../../compiler/test/fixtures/callback-provenance/direct-views.ts',
      import.meta.url,
    ).pathname;
    // Preserve fixture names and declaration lines as literals so the
    // typecast: provenance regression uses each exact declaration-site literal.
    for (const [name, line] of [
      ['loadFirst', 8],
      ['loadSecond', 12],
    ] as const) {
      const source = `async function ${name}(input, context) {
        return normalizeViewResult(sharedProjection(${JSON.stringify(name)}, input, context));
      }`;
      const unsupported = unsupportedRouteFreeIdentifiers(
        analyzeApplicationServerRouteSource(source),
        new Set(),
      );
      const dependencies = applicationRouteSourceDependencies(
        {
          id: name,
          method: 'POST',
          path: '/view/run',
          handlerSource: source,
          handlerSourceKind: 'source',
          handlerSourceLocation: { file, line, column: 1 },
        },
        unsupported,
        new Set(),
      );
      expect(dependencies?.source).toContain('sharedProjection');
      expect(dependencies?.source).toContain('./shared.js');
      expect(dependencies?.source).toContain('function normalizeViewResult');
      expect(dependencies?.source).not.toContain('function templateImpostor');
      expect(dependencies?.source).not.toContain('function nestedImpostor');
    }
  });

  it('captures an immutable installer sibling and only its statically selected factory member', () => {
    const file = new URL(
      './fixtures/application-factory-callback-dependencies.ts',
      import.meta.url,
    ).pathname;
    const route = {
      id: 'project-record',
      method: 'POST' as const,
      path: '/stream/project-record',
      handlerSource: 'async function projectRecord(value) { return commitRecord(value); }',
      handlerSourceKind: 'source' as const,
      handlerSourceLocation: { file, line: 31, column: 3 },
    };
    const first = applicationRouteSourceDependencies(
      route,
      ['commitRecord'],
      new Set(['records']),
    );
    const second = applicationRouteSourceDependencies(
      route,
      ['commitRecord'],
      new Set(['records']),
    );

    expect(first).toEqual(second);
    expect(first?.source).toContain('function commitRecord');
    expect(first?.source).toContain('const coordinator = Object.freeze({');
    expect(first?.source).toContain('commit(value)');
    expect(first?.source).toContain('const store = {');
    expect(first?.source).toContain('function normalizeRecord');
    expect(first?.source).not.toContain('inspect()');
    expect(first?.source).not.toContain('input.unsafe');
    expect(first?.source).not.toContain('createRecordCoordinator');
  });

  it.each([
    ['projectDynamic', 38, /coordinator/],
    ['projectMutable', 50, /mutableHelper/],
    ['projectMutableCoordinator', 74, /coordinator/],
  ] as const)('fails closed for unsafe installer capture in %s', (name, line, expected) => {
    const file = new URL(
      './fixtures/application-factory-callback-dependencies.ts',
      import.meta.url,
    ).pathname;
    expect(() => applicationRouteSourceDependencies({
      id: name,
      method: 'POST',
      path: `/stream/${name}`,
      handlerSource: name === 'projectDynamic'
        ? 'async function projectDynamic(value) { return Reflect.get(coordinator, value.action)(value); }'
        : name === 'projectMutable'
          ? 'async function projectMutable(value) { return mutableHelper(value); }'
          : 'async function projectMutableCoordinator(value) { return coordinator.commit(value); }',
      handlerSourceKind: 'source',
      handlerSourceLocation: { file, line, column: 3 },
    }, name === 'projectMutable' ? ['mutableHelper'] : ['coordinator'], new Set()))
      .toThrow(expected);
  });

  it.each([
    ['projectBareThis', 'bare', 110],
    ['projectAliasedThis', 'alias', 113],
    ['projectNestedThis', 'nested', 116],
    ['projectPropertyThis', 'property', 119],
    ['projectComputedThis', 'computed', 122],
  ] as const)('fails closed for executable this capture in %s', (name, member, line) => {
    const file = new URL(
      './fixtures/application-factory-callback-dependencies.ts',
      import.meta.url,
    ).pathname;
    expect(() => applicationRouteSourceDependencies({
      id: name,
      method: 'POST',
      path: `/stream/${name}`,
      handlerSource: `async function ${name}(value) { return coordinator.${member}(value); }`,
      handlerSourceKind: 'source',
      handlerSourceLocation: { file, line, column: 3 },
    }, ['coordinator'], new Set())).toThrow(/coordinator/);
  });

  it('preserves the frozen factory-result boundary in emitted dependencies', () => {
    const file = new URL(
      './fixtures/application-factory-callback-dependencies.ts',
      import.meta.url,
    ).pathname;
    const dependencies = applicationRouteSourceDependencies({
      id: 'project-frozen-mutation',
      method: 'POST',
      path: '/stream/project-frozen-mutation',
      handlerSource: 'async function projectFrozenMutation(value) { coordinator.commit = () => value; return coordinator.commit(value); }',
      handlerSourceKind: 'source',
      handlerSourceLocation: { file, line: 142, column: 3 },
    }, ['coordinator'], new Set(['records']));

    expect(dependencies?.source).toContain('const coordinator = Object.freeze({');
  });

  it('fails closed when a callback name has ambiguous lexical declarations', () => {
    const file = new URL(
      './fixtures/application-ambiguous-factory-callback.ts',
      import.meta.url,
    ).pathname;
    expect(() => applicationRouteSourceDependencies({
      id: 'ambiguous-project-record',
      method: 'POST',
      path: '/stream/ambiguous-project-record',
      handlerSource: 'async function projectRecord() { return first; }',
      handlerSourceKind: 'source',
      handlerSourceLocation: { file, line: 3, column: 3 },
    }, ['first'], new Set())).toThrow(/first/);
  });

  it('keeps direct workflow and signal handles executable without attributing child effects to orchestration', () => {
    const dependencies = applicationRouteSourceDependencies({
      id: 'review',
      method: 'POST',
      path: '/workflow/review',
      handlerSource: 'async input => workflowCallback(input)',
      handlerSourceKind: 'source',
      handlerSourceLocation: {
        file: new URL(
          './fixtures/application-workflow-helper-dependencies.ts',
          import.meta.url,
        ).pathname,
        line: 27,
        column: 1,
      },
    }, ['workflowCallback'], new Set());

    expect(dependencies?.source).toContain('const Review = workflow.signal');
    expect(dependencies?.source).toContain('const persist = workflow(');
    expect(dependencies?.source).toContain('toISOString()');
    expect(dependencies?.analysisSource).toContain('async function coordinate');
    expect(dependencies?.analysisSource).not.toContain('toISOString()');
    expect(dependencies?.analysisSource).not.toContain('database');
  });

  it('preserves a maintained module provider prerequisite independent of its local name', () => {
    const dependencies = applicationRouteSourceDependencies({
      id: 'billing-usage',
      method: 'POST',
      path: '/billing/usage',
      handlerSource: 'async input => Billing.reportUsage(input)',
      handlerSourceKind: 'source',
      handlerSourceLocation: {
        file: new URL(
          './fixtures/application-module-prerequisites.ts',
          import.meta.url,
        ).pathname,
        line: 6,
        column: 1,
      },
    }, ['Billing'], new Set());

    expect(dependencies?.source).toMatch(
      /import \{ providers \} from ['"]\.\/application-provider-profile['"]/,
    );
    expect(dependencies?.source).toContain(
      'const primaryStore = providers.database',
    );
    expect(dependencies?.source).toContain(
      'const Billing = application.include(billing)',
    );
  });

  it('replays only the exhaustive profile setup required by an injected provider operation', () => {
    const dependencies = applicationRouteSourceDependencies({
      id: 'provider-operation',
      method: 'POST',
      path: '/provider/acquire',
      handlerSource: 'async input => acquire(input)',
      handlerSourceKind: 'source',
      handlerSourceLocation: {
        file: new URL(
          './fixtures/application-provider-callback-dependencies.ts',
          import.meta.url,
        ).pathname,
        line: 74,
        column: 1,
      },
    }, ['acquire'], new Set(), [
      'provider.primary-provider.v1alpha1.active',
    ]);

    const source = dependencies?.source ?? '';
    expect(source).toMatch(
      /const deployment = application\.profile\(application\.installation\.spec, ['"]profile['"]\)/,
    );
    expect(source).toContain('.provide(PrimaryProvider)');
    expect(source).toMatch(/primaryImplementation\(['"]dedicated['"]\)/);
    expect(source).toContain('const primary = application.inject(PrimaryProvider)');
    expect(source.indexOf('.provide(PrimaryProvider)')).toBeLessThan(
      source.indexOf('application.inject(PrimaryProvider)'),
    );
    expect(source).not.toContain('.provide(SecondaryProvider)');
    expect(source).not.toContain('secondary-dedicated');
  });

  it('extracts function-valued properties nested inside registrar options', () => {
    const extracted = sourceRegistrar.register({
      deployment: {
        authenticate: async (request: Request) => ({ principal: request.headers.get('x-principal') }),
      },
    });

    expect(extracted?.source).toMatch(/async\s*\(request\)\s*=>/);
    expect(extracted?.source).toMatch(/request\.headers\.get\(['"]x-principal['"]\)/);
    expect(extracted?.location.file).toBe(import.meta.filename);
  });

  it('extracts authorization from an aliased app.http post registrar', () => {
    const extracted = aliasedHttpRegistrar.post(
      'minimal',
      '/minimal',
      { authorize: (_request: unknown, context: { readonly allowed: boolean }) => context.allowed },
      async () => ({ ok: true }),
    );

    expect(extracted?.source).toContain('context.allowed');
    expect(extracted?.location.file).toBe(import.meta.filename);
  });

  it('extracts the fourth-argument handler from an unqualified function-native registrar', () => {
    const extracted = workflowSource(
      'timeline.rebuild.v1',
      {},
      { retries: 3 },
      async ({ generation }: { generation: string }) => ({ generation }),
    );

    expect(extracted?.source).toMatch(/async\s*\(\{ generation \}\)\s*=>/);
    expect(extracted?.source).toContain('({ generation })');
    expect(extracted?.location.file).toBe(import.meta.filename);
  });

  it('matches Vite SSR import wrappers to the exact authored imported export', () => {
    const authored = 'async input => HomeTimeline.rebuild(input)';
    const runtime = 'async input => __vite_ssr_import_2__.HomeTimeline.rebuild(input)';

    expect(applicationCallbackSourceMatchesRuntime(authored, runtime)).toBe(true);
    expect(applicationCallbackSourceMatchesRuntime(
      authored,
      'async input => __vite_ssr_import_2__.OtherTimeline.rebuild(input)',
    )).toBe(false);
  });

  it('normalizes Vite SSR import wrappers before closure discovery', () => {
    const analysis = analyzeApplicationServerRouteSource(
      'async () => __vite_ssr_import_7__.ArtifactObjects.head("source")',
    );
    expect(analysis.freeIdentifiers).toContain('ArtifactObjects');
    expect(analysis.freeIdentifiers).not.toContain('__vite_ssr_import_7__');
    expect(analysis.memberCalls).toContainEqual({
      objectName: 'ArtifactObjects',
      methodName: 'head',
    });
  });

  it('recovers authored aliases from Vite SSR named-import wrappers', () => {
    void AliasedSerializeCallback;
    expect(applicationCallbackSourceMatchesRuntime(
      'async input => AliasedSerializeCallback(input)',
      'async input => __vite_ssr_import_9__.serializeApplicationCallback(input)',
      import.meta.filename,
    )).toBe(true);
  });

  it('does not persist compiler discovery scratch paths as callback provenance', () => {
    const callback = async (input: string) => input;
    Object.defineProperty(
      callback,
      Symbol.for('archimancy.applicationCallbackSource'),
      {
        value: {
          file: 'file:///workspace/.archimancy-tmp/discovery-42-1234/entrypoint.mjs?archimancy=5678',
          line: 10,
          column: 4,
          source: 'async input => input',
        },
      },
    );

    const serialized = AliasedSerializeCallback({
      registrar: 'IdentityProvider',
      argumentIndex: 0,
      property: 'authenticate',
      label: 'temporary discovery callback',
      callback,
    });
    expect(serialized.location).toBeUndefined();
    expect(serialized.source).toContain('async');
  });
});

it('omits all compiler discovery layouts while preserving authored callback locations', () => {
  const capture = (file: string, generated = false) => {
    const callback = async () => undefined;
    Object.defineProperty(callback, Symbol.for('archimancy.applicationCallbackSource'), { value: {
      file, line: 1, column: 2, source: Function.prototype.toString.call(callback),
      ...(generated ? { generated: true } : {}),
    } });
    return AliasedSerializeCallback({ registrar: 'IdentityProvider', argumentIndex: 0, property: 'authenticate',
      label: 'Neutral stable capture', callback, extractCallsite: false });
  };
  const legacy = 'file:///neutral/.archimancy-tmp/discovery-a/entrypoint.mjs?archimancy=1';
  for (const generated of [false, true]) {
    const first = capture(legacy, generated);
    for (const file of [
      'file:///neutral/.archimancy-tmp/isolated-discovery-b/discovery-c/entrypoint.mjs?archimancy=2',
      '/neutral/src/.archimancy-tmp-discovery-Ab12Cd/entrypoint.mjs',
      'file:///neutral/src/.archimancy-tmp-discovery-9Zn8Lg/entrypoint.mjs?archimancy=3',
    ]) {
      expect(capture(file, generated)).toEqual(first);
      expect(capture(file, generated).location).toBeUndefined();
    }
  }
  for (const file of [
    '/neutral/providers/identity.ts',
    '/neutral/src/entrypoint.mjs',
    '/neutral/src/.archimancy-tmp-discovery-Ab12Cd/handler.mjs',
    '/neutral/src/.archimancy-tmp-discovery-Ab12Cd/entrypoint.ts',
    '/neutral/src/.archimancy-tmp-discovery-Ab12C/entrypoint.mjs',
    '/neutral/src/.archimancy-tmp-discovery-Ab12Cd7/entrypoint.mjs',
  ]) expect(capture(file).location).toEqual({ file, line: 1, column: 2 });
});

// A maintained Archimancy package installed in node_modules declares provider constructors on an
// application's behalf. A host that loads it untransformed (a consumer's plain test run) must still
// find the declaring callsite, while other installed dependencies stay untrusted.
it('reads callback callsites in installed maintained packages but not in other dependencies', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-installed-callsite-'));
  try {
    const declaring = (helper: string) => `export function declare(defineApplicationProviderRuntime) {
  return defineApplicationProviderRuntime('token', { construct: () => ${helper}() });
}
export function ${helper}() { return {}; }
`;
    const extract = () => extractApplicationCallObjectFunctionSource('defineApplicationProviderRuntime', 1, 'construct');
    const sources: Record<string, string | undefined> = {};
    for (const [owner, helper] of [['@archimancy/neutral-provider', 'createMaintainedRuntime'], ['neutral-dependency', 'createDependencyRuntime']] as const) {
      const directory = join(root, 'node_modules', owner);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, 'index.mjs'), declaring(helper));
      // static-import-exception: this test writes the module at an installed-package path. typecast: it exports exactly this declare function.
      const installed = await import(pathToFileURL(join(directory, 'index.mjs')).href) as { declare(define: typeof extract): ReturnType<typeof extract> };
      sources[owner] = installed.declare(extract)?.source;
    }
    expect(sources['@archimancy/neutral-provider']).toBe('() => createMaintainedRuntime()');
    expect(sources['neutral-dependency'] ?? '').not.toContain('createDependencyRuntime');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe('free-identifier extraction across ternary consequents, switch cases, and nested helper closures', () => {
  it('captures identifiers immediately before ":" in ternary consequents and switch cases while skipping object keys and labels', () => {
    const ternary = analyzeApplicationServerRouteSource('key => now() + (key ? hour : 60_000)');
    expect(ternary.freeIdentifiers).toContain('hour');
    expect(ternary.freeIdentifiers).toContain('now');
    expect(ternary.freeIdentifiers).not.toContain('key');

    const nestedTernary = analyzeApplicationServerRouteSource('(a, b) => a ? +unitMs : b ? -fallbackMs : 0');
    expect(nestedTernary.freeIdentifiers).toContain('unitMs');
    expect(nestedTernary.freeIdentifiers).toContain('fallbackMs');

    const switchCase = analyzeApplicationServerRouteSource('code => { switch (code) { case EXPECTED_CODE: return true; default: return false; } }');
    expect(switchCase.freeIdentifiers).toContain('EXPECTED_CODE');
    expect(switchCase.freeIdentifiers).not.toContain('code');

    const objectAndLabel = analyzeApplicationServerRouteSource('value => { loop: for (const item of [value]) { if (!item) break loop; return { hour: item, [DYNAMIC_KEY]: item }; } }');
    expect(objectAndLabel.freeIdentifiers).not.toContain('hour');
    expect(objectAndLabel.freeIdentifiers).not.toContain('loop');
    expect(objectAndLabel.freeIdentifiers).toContain('DYNAMIC_KEY');
  });

  it('extracts module-level constants referenced inside nested helper ternary consequents without dropping them', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'archimancy-ternary-closure-'));
    try {
      const modulePath = join(directory, 'cache-helper.ts');
      const moduleSource = `
const hour = 3_600_000;
const fallbackMs = 60_000;

function computeDeadline(now: () => number, present: boolean): number {
  return Promise.resolve(present).then((hasKey) => now() + (hasKey ? hour : fallbackMs)) as unknown as number;
}

export function createLookup() {
  return (present: boolean) => computeDeadline(() => 1_000, present);
}
`;
      await writeFile(modulePath, moduleSource);
      const deps = applicationRouteSourceDependencies(
        {
          id: 'neutral-ternary-closure',
          method: 'POST',
          path: '/neutral/ternary',
          handlerSource: '() => createLookup()',
          handlerSourceKind: 'source',
          handlerSourceLocation: { file: modulePath, line: 10, column: 1 },
        },
        ['createLookup'],
        new Set(),
      );
      expect(deps?.source).toContain('const hour = 3_600_000');
      expect(deps?.source).toContain('const fallbackMs = 60_000');
      expect(deps?.source).toContain('computeDeadline');
      // Execute the extracted dependency closure cleanly in isolation.
      const compiledFactory = new Function(`${deps?.source.replace(/\bexport\s+/gu, '')}\nreturn createLookup();`);
      const lookup: unknown = compiledFactory();
      if (typeof lookup !== 'function') throw new Error('Expected compiled lookup function.');
      await expect(lookup(true)).resolves.toBe(3_601_000);
      await expect(lookup(false)).resolves.toBe(61_000);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
