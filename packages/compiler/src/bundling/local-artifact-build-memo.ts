/** @internal Byte reuse for the selected Local compiler. Current compiler and
 * original build evidence remain separate from any runtime adoption. */
import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BuildOptions, BuildResult, Metafile, Plugin } from 'esbuild';
import { ArtifactBuildByteCache, type ArtifactBuildOutput } from './artifact-build-cache.js';
import { isProtectedApplicationBuildInputPath } from './application-build-input-observation.js';
import { ArtifactWitnessSession, type ArtifactWitnessSnapshot } from './artifact-build-witnesses.js';
import { createPrivateArtifactByteCacheStore } from './artifact-byte-cache-store.js';
import { captureApplicationBuildResolutionChain } from './application-build-resolution-capture.js';
import { decodeApplicationBuildResolutionRows, observeApplicationBuildMetafileResolutions, sameApplicationBuildMetafilePaths } from './application-build-resolution-coverage.js';
import { isUnjoinedApplicationBuildReplay, replayApplicationBuildResolutions } from './application-build-resolution-replay.js';
import { witnessApplicationBuildFileTransforms } from './application-build-transform-witness.js';
import { compilerOwnedApiReference, compilerOwnedBuildSupplier, currentCompilerOwnedApiPort, reproveCompilerOwnedBuildSupplier } from './compiler-owned-api-port.js';
import { captureCompilerMetadataFence } from './compiler-build-configuration-witness.js';
import { assertCompilerExecutionUnitCurrent, compilerExecutionUnitBuildCacheIdentity, compilerExecutionUnitReference, type CompilerExecutionUnitOwner } from './compiler-execution-unit.js';
import { recordCompilationCacheDecision, recordHttpCachePublication } from '../pipeline/compilation-observation.js';
import { assertLocalDevCompilerUnitCurrent, localDevRuntimeFootprintScope } from '../pipeline/local-dev-runtime-footprint-scope.js';
import { collectGeneratedBuildInputs, reproveGeneratedBuildInputs, type GeneratedBuildInput } from './generated-build-input.js';
import { readApplicationDiscoveryInputBytes } from '../pipeline/application-discovery-inputs.js';
import { currentOwnedDiscoveryInputDirectories } from '../pipeline/entrypoint-discovery.js';
import { applicationSourceWorkspaceRoot } from '../pipeline/entrypoint-handler-instrumentation.js';
import {
  localArtifactBuildGenerationRoot, mappedLocalArtifactSourceMap,
  prepareLocalArtifactBuildPlacement, relocateLocalArtifactMetafile, type LocalArtifactBuildLayout,
} from './local-artifact-build-placement.js';
import { localHttpInputDirectoryHints } from './local-http-input-directory-hints.js';
import { nativeCompilerBuildFilePlugin } from './native-build-file-witness.js';
import { build } from './observed-esbuild.js';

type Options = BuildOptions & { readonly metafile: true };
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const metadataLimit = 4 * 1024 * 1024;

type UnitReference = ReturnType<typeof compilerExecutionUnitReference>;
interface MemoUnitScope {
  readonly unit: CompilerExecutionUnitOwner;
  reference?: Promise<UnitReference | undefined>;
  reused: boolean;
  open: boolean;
}
const memoUnitScope = new AsyncLocalStorage<MemoUnitScope>();

function assertMemoUnitCurrent(unit: CompilerExecutionUnitOwner): Promise<void> {
  const request = localDevRuntimeFootprintScope();
  return request?.mode === 'warm' && request.compilerUnit === unit
    ? assertLocalDevCompilerUnitCurrent()
    : assertCompilerExecutionUnitCurrent(unit);
}

/** A cold gateway cohort may share one before/after unit proof. Fresh
 * publications still check the unit before committing their input record. */
export async function withLocalArtifactBuildMemoUnit<T>(unit: CompilerExecutionUnitOwner, use: () => Promise<T>): Promise<T> {
  const scope: MemoUnitScope = { unit, reused: false, open: true };
  try {
    const result = await memoUnitScope.run(scope, use);
    if (scope.reused) await assertMemoUnitCurrent(unit);
    return result;
  } finally { scope.open = false; }
}

function within(root: string, path: string): boolean {
  const member = relative(root, path);
  return !isAbsolute(member) && member !== '..' && !member.startsWith('..' + sep);
}

function compilerCacheRoot(apiURL: string): string | undefined {
  const api = fileURLToPath(apiURL);
  const object = dirname(dirname(dirname(dirname(api))));
  const publisher = dirname(object);
  if (basename(publisher) !== 'compiler-toolchain'
    || !/^object-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(basename(object))
    || api !== join(object, 'node_modules/esbuild/lib/main.js')) return;
  return join(dirname(publisher), 'http-bundle-bytes');
}

async function privateCacheParent(root: string): Promise<boolean> {
  try {
    const parent = dirname(root), info = await lstat(parent);
    return info.isDirectory() && !info.isSymbolicLink() && info.uid === process.geteuid?.()
      && (info.mode & 0o777) === 0o700 && await realpath(parent) === parent;
  } catch { return false; }
}

interface Input {
  readonly options: Options;
  readonly plugins: readonly Plugin[];
  readonly metadataPlugin?: Plugin;
  readonly unit: CompilerExecutionUnitOwner;
  readonly cwd: string;
  readonly baseDirectories: readonly string[];
  readonly readRoots: readonly string[];
  readonly target: string;
  readonly envelopeDigest: string;
  readonly workspace?: { readonly root: string; readonly entry: string };
  readonly generatedInputs: readonly GeneratedBuildInput[];
  readonly layout?: LocalArtifactBuildLayout;
  readonly emit?: (options: Options & { readonly write: false }) => Promise<BuildResult<{ metafile: true }>>;
  readonly assertWritable?: () => void;
}

type GeneratedArtifactMemoInput = {
  readonly options: Options;
  readonly metadataPlugin: Plugin;
  readonly layout: LocalArtifactBuildLayout;
  readonly target: string;
  readonly generatedInputs: readonly GeneratedBuildInput[];
};

export function localArtifactBuildWorkspace(entrypoint: string) {
  const root = applicationSourceWorkspaceRoot(entrypoint);
  return { root, entry: relative(root, entrypoint) };
}

export function localGeneratedArtifactMemo(entrypoint: string, executionTarget: string) {
  const scope = executionTarget === 'local' ? localDevRuntimeFootprintScope() : undefined;
  const unit = scope?.compilerUnit;
  const baseDirectories = unit && currentOwnedDiscoveryInputDirectories(entrypoint);
  if (!scope || !unit || !baseDirectories) return;
  const workspace = localArtifactBuildWorkspace(entrypoint);
  return (input: GeneratedArtifactMemoInput) => compileLocalArtifactWithBuildMemo({
    ...input, plugins: input.options.plugins ?? [], unit, cwd: process.cwd(), baseDirectories, readRoots: scope.roots,
    // The generated files contain this worker's contract. Module resolution
    // and any plugin transformation are covered by the memo's witness.
    envelopeDigest: digest(workspace.entry), workspace,
  });
}

/** Use the same memo for a generator that prepares one standalone output. */
export async function buildGeneratedApplicationArtifact(input: Omit<GeneratedArtifactMemoInput, 'generatedInputs'> & {
  readonly entrypoint: string;
  readonly executionTarget: string;
  readonly prepare: () => Promise<void>;
}) {
  const memo = localGeneratedArtifactMemo(input.entrypoint, input.executionTarget);
  if (memo) {
    const { inputs } = await collectGeneratedBuildInputs(input.prepare);
    const cached = await memo({ ...input, generatedInputs: inputs });
    if (cached) return cached;
  } else await input.prepare();
  return build(input.options);
}

function localArtifactOutputLayout(options: Options, layout: LocalArtifactBuildLayout) {
  const entries = options.entryPoints;
  if (!Array.isArray(entries)) return;
  if (layout.generatedEntry === 'group.generated.ts') {
    const out = options.outdir;
    // One record contains the launcher and member programs, their maps, and
    // the joint metafile. Oversized groups take the ordinary build path.
    if (!out || options.outfile || options.splitting || options.outExtension?.['.js'] !== '.mjs'
      || entries.length < 2 || entries.length * 2 + 1 > 32) return;
    const programs = new Map<string, string>();
    const normalizedEntries = [];
    for (const [index, entry] of entries.entries()) {
      if (typeof entry === 'string') return;
      const member = /^members\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\/runtime$/u.exec(entry.out)?.[1];
      const source = index === 0 && entry.out === 'runtime' ? join(out, layout.generatedEntry)
        : index > 0 && member ? join(out, 'members', member, 'stream-processor.generated.ts') : undefined;
      const output = join(out, `${entry.out}.mjs`);
      if (!source || entry.in !== source || programs.has(output)) return;
      programs.set(output, source);
      normalizedEntries.push({ in: relative(out, entry.in), out: entry.out });
    }
    const normalized = { ...options, outdir: '.', entryPoints: normalizedEntries };
    return { out, runtimeEntry: 'runtime.mjs', programs, normalized };
  }
  const entrypoint = entries[0], outfile = options.outfile;
  if (!outfile || typeof entrypoint !== 'string' || entries.length !== 1) return;
  const out = dirname(outfile), runtimeEntry = basename(outfile);
  const generatedRuntime = 'runtimeEntry' in layout ? layout.runtimeEntry : layout.generatedEntry.replace('.generated.ts', '.mjs');
  const valid = layout.family === 'reactive' ? runtimeEntry === 'runtime.mjs' || runtimeEntry === 'members.mjs' : runtimeEntry === generatedRuntime;
  if (!valid || entrypoint !== join(out, layout.generatedEntry)) return;
  const normalized = { ...options, entryPoints: [layout.generatedEntry], outfile: runtimeEntry };
  return { out, runtimeEntry, programs: new Map([[outfile, entrypoint]]), normalized };
}

// For a resolver-only manifest read, changes to dependency declarations are
// covered by fresh resolution replay and by the actual consumed package bytes.
// All other package metadata, including type, exports and imports, stays exact.
const installFields = new Set(['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta']);
const workspaceLabel = 'compiler-artifact-workspace/v1';
async function workspaceManifestProjection(file: ArtifactWitnessSnapshot['files'][number] | undefined) {
  if (!file) return;
  try {
    const bytes = await readApplicationDiscoveryInputBytes(file.path, file.bytes);
    if (!bytes || bytes.length !== file.bytes || digest(bytes) !== file.digest) return;
    const manifest: unknown = JSON.parse(bytes.toString('utf8'));
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return;
    return digest(JSON.stringify(Object.entries(manifest).filter(([key]) => !installFields.has(key))));
  } catch { return; }
}

function previousArtifactWorkspace(snapshot: ArtifactWitnessSnapshot, label: string) {
  const row = snapshot.virtual.find(row => row.label !== label);
  if (!row) return;
  try {
    const value: unknown = JSON.parse(row.label);
    if (!Array.isArray(value) || value.length !== 2) return;
    const [kind, root] = value;
    if (kind === workspaceLabel && typeof root === 'string' && root.length <= 4096
      && isAbsolute(root) && resolve(root) === root && root !== sep && !/[\0\r\n]/u.test(root)) return { root, digest: row.digest };
  } catch { /* A malformed private cache entry cannot participate in reuse. */ }
  return undefined;
}

/** Try a Local target with a complete output table. Restore bytes only for
 * exact coordinates or a validated sibling layout with corresponding
 * generated inputs and mapped metadata. */
export async function compileLocalArtifactWithBuildMemo(input: Input): Promise<{
  readonly metafile: Metafile; readonly hit: boolean; readonly inputFingerprint?: string;
} | undefined> {
  const layout: LocalArtifactBuildLayout = input.layout ?? { family: 'http', generatedEntry: 'http.generated.ts' };
  const metadataPlugin = input.metadataPlugin ?? input.plugins[0];
  const metadataPluginIndex = metadataPlugin ? input.plugins.indexOf(metadataPlugin) : -1;
  const http = layout.family === 'http';
  const reactive = layout.family === 'reactive';
  const metadataFile = http ? 'http.esbuild-meta.json' : 'bundle.esbuild-meta.json';
  const port = currentCompilerOwnedApiPort();
  const options = { ...input.options, absWorkingDir: input.cwd, write: false } as const;
  const output = localArtifactOutputLayout(options, layout);
  if (!port || !output || input.generatedInputs.length === 0
    || !metadataPlugin || metadataPluginIndex < 0 || process.cwd() !== input.cwd) {
    recordHttpCachePublication('context-unavailable');
    return;
  }
  const { out, runtimeEntry, programs, normalized } = output;
  const entrypoints = [...programs.values()];
  const emittedPaths = new Set([...programs.keys()].flatMap(path => [path, `${path}.map`]));
  const exactProgramOutputs = (metafile: Metafile) => {
    const actual = new Map(Object.entries(metafile.outputs).map(([path, row]) => [resolve(input.cwd, path), row.entryPoint]));
    return [...programs].every(([path, expected]) => {
      const source = actual.get(path);
      return source !== undefined && resolve(input.cwd, source) === expected;
    });
  };
  let supplier: ReturnType<typeof reproveCompilerOwnedBuildSupplier>;
  let root: string | undefined;
  try {
    supplier = reproveCompilerOwnedBuildSupplier(port);
    root = compilerCacheRoot(compilerOwnedApiReference(port).apiURL);
  } catch {
    recordHttpCachePublication('context-unavailable');
    return;
  }
  if (!root || !await privateCacheParent(root)) {
    recordHttpCachePublication('context-unavailable');
    return;
  }
  // Set up the retained directories before fencing any of their ancestors.
  // Otherwise one cold target's first publication can invalidate the
  // directory stamp captured by another target in the same compilation.
  await Promise.all([
    mkdir(root, { recursive: true, mode: 0o700 }),
    mkdir(join(dirname(root), 'http-bundle-directory-hints'), { recursive: true, mode: 0o700 }),
  ]).catch(() => {});
  const baseDirectories = [...new Set([...input.baseDirectories, input.cwd, out, ...entrypoints.map(dirname)])];
  const inputRoots = [...new Set([...input.readRoots, ...(input.workspace ? [input.workspace.root] : []), out])];
  // The fixed compiler process may be launched outside either source tree.
  // Its own cwd contributes compiler metadata, while the SDK source witness
  // still admits executable inputs only from the selected source/build roots.
  const metadataRoots = [...inputRoots, input.cwd];
  const target = http ? input.target : `${layout.family}:${input.target}`;
  const hints = localHttpInputDirectoryHints(dirname(root), input.cwd, target, inputRoots, input.workspace);
  const previousDirectories = await hints.read();
  const configurationRoot = input.workspace?.root;
  const configuration = (previousDirectories.length > 0
    ? await captureCompilerMetadataFence([...new Set([...baseDirectories, ...previousDirectories])], metadataRoots, configurationRoot)
    : undefined) ?? await captureCompilerMetadataFence(baseDirectories, metadataRoots, configurationRoot);
  if (!configuration) {
    recordHttpCachePublication('config-unavailable');
    return;
  }

  const readUnit = async (publishing = false) => {
    if (publishing) await assertCompilerExecutionUnitCurrent(input.unit);
    else await assertMemoUnitCurrent(input.unit);
    return compilerExecutionUnitReference(input.unit);
  };
  const scope = memoUnitScope.getStore();
  const sharedUnit = scope?.open && scope.unit === input.unit ? scope : undefined;
  // biome-ignore lint/suspicious/noAssignInExpressions: memoizes the shared value on first use.
  const unit = await (sharedUnit ? sharedUnit.reference ??= readUnit().catch(() => undefined) : readUnit().catch(() => undefined));
  const currentUnit = () => (!sharedUnit || sharedUnit.open) && currentCompilerOwnedApiPort() === port
    && compilerExecutionUnitReference(input.unit) === unit && reproveCompilerOwnedBuildSupplier(port) === supplier;
  if (!unit || !currentUnit()) {
    recordHttpCachePublication('unit-unavailable');
    return;
  }
  const runtime = join(dirname(root), 'runtime');
  const generation = localArtifactBuildGenerationRoot(runtime, out, input.target, layout);
  const relocatable = generation && input.generatedInputs.every(row => layout.generatedEntry === 'group.generated.ts'
    ? row.path !== out && within(out, row.path) : dirname(row.path) === out);
  const location = { runtime, currentDirectory: out, target: input.target, entrypoints, generated: input.generatedInputs, layout };
  const workspace = relocatable ? input.workspace : undefined;
  const manifest = workspace && configuration.snapshot.files.find(row => row.path === join(workspace.root, 'package.json'));
  const manifestProjection = await workspaceManifestProjection(manifest);
  const count = JSON.stringify(['compiler-http-parser-input-count/v1', target]);
  const workspaceProof = workspace && { label: JSON.stringify([workspaceLabel, workspace.root]), digest: manifestProjection ?? digest('') };
  const locationOptions = workspace && normalized.nodePaths
    ? { ...normalized, nodePaths: normalized.nodePaths.map(path => within(workspace.root, path) ? ['./', relative(workspace.root, path)] : path) }
    : normalized;
  // @environment runtime ARCHIMANCY_WORKSPACE_ROOT: set by the CLI's Node build runner.
  // @environment user NODE_PATH
  const identity = {
    supplierDigest: digest(JSON.stringify([compilerExecutionUnitBuildCacheIdentity(input.unit), supplier])),
    generatedInputsDigest: digest(JSON.stringify(input.generatedInputs
      .map(row => [relocatable ? relative(out, row.path) : row.path, row.bytes, row.digest])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))))),
    optionsDigest: digest(JSON.stringify([
      http ? 'ordinary-local-http-byte-cache/v1' : `local-${layout.family}-build-memo/v1`,
      relocatable ? locationOptions : options,
      workspace?.entry ?? null,
      relocatable ? [runtime, input.target] : null, input.envelopeDigest,
      input.plugins.map(plugin => plugin.name), process.env.ARCHIMANCY_WORKSPACE_ROOT ?? null,
      process.env.NODE_PATH ?? null,
    ])),
  };
  const inputFingerprint = (snapshot: ArtifactWitnessSnapshot) =>
    `sha256:${digest(JSON.stringify(['local-artifact-consumed-inputs/v1', identity,
      snapshot.files, snapshot.probes, snapshot.links, snapshot.virtual, snapshot.resolutions, snapshot.resolutionEncoding ?? null]))}`;
  const outputLayout = { root: out, entrypoint: runtimeEntry };
  const store = createPrivateArtifactByteCacheStore(root);
  const cache = new ArtifactBuildByteCache(store);
  const directories = new Set(configuration.directories);
  const consumedConfiguration = (files: readonly string[]) => {
    const used = new Set<string>();
    for (let directory of [input.cwd, ...files.map(dirname)]) {
      while (!used.has(directory)) {
        used.add(directory);
        directory = dirname(directory);
      }
    }
    return {
      files: configuration.snapshot.files.filter(row => used.has(dirname(row.path))),
      probes: configuration.snapshot.probes.filter(row => used.has(dirname(row.path))),
    };
  };
  const configCovered = (snapshot: ArtifactWitnessSnapshot, consumed: readonly string[]) => {
    const expectedConfiguration = consumedConfiguration(consumed);
    return expectedConfiguration.files.every(expected => snapshot.files.some(row =>
      row.path === expected.path && row.realPath === expected.realPath && row.digest === expected.digest))
    && expectedConfiguration.probes.every(expected => snapshot.probes.some(row =>
      row.path === expected.path && row.present === expected.present && row.kind === expected.kind));
  };
  const pathAllowed = (path: string) => isAbsolute(path) && resolve(path) === path
    && directories.has(dirname(path)) && !isProtectedApplicationBuildInputPath(path);
  const inputAllowed = (path: string) => pathAllowed(path) && inputRoots.some(root => within(root, path));
  const metadataFiles = new Map(configuration.snapshot.files.map(row => [row.path, row]));
  const fileDirectoriesCovered = (snapshot: ArtifactWitnessSnapshot) =>
    snapshot.files.every(row => {
      if (inputAllowed(row.path) && inputAllowed(row.realPath)) return true;
      const metadata = metadataFiles.get(row.path);
      return metadata?.realPath === row.realPath && metadata.digest === row.digest && metadata.bytes === row.bytes;
    })
    && snapshot.links.every(row => inputAllowed(row.path) && inputAllowed(row.realPath))
    && snapshot.probes.every(row => pathAllowed(row.path));
  const currentnessRefusal = async (publishing: boolean): Promise<Parameters<typeof recordHttpCachePublication>[0] | undefined> => {
    try {
      if (((publishing || !sharedUnit) && await readUnit(publishing) !== unit) || !currentUnit()) return 'unit-unavailable';
    } catch {
      return 'unit-unavailable';
    }
    if (process.cwd() !== input.cwd) return 'context-unavailable';
    if (!await configuration.assertCurrent()) return 'freshness-refused';
    if (await reproveGeneratedBuildInputs(input.generatedInputs) !== undefined) return 'input-proof';
    return undefined;
  };

  // The byte store revalidates each original file, link and probe before
  // and after this callback. The fresh resolver reads the actual current
  // answers with the same maintained plugins, without emitting the target.
  // Store creation is left to publication, after the first build proof.
  const alreadyExists = await lstat(root).then(row => row.isDirectory(), () => false);
  let replayed: readonly ArtifactWitnessSnapshot['resolutions'][number][] | undefined;
  let retainedFingerprint: string | undefined;
  let unjoinedReplay: Error | undefined;
  const replayCurrent = async (queries: Parameters<typeof replayApplicationBuildResolutions>[1], session: ArtifactWitnessSession) => {
    try { return await replayApplicationBuildResolutions({ ...options, plugins: [...input.plugins] }, queries, session); }
    catch (cause) {
      if (isUnjoinedApplicationBuildReplay(cause)) unjoinedReplay = cause;
      throw cause;
    }
  };
  let placement: ReturnType<typeof prepareLocalArtifactBuildPlacement>;
  const retained = alreadyExists && await cache.lookupPlaced(identity, outputLayout, async previous => {
    if (!currentUnit() || !fileDirectoriesCovered(previous)
      || !await configuration.assertCurrent()) return;
    const resolution = decodeApplicationBuildResolutionRows(previous.resolutions, entrypoints.length);
    if (!resolution || !configCovered(previous, resolution.files) || !resolution.files.every(inputAllowed)
      || !resolution.queries.every(query => directories.has(query.resolveDir)
        && (query.importer === '' || directories.has(dirname(query.importer))))) return;
    if (previous.virtual.find(row => row.label === count)?.digest !== digest(String(resolution.files.length))) return;
    const session = new ArtifactWitnessSession();
    const replay = await replayCurrent(resolution.queries, session);
    if (session.observation().incomplete || replay.length !== previous.resolutions.length
      || !replay.every((row, index) => row.query === previous.resolutions[index]?.query
        && row.outcome === previous.resolutions[index]?.outcome)
      || await currentnessRefusal(false) !== undefined) return;
    replayed = replay;
    return {
      configurationClosed: true, resolutionsClosed: true, pluginLoadsClosed: true,
      snapshot: { ...previous, resolutions: replay },
    };
  }, previous => {
    const from = previousArtifactWorkspace(previous, count);
    if (previous.virtual.length !== (workspace ? 2 : 1) || Boolean(from) !== Boolean(workspace)) return;
    const candidate = prepareLocalArtifactBuildPlacement({ ...location, previous,
      ...(workspace && from ? { workspace: { current: workspace.root, previous: from.root,
        ...(manifest && manifestProjection === from.digest ? { manifest } : {}) } } : {}) });
    if (!candidate || (!relocatable && candidate.relocated) || !fileDirectoriesCovered(candidate.snapshot)) return;
    placement = candidate;
    retainedFingerprint = inputFingerprint(previous);
    return candidate.snapshot;
  });
  if (unjoinedReplay) throw unjoinedReplay;
  if (retained && retained.hit && replayed && placement) {
    const meta = retained.outputs.find(row => row.path === join(out, metadataFile));
    const files = retained.outputs.filter(row => emittedPaths.has(row.path));
    const fileByPath = new Map(files.map(file => [file.path, file.contents]));
    const maps = new Map<string, Uint8Array>();
    const selected = placement;
    if (meta && meta.contents.byteLength <= metadataLimit && files.length === emittedPaths.size
      && retained.outputs.length === files.length + 1 && [...programs.keys()].every(path => {
        const mapPath = `${path}.map`;
        const code = fileByPath.get(path), map = fileByPath.get(mapPath);
        const projected = code && map && mappedLocalArtifactSourceMap(code, map, path, out, selected);
        if (!projected) return false;
        if (projected !== map) maps.set(mapPath, projected);
        return true;
      })) {
      let accepted: Metafile | undefined;
      try {
        // typecast: verify the decoded SDK map through the bounded metafile
        // decoder and exact fresh resolver comparison before returning it.
        // typecast: the stored metafile is esbuild JSON written by this memo.
        const original = JSON.parse(Buffer.from(meta.contents).toString('utf8')) as Metafile;
        const checked = observeApplicationBuildMetafileResolutions({
          entrypoints: placement.oldEntries, workingDirectory: input.cwd, metafile: original,
        });
        const metafile = checked && relocateLocalArtifactMetafile(original, input.cwd, placement);
        const matched = metafile && observeApplicationBuildMetafileResolutions({ entrypoints, workingDirectory: input.cwd, metafile });
        if (metafile && matched && exactProgramOutputs(metafile) && sameApplicationBuildMetafilePaths(matched, replayed)
          && await configuration.assertCurrent() && currentUnit()) accepted = metafile;
      } catch {
        // Malformed metadata takes the normal build path.
      }
      if (accepted && retainedFingerprint) {
        if (sharedUnit) sharedUnit.reused = true;
        for (const output of files) {
          input.assertWritable?.();
          const projected = maps.get(output.path);
          if (projected) await writeFile(output.path, projected);
          else if (!await store.cloneVerifiedOutput(output)) await writeFile(output.path, output.contents);
        }
        recordCompilationCacheDecision(true);
        return { metafile: accepted, hit: true, inputFingerprint: retainedFingerprint };
      }
    }
  }
  recordCompilationCacheDecision(false);

  const witness = new ArtifactWitnessSession();
  const scopedPlugin = witnessApplicationBuildFileTransforms(metadataPlugin, witness);
  const plugins = captureApplicationBuildResolutionChain(
    witness, input.plugins.map((plugin, index) => index === metadataPluginIndex ? scopedPlugin.plugin : plugin),
    nativeCompilerBuildFilePlugin(witness, 'http', {
      workingDirectory: input.cwd, target, transformed: scopedPlugin.transformedFiles,
      includesPath: inputAllowed,
    // The reactive chain includes stateful resolver callbacks. The observed
    // result must be the result used by the build, without invoking that
    // chain a second time. Virtual modules still fail closure below.
    }), reactive ? 'consume' : 'shadow',
  );
  const ownedOptions: Options & { readonly write: false } = { ...options, plugins: [...plugins], write: false, metafile: true };
  const built = await witness.run(() => input.emit ? input.emit(ownedOptions) : build(ownedOptions));
  const allFiles = built.outputFiles;
  if (!allFiles?.length) throw new Error('LOCAL_ARTIFACT_BUILD_OUTPUT_REQUIRED');
  const files = allFiles.filter(file => emittedPaths.has(file.path));
  if (files.length !== emittedPaths.size || files.length !== allFiles.length) {
    recordHttpCachePublication('output-layout');
    // The SDK has already built this target. Preserve every member of its
    // original output set even when the byte cache cannot represent it.
    if (allFiles.some(file => !isAbsolute(file.path) || resolve(file.path) !== file.path
      || file.path === out || !within(out, file.path))) throw new Error('LOCAL_ARTIFACT_BUILD_OUTPUT_PATH_INVALID');
    for (const file of allFiles) {
      input.assertWritable?.();
      await mkdir(dirname(file.path), { recursive: true });
      await writeFile(file.path, file.contents);
    }
    return { metafile: built.metafile, hit: false };
  }
  const outputs: ArtifactBuildOutput[] = files.map(file => ({
    path: file.path, mode: 0o644, contents: file.contents,
  }));
  let publication: Parameters<typeof recordHttpCachePublication>[0] = 'input-proof';
  let publishedFingerprint: string | undefined;
  try {
    const joined = witness.snapshot();
    const observation = observeApplicationBuildMetafileResolutions({
      entrypoints, workingDirectory: input.cwd, metafile: built.metafile,
    });
    const resolutions = decodeApplicationBuildResolutionRows(joined.resolutions, entrypoints.length);
    const observedDirectories = new Set(observation?.paths.flatMap(row =>
      !row.external && !within(runtime, row.path) && !within(out, row.path)
        && inputRoots.some(root => within(root, row.path)) ? [dirname(row.path)] : []));
    if (compilerOwnedBuildSupplier(built) !== supplier || built.warnings.length !== 0) {
      publication = 'build-refused';
    } else if (scopedPlugin.transformedFiles.size !== 0) {
      publication = 'transform-refused';
    } else if ([...observedDirectories].some(directory => !directories.has(directory))) {
      // Discovery can externalize a package that the HTTP target bundles.
      // Retain only candidate directories. A later build must fence them
      // before starting and still prove every actual SDK input and answer.
      publication = 'directories-refused';
      const previous = new Set(previousDirectories);
      if ((previous.size !== observedDirectories.size || [...observedDirectories].some(directory => !previous.has(directory)))
        && currentUnit() && await configuration.assertCurrent()) {
        await hints.remember([...observedDirectories]);
      }
    } else if (joined.ineligible.length !== 0) {
      publication = 'witness-refused';
    } else if (!observation || !resolutions || !exactProgramOutputs(built.metafile)
      || !sameApplicationBuildMetafilePaths(observation, joined.resolutions)) {
      publication = 'resolution-refused';
    } else if (!resolutions.files.every(inputAllowed) || !fileDirectoriesCovered(joined)) {
      publication = 'directories-refused';
    } else if (!await configuration.assertCurrent() || !currentUnit()) {
      publication = 'freshness-refused';
    } else {
      publication = 'replay-proof';
      const ready = new ArtifactWitnessSession();
      const replay = await replayCurrent(resolutions.queries, ready);
      const metadata = JSON.stringify(built.metafile);
      const replayMatched = !ready.observation().incomplete && joined.resolutions.length === replay.length
        && replay.every((row, index) => joined.resolutions[index]?.query === row.query
          && joined.resolutions[index]?.outcome === row.outcome)
        && joined.virtual.length === 1 && joined.virtual[0]?.label === count
        && joined.virtual[0].digest === digest(String(resolutions.files.length))
        && Buffer.byteLength(metadata) <= metadataLimit;
      const refusal = replayMatched ? await currentnessRefusal(true) : 'replay-proof';
      if (refusal !== undefined) publication = refusal;
      else {
        publication = 'input-proof';
        // Merge exact pre-build metadata without accepting conflicting views
        // of a file or probe that a maintained plugin also used.
        const add = <T extends { path: string }>(original: readonly T[], extra: readonly T[]) => {
          const rows = new Map(original.map(row => [row.path, row]));
          for (const row of extra) {
            const before = rows.get(row.path);
            if (before && JSON.stringify(before) !== JSON.stringify(row)) return;
            rows.set(row.path, row);
          }
          return [...rows.values()].sort((a, b) => a.path.localeCompare(b.path));
        };
        const consumed = consumedConfiguration(resolutions.files);
        const allFiles = add(joined.files, consumed.files);
        const allProbes = add(joined.probes, consumed.probes);
        if (allFiles && allProbes) {
          publication = 'storage-refused';
          const virtual = workspaceProof ? [...joined.virtual, workspaceProof].sort((a, b) => a.label.localeCompare(b.label)) : joined.virtual;
          const snapshot = { ...joined, files: allFiles, probes: allProbes, virtual };
          const stored = await cache.publishPlaced(identity, outputLayout, {
            configurationClosed: true, resolutionsClosed: true, pluginLoadsClosed: true,
            snapshot,
          }, [...outputs, { path: join(out, metadataFile), mode: 0o644, contents: Buffer.from(metadata) }]);
          if (stored) {
            publication = 'stored';
            publishedFingerprint = inputFingerprint(snapshot);
          }
        }
      }
    }
  } catch (cause) {
    if (isUnjoinedApplicationBuildReplay(cause)) throw cause;
    // A joined but incomplete proof does not suppress the completed build.
  }
  recordHttpCachePublication(publication);
  for (const output of outputs) {
    input.assertWritable?.();
    await writeFile(output.path, output.contents);
  }
  return { metafile: built.metafile, hit: false, ...(publishedFingerprint ? { inputFingerprint: publishedFingerprint } : {}) };
}
