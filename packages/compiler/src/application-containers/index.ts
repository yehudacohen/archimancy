import { writeGeneratedRuntimeControlFile } from './generated-control-writer.js';
import {createApplicationRuntimeExecutionFiles,type ApplicationRuntimeExecutionFile,type ApplicationRuntimeExecutionFiles} from '@archimancy/deployment-contract';
import { captureGeneratedRuntimeExecutionFiles, captureOptionalGeneratedRuntimeExecutionFiles } from './execution-files.js';
import { createHash } from 'node:crypto';
import {assertGeneratedRuntimeModuleClosureCurrent,type GeneratedRuntimeModuleClosure} from './module-closure.js';
import { generatedContainerBuildIdentity, generatedContainerDockerfile, generatedContainerDockerignore, generatedModuleClosureContainerLayout } from './build-identity.js';
import { constants as fsConstants } from 'node:fs';
import { lstat, mkdir, open, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { packRetainedRuntimeModule } from '../retained-runtime-module.js';
import { nativeRuntimeInstallation, type NativeRuntimeInstallPackage } from '../bundling/native-runtime-installation.js';

export interface GeneratedApplicationContainerArtifact {
  /** Data-only selected launch/build bytes. External resolution is not covered. */
  readonly executionFiles?: ApplicationRuntimeExecutionFiles;
  /** Literal image reference consumed by the generated Kubernetes workload. */
  readonly image: string;
  /** Registry-independent image name passed to TypeKro's container() primitive. */
  readonly imageName: string;
  readonly tag: string;
  readonly baseImage: string;
  readonly contextPath: string;
  readonly dockerfilePath: string;
  readonly entrypoint: string;
  readonly command: readonly string[];
  readonly sourceDigest: string;
  /** Lossless payload member names relative to the immutable OCI context. */
  readonly retainedPayload?: { readonly sourcePath: string; readonly originalBytes: number; readonly originalDigest: string; readonly sourceMapPath?: string; readonly sourceMapBytes?: number; readonly sourceMapDigest?: string };
  /** Migration-only dual runtime inputs; not permission to execute SQL. */
  readonly migrationRuntime?: { readonly nodeImage: string; readonly sqlFile: string; readonly sqlDigest: string };
}

/**
 * Turns a compiler-generated, build-time-complete JavaScript bundle into an
 * immutable OCI build input. Kubernetes resources reference the resulting
 * image; executable source is never transported through a ConfigMap.
 *
 * Building/publishing remains an explicit pre-deploy side effect. The CLI
 * lowers this artifact through TypeKro's async container() primitive, which
 * selects the concrete registry implementation for the deployment target.
 */
export async function emitGeneratedApplicationContainer(options: {
  readonly graphName: string;
  readonly workloadName: string;
  readonly role: string;
  readonly artifactDir: string;
  readonly sourcePath: string;
  readonly sourceMapPath?: string;
  /** Internal original emitter/publisher snapshot; copied DTOs refuse. */
  readonly moduleClosure?: GeneratedRuntimeModuleClosure;
  /** Exact locked roots retained by the generated runtime's bundler. */
  readonly nativePackages?: readonly NativeRuntimeInstallPackage[];
  /**
   * Include the external source map in the runtime image. Source maps remain
   * available as compiler artifacts when this is false. Runtime inclusion is
   * opt-in because generated Node commands do not enable source-map loading,
   * and maps can materially increase image size and source disclosure.
   */
  readonly includeSourceMap?: boolean;
  /** Maintained producer opts in to byte metadata; this grants no reuse policy. */
  readonly recordExecutionFiles?: boolean;
  /** Filename inside destinationDirectory. Defaults to the source basename. */
  readonly destinationFileName?: string;
  readonly entrypoint: string;
  readonly command?: readonly string[];
  readonly destinationDirectory?: string;
  readonly baseImage: string;
  readonly sourceDigest: string;
  /** Explicit opt-in from the retained TypeKro output boundary only. */
  readonly packRetainedRuntime?: boolean;
  /** The versioned migration workload needs Node and the existing psql client. */
  readonly migrationRuntime?: { readonly nodeImage: string; readonly sqlSourcePath: string; readonly sqlDigest: string };
}): Promise<GeneratedApplicationContainerArtifact> {
  if (!/@sha256:[a-f0-9]{64}$/.test(options.baseImage)) {
    throw new Error(`Generated application container base image ${options.baseImage} must be pinned by a full sha256 digest.`);
  }
  if(options.moduleClosure)return emitModuleClosureContainer(options,options.moduleClosure);
  const migrationRuntime = options.migrationRuntime;
  if (migrationRuntime && (options.role !== 'migration' || options.packRetainedRuntime
    || !/^postgres:17-alpine@sha256:[a-f0-9]{64}$/u.test(options.baseImage)
    || !/^node:22-alpine@sha256:[a-f0-9]{64}$/u.test(migrationRuntime.nodeImage)
    || !/^sha256:[a-f0-9]{64}$/u.test(migrationRuntime.sqlDigest))) {
    throw new Error('Generated migration runtime requires pinned Node22/Postgres17 Alpine images and exact SQL bytes.');
  }
  // The artifact directory already owns the generated bundle and its optional
  // source map for every normal workload caller. Use that directory as the
  // Docker context so the compiler does not materialize a second physical copy
  // under `container/`. Migration SQL is intentionally emitted one level above
  // its manifest directory, so external inputs retain the legacy private
  // context and are copied only when a shared context cannot own the source.
  const artifactLexicalRoot = resolve(options.artifactDir);
  // Migration callers may provide the future artifact directory before it has
  // been created. Establish that directory before canonical containment so a
  // missing generated path does not bypass the same checks.
  await mkdir(artifactLexicalRoot, { recursive: true });
  const artifactRoot = await realpath(artifactLexicalRoot);
  const artifactDirectoryIsSymlink = (await lstat(artifactLexicalRoot)).isSymbolicLink();
  const sourceInput = await resolveContainerInput(options.sourcePath, artifactLexicalRoot, artifactRoot, 'source');
  const sourceRelativePath = relative(artifactRoot, sourceInput.canonicalPath);
  const sourceInArtifactDir = sourceRelativePath !== ''
    && !sourceRelativePath.startsWith(`..${sep}`)
    && !isAbsolute(sourceRelativePath);
  const sourceFile = basename(sourceInput.lexicalPath);
  const sqlInput = migrationRuntime
    ? await resolveContainerInput(migrationRuntime.sqlSourcePath, artifactLexicalRoot, artifactRoot, 'migration SQL') : undefined;
  const sqlFile = sqlInput ? basename(sqlInput.lexicalPath) : undefined;
  const sqlBytes = sqlInput ? await readRegularFile(sqlInput.canonicalPath, 'migration SQL') : undefined;
  if (sqlBytes && (`sha256:${createHash('sha256').update(sqlBytes).digest('hex')}` !== migrationRuntime?.sqlDigest
    || !sqlFile || !/^[a-zA-Z0-9_.-]+\.sql$/u.test(sqlFile)
    || sqlFile === sourceFile || sqlFile === (options.destinationFileName ?? sourceFile))) {
    throw new Error('Generated migration SQL digest or context filename does not match its immutable closure.');
  }
  const destinationFile = options.destinationFileName ?? sourceFile;
  if (!destinationFile || basename(destinationFile) !== destinationFile || destinationFile === '.' || destinationFile === '..') {
    throw new Error(`Generated container destination filename ${destinationFile} must be a plain filename.`);
  }
  const originalSourceMapInput = options.sourceMapPath
    ? await resolveContainerInput(options.sourceMapPath, artifactLexicalRoot, artifactRoot, 'source map')
    : undefined;
  if (options.packRetainedRuntime && (sourceInput.isSymlinked || originalSourceMapInput?.isSymlinked || !sourceInArtifactDir)) {
    throw new Error('Retained workload packaging requires owned regular source and source map files.');
  }
  const packed = options.packRetainedRuntime
    ? await packRetainedRuntimeModule(sourceInput.canonicalPath, options.sourceDigest, originalSourceMapInput?.canonicalPath)
    : undefined;
  const payloadInput = packed
    ? await resolveContainerInput(packed.payloadPath, artifactLexicalRoot, artifactRoot, 'retained payload')
    : undefined;
  const sourceMapInput = packed?.packedSourceMapPath
    ? await resolveContainerInput(packed.packedSourceMapPath, artifactLexicalRoot, artifactRoot, 'retained source map')
    : originalSourceMapInput;
  const sourceMapFile = (options.includeSourceMap || packed) && sourceMapInput
    ? basename(sourceMapInput.lexicalPath) : undefined;
  const payloadFile = payloadInput ? basename(payloadInput.lexicalPath) : undefined;
  if (sqlFile && (sqlFile === payloadFile || sqlFile === sourceMapFile)) {
    throw new Error('Generated migration SQL collides with another runtime input.');
  }
  const sourceMapInArtifactDir = sourceMapInput
    ? isContained(artifactRoot, sourceMapInput.canonicalPath)
    : true;
  // A symlink inside the artifact root is valid only after canonical
  // inspection, but Docker would follow the mutable link later. Materialize
  // symlinked inputs into the private context so the build sees regular files.
  const useSharedContext = sourceInArtifactDir && sourceMapInArtifactDir
    && (!sqlInput || (isContained(artifactRoot, sqlInput.canonicalPath) && !sqlInput.isSymlinked))
    && !artifactDirectoryIsSymlink && !sourceInput.isSymlinked && !sourceMapInput?.isSymlinked && !payloadInput?.isSymlinked;
  // When artifactDir itself is a link, anchor the private context to its
  // canonical directory so Docker never depends on that mutable link.
  const contextRoot = artifactDirectoryIsSymlink ? artifactRoot : options.artifactDir;
  const contextPath = useSharedContext ? options.artifactDir : join(contextRoot, 'container');
  const dockerfilePath = join(contextPath, 'Dockerfile');
  const destinationDirectory = options.destinationDirectory ?? '/app';
  const command = options.command ?? ['node', options.entrypoint];
  if (!useSharedContext) {
    await rm(contextPath, { recursive: true, force: true });
  }
  await mkdir(contextPath, { recursive: true });
  if (!useSharedContext) {
    await copyRegularFile(sourceInput.canonicalPath, join(contextPath, sourceFile), 'source');
    if (payloadInput && payloadFile) await copyRegularFile(payloadInput.canonicalPath, join(contextPath, payloadFile), 'retained payload');
    if (sourceMapInput && sourceMapFile) await copyRegularFile(sourceMapInput.canonicalPath, join(contextPath, sourceMapFile), 'source map');
    if (sqlBytes && sqlFile) await writeFile(join(contextPath, sqlFile), sqlBytes);
  }

  const nativeInstallation = nativeRuntimeInstallation(options.nativePackages ?? []);
  const dockerfile = generatedContainerDockerfile({
    baseImage: options.baseImage,
    ...(migrationRuntime && sqlFile ? { migrationRuntime: { nodeImage: migrationRuntime.nodeImage, sqlFile } } : {}),
    sourceFile,
    destinationFile,
    ...(payloadFile ? { payloadFile } : {}),
    ...(sourceMapFile ? { sourceMapFile } : {}),
    destinationDirectory,
    command,
    ...(nativeInstallation ? { nativeInstallation } : {}),
  });
  const sourceMap = sourceMapFile && sourceMapInput ? await readRegularFile(sourceMapInput.canonicalPath, 'source map') : undefined;
  const identity = generatedContainerBuildIdentity({ graphName: options.graphName, role: options.role, workloadName: options.workloadName,
    sourceDigest: options.sourceDigest, dockerfile,
    ...(payloadInput ? { payload: await readRegularFile(payloadInput.canonicalPath, 'retained payload') } : {}),
    ...(sourceMap ? { sourceMap } : {}),
    ...(migrationRuntime && sqlBytes ? { migration: { runtime: await readRegularFile(sourceInput.canonicalPath, 'migration runtime'), sql: sqlBytes } } : {}),
  });
  await writeFile(dockerfilePath, dockerfile);
  await writeFile(join(contextPath, '.dockerignore'), generatedContainerDockerignore({ sourceFile,
    ...(payloadFile ? { payloadFile } : {}), ...(sourceMapFile ? { sourceMapFile } : {}), ...(sqlFile ? { sqlFile } : {}) }));
  let retainedPayload: GeneratedApplicationContainerArtifact['retainedPayload'];
  if (packed) {
    if (payloadFile === undefined) throw new Error('Retained workload requires its resolved payload filename.');
    const payload = { sourcePath: payloadFile, originalBytes: packed.originalBytes, originalDigest: packed.originalDigest };
    if (packed.packedSourceMapPath) {
      if (sourceMapFile === undefined) throw new Error('Retained workload requires its resolved source-map filename.');
      retainedPayload = { ...payload, sourceMapPath: sourceMapFile,
        sourceMapBytes: packed.sourceMapBytes, sourceMapDigest: packed.sourceMapDigest };
    } else retainedPayload = payload;
  }
  let executionFiles: ApplicationRuntimeExecutionFiles | undefined;
  if (options.recordExecutionFiles) {
    const files: Pick<ApplicationRuntimeExecutionFile, 'path' | 'kind'>[] = [
      { kind: 'entrypoint', path: sourceFile }, { kind: 'dockerfile', path: 'Dockerfile' }, { kind: 'dockerignore', path: '.dockerignore' },
    ];
    if (payloadFile) files.push({ kind: 'payload', path: payloadFile });
    // Only a runtime/build-included map belongs to this execution contract.
    // Image-excluded diagnostics may be removed by source-map policy or moved
    // into a retained debug capsule after emission, before native inventory.
    if (sourceMapFile) files.push({ kind: 'source-map', path: sourceMapFile });
    if (sqlFile) files.push({ kind: 'migration-sql', path: sqlFile });
    executionFiles = await captureOptionalGeneratedRuntimeExecutionFiles(contextPath, files);
  }
  return { image: identity.image, imageName: identity.imageName, tag: identity.tag, baseImage: options.baseImage, contextPath, dockerfilePath, entrypoint: options.entrypoint, command, sourceDigest: identity.sourceDigest, ...(executionFiles ? { executionFiles } : {}), ...(migrationRuntime && sqlFile ? { migrationRuntime: { nodeImage: migrationRuntime.nodeImage, sqlFile, sqlDigest: migrationRuntime.sqlDigest } } : {}), ...(retainedPayload ? { retainedPayload } : {}) };
}

/**
 * Resolve an input once and use its canonical target for all subsequent reads.
 * A lexical path check alone permits an artifact-local symlink to escape the
 * Docker context. External regular files remain supported for migration SQL,
 * while symlinks whose real target is outside the artifact root fail closed.
 */
async function resolveContainerInput(inputPath: string, artifactLexicalRoot: string, artifactRoot: string, label: string): Promise<{ readonly lexicalPath: string; readonly canonicalPath: string; readonly isSymlinked: boolean }> {
  const lexicalPath = resolve(inputPath);
  let canonicalPath: string;
  try {
    canonicalPath = await realpath(lexicalPath);
  } catch (error) {
    throw new Error(`Generated container ${label} must resolve to an existing file: ${lexicalPath}.`, { cause: error });
  }
  const canonicalInside = isContained(artifactRoot, canonicalPath);
  const lexicalRelative = relative(artifactRoot, lexicalPath);
  const lexicalInside = lexicalRelative !== '' && !lexicalRelative.startsWith(`..${sep}`) && !isAbsolute(lexicalRelative);
  // `/tmp` is commonly a symlink to `/private/tmp` on macOS. Ignore shared
  // ancestor aliases and inspect only components belonging to this input.
  // This identifies actual source/map/directory symlinks without treating an
  // ordinary path alias as a symlinked artifact.
  const isSymlinked = await hasSymlinkAfterCommonAncestor(lexicalPath, artifactLexicalRoot);
  if (isSymlinked && !canonicalInside) {
    throw new Error(`Generated container ${label} symlink escapes its artifact directory: ${lexicalPath} -> ${canonicalPath}.`);
  }
  // A canonical target is used for copy/read, closing the check/use gap where
  // a checked path is replaced with a symlink before Docker context creation.
  if (lexicalInside && !canonicalInside && isSymlinked) {
    throw new Error(`Generated container ${label} escapes its artifact directory: ${lexicalPath} -> ${canonicalPath}.`);
  }
  return { lexicalPath, canonicalPath, isSymlinked };
}

function isContained(root: string, candidate: string): boolean {
  const candidateRelative = relative(root, candidate);
  return candidateRelative !== '' && !candidateRelative.startsWith(`..${sep}`) && !isAbsolute(candidateRelative);
}

async function hasSymlinkAfterCommonAncestor(path: string, otherPath: string): Promise<boolean> {
  const root = parse(path).root;
  const pathParts = path.slice(root.length).split(sep).filter(Boolean);
  const otherParts = resolve(otherPath).slice(parse(resolve(otherPath)).root.length).split(sep).filter(Boolean);
  let common = 0;
  while (common < pathParts.length && common < otherParts.length && pathParts[common] === otherParts[common]) common += 1;
  let current = root;
  for (const [index, part] of pathParts.entries()) {
    current = join(current, part);
    if (index < common) continue;
    try {
      if ((await lstat(current)).isSymbolicLink()) return true;
    } catch (error) {
      throw new Error(`Generated container input changed while inspecting ${path}.`, { cause: error });
    }
  }
  return false;
}

async function readRegularFile(path: string, label: string): Promise<Buffer> {
  const handle = await open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW).catch((error) => {
    throw new Error(`Generated container ${label} changed while being read: ${path}.`, { cause: error });
  });
  try { return await handle.readFile(); } finally { await handle.close(); }
}

async function copyRegularFile(source: string, destination: string, label: string): Promise<void> {
  await writeFile(destination, await readRegularFile(source, label));
}


/** Same output directory and physical modules, distinct bounded build metadata.
 * No generated module is copied/relinked/evaluated and no pin is adopted. */
async function emitModuleClosureContainer(options:Parameters<typeof emitGeneratedApplicationContainer>[0],closure:GeneratedRuntimeModuleClosure):Promise<GeneratedApplicationContainerArtifact> {
  await assertGeneratedRuntimeModuleClosureCurrent(closure);
  const layoutViolations: string[] = [];
  if (options.migrationRuntime) layoutViolations.push('migrationRuntime is enabled');
  if (options.packRetainedRuntime) layoutViolations.push('packRetainedRuntime is enabled');
  if (options.includeSourceMap) layoutViolations.push('includeSourceMap is enabled');
  if (options.destinationFileName) layoutViolations.push(`custom destinationFileName="${options.destinationFileName}"`);
  if (options.command) layoutViolations.push('custom command override is set');
  if (options.destinationDirectory !== undefined && options.destinationDirectory !== '/app') {
    layoutViolations.push(`destinationDirectory="${options.destinationDirectory}" (expected "/app")`);
  }
  if (resolve(options.sourcePath) !== closure.entrypoint) {
    layoutViolations.push(`sourcePath="${resolve(options.sourcePath)}" does not match closure entrypoint "${closure.entrypoint}"`);
  }
  if (options.sourceDigest !== closure.digest) {
    layoutViolations.push(`sourceDigest="${options.sourceDigest}" does not match closure digest "${closure.digest}"`);
  }
  if (layoutViolations.length > 0) {
    throw Object.assign(
      new Error(`SHARED_RUNTIME_CONTAINER_LAYOUT_UNSUPPORTED: workload "${options.workloadName}" (role=${options.role}, artifactDir=${options.artifactDir}) cannot reuse shared runtime module closure because ${layoutViolations.join('; ')}. Invariant: shared runtime closures require destinationDirectory="/app", matching entrypoint/sourceDigest, and no custom command/sourceMap/migration/retained-runtime overrides. Fix: remove the incompatible container layout override(s) or emit a dedicated container artifact without a shared module closure.`),
      { code: 'SHARED_RUNTIME_CONTAINER_LAYOUT_UNSUPPORTED' },
    );
  }
  const artifact=resolve(options.artifactDir),root=closure.root;
  if(!((artifact===root)||isContained(root,artifact)))throw Error('SHARED_RUNTIME_CONTAINER_ROOT_INVALID');
  const metadataInfo=await lstat(artifact);
  if(!metadataInfo.isDirectory()||metadataInfo.isSymbolicLink()||metadataInfo.uid!==process.geteuid?.()||(metadataInfo.mode&0o022)!==0
    // The root may be reached through an ancestor alias; nothing inside it links.
    ||await realpath(artifact)!==join(await realpath(root),relative(root,artifact)))throw Error('SHARED_RUNTIME_CONTAINER_ROOT_INVALID');
  const entry=closure.files.find(file=>file.kind==='entrypoint');if(!entry)throw Error('SHARED_RUNTIME_CONTAINER_ENTRY_INVALID');
  const prefix=relative(root,artifact).split(sep).join('/');
  const dockerfileName=prefix?prefix+'/Dockerfile':'Dockerfile',ignoreName=dockerfileName+'.dockerignore';
  const modules=closure.files.filter(file=>file.kind==='module').map(file=>file.path).sort();
  const {destinationFile,entrypoint,command}=generatedModuleClosureContainerLayout(entry.path);
  const nativeInstallation=nativeRuntimeInstallation(options.nativePackages??[]);
  const dockerfile=generatedContainerDockerfile({baseImage:options.baseImage,sourceFile:entry.path,destinationFile,
    destinationDirectory:'/app',command,moduleFiles:modules,
    ...(nativeInstallation ? {nativeInstallation} : {})});
  const ignore=generatedContainerDockerignore({sourceFile:entry.path,moduleFiles:modules,dockerfile:dockerfileName});
  // Validate the exact nested control/module layout before creating a file.
  const selected:Pick<ApplicationRuntimeExecutionFile,'path'|'kind'>[]=[...closure.files.map(({path,kind})=>({path,kind})),
    {kind:'dockerfile',path:dockerfileName},{kind:'dockerignore',path:ignoreName}];
  createApplicationRuntimeExecutionFiles(selected.map(row=>({...row,bytes:0,mode:0,digest:`sha256:${'0'.repeat(64)}`})));
  // The strict capture below revalidates every byte; no permission failure may
  // turn a present shared closure into omitted legacy execution metadata.
  for(const [path,text]of [[dockerfileName,dockerfile],[ignoreName,ignore]]) {
    if(path===undefined||text===undefined) {
      throw Object.assign(
        new Error(`SHARED_RUNTIME_CONTAINER_LAYOUT_UNSUPPORTED: workload "${options.workloadName}" (role=${options.role}, artifactDir=${options.artifactDir}) generated an undefined control file entry (${String(path)}). Invariant: shared runtime container closures must emit both Dockerfile and .dockerignore inside closure.root. Fix: ensure artifactDir is contained within the shared closure root.`),
        { code: 'SHARED_RUNTIME_CONTAINER_LAYOUT_UNSUPPORTED' },
      );
    }
    await writeGeneratedRuntimeControlFile(join(root,path),text);
  }
  const executionFiles=await captureGeneratedRuntimeExecutionFiles(root,selected);
  for(const [path,text]of [[dockerfileName,dockerfile],[ignoreName,ignore]]) {
    const file=executionFiles.files.find(row=>row.path===path);
    if(typeof text!=='string'||!file||file.bytes!==Buffer.byteLength(text)||file.digest!=='sha256:'+createHash('sha256').update(text).digest('hex'))throw Error('SHARED_RUNTIME_CONTAINER_CONTROL_CHANGED');
  }
  const observedByPath=new Map(executionFiles.files.map(file=>[file.path,file]));
  const closureMatched=closure.files.every(expected=>{
    const observed=observedByPath.get(expected.path);
    return observed!==undefined&&observed.kind===expected.kind&&observed.bytes===expected.bytes&&observed.mode===expected.mode&&observed.digest===expected.digest;
  });
  if(!closureMatched)await assertGeneratedRuntimeModuleClosureCurrent(closure);
  const identity=generatedContainerBuildIdentity({graphName:options.graphName,role:options.role,workloadName:options.workloadName,
    sourceDigest:closure.digest,dockerfile});
  return {...identity,baseImage:options.baseImage,contextPath:root,dockerfilePath:join(root,dockerfileName),entrypoint,command:[...command],executionFiles};
}
