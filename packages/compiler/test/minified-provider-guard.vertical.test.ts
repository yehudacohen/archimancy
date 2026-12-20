import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { expect, it } from 'vitest';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { handlerSourceMetadataPlugin, instrumentApplicationCallbackRegistrations } from '../src/pipeline/entrypoint-handler-instrumentation.js';
import { generatedCallbackFactoryModule } from '../src/application-callback-module.js';

const externalDependencies: Plugin = { name: 'neutral-owned-dependency-resolution', setup(context) {
  context.onResolve({ filter: /^[A-Za-z@]/ }, async args => {
    if (args.path.startsWith('@archimancy/') || args.path.startsWith('node:') || args.pluginData === 'neutral-external-resolution') return undefined;
    const resolved = await context.resolve(args.path, { resolveDir: args.resolveDir, kind: args.kind, pluginData: 'neutral-external-resolution' });
    if (resolved.errors.length) return { errors: resolved.errors };
    return { path: resolved.path, external: true };
  });
} };

it.each([undefined, 160])('preserves the real imported guard closure with bundle line limit %s', async (lineLimit) => {
  const entrypoint = new URL('./fixtures/minified-provider-guard.ts', import.meta.url).pathname;
  const output = await mkdtemp(join(tmpdir(), 'neutral-minified-guard-'));
  try {
    const bundled = join(output, 'application.mjs');
    await build({ entryPoints: [entrypoint], outfile: bundled, bundle: true, platform: 'node', format: 'esm',
      minify: true, keepNames: true, ...(lineLimit === undefined ? {} : { lineLimit }), nodePaths: [...generatedRuntimeNodePaths()],
      banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
      plugins: [handlerSourceMetadataPlugin(entrypoint, { includeMaintainedPackages: false }), archimancyWorkspaceSourcePlugin(), externalDependencies] });
    // static-import-exception: Execute the newly emitted/minified module at its per-test temporary path.
    const runtime = await import(pathToFileURL(bundled).href);
    const plan = runtime.createPlan();
    const validator = plan.implementations[0]?.privateRuntime?.validate;
    expect(validator?.source).toBe('IdentityProvider.accepts');
    expect(validator?.unresolved).toBeUndefined();
    expect(validator?.dependencies?.source).toContain('IdentityProvider');
    const file = join(output, 'validator.generated.ts');
    await writeFile(file, generatedCallbackFactoryModule({ source: validator.source, dependencies: validator.dependencies,
      injectedIdentifiers: [], exportName: 'createValidator' }));
    const validatorBundle = join(output, 'validator.mjs');
    await build({ entryPoints: [file], outfile: validatorBundle, bundle: true, platform: 'node', format: 'esm',
      minify: true, ...(lineLimit === undefined ? {} : { lineLimit }), nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin(), externalDependencies],
      banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" } });
    // static-import-exception: The validator bundle is generated at runtime to test its actual lexical closure.
    const emitted = await import(pathToFileURL(validatorBundle).href);
    const accepts = emitted.createValidator();
    expect(accepts({ kind: 'identity-provider', authenticate: async () => undefined })).toBe(true);
    expect(accepts({ kind: 'identity-provider' })).toBe(false);
    expect(accepts(null)).toBe(false);
  } finally { await rm(output, { recursive: true, force: true }); }
}, 120_000);

it('does not preserve a mutable or shadowed accepts reference as an imported guard', async () => {
  const prefix = "import { defineApplicationProviderRuntime, IdentityProvider } from '@archimancy/archimancy';";
  for (const body of [
    "function factory(IdentityProvider) { const validate = IdentityProvider.accepts; return defineApplicationProviderRuntime(IdentityProvider, { validate, construct: async () => ({}) }); }",
    "function factory() { let validate = IdentityProvider.accepts; return defineApplicationProviderRuntime(IdentityProvider, { validate, construct: async () => ({}) }); }",
    "function factory() { const P = IdentityProvider; const validate = P.accepts; return defineApplicationProviderRuntime(P, { validate, construct: async () => ({}) }); }",
    "function factory() { try {} catch (IdentityProvider) { const validate = IdentityProvider.accepts; defineApplicationProviderRuntime(IdentityProvider, { validate, construct: async () => ({}) }); } }",
    "function factory(values) { for (const IdentityProvider of values) { const validate = IdentityProvider.accepts; defineApplicationProviderRuntime(IdentityProvider, { validate, construct: async () => ({}) }); } }",
    "function factory() { enum IdentityProvider { accepts } const validate = IdentityProvider.accepts; defineApplicationProviderRuntime(IdentityProvider, { validate, construct: async () => ({}) }); }",
    "namespace Local { namespace IdentityProvider { export const accepts = () => true; } const validate = IdentityProvider.accepts; defineApplicationProviderRuntime(IdentityProvider, { validate, construct: async () => ({}) }); }",
  ]) {
    const source = instrumentApplicationCallbackRegistrations(prefix + body, '/workspace/neutral-guard.ts');
    expect(source).toContain('archimancy.applicationCallbackSource');
    expect(source).toContain('property: "validate"');
    expect(source).not.toContain('source: "IdentityProvider.accepts"');
  }
});
