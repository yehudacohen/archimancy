// Source resolver callbacks over real bounded fixture files. The esbuild facade
// is inert; no esbuild service, compiler/Worker, PostgreSQL or child is launched.
// typecast-file-boundary: Only the focused esbuild callback registration facade
// is erased to PluginBuild; the production callbacks and source reads execute.
import { createHash } from 'node:crypto';
import { context } from 'esbuild';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';
import type { OnLoadArgs, OnLoadOptions, OnResolveOptions, PluginBuild, ResolveResult } from 'esbuild';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedNodeRuntimeMainFields, generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { closedQueryPostgresPlugin } from '../src/bundling/closed-query-postgres.js';
import { observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';

type ResolveCallback = Parameters<PluginBuild['onResolve']>[1];
type LoadCallback = Parameters<PluginBuild['onLoad']>[1];
async function fixture(attachManagedCallback = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-resolver-')));
  const factory = join(root, 'query-runtime.js'), driver = join(root, 'provider', 'index.js'), connection = join(dirname(driver), 'connection.js');
  await mkdir(dirname(driver)); await writeFile(factory, "import postgres from 'postgres';");
  await writeFile(driver, "import fs from 'fs'; import './connection.js'; export default function postgres() {}");
  await writeFile(connection, "import net from 'net'; export const value=1;");
  await writeFile(join(root, 'outside.js'), 'export const outside=1;');
  const callback = join(root, 'provider-0123456789abcdef-authenticate.generated.ts');
  const callbackSource = "export const capture = () => import('@archimancy/start-agentic/identity-runtime');";
  await writeFile(callback, callbackSource);
  await writeFile(join(root, 'identity-runtime.js'), "import postgres from 'postgres'; export { postgres };");
  const resolvers: { options: OnResolveOptions; use: ResolveCallback }[] = [], loaders: { options: OnLoadOptions; use: LoadCallback }[] = [];
  const starts: (() => void)[] = [];
  let factoryExternal = false;
  const route = async (path: string, importer = join(root, 'application.js'), namespace = 'file', pluginData?: unknown) => {
    for (const registered of resolvers) {
      if (registered.options.namespace && registered.options.namespace !== namespace || !registered.options.filter.test(path)) continue;
      const result = await registered.use({ path, importer, namespace, resolveDir: dirname(importer), kind: 'import-statement', pluginData, with: {} });
      if (result) return result;
    }
    return undefined;
  };
  const build = {
    onStart: (use: () => void) => { starts.push(use); },
    onResolve: (options: OnResolveOptions, use: ResolveCallback) => { resolvers.push({ options, use }); },
    onLoad: (options: OnLoadOptions, use: LoadCallback) => { loaders.push({ options, use }); },
    resolve: async (path: string, options: Parameters<PluginBuild['resolve']>[1] = {}): Promise<ResolveResult> => {
      const directed = await route(path, options.importer, options.namespace, options.pluginData);
      const result = { errors: [], warnings: [], path: '', namespace: 'file', suffix: '', external: false, sideEffects: true, pluginData: options.pluginData };
      // typecast: The inert resolver preserves callback partial diagnostics; production consumes their count only, not esbuild's enriched message fields.
      if (directed) return { ...result, ...directed } as ResolveResult;
      const selected = path === '@archimancy/runtime-postgres/query-runtime' ? factory : path === 'postgres' ? driver : path === '@archimancy/start-agentic/identity-runtime' ? join(root, 'identity-runtime.js') : resolve(options.resolveDir ?? root, path);
      return { ...result, path: selected, external: path === '@archimancy/runtime-postgres/query-runtime' && factoryExternal };
    },
  };
  await closedQueryPostgresPlugin(attachManagedCallback ? {
    profileDirectory: root,
    managedCallbacks: [{ path: callback, digest: createHash('sha256').update(callbackSource).digest('hex') }],
  } : undefined).setup(build as PluginBuild);
  const load = async (path: string, namespace: string) => {
    for (const registered of loaders) {
      if (registered.options.namespace !== namespace || !registered.options.filter.test(path)) continue;
      const args: OnLoadArgs = { path, namespace, suffix: '', pluginData: undefined, with: {} };
      const result = await registered.use(args); if (result) return result;
    }
    throw new Error('MISSING_RESOLVER_LOAD_CALLBACK');
  };
  const issue = async () => {
    const selected = await route('@archimancy/runtime-postgres/query-runtime');
    if (!selected?.path) throw new Error('MISSING_RESOLVED_QUERY_FACTORY');
    const native = await route('postgres', selected.path);
    if (!native?.path || !native.namespace) throw new Error('MISSING_PRIVATE_QUERY_DRIVER');
    return { factory: selected, driver: { ...native, path: native.path, namespace: native.namespace } };
  };
  return { root, callback, callbackSource, factory, driver, connection, route, load, issue,
    start: () => { for (const use of starts) use(); },
    external: () => { factoryExternal = true; }, close: () => rm(root, { recursive: true, force: true }) };
}

it('isolates only the compiler-resolved query factory dependency, not other postgres or fs importers', async () => {
  const f = await fixture();
  try {
    expect(await f.route('postgres', join(f.root, 'application.js'))).toBeUndefined();
    expect(await f.route('fs', join(f.root, 'application.js'))).toBeUndefined();
    const issued = await f.issue(); expect(issued.driver.namespace).toBe('archimancy-closed-query-postgres');
    expect(await f.route('postgres', join(f.root, 'foreign', 'query-runtime.js'))).toBeUndefined();
    const denied = await f.route('fs', f.driver, issued.driver.namespace);
    expect(denied).toMatchObject({ path: 'denied', namespace: 'archimancy-closed-query-filesystem-denied' });
    expect(await f.route('node:crypto', f.driver, issued.driver.namespace)).toEqual({ path: 'node:crypto', external: true });
  } finally { await f.close(); }
});

it('loads unmodified dependency bytes and keeps relative modules inside the resolved source root', async () => {
  const f = await fixture();
  try {
    const issued = await f.issue(), namespace = issued.driver.namespace;
    expect((await f.load(f.driver, namespace)).contents).toBe(await readFile(f.driver, 'utf8'));
    const child = await f.route('./connection.js', f.driver, namespace);
    expect(child).toMatchObject({ path: f.connection, namespace });
    expect((await f.load(f.connection, namespace)).contents).toBe(await readFile(f.connection, 'utf8'));
    expect((await f.route('../outside.js', f.driver, namespace))?.errors).toHaveLength(1);
    await symlink(join(f.root, 'outside.js'), join(dirname(f.driver), 'escape.js'));
    expect((await f.route('./escape.js', f.driver, namespace))?.errors).toHaveLength(1);
    expect((await f.route('@neutral/foreign', f.driver, namespace))?.errors).toHaveLength(1);
  } finally { await f.close(); }
});

it('refuses external factories, unregistered namespace paths, native assets and oversized module reads', async () => {
  const f = await fixture();
  try {
    f.external(); expect((await f.route('@archimancy/runtime-postgres/query-runtime'))?.errors).toHaveLength(1);
    expect(await f.route('postgres', f.factory)).toBeUndefined();
    expect((await f.load(f.driver, 'archimancy-closed-query-postgres')).errors).toHaveLength(1);
  } finally { await f.close(); }
  const g = await fixture();
  try {
    const issued = await g.issue(), namespace = issued.driver.namespace;
    await writeFile(join(dirname(g.driver), 'addon.node'), 'not-native');
    expect((await g.route('./addon.node', g.driver, namespace))?.errors).toHaveLength(1);
    await writeFile(g.driver, Buffer.alloc(1024 * 1024 + 1));
    expect((await g.load(g.driver, namespace)).errors).toHaveLength(1);
  } finally { await g.close(); }
});

it('the deny-only port rejects callback and promise reads asynchronously without touching or disclosing the path', async () => {
  const f = await fixture();
  try {
    const issued = await f.issue(), denied = await f.route('fs', f.driver, issued.driver.namespace);
    if (!denied?.path || !denied.namespace) throw new Error('MISSING_DENY_PORT');
    const loaded = await f.load(denied.path, denied.namespace);
    if (typeof loaded.contents !== 'string') throw new Error('MISSING_DENY_PORT_SOURCE');
    expect(observeLocalRuntimeModuleLocation(loaded.contents)).toEqual({ independent: true });
    const exports: Record<string, unknown> = {};
    runInNewContext(ts.transpileModule(loaded.contents, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
      { exports, Promise, Error, queueMicrotask, Object });
    const read = exports.readFile;
    if (typeof read !== 'function') throw new Error('MISSING_DENY_READ');
    const path = new Proxy({}, { get() { throw new Error('PATH_WAS_OBSERVED'); } });
    let returned = false;
    const callback = new Promise<Error>(resolve => { read(path, 'utf8', (cause: Error) => { expect(returned).toBe(true); resolve(cause); }); returned = true; });
    expect((await callback).message).toBe('PostgreSQL query runtime does not provide filesystem access.');
    await expect(read(path)).rejects.toThrow('does not provide filesystem access');
    expect(Object.isFrozen(exports.default)).toBe(true);
  } finally { await f.close(); }
});

it('does not carry factory or private namespace resolution into the next retained-context build', async () => {
  const f = await fixture();
  try {
    f.start(); const issued = await f.issue();
    expect((await f.load(f.driver, issued.driver.namespace)).contents).toContain('export default function postgres');
    f.start();
    expect(await f.route('postgres', f.factory)).toBeUndefined();
    expect((await f.load(f.driver, issued.driver.namespace)).errors).toHaveLength(1);
    expect((await f.route('./connection.js', f.driver, issued.driver.namespace))?.errors).toHaveLength(1);
    const current = await f.issue();
    expect(current.driver.namespace).toBe(issued.driver.namespace);
    expect((await f.load(f.driver, current.driver.namespace)).contents).toContain('export default function postgres');
  } finally { await f.close(); }
});

it('scopes managed identity SQL to a generated callback loaded from the exact selected bytes', async () => {
  const f = await fixture(true);
  const identity = '@archimancy/start-agentic/identity-runtime';
  try {
    expect(await f.route(identity, f.callback)).toBeUndefined();
    expect(await f.route(identity, join(f.root, 'provider-0000000000000000-authenticate.generated.ts'))).toBeUndefined();
    expect((await f.load(f.callback, 'file')).contents).toBe(f.callbackSource);
    const selected = await f.route(identity, f.callback);
    if (!selected?.path || !selected.namespace) throw new Error('MISSING_SELECTED_IDENTITY_MODULE');
    const driver = await f.route('postgres', selected.path, selected.namespace);
    expect(driver).toMatchObject({ path: f.driver, namespace: 'archimancy-closed-query-postgres' });
    expect(await f.route('postgres', selected.path)).toBeUndefined();

    f.start();
    await writeFile(f.callback, f.callbackSource + '\n// drift');
    expect((await f.load(f.callback, 'file')).errors).toHaveLength(1);
    expect(await f.route(identity, f.callback)).toBeUndefined();
  } finally { await f.close(); }
});

it('revalidates a generated managed identity callback in a retained esbuild context', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-managed-identity-resolution-')));
  const entry = join(root, 'gateway.generated.ts'), callback = join(root, 'provider-0123456789abcdef-authenticate.generated.ts');
  const source = "export async function authenticate(request) { return (await import('@archimancy/start-agentic/identity-runtime')).authenticateAgenticProfileRequest(request, 'local'); }";
  await writeFile(callback, source);
  await writeFile(entry, "export { authenticate } from './provider-0123456789abcdef-authenticate.generated'; export const revision = 1;");
  try {
    const build = await context({
      entryPoints: [entry], bundle: true, write: false, format: 'esm', platform: 'node', target: 'node22',
      mainFields: generatedNodeRuntimeMainFields(), nodePaths: [...generatedRuntimeNodePaths()],
      plugins: [closedQueryPostgresPlugin({ profileDirectory: root,
        managedCallbacks: [{ path: callback, digest: createHash('sha256').update(source).digest('hex') }],
      }), archimancyWorkspaceSourcePlugin()],
    });
    try {
      const first = (await build.rebuild()).outputFiles[0]?.text;
      await writeFile(entry, "export { authenticate } from './provider-0123456789abcdef-authenticate.generated'; export const revision = 2;");
      const second = (await build.rebuild()).outputFiles[0]?.text;
      if (!first || !second) throw new Error('MISSING_NEUTRAL_BUILD');
      expect(second).not.toBe(first);
      for (const emitted of [first, second]) expect(observeLocalRuntimeModuleLocation(emitted)).toEqual({ independent: true });
      await writeFile(callback, source + '\n// Changed generated callback.');
      await expect(build.rebuild()).rejects.toThrow('CLOSED_QUERY_POSTGRES_DEPENDENCY_UNSUPPORTED');
    } finally { await build.dispose(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 20_000);
