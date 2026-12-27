import type { ApplicationGraph } from '@archimancy/core';
import { admittedApplicationDurableHandlerModule, applicationAdmittedDurableHandlerModulePaths, applicationBundledRuntimeAdapterModulePaths, applicationCompiledRuntimeModulePaths, bundledApplicationRuntimeAdapterModule, compiledApplicationRuntimeModule } from '../application-runtime-bundle-modules.js';
// typecast-file-boundary: TypeScript compiler nodes are kind-checked before this source-to-source transformer restores their narrower AST types.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync as rawReadFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { artifactExistsSync as existsSync, artifactReadFileSync as readFileSync, artifactRealpathSync as realpathSync, artifactStatSync as statSync, artifactReadFile as readFile, currentArtifactWitnessSession } from '../bundling/artifact-build-witnesses.js';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'esbuild';
import ts from 'typescript';
import {snapshotCompilerDiscoveryBaselines,type CompilerDiscoveryBaselines} from './entrypoint-discovery-baselines.js';
import { manifestDeclaresArchimancyAuthoringApi } from '../archimancy-authoring-package.js';
import { noteHandlerInstrumentationCacheUse, noteHandlerInstrumentationCacheWrite, settleHandlerInstrumentationCache } from './handler-instrumentation-cache-retention.js';
import { preserveApplicationBuildToolOrigin } from './application-build-tool-origin.js';
import {
  loadOwnedDependencyPatchedFile,
  type OwnedDependencyManifestCache,
  ownedDependencyPatchPathFilter,
} from '../bundling/owned-dependency-patch-source.js';
import {
  applicationCallbackDependencyMetadataStatementsByName,
  compilerGeneratedSourceMetadataProperty,
  decorateApplicationCallbackArguments,
  isCompilerGeneratedSourceMetadataProperty,
  withCallbackProvenanceReadObserver,
} from './entrypoint-application-callbacks.js';

interface ExternalProvenanceRead {
  readonly path: string;
  readonly sha256: string;
}
interface PackageManifest {
  readonly name?: string;
  readonly authoring: boolean;
}
interface MemoryInstrumentationCacheEntry {
  readonly output: string;
  readonly externalReads: readonly ExternalProvenanceRead[];
}

const applicationRuntimeModuleInstrumentationCache = new Map<string, MemoryInstrumentationCacheEntry>();
const maximumApplicationRuntimeModuleInstrumentationEntries = 4_096;
const maximumDiskInstrumentationCacheEntryBytes = 16 * 1024 * 1024;
const maximumDiskInstrumentationExternalReads = 64;
const nodeModulesPackageRootCache = new Map<string, string>();
const nodeModulesPackageManifestCache = new Map<string, PackageManifest | null>();
let cachedTransformFingerprint: string | null | undefined;
const ensuredDiskCacheBuckets = new Set<string>();
const handlerInstrumentationCacheFixtureDirectory = new AsyncLocalStorage<string | null>();

/** @internal Tests choose a disposable instrumentation disk cache directory, or `null` to disable disk caching. */
export function withHandlerInstrumentationCacheDirectory<T>(path: string | null, run: () => T): T {
  return handlerInstrumentationCacheFixtureDirectory.run(path, run);
}

function handlerInstrumentationTransformFingerprint(): string | undefined {
  if (cachedTransformFingerprint !== undefined) return cachedTransformFingerprint ?? undefined;
  try {
    const selfPath = fileURLToPath(import.meta.url);
    const callbacksPath = join(dirname(selfPath), `entrypoint-application-callbacks${extname(selfPath)}`);
    const digest = createHash('sha256')
      .update('archimancy.handler-instrumentation-transform/v1\0')
      .update(rawReadFileSync(selfPath))
      .update('\0')
      .update(rawReadFileSync(callbacksPath))
      .digest('hex');
    cachedTransformFingerprint = digest;
    return digest;
  } catch {
    cachedTransformFingerprint = null;
    return undefined;
  }
}

function handlerInstrumentationDiskCacheRoot(): string | undefined {
  const selected = handlerInstrumentationCacheFixtureDirectory.getStore();
  if (selected !== undefined) {
    return selected && isAbsolute(selected) && resolve(selected) === selected ? selected : undefined;
  }
  // @environment user XDG_CACHE_HOME
  const xdg = process.env.XDG_CACHE_HOME;
  const directory = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Caches')
    : xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.cache');
  return resolve(directory, 'archimancy', 'local', 'handler-instrumentation');
}

function externalReadsStillMatch(reads: readonly ExternalProvenanceRead[]): boolean {
  for (const entry of reads) {
    try {
      const current = createHash('sha256').update(rawReadFileSync(entry.path, 'utf8')).digest('hex');
      if (current !== entry.sha256) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function readDiskInstrumentationCache(
  cacheRoot: string,
  diskKey: string,
  source: string,
): MemoryInstrumentationCacheEntry | undefined {
  const filePath = join(cacheRoot, diskKey.slice(0, 2), `${diskKey}.json`);
  try {
    const stat = lstatSync(filePath);
    const uid = process.geteuid?.();
    if (!stat.isFile() || stat.isSymbolicLink() || (uid !== undefined && stat.uid !== uid)
      || stat.size <= 0 || stat.size > maximumDiskInstrumentationCacheEntryBytes) {
      return undefined;
    }
    const parsed: unknown = JSON.parse(rawReadFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    if (Reflect.get(parsed, 'v') !== 1 || Reflect.get(parsed, 'key') !== diskKey) return undefined;
    const rawReads: unknown = Reflect.get(parsed, 'externalReads');
    if (!Array.isArray(rawReads) || rawReads.length > maximumDiskInstrumentationExternalReads) return undefined;
    const externalReads: ExternalProvenanceRead[] = [];
    for (const item of rawReads) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined;
      const pathValue: unknown = Reflect.get(item, 'path');
      const shaValue: unknown = Reflect.get(item, 'sha256');
      if (typeof pathValue !== 'string' || typeof shaValue !== 'string' || !/^[a-f0-9]{64}$/u.test(shaValue)) {
        return undefined;
      }
      externalReads.push({ path: pathValue, sha256: shaValue });
    }
    if (!externalReadsStillMatch(externalReads)) return undefined;
    const unchanged: unknown = Reflect.get(parsed, 'unchanged');
    const output: unknown = Reflect.get(parsed, 'output');
    const restored = unchanged === true ? { output: source, externalReads }
      : unchanged === false && typeof output === 'string' ? { output, externalReads } : undefined;
    if (restored) noteHandlerInstrumentationCacheUse(filePath, stat.mtimeMs);
    return restored;
  } catch {
    return undefined;
  }
}

function writeDiskInstrumentationCache(
  cacheRoot: string,
  diskKey: string,
  source: string,
  entry: MemoryInstrumentationCacheEntry,
): void {
  if (entry.externalReads.length > maximumDiskInstrumentationExternalReads) return;
  const unchanged = entry.output === source;
  if (!unchanged && Buffer.byteLength(entry.output, 'utf8') > maximumDiskInstrumentationCacheEntryBytes) return;
  const bucket = join(cacheRoot, diskKey.slice(0, 2));
  const filePath = join(bucket, `${diskKey}.json`);
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    if (!ensuredDiskCacheBuckets.has(bucket)) {
      mkdirSync(bucket, { recursive: true, mode: 0o700 });
      ensuredDiskCacheBuckets.add(bucket);
    }
    const payload = JSON.stringify({
      v: 1,
      key: diskKey,
      externalReads: entry.externalReads,
      unchanged,
      ...(unchanged ? {} : { output: entry.output }),
    });
    if (Buffer.byteLength(payload, 'utf8') > maximumDiskInstrumentationCacheEntryBytes) return;
    writeFileSync(tmpPath, payload, { mode: 0o600 });
    renameSync(tmpPath, filePath);
    noteHandlerInstrumentationCacheWrite(cacheRoot);
  } catch {
    try { unlinkSync(tmpPath); } catch { /* Best-effort cleanup of temp file. */ }
  }
}

export function handlerSourceMetadataPlugin(
  entrypoint: string,
  options: { readonly includeMaintainedPackages?: boolean; readonly runtimeGraph?: ApplicationGraph;
    /** Only discovery and host composition may retain a physical authoring-tool origin. */
    readonly preserveAuthoringToolOrigin?: boolean;
    /** @internal Fixed byte-only discovery reproof; never used to evaluate an overlay. */
    readonly discoveryBaseline?: CompilerDiscoveryBaselines } = {},
): Plugin {
  const baselines=snapshotCompilerDiscoveryBaselines(options.discoveryBaseline);
  return {
    name: 'archimancy-handler-source-metadata',
    setup(buildContext) {
      const admitted = admittedApplicationDurableHandlerModule(options.runtimeGraph);
      if (admitted) {
        const lookups = applicationAdmittedDurableHandlerModulePaths();
        buildContext.onLoad({ filter: /application-admitted-durable-handlers\.[cm]?[jt]s$/ }, args => {
          if (args.namespace !== 'file' || !lookups.has(realpathSync(args.path))) return undefined;
          return { contents: admitted, loader: 'js', resolveDir: dirname(args.path) };
        });
      }
      const adapters = bundledApplicationRuntimeAdapterModule(options.runtimeGraph);
      if (adapters) {
        const lookups = applicationBundledRuntimeAdapterModulePaths();
        buildContext.onLoad({ filter: /application-bundled-runtime-adapters\.[cm]?[jt]s$/ }, args => {
          if (args.namespace !== 'file' || !lookups.has(realpathSync(args.path))) return undefined;
          // The application's install provides its selected implementations' adapters.
          return { contents: adapters, loader: 'js', resolveDir: dirname(resolve(entrypoint)) };
        });
      }
      if (options.runtimeGraph) {
        // Every runtime bundle, whatever its workload kind, is a compiled
        // runtime: registrations its modules repeat never resolve callback
        // sources, so it never reads the authoring tree it runs without.
        const marker = applicationCompiledRuntimeModulePaths();
        buildContext.onLoad({ filter: /application-compiled-runtime\.[cm]?[jt]s$/ }, args => {
          if (args.namespace !== 'file' || !marker.has(realpathSync(args.path))) return undefined;
          return { contents: compiledApplicationRuntimeModule, loader: 'js', resolveDir: dirname(args.path) };
        });
      }
      // The end of a build is the cache's quiet moment: refresh reused entries
      // and bound the cache there, never while modules load.
      buildContext.onEnd(() => { void settleHandlerInstrumentationCache().catch(() => {}); });
      let ownedPatchManifests: OwnedDependencyManifestCache = new Map();
      // Guard for minimal test plugin stubs that provide only onEnd/onLoad.
      if (typeof buildContext.onStart === 'function') {
        buildContext.onStart(() => { ownedPatchManifests = new Map(); });
      }
      buildContext.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async (args) => {
        // Every bundle this plugin builds carries the Archimancy-owned dependency patches, whatever the
        // application's install declares: a bundled dependency never sees the native installation's patch entry.
        if (args.namespace === 'file' && ownedDependencyPatchPathFilter.test(args.path)) {
          return loadOwnedDependencyPatchedFile(args.path, ownedPatchManifests);
        }
        if (
          args.namespace !== 'file'
          || !applicationCallbackModuleIsInstrumentable(args.path)
          // Generated factories are already admitted and never transformed.
          // Let esbuild read them once instead of doing an unused plugin read.
          || /\.generated\.[cm]?[jt]sx?$/u.test(args.path)
        ) return undefined;
        const baseline = baselines.get(args.path);
        const source = baseline ? baseline.source : await readFile(args.path, 'utf8');
        if (baseline) currentArtifactWitnessSession()?.transformed(`discovery-baseline:${args.path}`, baseline.source);
        const authoringSource = options.preserveAuthoringToolOrigin
          && /(?:^|[\\/])application-build-tool\.(?:ts|js)$/u.test(args.path)
          && applicationPackageName(args.path) === '@archimancy/archimancy'
          ? preserveApplicationBuildToolOrigin(source, realpathSync(args.path)) : source;
        const instrumented = instrumentApplicationRuntimeModule(
          entrypoint,
          args.path,
          authoringSource,
          options,
        );
        if (instrumented === source && !baseline) return undefined;
        const extension = extname(args.path);
        const loader = extension === '.tsx'
          ? 'tsx'
          : extension === '.jsx'
            ? 'jsx'
            : extension === '.js' || extension === '.mjs' || extension === '.cjs'
              ? 'js'
              : 'ts';
        return { contents: instrumented, loader, resolveDir: dirname(args.path) };
      });
    },
  };
}

/**
 * Preserve authored callback source and dependency metadata in every generated
 * server-runtime bundle that can transitively import an application module.
 *
 * Discovery, generated workers, and framework-hosted Vite SSR must share this
 * exact transform. Otherwise a production minifier can rename a module-local
 * handle while the imported application replays registration, making runtime
 * behavior diverge from the graph that the compiler admitted.
 *
 * @internal
 */
export function instrumentApplicationRuntimeModule(
  entrypoint: string,
  sourceFile: string,
  source: string,
  options: {
    readonly includeMaintainedPackages?: boolean;
    /**
     * Portable callback provenance to emit into a framework-hosted artifact.
     * `sourceFile` remains the physical path used for source parsing and
     * import resolution; only compiler-generated metadata may use this value.
     */
    readonly sourceMetadataFile?: string;
  } = {},
): string {
  if (!applicationCallbackModuleIsInstrumentable(sourceFile)) return source;
  // Generated callback factories already contain the compiler-admitted source
  // and bindings. Re-instrumenting them embeds output-directory paths in the
  // artifact, breaks reproducible digests, and needlessly parses very large
  // generated runtime modules.
  if (/\.generated\.[cm]?[jt]sx?$/u.test(sourceFile)) return source;
  const applicationOwned = applicationPackageOwnsModule(entrypoint, sourceFile);
  const providerRuntimeOnly = !applicationOwned && options.includeMaintainedPackages === false;
  // Reusable workspace/maintained packages can define genuine public private
  // constructors. Preserve those declarations before minification, without
  // decorating unrelated package HTTP/workflow callbacks or helper graphs.
  if (providerRuntimeOnly && !source.includes('defineApplicationProviderRuntime')) return source;
  const ownsDependencies = !providerRuntimeOnly && applicationCallbackModuleOwnsDependencies(entrypoint, sourceFile);
  const moduleIdentity = portableApplicationModuleIdentity(entrypoint, sourceFile);
  const sourcePackageName = applicationPackageName(sourceFile) ?? '';
  const mode = providerRuntimeOnly ? 'private-provider' : options.includeMaintainedPackages === false ? 'application' : 'maintained';
  // The transform reads the module, never the application importing it: the
  // entrypoint enters only through the ownership bits and module identity
  // below. Keying on those, not the entrypoint, lets every application on this
  // machine reuse one instrumentation of an unchanged framework or package module.
  const cacheKey = createHash('sha256')
    .update(sourceFile)
    .update('\0')
    .update(mode)
    .update('\0')
    .update(options.sourceMetadataFile ?? sourceFile)
    .update('\0')
    .update(applicationOwned ? '1' : '0')
    .update(ownsDependencies ? '1' : '0')
    .update('\0')
    .update(sourcePackageName)
    .update('\0')
    .update(moduleIdentity)
    .update('\0')
    .update(source)
    .digest('hex');
  const cached = applicationRuntimeModuleInstrumentationCache.get(cacheKey);
  if (cached !== undefined && externalReadsStillMatch(cached.externalReads)) return cached.output;
  const witnessActive = currentArtifactWitnessSession() !== undefined;
  const diskCacheRoot = witnessActive ? undefined : handlerInstrumentationDiskCacheRoot();
  const transformFingerprint = diskCacheRoot ? handlerInstrumentationTransformFingerprint() : undefined;
  const diskKey = diskCacheRoot && transformFingerprint
    ? createHash('sha256')
        .update('archimancy.handler-instrumentation-cache/v2\0')
        .update(transformFingerprint)
        .update('\0')
        .update(cacheKey)
        .digest('hex')
    : undefined;
  // One directory per transform version, so retention can retire a whole
  // superseded version and bound the current one (handler-instrumentation-cache-retention.ts).
  const diskCacheVersion = diskCacheRoot && transformFingerprint ? join(diskCacheRoot, transformFingerprint) : undefined;
  if (diskCacheVersion && diskKey) {
    const diskCached = readDiskInstrumentationCache(diskCacheVersion, diskKey, source);
    if (diskCached !== undefined) {
      if (applicationRuntimeModuleInstrumentationCache.size >= maximumApplicationRuntimeModuleInstrumentationEntries) {
        const oldest = applicationRuntimeModuleInstrumentationCache.keys().next().value;
        if (oldest) applicationRuntimeModuleInstrumentationCache.delete(oldest);
      }
      applicationRuntimeModuleInstrumentationCache.set(cacheKey, diskCached);
      return diskCached.output;
    }
  }
  const observedExternalReads = new Map<string, string>();
  const instrumented = withCallbackProvenanceReadObserver((path, readSource) => {
    if (!observedExternalReads.has(path)) {
      observedExternalReads.set(path, createHash('sha256').update(readSource, 'utf8').digest('hex'));
    }
  }, () => instrumentApplicationCallbackRegistrations(
    source,
    sourceFile,
    ownsDependencies,
    moduleIdentity,
    true,
    options.sourceMetadataFile,
    providerRuntimeOnly,
  ));
  const entry: MemoryInstrumentationCacheEntry = {
    output: instrumented,
    externalReads: [...observedExternalReads].map(([path, sha256]) => ({ path, sha256 })),
  };
  if (
    applicationRuntimeModuleInstrumentationCache.size
    >= maximumApplicationRuntimeModuleInstrumentationEntries
  ) {
    const oldest = applicationRuntimeModuleInstrumentationCache.keys().next().value;
    if (oldest) applicationRuntimeModuleInstrumentationCache.delete(oldest);
  }
  applicationRuntimeModuleInstrumentationCache.set(cacheKey, entry);
  if (diskCacheVersion && diskKey) writeDiskInstrumentationCache(diskCacheVersion, diskKey, source, entry);
  return instrumented;
}

/**
 * Archimancy packages and packages that declare the authoring API as a runtime
 * dependency register callback-bearing modules on an application's behalf.
 * Instrument their published JavaScript before esbuild rewrites dynamic
 * imports and module bindings; the authored callback source is otherwise
 * replaced with esbuild-private identifiers that the static closure compiler
 * cannot reconstruct.
 *
 * Every other installed dependency remains untouched: it never declared
 * Archimancy callbacks, so its bytes are not parsed or rewritten.
 */
export function applicationCallbackModuleIsInstrumentable(
  sourceFile: string,
): boolean {
  const installed = installedPackage(sourceFile);
  return installed === undefined || archimancyAuthoringPackage(installed.root, installed.name);
}

/** The installed package that contains a node_modules module, from its path alone. */
function installedPackage(sourceFile: string): { readonly root: string; readonly name: string } | undefined {
  const normalized = sourceFile.replaceAll('\\', '/');
  const marker = '/node_modules/';
  const dependency = normalized.lastIndexOf(marker);
  if (dependency === -1) return undefined;
  const segments = normalized.slice(dependency + marker.length).split('/');
  const name = (segments[0]?.startsWith('@') ? segments.slice(0, 2) : segments.slice(0, 1)).join('/');
  return { name, root: sourceFile.slice(0, dependency + marker.length + name.length) };
}

function archimancyAuthoringPackage(root: string, name: string | undefined): boolean {
  return name?.startsWith('@archimancy/') === true || packageManifest(root)?.authoring === true;
}

/**
 * Instruments every callback-bearing authoring registrar before discovery
 * evaluates the entrypoint. This is an internal compiler regression seam.
 */
export function instrumentApplicationCallbackRegistrations(
  source: string,
  sourceFile: string,
  attachDependencyMetadata = true,
  moduleIdentity = portableApplicationModuleIdentity(sourceFile, sourceFile),
  deferDependencyValueReads = true,
  sourceMetadataFile = sourceFile,
  providerRuntimeOnly = false,
): string {
  const file = ts.createSourceFile(
    sourceFile,
    source,
    ts.ScriptTarget.Latest,
    true,
    sourceFile.endsWith('.tsx')
      ? ts.ScriptKind.TSX
      : sourceFile.endsWith('.jsx')
        ? ts.ScriptKind.JSX
        : sourceFile.endsWith('.js') || sourceFile.endsWith('.mjs') || sourceFile.endsWith('.cjs')
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS,
  );
  const dependencyMetadata = attachDependencyMetadata
    ? applicationCallbackDependencyMetadataStatementsByName(
        file,
        sourceFile,
        moduleIdentity,
        deferDependencyValueReads,
      )
    : new Map<string, readonly ts.Statement[]>();
  const maintainedProviderTokenOwner = applicationPackageName(sourceFile) === '@archimancy/archimancy';
  let changed = false;
  const transformer: ts.TransformerFactory<ts.SourceFile> = (context) => {
    const visit: ts.Visitor = (node) => {
      if (ts.isCallExpression(node)) {
        const applicationArguments = decorateApplicationCallbackArguments(
          node, file, sourceFile, visit, maintainedProviderTokenOwner, providerRuntimeOnly,
        );
        if (!providerRuntimeOnly && isHandlerRegistrationCall(node) && node.arguments.length > 0) {
          const visitedArguments = applicationArguments
            ?? node.arguments.map((argument) => ts.visitNode(argument, visit) as ts.Expression);
          const decoratedArguments = visitedArguments.map((argument, index) =>
            decorateHandlerCandidate(argument, file, sourceFile, visit, true, node.arguments[index]));
          changed = true;
          return ts.factory.updateCallExpression(
            node,
            ts.visitNode(node.expression, visit) as ts.Expression,
            node.typeArguments,
            decoratedArguments,
          );
        }
        if (applicationArguments) {
          changed = true;
          return ts.factory.updateCallExpression(
            node,
            ts.visitNode(node.expression, visit) as ts.Expression,
            node.typeArguments,
            applicationArguments,
          );
        }
      }
      return ts.visitEachChild(node, visit, context);
    };
    return (root) => ts.visitNode(root, visit) as ts.SourceFile;
  };
  const transformed = ts.transform(file, [transformer]);
  try {
    const transformedFile = transformed.transformed[0] as ts.SourceFile;
    const statements = dependencyMetadata.size > 0
      ? transformedFile.statements.flatMap((statement) => [
          statement,
          ...topLevelCallableNames(statement).flatMap(
            (name) => dependencyMetadata.get(name) ?? [],
          ),
        ])
      : transformedFile.statements;
    const output = statements === transformedFile.statements
      ? transformedFile
      : ts.factory.updateSourceFile(transformedFile, statements);
    if (!changed && dependencyMetadata.size === 0) return source;
    const portableOutput = sourceMetadataFile === sourceFile
      ? output
      : rewriteGeneratedSourceMetadata(output, sourceFile, sourceMetadataFile);
    return ts.createPrinter({ newLine: ts.NewLineKind.LineFeed }).printFile(portableOutput);
  } finally {
    transformed.dispose();
  }
}

/**
 * Keep the physical source name available to TypeScript's parser and import
 * analysis while making only compiler-owned provenance portable. Compiler
 * factory calls attach an in-memory marker to source-location nodes before
 * generated statements are merged into the authored AST. Parsed authored
 * syntax cannot forge that marker, regardless of its object/descriptor shape.
 */
function rewriteGeneratedSourceMetadata(
  file: ts.SourceFile,
  sourceFile: string,
  sourceMetadataFile: string,
): ts.SourceFile {
  const transformer: ts.TransformerFactory<ts.SourceFile> = (context) => {
    const visit: ts.Visitor = (node) => {
      if (
        isCompilerGeneratedSourceMetadataProperty(node)
        && ts.isStringLiteral(node.initializer)
        && node.initializer.text === sourceFile
      ) {
        return ts.factory.updatePropertyAssignment(
          node,
          node.name,
          ts.factory.createStringLiteral(sourceMetadataFile),
        );
      }
      return ts.visitEachChild(node, visit, context);
    };
    return (root) => ts.visitNode(root, visit) as ts.SourceFile;
  };
  const transformed = ts.transform(file, [transformer]);
  try {
    return transformed.transformed[0] as ts.SourceFile;
  } finally {
    transformed.dispose();
  }
}

function topLevelCallableNames(statement: ts.Statement): readonly string[] {
  if (ts.isFunctionDeclaration(statement) && statement.name) {
    return [statement.name.text];
  }
  if (!ts.isVariableStatement(statement)) return [];
  return statement.declarationList.declarations.flatMap((declaration) =>
    ts.isIdentifier(declaration.name)
    && declaration.initializer
    && (
      ts.isArrowFunction(declaration.initializer)
      || ts.isFunctionExpression(declaration.initializer)
    )
      ? [declaration.name.text]
      : []);
}

/** Internal regression seam for monorepo callback-discovery ownership. */
export function applicationPackageOwnsModule(entrypoint: string, sourceFile: string): boolean {
  return applicationPackageRoot(entrypoint) === applicationPackageRoot(sourceFile);
}

/**
 * Recursive callback dependency metadata is trusted for application-authored
 * modules and Archimancy authoring packages. Workspace source aliases and packed
 * dependencies must receive the same treatment; otherwise a maintained package
 * callback can be discovered while its module-local helper graph is discarded.
 */
export function applicationCallbackModuleOwnsDependencies(
  entrypoint: string,
  sourceFile: string,
): boolean {
  if (applicationPackageOwnsModule(entrypoint, sourceFile)) return true;
  const installed = installedPackage(sourceFile);
  if (installed && archimancyAuthoringPackage(installed.root, installed.name)) return true;
  const root = applicationPackageRoot(sourceFile);
  return archimancyAuthoringPackage(root, packageManifest(root)?.name);
}

/** @internal Canonical source package boundary for a trusted API-owned module path. */
export function applicationSourceWorkspaceRoot(entrypoint: string): string {
  if (!isAbsolute(entrypoint) || /[\0\r\n]/u.test(entrypoint)) {
    throw new Error('LOCAL_NATIVE_COMPILER_DISCOVERY_INVALID: workspace root requires an absolute source module');
  }
  const source = realpathSync(entrypoint);
  const root = applicationPackageRoot(source);
  if (!statSync(source).isFile() || root === dirname(root) || !existsSync(join(root, 'package.json'))
    || !statSync(join(root, 'package.json')).isFile()) {
    throw new Error('LOCAL_NATIVE_COMPILER_DISCOVERY_INVALID: source package root is unresolved');
  }
  return realpathSync(root);
}

function applicationPackageRoot(entrypoint: string): string {
  // CLI entrypoints are commonly authored relative to the consumer cwd while
  // esbuild onLoad paths are absolute. Package ownership must not depend on
  // that representational difference or production artifact builds will skip
  // the application callback transform even though discovery admitted it.
  const startDir = dirname(resolve(entrypoint));
  const cacheable = !currentArtifactWitnessSession() && startDir.replaceAll('\\', '/').includes('/node_modules/');
  if (cacheable) {
    const cached = nodeModulesPackageRootCache.get(startDir);
    if (cached !== undefined) return cached;
  }
  let current = startDir;
  const filesystemRoot = dirname(current) === current ? current : undefined;
  while (true) {
    if (existsSync(join(current, 'package.json'))) {
      if (cacheable && nodeModulesPackageRootCache.size < 4_096) nodeModulesPackageRootCache.set(startDir, current);
      return current;
    }
    const parent = dirname(current);
    if (parent === current || current === filesystemRoot) return dirname(entrypoint);
    current = parent;
  }
}

function applicationPackageName(sourceFile: string): string | undefined {
  return packageManifest(applicationPackageRoot(sourceFile))?.name;
}

function packageManifest(root: string): PackageManifest | undefined {
  const cacheable = !currentArtifactWitnessSession() && root.replaceAll('\\', '/').includes('/node_modules/');
  if (cacheable && nodeModulesPackageManifestCache.has(root)) {
    return nodeModulesPackageManifestCache.get(root) ?? undefined;
  }
  let manifest: PackageManifest | undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const name: unknown = parsed && typeof parsed === 'object' ? Reflect.get(parsed, 'name') : undefined;
    manifest = { ...(typeof name === 'string' ? { name } : {}), authoring: manifestDeclaresArchimancyAuthoringApi(parsed) };
  } catch {
    manifest = undefined;
  }
  if (cacheable && nodeModulesPackageManifestCache.size < 4_096) nodeModulesPackageManifestCache.set(root, manifest ?? null);
  return manifest;
}

function portableApplicationModuleIdentity(
  entrypoint: string,
  sourceFile: string,
): string {
  const value = relative(applicationPackageRoot(entrypoint), sourceFile)
    .replaceAll('\\', '/');
  return value.startsWith('../') || value === ''
    ? sourceFile.split(/[\\/]/).at(-1) ?? sourceFile
    : value;
}

function decorateHandlerCandidate(
  argument: ts.Expression,
  file: ts.SourceFile,
  sourceFile: string,
  visit: ts.Visitor,
  alreadyVisited = false,
  sourceArgument?: ts.Expression,
): ts.Expression {
  const position = file.getLineAndCharacterOfPosition((sourceArgument ?? argument).getStart(file));
  const candidate = ts.factory.createIdentifier('__archimancyHandlerCandidate');
  const metadata = ts.factory.createObjectLiteralExpression([
    compilerGeneratedSourceMetadataProperty('file', sourceFile),
    ts.factory.createPropertyAssignment('line', ts.factory.createNumericLiteral(position.line + 1)),
    ts.factory.createPropertyAssignment('column', ts.factory.createNumericLiteral(position.character + 1)),
  ]);
  const decorated = ts.factory.createCallExpression(
    ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier('Object'), 'defineProperty'),
    undefined,
    [
      candidate,
      ts.factory.createCallExpression(
        ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier('Symbol'), 'for'),
        undefined,
        [ts.factory.createStringLiteral('archimancy.handlerSourceModule')],
      ),
      ts.factory.createObjectLiteralExpression([
        ts.factory.createPropertyAssignment('configurable', ts.factory.createTrue()),
        ts.factory.createPropertyAssignment('value', metadata),
      ]),
    ],
  );
  const decorateIfFunction = ts.factory.createArrowFunction(
    undefined,
    undefined,
    [ts.factory.createParameterDeclaration(undefined, undefined, candidate)],
    undefined,
    ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
    ts.factory.createConditionalExpression(
      ts.factory.createBinaryExpression(
        ts.factory.createTypeOfExpression(candidate),
        ts.factory.createToken(ts.SyntaxKind.EqualsEqualsEqualsToken),
        ts.factory.createStringLiteral('function'),
      ),
      ts.factory.createToken(ts.SyntaxKind.QuestionToken),
      decorated,
      ts.factory.createToken(ts.SyntaxKind.ColonToken),
      candidate,
    ),
  );
  return ts.factory.createCallExpression(
    ts.factory.createParenthesizedExpression(decorateIfFunction),
    undefined,
    [alreadyVisited ? argument : ts.visitNode(argument, visit) as ts.Expression],
  );
}

function isHandlerRegistrationCall(node: ts.CallExpression): boolean {
  return ts.isPropertyAccessExpression(node.expression)
    && ['reconcile', 'created', 'updated', 'deleted', 'finalize', 'statusChanged'].includes(node.expression.name.text);
}
