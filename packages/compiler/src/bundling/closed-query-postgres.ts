import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import type { OnLoadResult, OnResolveArgs, Plugin, ResolveOptions } from 'esbuild';
import { ownedDependencyPatchedSource, type OwnedDependencyManifestCache } from './owned-dependency-patch-source.js';

// Independent bounded source-loader policy; no application value selects it.
const maximumSourceModuleBytes = 1024 * 1024;
const factory = '@archimancy/runtime-postgres/query-runtime';
const identity = '@archimancy/start-agentic/identity-runtime';
const identityWorkspaceAccessImport = './workspace-access.js';
const identityNamespace = 'archimancy-closed-query-postgres-identity';
const identityProfileModule = /^(?:authentication|optional-authentication|identity-readiness)-profile-(?:default|[a-f0-9]{12})[.]generated[.]ts$/u;
const namespace = 'archimancy-closed-query-postgres';
const deniedNamespace = 'archimancy-closed-query-filesystem-denied';
const factoryMarker = '__archimancyClosedQueryFactoryResolution';
const driverMarker = '__archimancyClosedQueryDriverResolution';
const deniedFilesystem = `
const denied = () => new Error('PostgreSQL query runtime does not provide filesystem access.');
export function readFile(...args) {
  const callback = args.at(-1);
  if (typeof callback === 'function') { queueMicrotask(() => callback(denied())); return; }
  return Promise.reject(denied());
}
export default Object.freeze({ readFile });
`;
const unsupported = () => ({ errors: [{ text: 'CLOSED_QUERY_POSTGRES_DEPENDENCY_UNSUPPORTED' }] });
const within = (root: string, file: string) => {
  const local = relative(root, file);
  return local !== '' && !isAbsolute(local) && local !== '..' && !local.startsWith('..' + sep);
};

interface ClosedQueryIdentityPostgresScope {
  readonly profileDirectory: string;
  readonly managedCallbacks: readonly Readonly<{ path: string; digest: string }>[];
}

/** @internal Dependency-instance capability injection. The maintained query
 * factory, generated identity profile and selected managed callback may use
 * this driver. Managed callbacks must match the bytes given to the generator.
 * Unrelated authored imports keep ordinary resolution. */
export function closedQueryPostgresPlugin(identityScope?: ClosedQueryIdentityPostgresScope): Plugin {
  const factories = new Set<string>(), roots = new Map<string, string>();
  const identityModules = new Set<string>(), loadedCallbacks = new Set<string>();
  const callbacks = new Map(identityScope?.managedCallbacks.map(row => [row.path, row.digest]));
  let manifests: OwnedDependencyManifestCache = new Map();
  return { name: namespace, setup(build) {
    // Plugin setup lives for an esbuild context. Only this build's actual
    // resolutions may grant the private namespace, never a prior rebuild's.
    build.onStart(() => { factories.clear(); roots.clear(); identityModules.clear(); loadedCallbacks.clear(); manifests = new Map(); });
    const resolve = (path: string, args: { importer: string; resolveDir: string; kind: NonNullable<ResolveOptions['kind']>; pluginData?: unknown }, marker: string) =>
      build.resolve(path, { importer: args.importer, resolveDir: args.resolveDir, kind: args.kind, namespace: 'file',
        pluginData: { ...(args.pluginData && typeof args.pluginData === 'object' ? args.pluginData : {}), [marker]: true } });
    build.onResolve({ filter: /^@archimancy\/runtime-postgres\/query-runtime$/, namespace: 'file' }, async args => {
      if (args.pluginData?.[factoryMarker]) return undefined;
      const result = await resolve(factory, args, factoryMarker);
      if (result.errors.length || result.external || result.namespace !== 'file' || !isAbsolute(result.path)) return unsupported();
      const path = await realpath(result.path); factories.add(path); return { ...result, path };
    });
    const selectDriver = async (args: OnResolveArgs) => {
      const result = await resolve('postgres', args, driverMarker);
      if (result.errors.length || result.external || result.namespace !== 'file' || !isAbsolute(result.path)) return unsupported();
      const path = await realpath(result.path); if (!path.endsWith('.js')) return unsupported();
      roots.set(path, dirname(path)); return { path, namespace };
    };
    build.onResolve({ filter: /^postgres$/, namespace: 'file' }, args =>
      factories.has(args.importer) && !args.pluginData?.[driverMarker] ? selectDriver(args) : undefined);
    if (identityScope !== undefined) {
      build.onLoad({ filter: /[.]generated[.]ts$/, namespace: 'file' }, async args => {
        const digest = callbacks.get(args.path);
        if (digest === undefined) return undefined;
        const source = await loadSource(args.path, 'ts');
        if (typeof source.contents !== 'string' || createHash('sha256').update(source.contents).digest('hex') !== digest) {
          return unsupported();
        }
        loadedCallbacks.add(args.path);
        return source;
      });
      build.onResolve({ filter: /^@archimancy\/start-agentic\/identity-runtime$/, namespace: 'file' }, async args => {
        const profiled = dirname(args.importer) === identityScope.profileDirectory && identityProfileModule.test(basename(args.importer));
        if ((args.kind !== 'import-statement' && args.kind !== 'dynamic-import') || args.pluginData?.[factoryMarker]
          || (!profiled && !loadedCallbacks.has(args.importer))) return undefined;
        const result = await resolve(identity, args, factoryMarker);
        if (result.errors.length || result.external || result.namespace !== 'file' || !isAbsolute(result.path)) return unsupported();
        const path = await realpath(result.path);
        if (!['identity-runtime.ts', 'identity-runtime.js'].includes(basename(path))) return unsupported();
        identityModules.add(path);
        return { path, namespace: identityNamespace };
      });
      build.onResolve({ filter: /.*/, namespace: identityNamespace }, async args => {
        if (!identityModules.has(args.importer)) return unsupported();
        if (args.path === 'postgres') return selectDriver(args);
        const result = await resolve(args.path, args, factoryMarker);
        // The identity module's sibling workspace lookup is the other maintained
        // user of this driver; it gets the same capability, nothing else does.
        if (args.path !== identityWorkspaceAccessImport || result.errors.length || result.external
          || result.namespace !== 'file' || !isAbsolute(result.path)) return result;
        const path = await realpath(result.path);
        if (!['workspace-access.ts', 'workspace-access.js'].includes(basename(path)) || dirname(path) !== dirname(args.importer)) {
          return unsupported();
        }
        identityModules.add(path);
        return { path, namespace: identityNamespace };
      });
      build.onLoad({ filter: /./, namespace: identityNamespace }, args => identityModules.has(args.path)
        ? loadSource(args.path, args.path.endsWith('.ts') ? 'ts' : 'js') : unsupported());
    }
    build.onResolve({ filter: /.*/, namespace }, async args => {
      const root = roots.get(args.importer); if (!root) return unsupported();
      if (['fs', 'node:fs', 'fs/promises', 'node:fs/promises'].includes(args.path)) return { path: 'denied', namespace: deniedNamespace };
      if (isBuiltin(args.path)) return { path: args.path, external: true };
      if (!args.path.startsWith('./') && !args.path.startsWith('../')) return unsupported();
      const result = await resolve(args.path, args, driverMarker);
      if (result.errors.length || result.external || result.namespace !== 'file' || !isAbsolute(result.path)) return unsupported();
      const path = await realpath(result.path);
      if (!path.endsWith('.js') || !within(root, path)) return unsupported();
      roots.set(path, root); return { path, namespace };
    });
    const loadSource = async (path: string, loader: 'ts' | 'js'): Promise<OnLoadResult> => {
      const before = await lstat(path);
      // Source-provider observation only; this is not retained-output custody.
      // Bound a module read independently of how many imports it contains.
      if (!before.isFile() || before.isSymbolicLink() || before.size > maximumSourceModuleBytes) return unsupported();
      const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let contents: string;
      try {
        const opened = await handle.stat();
        const same = (next: typeof before) => next.isFile() && before.dev === next.dev && before.ino === next.ino
          && before.size === next.size && before.mode === next.mode && before.uid === next.uid
          && before.gid === next.gid && before.nlink === next.nlink
          && before.mtimeMs === next.mtimeMs && before.ctimeMs === next.ctimeMs;
        if (!same(opened)) return unsupported();
        const bytes = Buffer.alloc(before.size + 1); let used = 0;
        while (used < bytes.length) {
          const read = await handle.read(bytes, used, bytes.length - used, null);
          if (read.bytesRead === 0) break;
          used += read.bytesRead;
        }
        if (used !== before.size || !same(await handle.stat()) || !same(await lstat(path))) return unsupported();
        contents = bytes.subarray(0, used).toString('utf8');
      } finally { await handle.close(); }
      return { contents, loader, resolveDir: dirname(path), watchFiles: [path] };
    };
    // The driver is the application's installed copy; it runs with the Archimancy-owned patch like every bundle.
    const loadDriver = async (path: string): Promise<OnLoadResult> => {
      const source = await loadSource(path, 'js');
      const patched = typeof source.contents === 'string' ? ownedDependencyPatchedSource(path, source.contents, manifests) : undefined;
      return patched === undefined ? source : { ...source, contents: patched };
    };
    build.onLoad({ filter: /.*/, namespace }, args => roots.has(args.path) ? loadDriver(args.path) : unsupported());
    build.onLoad({ filter: /^denied$/, namespace: deniedNamespace }, () => ({ contents: deniedFilesystem, loader: 'js' }));
  } };
}
