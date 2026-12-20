// typecast-file-boundary: emitted fixture bundles and generated callback factories are evaluated and narrowed by the assertions.
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';
import { generatedCallbackFactoryModule } from '../src/application-callback-module.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import {
  applicationCallbackModuleIsInstrumentable,
  applicationCallbackModuleOwnsDependencies,
  handlerSourceMetadataPlugin,
  instrumentApplicationRuntimeModule,
} from '../src/pipeline/entrypoint-handler-instrumentation.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { absoluteExternalPackagePlugin } from '../src/pipeline/runtime-entrypoint.js';

// A package that declares the Archimancy authoring API as a runtime dependency
// carries callbacks like application code, wherever it is installed. Packages
// that do not declare it stay untouched.
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

const authoringManifest = (name: string) => JSON.stringify({
  name, version: '1.0.0', type: 'module', exports: { '.': './index.js' },
  peerDependencies: { '@archimancy/archimancy': '*' },
});

const greetingsModule = `
import { module, type } from '@archimancy/archimancy';
function greetingFor(name) { return 'hello ' + name; }
export const greetings = module('greetings', application => {
  const http = application.http('greetings');
  const greet = http.post('greet', '/greetings', {
    input: type({ name: 'string' }),
    output: type({ greeting: 'string' }),
  }, async request => ({ greeting: greetingFor(request.input.name) }));
  return { greet };
});
`;

describe('package-authored callbacks', () => {
  it.each(['installed', 'workspace'] as const)(
    'compiles and runs a module handler from an %s third-party package', async layout => {
      const directory = await mkdtemp(join(process.cwd(), '.tmp-archimancy-package-callbacks-'));
      directories.push(directory);
      await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'neutral-application', type: 'module' }));
      const installed = join(directory, 'node_modules', '@neutral-extension', 'greetings');
      const packageRoot = layout === 'installed' ? installed : join(directory, 'packages', 'greetings');
      await mkdir(packageRoot, { recursive: true });
      await writeFile(join(packageRoot, 'package.json'), authoringManifest('@neutral-extension/greetings'));
      await writeFile(join(packageRoot, 'index.js'), greetingsModule);
      if (layout === 'workspace') {
        await mkdir(join(directory, 'node_modules', '@neutral-extension'), { recursive: true });
        await symlink(packageRoot, installed, 'dir');
      }
      const entrypoint = join(directory, 'application.ts');
      await writeFile(entrypoint, `
import { app, IdentityProvider } from '@archimancy/archimancy';
import { greetings } from '@neutral-extension/greetings';
const application = app('package-callbacks', { namespace: 'package-callbacks' });
application.provide(IdentityProvider, IdentityProvider.deterministic({ mode: 'starter', application: 'package-callbacks',
  subject: 'neutral', audience: ['package-callbacks'], catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1' }));
export const { greet } = application.include(greetings);
export const composition = application.composition;
`);
      const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition');
      expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
      if (!discovered.ok) return;
      const server = discovered.value.graph.nodes.find(node => node.kind === 'server');
      const route = server?.kind === 'server' ? server.routes.find(candidate => candidate.id === 'greet') : undefined;
      const handler = route?.functionNative?.handler;
      expect(handler?.unresolved).toBeUndefined();
      expect(handler?.location?.file).toBe(join(packageRoot, 'index.js'));
      expect(handler?.dependencies?.source).toContain('function greetingFor');
      if (!handler?.source || !handler.dependencies) throw new Error('Missing package handler source');
      const factory = generatedCallbackFactoryModule({ source: handler.source, dependencies: handler.dependencies,
        injectedIdentifiers: [], exportName: 'createCallback' });
      const createCallback = Function(`${factory.replace('export function createCallback', 'function createCallback')}\nreturn createCallback;`)() as
        () => (request: { readonly input: { readonly name: string } }) => Promise<unknown>;
      await expect(createCallback()({ input: { name: 'neutral' } })).resolves.toEqual({ greeting: 'hello neutral' });
    }, 120_000);

  it('compiles and runs a provider constructor from an installed third-party package', async () => {
    const root = await mkdtemp(join(tmpdir(), 'neutral-package-provider-callbacks-'));
    directories.push(root);
    const application = join(root, 'application');
    const provider = join(application, 'node_modules', '@neutral-extension', 'identity');
    await mkdir(provider, { recursive: true });
    await writeFile(join(application, 'package.json'), JSON.stringify({ name: 'neutral-application', type: 'module' }));
    await writeFile(join(provider, 'package.json'), authoringManifest('@neutral-extension/identity'));
    await writeFile(join(provider, 'index.js'), `
import { defineApplicationProviderRuntime, defineApplicationCapabilityImplementation, IdentityProvider } from '@archimancy/archimancy';
function hydratePolicy(value) { return value + '-ready'; }
function createIdentity(policy) {
  return { kind: 'identity-provider', authenticationMode: 'provider-evidence', authenticate: async () => undefined,
    authenticateOptional: async () => undefined, handle: async () => new Response(policy), ready: async () => {} };
}
async function constructIdentity() { return createIdentity(hydratePolicy('neutral')); }
const value = defineApplicationProviderRuntime(IdentityProvider, {
  implementation: 'neutral-package-identity', validate: IdentityProvider.accepts, construct: constructIdentity,
});
export const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
  provider: { package: '@neutral-extension/identity', export: 'identity', version: '1.0.0' },
  configuration: { kind: 'neutral-package-identity' }, runtimeAdapter: '@neutral-extension/identity',
  readiness: 'neutral.identity.ready.v1', migration: 'neutral.identity.migration.v1', lifecycle: 'external', maturity: 'beta', value,
});
`);
    const entrypoint = join(application, 'entry.ts');
    await writeFile(entrypoint, `import { app, IdentityProvider } from '@archimancy/archimancy';
import { identity } from '@neutral-extension/identity';
export function createPlan() { const application = app('neutral-package-provider');
  application.profile('local', profile => profile.provide(IdentityProvider, identity)); return application.implementationPlan('local'); }`);
    const plan = async (runtime: boolean) => {
      const file = join(root, `${runtime ? 'runtime' : 'discovery'}.mjs`);
      await build({ entryPoints: [entrypoint], outfile: file, bundle: true, platform: 'node', format: 'esm', minify: true, keepNames: true,
        nodePaths: [...generatedRuntimeNodePaths()],
        banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
        plugins: [absoluteExternalPackagePlugin(), handlerSourceMetadataPlugin(entrypoint, runtime ? { includeMaintainedPackages: false } : {}),
          archimancyWorkspaceSourcePlugin()] });
      // static-import-exception: Execute each emitted discovery/runtime bundle.
      return (await import(pathToFileURL(file).href)).createPlan();
    };
    await plan(false);
    const construct = (await plan(true)).implementations[0]?.privateRuntime?.construct;
    if (!construct?.source) throw new Error('Missing package constructor source');
    expect(construct.unresolved).toBeUndefined();
    expect(construct.dependencies?.source).toContain('hydratePolicy');
    const factory = join(provider, 'constructor.generated.ts');
    await writeFile(factory, generatedCallbackFactoryModule({ source: construct.source, dependencies: construct.dependencies,
      injectedIdentifiers: [], exportName: 'createConstructor' }));
    const factoryBundle = join(root, 'constructor.mjs');
    await build({ entryPoints: [factory], outfile: factoryBundle, bundle: true, platform: 'node', format: 'esm', minify: true,
      nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin()] });
    // static-import-exception: Execute the emitted constructor factory and its helper closure.
    const value = await (await import(pathToFileURL(factoryBundle).href)).createConstructor()();
    expect(await (await value.handle(new Request('http://neutral.test'))).text()).toBe('neutral-ready');
  }, 120_000);

  it('leaves a package that does not declare the authoring API untouched', async () => {
    const root = await mkdtemp(join(tmpdir(), 'neutral-package-plain-'));
    directories.push(root);
    const plain = join(root, 'node_modules', '@neutral-extension', 'plain');
    await mkdir(plain, { recursive: true });
    await writeFile(join(plain, 'package.json'), JSON.stringify({ name: '@neutral-extension/plain', version: '1.0.0',
      devDependencies: { '@archimancy/archimancy': '*' } }));
    const file = join(plain, 'index.js'), entrypoint = join(root, 'application.ts');
    const source = 'emitter.on("updated", event => event); resource.updated(value => value);';
    expect(applicationCallbackModuleIsInstrumentable(file)).toBe(false);
    expect(applicationCallbackModuleOwnsDependencies(entrypoint, file)).toBe(false);
    expect(instrumentApplicationRuntimeModule(entrypoint, file, source)).toBe(source);
  });
});
