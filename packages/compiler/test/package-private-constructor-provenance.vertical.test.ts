import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { expect, it } from 'vitest';
import { generatedCallbackFactoryModule } from '../src/application-callback-module.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { handlerSourceMetadataPlugin, instrumentApplicationRuntimeModule } from '../src/pipeline/entrypoint-handler-instrumentation.js';

const dependencies: Plugin = { name: 'neutral-package-dependency-resolution', setup(context) {
  context.onResolve({ filter: /^[A-Za-z@]/ }, async args => {
    if (args.path.startsWith('@archimancy/') || args.path.startsWith('node:') || args.pluginData === 'neutral-external-resolution') return undefined;
    const resolved = await context.resolve(args.path, { resolveDir: args.resolveDir, kind: args.kind, pluginData: 'neutral-external-resolution' });
    if (resolved.errors.length) return { errors: resolved.errors };
    return { path: resolved.path, external: true };
  });
} };

it('preserves a genuine reusable-package constructor across discovery and actual minified runtime re-registration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-package-private-constructor-'));
  try {
    for (const name of ['application', 'provider', 'policy']) {
      await mkdir(join(root, name));
      await writeFile(join(root, name, 'package.json'), JSON.stringify({ name: '@neutral/' + name, version: '1.0.0', type: 'module' }));
    }
    const entrypoint = join(root, 'application', 'entry.ts');
    await writeFile(join(root, 'policy', 'helper.ts'), `export function hydrateNeutralPolicy(value: string) { return value + '-ready'; }`);
    await writeFile(join(root, 'provider', 'provider.ts'), `
import { defineApplicationProviderRuntime, defineApplicationCapabilityImplementation, IdentityProvider, type ApplicationIdentityProvider, type ApplicationIdentityAuthenticationResult } from '@archimancy/archimancy';
import { hydrateNeutralPolicy } from '../policy/helper.js';
function createNeutralIdentity(policy: string): ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult> {
  return { kind: 'identity-provider', authenticationMode: 'provider-evidence', authenticate: async () => undefined,
    authenticateOptional: async () => undefined, handle: async () => new Response(policy), ready: async () => {} };
}
async function constructNeutralIdentity(): Promise<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>> { return createNeutralIdentity(hydrateNeutralPolicy('neutral')); }
const accepts = IdentityProvider.accepts;
if (!accepts) throw new Error('Missing neutral identity guard');
const value = defineApplicationProviderRuntime(IdentityProvider, {
  implementation: 'neutral-package-identity', validate: accepts, construct: constructNeutralIdentity,
});
export const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
  provider: { package: '@neutral/provider', export: 'identity', version: '1.0.0' }, configuration: { kind: 'neutral-package-identity' },
  runtimeAdapter: '@neutral/provider', readiness: 'neutral.identity.ready.v1', migration: 'neutral.identity.migration.v1', lifecycle: 'external', maturity: 'beta', value,
});`);
    await writeFile(entrypoint, `import { app, IdentityProvider } from '@archimancy/archimancy';
import { identity } from '../provider/provider.js';
export function createPlan() { const application = app('neutral-package-private-runtime');
  application.profile('local', profile => profile.provide(IdentityProvider, identity)); return application.implementationPlan('local'); }`);
    const bundle = async (name: string, runtime: boolean) => {
      const file = join(root, name + '.mjs');
      await build({ entryPoints: [entrypoint], outfile: file, bundle: true, platform: 'node', format: 'esm', minify: true, keepNames: true,
        nodePaths: [...generatedRuntimeNodePaths()], banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
        plugins: [handlerSourceMetadataPlugin(entrypoint, runtime ? { includeMaintainedPackages: false } : {}), archimancyWorkspaceSourcePlugin(), dependencies] });
      // static-import-exception: Execute each actual newly emitted discovery/runtime bundle.
      return import(pathToFileURL(file).href);
    };
    const discovery = await bundle('discovery', false);
    const discovered = discovery.createPlan();
    expect(discovered.implementations[0]?.privateRuntime?.construct?.unresolved).toBeUndefined();
    const runtime = await bundle('runtime', true);
    const admitted = runtime.createPlan();
    const construct = admitted.implementations[0]?.privateRuntime?.construct;
    if (!construct?.source) throw new Error('Missing genuine package constructor source');
    expect(construct.unresolved).toBeUndefined();
    expect(construct.dependencies?.source).toContain('createNeutralIdentity');
    expect(construct.dependencies?.source).toContain('hydrateNeutralPolicy');
    const factory = join(root, 'provider', 'constructor.generated.ts');
    await writeFile(factory, generatedCallbackFactoryModule({ source: construct.source, dependencies: construct.dependencies,
      injectedIdentifiers: [], exportName: 'createConstructor' }));
    const factoryBundle = join(root, 'constructor.mjs');
    await build({ entryPoints: [factory], outfile: factoryBundle, bundle: true, platform: 'node', format: 'esm', minify: true,
      nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin(), dependencies] });
    // static-import-exception: Execute the real emitted constructor factory and its complete helper closure.
    const emitted = await import(pathToFileURL(factoryBundle).href);
    const value = await emitted.createConstructor()();
    expect(value.kind).toBe('identity-provider');
    expect(await (await value.handle(new Request('http://neutral.test'))).text()).toBe('neutral-ready');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);


it('leaves unrelated package callbacks, fake registrars and type-only registrar imports untouched', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-package-private-eligibility-'));
  try {
    for (const name of ['application', 'provider']) {
      await mkdir(join(root, name));
      await writeFile(join(root, name, 'package.json'), JSON.stringify({ name: '@neutral/' + name, version: '1.0.0', type: 'module' }));
    }
    const app = join(root, 'application', 'entry.ts'), file = join(root, 'provider', 'provider.ts');
    for (const source of [
      'function defineApplicationProviderRuntime(_token, options) { return options; } defineApplicationProviderRuntime(Token, { construct: () => ({}) });',
      'import type { defineApplicationProviderRuntime } from "@archimancy/archimancy"; defineApplicationProviderRuntime(Token, { construct: () => ({}) });',
      'import { defineApplicationProviderRuntime } from "@neutral/unrelated"; defineApplicationProviderRuntime(Token, { construct: () => ({}) });',
    ]) {
      expect(instrumentApplicationRuntimeModule(app, file, source, { includeMaintainedPackages: false })).toBe(source);
    }
    const mixed = 'import { defineApplicationProviderRuntime as privateRuntime } from "@archimancy/archimancy"; '
      + 'privateRuntime(Token, { construct: () => ({}) }); application.http("api").post("echo", "/echo", {}, value => value);';
    const transformed = instrumentApplicationRuntimeModule(app, file, mixed, { includeMaintainedPackages: false });
    expect(transformed).toContain('registrar: "defineApplicationProviderRuntime"');
    expect(transformed).not.toContain('registrar: "http.post"');
    expect(transformed).not.toContain('registrar: "post"');
  } finally { await rm(root, { recursive: true, force: true }); }
});
