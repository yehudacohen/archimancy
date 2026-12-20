import { resolve } from 'node:path';
import { transformSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { serializeApplicationCallback } from '../../archimancy/src/application-callback.js';
import {
  instrumentApplicationCallbackRegistrations,
  instrumentApplicationRuntimeModule,
} from '../src/pipeline/entrypoint-handler-instrumentation.js';

type Guard = (...args: never[]) => unknown;
interface Token { readonly accepts: Guard }

const definingSource = `
function acceptsNeutral(candidate: unknown): candidate is { kind: 'neutral' } {
  if (!candidate || typeof candidate !== 'object') { return false; }
  if (Reflect.get(candidate, 'kind') === 'neutral') { return true; }
  return false;
}
const Token = makeToken({ interface: 'Neutral', version: 'v1alpha1', accepts: acceptsNeutral });
privateRuntime(Token, { construct: async () => ({ kind: 'neutral' }), validate: Token.accepts });
`;

// Execute only a pure compiler-transform fixture. These stubs observe the
// function identity passed by emitted code; they admit no application graph.
function capture(source: string, minify: boolean) {
  const captures: Guard[] = [];
  const tokens: Token[] = [];
  const module = source.replace(/^import[^\n]+;$/gmu, '');
  const executable = transformSync(module, {
    loader: 'ts', target: 'node22', format: 'cjs',
    minifySyntax: minify, minifyWhitespace: minify, minifyIdentifiers: false,
  }).code;
  Function('makeToken', 'privateRuntime', executable)(
    (token: Token) => { tokens.push(token); return token; },
    (token: Token, options: { readonly validate: Guard }) => {
      expect(options.validate).toBe(token.accepts);
      captures.push(options.validate);
    },
  );
  expect(captures).toHaveLength(1);
  const callback = captures[0];
  if (!callback) throw new Error('Missing transformed nominal validator');
  return {
    runtimeSource: Function.prototype.toString.call(callback),
    serialized: serializeApplicationCallback({
      registrar: 'defineApplicationProviderRuntime', argumentIndex: 1,
      property: 'validate', label: 'neutral nominal validator', callback,
    }),
    tokens,
  };
}

describe('provider nominal guard defining-source capture', () => {
  it('retains defining provenance across source/dist optimizer text and later property access', () => {
    const file = '/workspace/src/neutral-token.ts';
    const instrumented = instrumentApplicationCallbackRegistrations(`
import { defineApplicationProvider as makeToken, defineApplicationProviderRuntime as privateRuntime } from '@archimancy/archimancy';
${definingSource}`, file, false);
    const source = capture(instrumented, false);
    const dist = capture(instrumented, true);
    expect(source.runtimeSource).not.toBe(dist.runtimeSource);
    expect(source.serialized).toEqual(dist.serialized);
    expect(source.serialized.source).toContain('function acceptsNeutral');
    expect(source.serialized.source).not.toContain('Token.accepts');
    expect(source.serialized.location?.file).toBe(file);
    expect(source.serialized.location?.line).toBe(4);
    expect(source.serialized.unresolved).toBeUndefined();
  });

  it('captures only the maintained factory owner and leaves optional forwarding alone', () => {
    const file = resolve('packages/archimancy/src/application-providers.ts');
    const source = `
import { applicationQualifiableProviderToken as makeToken } from './application-provider-qualification.js';
import { defineApplicationProviderRuntime as privateRuntime } from '@archimancy/archimancy';
${definingSource}
function forward(options) { return makeToken({ accepts: options.accepts }); }
forward({});
`;
    const instrumented = instrumentApplicationRuntimeModule(
      resolve('packages/server/test/fixtures/local-native-api-nested-identity-app.ts'),
      file, source,
    );
    expect(instrumented).toContain('registrar: "applicationQualifiableProviderToken"');
    expect(instrumented).toContain('source: "(function acceptsNeutral');
    const first = capture(instrumented, false);
    const second = capture(instrumented, true);
    expect(first.serialized).toEqual(second.serialized);
    expect(first.serialized.location?.file).toBe(file);
    expect(first.tokens.at(-1)?.accepts).toBeUndefined();
    // The explicit application-only bundle mode remains unchanged. Discovery
    // invokes the plugin with default options in both worker and parent paths.
    const privateOnly = instrumentApplicationRuntimeModule(
      resolve('packages/server/test/fixtures/local-native-api-nested-identity-app.ts'),
      file, source, { includeMaintainedPackages: false },
    );
    expect(privateOnly).toContain('registrar: "defineApplicationProviderRuntime"');
    expect(privateOnly).not.toContain('registrar: "applicationQualifiableProviderToken"');
  });

  it('captures an actual token method guard without using a synthetic AST position', () => {
    const file = '/workspace/src/method-token.ts';
    const instrumented = instrumentApplicationCallbackRegistrations(`
import { defineApplicationProvider as makeToken, defineApplicationProviderRuntime as privateRuntime } from '@archimancy/archimancy';
const Token = makeToken({ interface: 'Neutral', version: 'v1alpha1', accepts(value: unknown) { return Boolean(value); } });
privateRuntime(Token, { construct: async () => ({ kind: 'neutral' }), validate: Token.accepts });`, file, false);
    const source = capture(instrumented, false), dist = capture(instrumented, true);
    expect(source.serialized).toEqual(dist.serialized);
    expect(source.serialized.source).toMatch(/^\(function\s*\(value\)/u);
    expect(source.serialized.source).toContain('return Boolean(value)');
    expect(source.serialized.location?.file).toBe(file);
  });

  it('does not recognize local or foreign lookalike token factories', () => {
    for (const prefix of [
      'function makeToken(options) { return options; }',
      "import { defineApplicationProvider as makeToken } from '@neutral/provider';",
      "import { applicationQualifiableProviderToken as makeToken } from './application-provider-qualification.js';",
    ]) {
      const instrumented = instrumentApplicationCallbackRegistrations(
        `${prefix}\nfunction guard(value) { return Boolean(value); }\nmakeToken({ accepts: guard });`,
        '/workspace/src/foreign.ts', false,
      );
      expect(instrumented).not.toContain('archimancy.applicationCallbackSource');
    }
  });
});
