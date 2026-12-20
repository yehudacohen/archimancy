import { artifactExistsSync as existsSync, artifactReadFileSync as readFileSync, artifactRealpathSync as realpathSync } from '../bundling/artifact-build-witnesses.js';
import { mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin, ResolveOptions } from 'esbuild';
import { isBuiltin } from 'node:module';
import { inspectInstalledRuntimePackages, type InstalledRuntimePackage, packageContains, packageImportName, packageImportPattern } from '../bundling/native-runtime-package.js';
import { nativeRuntimeInstallSelector, rememberNativeRuntimeImports, type NativeRuntimeInstallPackage } from '../bundling/native-runtime-installation.js';
import type { ApplicationRuntimeExecutionTarget } from '../application-event-log-runtime-source.js';
import { applicationNodeModulePaths } from '../node-module-resolution.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import { build } from '../bundling/observed-esbuild.js';
import { manifestDeclaresArchimancyAuthoringApi } from '../archimancy-authoring-package.js';
import { handlerSourceMetadataPlugin } from './entrypoint-handler-instrumentation.js';

/**
 * Build the application module that the Node deployment host evaluates while
 * adapting the generated graph to TypeKro/Alchemy.
 *
 * This must use the same callback instrumentation as compiler discovery.
 * Loading authored TypeScript through a generic loader loses module-local
 * workflow/helper dependency metadata and makes deployment semantics differ
 * from the graph that was just compiled.
 *
 * @internal
 */
export async function bundleApplicationCompositionRuntimeEntrypoint(
  entrypoint: string,
  outfile: string,
): Promise<string> {
  const source = resolve(entrypoint);
  const output = resolve(outfile);
  await mkdir(dirname(output), { recursive: true });
  await build({
    absWorkingDir: dirname(source),
    entryPoints: [source],
    outfile: output,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    sourcemap: 'inline',
    plugins: [
      absoluteExternalPackagePlugin(),
      handlerSourceMetadataPlugin(source, { preserveAuthoringToolOrigin: true }),
      // Discovery and deployment must evaluate one physical copy of every
      // workspace package. Without this resolver, callback instrumentation may
      // capture a package's src tree while an authored bare import resolves its
      // dist tree, producing distinct Drizzle table identities for one model.
      // Installed consumers fall back to their package exports because the
      // workspace source paths do not exist there.
      archimancyWorkspaceSourcePlugin(),
    ],
    logLevel: 'silent',
  });
  return output;
}

/**
 * Preserve framework source instrumentation while keeping unrelated
 * provider/native packages untransformed. A package that authors Archimancy
 * implementations must enter the same bundle as the assembly planner:
 * capability declarations use one private WeakMap, so an external copy would
 * lose their inspected metadata. Other bare imports remain absolute host-only
 * imports for isolated node_modules layouts.
 */
export function absoluteExternalPackagePlugin(): Plugin {
  const recursionMarker = '__archimancyAbsoluteExternalResolution';
  const frameworkPackageByDirectory = new Map<string, boolean>();
  return {
    name: 'archimancy-absolute-external-packages',
    setup(buildContext) {
      // One build's package.json reads; a kept context's rebuild reads again.
      buildContext.onStart(() => { frameworkPackageByDirectory.clear(); });
      buildContext.onResolve(
        { filter: /.*/ },
        async (args) => {
          const pluginData =
            args.pluginData && typeof args.pluginData === 'object'
              // The object guard establishes esbuild pluginData as the map
              // typecast: used solely to read our private recursion marker.
              ? args.pluginData as Readonly<Record<string, unknown>>
              : {};
          if (pluginData[recursionMarker]) return undefined;
          if (
            args.path.startsWith('node:')
            || args.path.startsWith('@archimancy/')
            || !mayResolveIntoNodeModules(args.path, args.importer, args.resolveDir)
          ) {
            return undefined;
          }
          const resolved = await buildContext.resolve(args.path, {
            importer: args.importer,
            namespace: args.namespace,
            resolveDir: args.resolveDir,
            kind: args.kind,
            pluginData: {
              ...pluginData,
              [recursionMarker]: true,
            },
          });
          if (resolved.errors.length > 0) {
            return {
              errors: resolved.errors,
              warnings: resolved.warnings,
            };
          }
          // Node builtins, aliases to builtins, explicit externals and virtual
          // namespaces are resolver results, not filesystem package paths.
          // Preserve that contract; only real package files need URL anchoring.
          if (resolved.external || resolved.namespace !== 'file' || !isAbsolute(resolved.path)) {
            return resolved;
          }
          // Keep ordinary resolved Source in the bundle for bare imports too.
          // Do not probe it: an earlier resolver may own an onLoad virtual file.
          if (!resolved.path.split(sep).includes('node_modules')) return resolved;
          const physicalPath = realpathSync(resolved.path);
          // A workspace package link can leave node_modules physically. Bundle
          // that selected Source instead of emitting an out-of-scope file URL.
          // This changes emitted source, never the loader's selected read roots.
          if (!physicalPath.split(sep).includes('node_modules')) return { ...resolved, path: physicalPath };
          // Physical node_modules vendors retain their external CJS/UMD
          // require() semantics, including relative/absolute barrel imports.
          if (frameworkAuthorPackage(resolved.path, frameworkPackageByDirectory)) {
            return { path: resolved.path, warnings: resolved.warnings };
          }
          return {
            // File URLs remain stable across macOS /var -> /private/var
            // canonicalization. Esbuild's relative external-path rendering
            // otherwise computes against the symlink spelling of the output
            // directory and can create a nonexistent /private/private path.
            // Custom resolvers may return a node_modules symlink spelling.
            // Node loads its real path; use the same identity in the emitted
            // external and record the link for source reproof. This grants no
            // module membership or read root to the symlink itself.
            path: pathToFileURL(physicalPath).href,
            external: true,
            warnings: resolved.warnings,
          };
        },
      );
    },
  };
}

/**
 * Whether an import can select a node_modules member, the only result this
 * plugin changes. Each nested build.resolve re-reads the build's directories
 * (measured Dec 10: a framework bundle made ~1,000 such calls, 12 s with an
 * 11,000-entry working-directory parent and 1 s without them), so authored and
 * framework source importing its own relative or absolute files keeps
 * esbuild's default resolution and pays nothing.
 */
function mayResolveIntoNodeModules(path: string, importer: string, resolveDir: string): boolean {
  if (!path.startsWith('.') && !isAbsolute(path)) return true;
  const inNodeModules = (file: string) => file.split(sep).includes('node_modules');
  return inNodeModules(importer) || inNodeModules(resolve(resolveDir, path));
}

function frameworkAuthorPackage(
  file: string,
  cache: Map<string, boolean>,
): boolean {
  let directory = dirname(file);
  while (directory !== dirname(directory)) {
    const cached = cache.get(directory);
    if (cached !== undefined) return cached;
    const manifest = join(directory, 'package.json');
    if (existsSync(manifest)) {
      const author = manifestDeclaresArchimancyAuthoringApi(JSON.parse(readFileSync(manifest, 'utf8')));
      cache.set(directory, author);
      return author;
    }
    directory = dirname(directory);
  }
  return false;
}

/** Keep loaders in their resolved installation. Node image emitters carry the
 * retained lock roots to their existing container artifact. */
export function nativeRuntimePackagePlugin(target: ApplicationRuntimeExecutionTarget, applicationEntrypoint?: string, installInImage = false): Plugin {
  const host = target === 'local' || target === 'aws-local';
  const marker = '__archimancyNativeRuntimeResolution';
  const requireNamespace = 'archimancy-native-package-require';
  const unsupportedPrefix = 'archimancy-native-image:';
  return { name: 'archimancy-native-runtime-packages', setup(context) {
    let packages = inspectInstalledRuntimePackages();
    let installer = !host && installInImage ? nativeRuntimeInstallSelector(applicationEntrypoint) : undefined;
    const workingDirectory = context.initialOptions.absWorkingDir ?? process.cwd();
    const appDirectory = applicationEntrypoint ? dirname(resolve(workingDirectory, applicationEntrypoint)) : undefined;
    const { outdir, outfile, nodePaths = [] } = context.initialOptions;
    const outputRoot = outdir ? resolve(workingDirectory, outdir) : outfile ? dirname(resolve(workingDirectory, outfile)) : undefined;
    const unsupported = new Map<string, string>();
    const portable = new Map<string, NativeRuntimeInstallPackage>();
    const portableAddonNamespace = 'archimancy-native-image-addon';
    context.onResolve({ filter: /(?:^[a-zA-Z0-9_~@#]|[.]node$)/ }, async args => {
      if (args.namespace === portableAddonNamespace && portable.has(args.path)) return { path: args.path, external: true };
      const packageName = packageImportName(args.path);
      const addonPath = args.path.endsWith('.node');
      if (args.kind === 'entry-point' || isBuiltin(args.path) || (!packageName && !addonPath && !args.path.startsWith('#')) || args.pluginData?.[marker]) return undefined;
      // Generated callbacks belong to the application even when the output is
      // under a different installation. Resolved source dependencies retain
      // their own importer, including nested versions.
      const generatedMember = outputRoot && isAbsolute(args.importer) ? relative(outputRoot, args.importer) : undefined;
      const generatedImport = generatedMember !== undefined && generatedMember !== '..' && !generatedMember.startsWith('..' + sep)
        && !isAbsolute(generatedMember) && !generatedMember.split(sep).includes('node_modules');
      const resolveDir = packageName && generatedImport && appDirectory ? appDirectory : args.resolveDir;
      if (packageName && !addonPath) {
        const directories = [...(resolveDir ? applicationNodeModulePaths(resolveDir) : []), ...nodePaths];
        const candidate = packages.lookupInstalled(packageName, directories);
        // The ordinary resolver still owns pure JavaScript and missing imports.
        // Only a possible native package needs a nested esbuild resolution.
        if (!candidate || !packages.isNative(candidate, installer?.hasPlatformOptionalDependency)) return undefined;
      }
      const result = await context.resolve(args.path, { importer: args.importer, resolveDir,
        namespace: args.namespace, kind: args.kind, with: args.with, pluginData: { ...args.pluginData, [marker]: true } });
      if (result.errors.length || result.external || result.namespace !== 'file' || !isAbsolute(result.path)) return undefined;
      if (!existsSync(result.path)) return undefined;
      const selected = realpathSync(result.path);
      const pkg = packages.containing(selected, packageName);
      if (!selected.endsWith('.node') && (!pkg || !packages.isNative(pkg, installer?.hasPlatformOptionalDependency))) return undefined;
      if (!host) {
        const locked = packageName && pkg ? installer?.select(pkg) : undefined;
        if (locked && packageName && context.initialOptions.metafile === true) {
          const path = locked.alias + args.path.slice(packageName.length);
          portable.set(path, locked);
          if (selected.endsWith('.node') && args.kind !== 'require-call' && args.kind !== 'require-resolve') {
            return { path, namespace: portableAddonNamespace, sideEffects: result.sideEffects };
          }
          return { path, external: true, sideEffects: result.sideEffects, warnings: result.warnings };
        }
        const path = unsupportedPrefix + (packageName ?? args.path);
        unsupported.set(path, packageName ?? pkg?.name ?? 'direct addon');
        return { path, external: true, sideEffects: result.sideEffects };
      }
      if (args.kind === 'require-resolve') return { path: selected, external: true };
      if (args.kind === 'require-call' || selected.endsWith('.node')) {
        return { path: selected, namespace: requireNamespace, sideEffects: result.sideEffects };
      }
      return { path: pathToFileURL(selected).href, external: true, suffix: result.suffix,
        sideEffects: result.sideEffects, warnings: result.warnings };
    });
    context.onLoad({ filter: /.*/, namespace: requireNamespace }, args => ({
      // CommonJS require() cannot load a file URL. Leave this call and the
      // original module's own __dirname and require() with the Node loader.
      contents: `module.exports = require('node:module').createRequire(${JSON.stringify(pathToFileURL(args.path).href)})(${JSON.stringify(args.path)});`,
      loader: 'js',
    }));
    context.onLoad({ filter: /.*/, namespace: portableAddonNamespace }, args => ({
      contents: `module.exports = require(${JSON.stringify(args.path)});`,
      loader: 'js',
    }));
    context.onEnd(result => {
      packages = inspectInstalledRuntimePackages();
      installer = installer && nativeRuntimeInstallSelector(applicationEntrypoint);
      if (result.metafile) rememberNativeRuntimeImports(result.metafile, portable);
      portable.clear();
      if (!unsupported.size) return undefined;
      const selected = result.metafile ? new Set(Object.values(result.metafile.outputs).flatMap(output =>
        output.imports.filter(entry => entry.external).map(entry => entry.path))) : undefined;
      const errors = [...new Set([...unsupported].filter(([path]) => !selected || selected.has(path)).map(([, name]) => name))]
        .sort().map(name => ({ text: `NATIVE_RUNTIME_IMAGE_INSTALLATION_REQUIRED: package=${name}` }));
      unsupported.clear();
      return errors.length ? { errors } : undefined;
    });
  } };
}

/** Resolve the exact entry chosen by an already-owned captured import, with
 * Node's runtime conditions and no evaluation of installed code. */
export async function resolveCapturedPackageEntrypoint(specifier: string, kind: 'import-statement' | 'dynamic-import',
  owner: InstalledRuntimePackage, installed: InstalledRuntimePackage): Promise<string | undefined> {
  let entry: string | undefined;
  const directory = owner.root;
  const options: ResolveOptions = { resolveDir: directory, kind };
  const contents = kind === 'dynamic-import' ? `import(${JSON.stringify(specifier)});` : `import ${JSON.stringify(specifier)};`;
  await build({ stdin: { contents, resolveDir: directory, loader: 'js' }, bundle: true, write: false,
    platform: 'node', format: 'esm', logLevel: 'silent', mainFields: ['main'], conditions: ['node-addons', 'module-sync'],
    plugins: [{ name: 'archimancy-captured-package-entrypoint', setup(context) {
      context.onResolve({ filter: packageImportPattern }, async args => {
        if (args.pluginData) return undefined;
        const result = await context.resolve(args.path, { ...options, pluginData: true });
        if (!result.errors.length && !result.external && result.namespace === 'file' && isAbsolute(result.path)) {
          const path = realpathSync(result.path);
          if (packageContains(installed, path)) entry = path;
        }
        return { path: args.path, external: true };
      });
    } }],
  });
  return entry;
}
