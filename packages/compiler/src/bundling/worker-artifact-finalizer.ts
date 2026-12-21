import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type {
  ApplicationFrameworkCredentialDependency,
  ApplicationFrameworkCredentialKind,
} from '@archimancy/deployment-contract';
import type { BuildOptions, Metafile, Plugin } from 'esbuild';
import {
  emitGeneratedApplicationContainer,
  type GeneratedApplicationContainerArtifact,
} from '../application-containers/index.js';
import {
  assertGeneratedRuntimeModuleClosureCurrent,
  captureGeneratedRuntimeModuleClosure,
  type GeneratedRuntimeModuleClosure,
} from '../application-containers/module-closure.js';
import { applicationFrameworkCredentialDependencies } from '../application-framework-credentials.js';
import { generatedRuntimeBundleFrame } from '../generated-runtime-banner.js';
import {
  generatedEsmGlobalDefinitions,
  generatedNodeRuntimeMainFields,
  generatedRuntimeNodePaths,
} from '../node-module-resolution.js';
import { assertGeneratedRuntimeBindingsClosed } from '../pipeline/generated-runtime-binding-preflight.js';
import { nativeRuntimeImports } from './native-runtime-installation.js';
import { build } from './observed-esbuild.js';

export interface GeneratedNodeBundleBaseOptions {
  /** Application entrypoint used to derive default `nodePaths` when `nodePaths` is omitted. */
  readonly applicationEntrypoint?: string;
  /** Resolve `applicationEntrypoint` before computing `dirname(...)` (used by grouped entry builds). */
  readonly resolveEntrypoint?: boolean;
  /** Explicit `nodePaths` override (takes precedence over `applicationEntrypoint`). */
  readonly nodePaths?: readonly string[];
  /** Explicit `define` override; defaults to `generatedEsmGlobalDefinitions()` unless `includeEsmGlobals` is false. */
  readonly define?: Readonly<Record<string, string>>;
  /** Whether to inject `generatedEsmGlobalDefinitions()` (default: true). */
  readonly includeEsmGlobals?: boolean;
  /** Soft line-wrapping limit for emitted bundles (default: 160). */
  readonly lineLimit?: number;
  /** Emit an external sourcemap without embedded source content (default: 'external'). */
  readonly sourcemap?: 'external' | false;
  /** Explicit export conditions override (default: `generatedNodeRuntimeConditions`). */
  readonly conditions?: readonly string[];
  /** Disable template literals in lowered output (default: false). */
  readonly disableTemplateLiterals?: boolean;
}

/** Default esbuild export conditions for runtime worker and HTTP bundles (excludes deploy-time TypeKro / Kubernetes emission). */
export const generatedNodeRuntimeConditions = ['archimancy-runtime', 'module'] as const;

export interface BuildGeneratedNodeBundleOptions extends GeneratedNodeBundleBaseOptions {
  readonly entryPoint: string;
  readonly outfile: string;
  readonly plugins: readonly Plugin[];
}

export interface GeneratedWorkerModuleClosureInput {
  readonly root: string;
  readonly modules: readonly string[];
}

export interface FinalizeGeneratedWorkerArtifactContext {
  readonly container: GeneratedApplicationContainerArtifact;
  readonly digest: `sha256:${string}`;
  readonly sizeBytes: number;
  readonly frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
}

export interface FinalizeGeneratedWorkerArtifactManifestContext<TResources>
  extends FinalizeGeneratedWorkerArtifactContext {
  readonly resources: TResources;
}

export interface FinalizeGeneratedWorkerArtifactOptions<TResources> {
  readonly graphName: string;
  readonly workloadName: string;
  readonly role: string;
  readonly artifactDir: string;
  readonly sourcePath: string;
  readonly sourceMapPath?: string;
  readonly entrypoint: string;
  readonly baseImage: string;
  readonly metafile: Metafile;
  readonly manifestPath?: string;
  readonly metafilePath?: string;
  readonly moduleClosure?: GeneratedWorkerModuleClosureInput;
  readonly verifyBindingsClosed?: boolean | undefined;
  readonly recordExecutionFiles?: boolean | undefined;
  readonly packRetainedRuntime?: boolean | undefined;
  readonly sourceDigest?: string;
  readonly command?: readonly string[];
  readonly destinationDirectory?: string;
  readonly migrationRuntime?: {
    readonly nodeImage: string;
    readonly sqlSourcePath: string;
    readonly sqlDigest: string;
  };
  readonly collectFrameworkCredentials?: boolean;
  readonly credentialKindOverrides?: Readonly<Record<string, ApplicationFrameworkCredentialKind>>;
  readonly filterFrameworkCredentials?: (
    dependency: ApplicationFrameworkCredentialDependency,
  ) => boolean;
  readonly buildResources: (context: FinalizeGeneratedWorkerArtifactContext) => TResources;
  readonly buildManifest?: (
    context: FinalizeGeneratedWorkerArtifactManifestContext<TResources>,
  ) => unknown;
}

export interface FinalizedGeneratedWorkerArtifact<TResources> {
  readonly source: string;
  readonly digest: `sha256:${string}`;
  readonly sizeBytes: number;
  readonly moduleClosure?: GeneratedRuntimeModuleClosure;
  readonly container: GeneratedApplicationContainerArtifact;
  readonly resources: TResources;
  readonly frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
}

/** Shared esbuild Node 22 ESM bundle options used across generated worker families. */
export function generatedNodeBundleOptions(
  options: GeneratedNodeBundleBaseOptions = {},
): BuildOptions {
  const baseDir = options.applicationEntrypoint
    ? dirname(options.resolveEntrypoint ? resolve(options.applicationEntrypoint) : options.applicationEntrypoint)
    : undefined;
  const define = options.define ?? (options.includeEsmGlobals === false ? undefined : generatedEsmGlobalDefinitions());
  return {
    bundle: true,
    platform: 'node',
    conditions: options.conditions ? [...options.conditions] : [...generatedNodeRuntimeConditions],
    mainFields: generatedNodeRuntimeMainFields(),
    ...(define ? { define: { ...define } } : {}),
    target: 'node22',
    legalComments: 'none',
    minify: true,
    keepNames: true,
    lineLimit: options.lineLimit ?? 160,
    ...(options.sourcemap !== false ? { sourcemap: 'external', sourcesContent: false } : {}),
    nodePaths: options.nodePaths ? [...options.nodePaths] : [...generatedRuntimeNodePaths(baseDir)],
    ...generatedRuntimeBundleFrame,
    ...(options.disableTemplateLiterals ? { supported: { 'template-literal': false } } : {}),
  };
}

/** Build options for one single-entry Node ESM worker bundle with metafile capture. */
export function buildGeneratedNodeBundleOptions(
  options: BuildGeneratedNodeBundleOptions,
): BuildOptions & {
  readonly entryPoints: string[];
  readonly outfile: string;
  readonly metafile: true;
} {
  return {
    ...generatedNodeBundleOptions(options),
    entryPoints: [options.entryPoint],
    outfile: options.outfile,
    format: 'esm',
    // Every .mjs bundle is unconditionally strict under ECMAScript ESM rules;
    // disabling TS alwaysStrict prevents esbuild's nondeterministic "use strict";
    // directive emission inside __esm lazy-init thunks across parallel builds.
    tsconfigRaw: { compilerOptions: { alwaysStrict: false, jsx: 'react-jsx' } },
    metafile: true,
    plugins: [...options.plugins],
  };
}

/** Bundle one generated Node ESM worker module through the observed esbuild pipeline. */
export async function buildGeneratedNodeBundle(
  options: BuildGeneratedNodeBundleOptions,
) {
  return build(buildGeneratedNodeBundleOptions(options));
}

/** Resolved `.mjs` output paths produced by an esbuild metafile. */
export function emittedJavaScriptOutputs(metafile: Metafile): readonly string[] {
  return Object.keys(metafile.outputs)
    .filter(path => path.endsWith('.mjs'))
    .map(path => resolve(path));
}

const cachedFileFrameworkCredentials = new Map<string, readonly ApplicationFrameworkCredentialDependency[]>();
const maximumCachedFileFrameworkCredentials = 256;
const serializedMetafiles = new WeakMap<Metafile, string>();
const lastWrittenMetafiles = new Map<string, { readonly metafile: Metafile; readonly stat: BigIntStats }>();
const maximumLastWrittenMetafiles = 64;

function sameBigIntFileStat(a: BigIntStats, b: BigIntStats): boolean {
  return a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function frameworkCredentialOverrideKey(
  additional?: Readonly<Record<string, ApplicationFrameworkCredentialKind>>,
): string {
  if (!additional) return '';
  const entries = Object.entries(additional).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(entries);
}

function rememberFileFrameworkCredentials(
  key: string,
  dependencies: readonly ApplicationFrameworkCredentialDependency[],
): void {
  cachedFileFrameworkCredentials.delete(key);
  cachedFileFrameworkCredentials.set(key, dependencies);
  while (cachedFileFrameworkCredentials.size > maximumCachedFileFrameworkCredentials) {
    const oldest = cachedFileFrameworkCredentials.keys().next().value;
    if (oldest === undefined) break;
    cachedFileFrameworkCredentials.delete(oldest);
  }
}

/** Deduplicated, sorted framework credential dependencies scanned across one or more generated modules. */
export function collectFrameworkCredentialsFromSources(
  sources: readonly string[],
  additional?: Readonly<Record<string, ApplicationFrameworkCredentialKind>>,
): readonly ApplicationFrameworkCredentialDependency[] {
  return [
    ...new Map(
      sources
        .flatMap(text => applicationFrameworkCredentialDependencies(text, additional))
        .map(row => [row.environmentName, row]),
    ).values(),
  ].sort((left, right) =>
    left.environmentName < right.environmentName ? -1 : left.environmentName > right.environmentName ? 1 : 0,
  );
}

/**
 * Finalize one bundled worker artifact: verify closed bindings when requested,
 * hash entry source, capture optional shared-chunk module closures, emit the
 * immutable OCI container context, scan framework credentials across the entire
 * runtime closure, materialize resources, and persist manifest/metafile JSON.
 */
export async function finalizeGeneratedWorkerArtifact<TResources>(
  options: FinalizeGeneratedWorkerArtifactOptions<TResources>,
): Promise<FinalizedGeneratedWorkerArtifact<TResources>> {
  const source = await readFile(options.sourcePath, 'utf8');
  if (options.verifyBindingsClosed) {
    await assertGeneratedRuntimeBindingsClosed(source);
  }
  // The public artifact digest always authenticates the entry module bytes;
  // complete selected module identity belongs to the container/image closure.
  const digest: `sha256:${string}` = `sha256:${createHash('sha256').update(source).digest('hex')}`;
  const resolvedEntry = resolve(options.sourcePath);
  let moduleClosure: GeneratedRuntimeModuleClosure | undefined;
  if (options.moduleClosure) {
    const uniqueModules = [...new Set([
      resolvedEntry,
      ...options.moduleClosure.modules.map(path => resolve(path)),
    ])];
    if (uniqueModules.length > 1) {
      moduleClosure = await captureGeneratedRuntimeModuleClosure(
        resolve(options.moduleClosure.root),
        resolvedEntry,
        uniqueModules,
      );
    }
  }
  const sizeBytes = moduleClosure
    ? moduleClosure.files.reduce((sum, file) => sum + file.bytes, 0)
    : Buffer.byteLength(source);
  const container = await emitGeneratedApplicationContainer({
    nativePackages: nativeRuntimeImports(options.metafile),
    ...(moduleClosure ? { moduleClosure } : {}),
    ...(options.recordExecutionFiles !== undefined ? { recordExecutionFiles: options.recordExecutionFiles } : {}),
    ...(options.packRetainedRuntime ? { packRetainedRuntime: true } : {}),
    graphName: options.graphName,
    workloadName: options.workloadName,
    role: options.role,
    artifactDir: options.artifactDir,
    sourcePath: options.sourcePath,
    ...(options.sourceMapPath !== undefined ? { sourceMapPath: options.sourceMapPath } : {}),
    entrypoint: options.entrypoint,
    ...(options.command ? { command: options.command } : {}),
    ...(options.destinationDirectory ? { destinationDirectory: options.destinationDirectory } : {}),
    baseImage: options.baseImage,
    sourceDigest: options.sourceDigest ?? moduleClosure?.digest ?? digest,
    ...(options.migrationRuntime ? { migrationRuntime: options.migrationRuntime } : {}),
  });
  let frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[] = [];
  if (options.collectFrameworkCredentials !== false) {
    let collected: readonly ApplicationFrameworkCredentialDependency[];
    if (moduleClosure) {
      const overrideKey = frameworkCredentialOverrideKey(options.credentialKindOverrides);
      const freshlyScanned: { readonly key: string; readonly deps: readonly ApplicationFrameworkCredentialDependency[] }[] = [];
      const perFile = await Promise.all(moduleClosure.files.map(async file => {
        const key = `${file.digest}\0${overrideKey}`;
        const cached = cachedFileFrameworkCredentials.get(key);
        if (cached !== undefined) return cached;
        const text = await readFile(join(moduleClosure.root, file.path), 'utf8');
        const deps = Object.freeze(applicationFrameworkCredentialDependencies(text, options.credentialKindOverrides));
        freshlyScanned.push({ key, deps });
        return deps;
      }));
      await assertGeneratedRuntimeModuleClosureCurrent(moduleClosure);
      // Cache only after closure currentness proves every freshly read file
      // matched its declared digest on disk.
      for (const entry of freshlyScanned) rememberFileFrameworkCredentials(entry.key, entry.deps);
      collected = [
        ...new Map(perFile.flat().map(row => [row.environmentName, row])).values(),
      ].sort((left, right) =>
        left.environmentName < right.environmentName ? -1 : left.environmentName > right.environmentName ? 1 : 0,
      );
    } else {
      collected = collectFrameworkCredentialsFromSources(
        [source],
        options.credentialKindOverrides,
      );
    }
    frameworkCredentials = options.filterFrameworkCredentials
      ? collected.filter(options.filterFrameworkCredentials)
      : collected;
  } else if (moduleClosure) {
    await assertGeneratedRuntimeModuleClosureCurrent(moduleClosure);
  }
  const resources = options.buildResources({
    container,
    digest,
    sizeBytes,
    frameworkCredentials,
  });
  if (options.manifestPath && options.buildManifest) {
    const manifest = options.buildManifest({
      container,
      digest,
      sizeBytes,
      resources,
      frameworkCredentials,
    });
    await writeFile(options.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  if (options.metafilePath) {
    const priorWrite = lastWrittenMetafiles.get(options.metafilePath);
    const currentStat = priorWrite?.metafile === options.metafile
      ? await lstat(options.metafilePath, { bigint: true }).catch(() => undefined)
      : undefined;
    if (!currentStat || !priorWrite || !sameBigIntFileStat(priorWrite.stat, currentStat)) {
      let serialized = serializedMetafiles.get(options.metafile);
      if (serialized === undefined) {
        serialized = `${JSON.stringify(options.metafile, null, 2)}\n`;
        serializedMetafiles.set(options.metafile, serialized);
      }
      await writeFile(options.metafilePath, serialized);
      const afterStat = await lstat(options.metafilePath, { bigint: true }).catch(() => undefined);
      if (afterStat?.isFile()) {
        lastWrittenMetafiles.delete(options.metafilePath);
        lastWrittenMetafiles.set(options.metafilePath, { metafile: options.metafile, stat: afterStat });
        while (lastWrittenMetafiles.size > maximumLastWrittenMetafiles) {
          const oldest = lastWrittenMetafiles.keys().next().value;
          if (oldest === undefined) break;
          lastWrittenMetafiles.delete(oldest);
        }
      }
    }
  }
  return {
    source,
    digest,
    sizeBytes,
    ...(moduleClosure ? { moduleClosure } : {}),
    container,
    resources,
    frameworkCredentials,
  };
}
