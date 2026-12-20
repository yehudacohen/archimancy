import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { app, applicationGraphFor, defineApplicationProvider, defineApplicationProviderRuntime } from '@archimancy/archimancy';
import { type } from 'arktype';
import { expect, it } from 'vitest';
import { inspectApplicationCallbackDependencyPreparation, verifyApplicationCallbackDependencyPreparation } from '../src/application-route-source.js';

function withSource(source: string, check: (file: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'neutral-runtime-intrinsics-'));
  try { const file = join(root, 'source.ts'); writeFileSync(file, source); check(file); }
  finally { rmSync(root, { recursive: true, force: true }); }
}
function resolve(source: string, file: string) {
  const result = inspectApplicationCallbackDependencyPreparation(source, file);
  if (result.kind !== 'resolved') throw new Error('NEUTRAL_CLOSURE_NOT_RESOLVED');
  return result.dependencies;
}

it('registers an ordinary public workflow using structuredClone without executing it', () => {
  const application = app('neutral-intrinsic-workflow');
  application.workflow('neutral.clone.v1', {
    input: type({ value: 'string' }), output: type({ value: 'string' }),
  }, async value => structuredClone(value));
  expect(applicationGraphFor(application.composition)?.nodes.some(node => node.name === 'neutral.clone.v1')).toBe(true);
});

it('registers a public provider constructor containing TypeError without running the constructor', () => {
  const accepts = (value: unknown): value is { readonly value: string } => typeof value === 'object' && value !== null && 'value' in value;
  const Provider = defineApplicationProvider<{ readonly value: string }>({
    interface: 'NeutralIntrinsic', version: 'v1',
    accepts,
  });
  expect(() => defineApplicationProviderRuntime(Provider, {
    implementation: 'neutral', parameters: {},
    validate: accepts,
    construct: async () => { throw new TypeError('CONSTRUCTOR_MUST_NOT_RUN'); },
  })).not.toThrow();
});

it('materializes the closed builtin family through exact source dependencies and reproof', () => {
  withSource('throw Error("MODULE_MUST_NOT_RUN");', file => {
    for (const name of ['structuredClone', 'TypeError', 'RangeError', 'EvalError', 'ReferenceError', 'SyntaxError', 'URIError', 'AggregateError']) {
      const source = name === 'structuredClone' ? '(value) => structuredClone(value)' : `() => new ${name}([])`;
      const dependencies = resolve(source, file);
      expect(dependencies.source).toBe(`const ${name} = globalThis.${name};`);
      expect(verifyApplicationCallbackDependencyPreparation({ source, location: { file, line: 1, column: 1 }, dependencies })).toEqual(dependencies);
    }
    const source = '(value) => structuredClone(value)';
    const dependencies = resolve(source, file);
    const clone = runInNewContext(`${dependencies.source}; (${source})({ nested: ['before'] })`, { structuredClone });
    expect(clone).toEqual({ nested: ['before'] });
    writeFileSync(file, 'const structuredClone = (value) => ({ changed: value });');
    expect(verifyApplicationCallbackDependencyPreparation({ source, location: { file, line: 1, column: 1 }, dependencies })).toBeUndefined();
  });
});

it('keeps authored declarations and imports with builtin names instead of the runtime global', () => {
  for (const name of ['structuredClone', 'TypeError']) {
    withSource(`const ${name} = (value) => ({ authored: value });`, file => {
      const source = `(value) => ${name}(value)`;
      const dependencies = resolve(source, file);
      expect(dependencies.source).not.toContain('globalThis');
      expect(runInNewContext(`${dependencies.source}; (${source})(7)`)).toEqual({ authored: 7 });
    });
    withSource(`import { helper as ${name} } from './neutral-helper.js';`, file => {
      expect(resolve(`(value) => ${name}(value)`, file).source).toContain(`helper as ${name}`);
      expect(resolve(`(value) => ${name}(value)`, file).source).not.toContain('globalThis');
    });
  }
});

it('does not guess a global through unsupported lexical shadows or a shadowed globalThis', () => {
  for (const source of [
    'function factory(structuredClone) { function callback(value) { return structuredClone(value); } }',
    'function factory() { let structuredClone = replacement; function callback(value) { return structuredClone(value); } }',
    'const globalThis = {};',
    'function factory({ structuredClone }) { return structuredClone; }',
    'try {} catch ({ structuredClone }) {}',
    'import globalThis from "./neutral-global.js";',
  ]) withSource(source, file => {
    expect(inspectApplicationCallbackDependencyPreparation('function callback(value) { return structuredClone(value); }', file).kind).toBe('unresolved');
  });
});

it('resolves nested builtin uses but preserves unknown-capture refusal and forged-proof rejection', () => {
  withSource('function helper(value) { return structuredClone(value); }', file => {
    const source = '(value) => helper(value)', dependencies = resolve(source, file);
    expect(dependencies.source).toContain('globalThis.structuredClone');
    expect(inspectApplicationCallbackDependencyPreparation('(value) => unknownClone(value)', file).kind).toBe('unresolved');
    expect(() => verifyApplicationCallbackDependencyPreparation({ source, location: { file, line: 1, column: 1 }, dependencies: {
      ...dependencies, source: 'const helper = (value) => value;',
    } })).toThrow('APPLICATION_CALLBACK_DEPENDENCY_PREPARATION_INVALID');
  });
});

it('does not confuse object keys or source text with actual lexical shadows', () => {
  withSource('const record = { structuredClone: 1, globalThis: 2 }; const text = "const globalThis = {};";', file => {
    expect(resolve('(value) => structuredClone(value)', file).source).toContain('globalThis.structuredClone');
  });
});
