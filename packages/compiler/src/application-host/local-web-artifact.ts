import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { canonicalJsonV1String } from '@archimancy/core';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { failLocalRuntimeSourceReproof } from '../pipeline/local-runtime-source-reproof.js';
import { observeCompilationPhase, observeCompilationSync } from '../pipeline/compilation-observation.js';
import { type DeclaredLocalWebArtifactRoot, declaredWebArtifactSourceRoot, findStartArtifactManifest, withLocalWebArtifacts } from './index.js';
import { applicationArtifactRoot, assertWebArtifactApplication } from './web-artifact-application.js';
import { localWebAuthorityBindingInvalid } from './local-web-authority.js';
import { type CapturedNativeImportAnchor, capturedNativeImportRecipe, capturedServerRuntimeModules, captureNativeImportAnchors } from './native-external-imports.js';

interface WebFile {
  readonly path: string;
  readonly bytes: number;
  readonly digest: string;
}
interface WebManifest {
  readonly application: unknown;
  readonly queryValidationProtocol?: string;
  readonly listenerHandoff?: 'loopback-http';
  readonly localWebAuthorityDeclaration?: string;
  readonly output: string;
  readonly target: 'server' | 'browser';
  readonly digest: string;
  readonly entrypoint?: string;
  readonly artifacts: readonly WebFile[];
}

export interface CapturedLocalApplicationWebArtifact {
  readonly application: string;
  readonly queryValidationProtocol?: string;
  readonly listenerHandoff?: 'loopback-http';
  readonly localWebAuthorityDeclaration?: string;
  readonly identity: string;
  readonly entrypoint: string;
  readonly files: readonly (WebFile & { readonly content: Buffer })[];
  readonly runtimeModules: readonly string[];
  readonly nativeImportAnchors: readonly CapturedNativeImportAnchor[];
}

interface CapturedWebScope {
  readonly entrypoint: string;
  readonly capture: CapturedLocalApplicationWebArtifact | undefined;
  consumed: boolean;
}
const capturedWebScope = new AsyncLocalStorage<CapturedWebScope>();

/**
 * Runs one compilation against a single private web capture. The emitter uses
 * exactly this snapshot, so the identity a cache key was derived from is the
 * identity of the files actually emitted; `consumed` reports whether emission
 * used it. Private compiler seam, not an authoring or caller-identity option.
 */
export async function withCapturedLocalApplicationWebArtifact<T>(entrypoint: string,
  capture: CapturedLocalApplicationWebArtifact | undefined, run: () => Promise<T>): Promise<{ readonly result: T; readonly consumed: boolean }> {
  if (capture && capture.application !== resolve(entrypoint)) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_WEB_CAPTURE_ENTRYPOINT_MISMATCH');
  const scope: CapturedWebScope = { entrypoint: resolve(entrypoint), capture, consumed: false };
  const result = await capturedWebScope.run(scope, run);
  return { result, consumed: scope.consumed };
}

/** The scoped compilation snapshot when one is active; otherwise a fresh capture. */
export async function compilationLocalApplicationWebArtifact(entrypoint: string): Promise<CapturedLocalApplicationWebArtifact | undefined> {
  const scope = capturedWebScope.getStore();
  if (!scope) return captureLocalApplicationWebArtifact(entrypoint, { requireQueryValidationProtocol: true });
  if (scope.entrypoint !== resolve(entrypoint)) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_WEB_CAPTURE_ENTRYPOINT_MISMATCH');
  if (!scope.capture) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_WEB_CAPTURE_MISSING');
  if (scope.capture.application !== resolve(entrypoint)) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_WEB_CAPTURE_ENTRYPOINT_MISMATCH');
  if (scope.capture.queryValidationProtocol !== jsonSchemaCallableValidationProtocol) throw new Error('LOCAL_WEB_QUERY_VALIDATION_ARTIFACT_VERSION_UNSUPPORTED');
  scope.consumed = true;
  return scope.capture;
}

/** Private compiler capture of the actual web build, never a replacement server. */
export async function captureLocalApplicationWebArtifact(entrypoint: string,
  options: { readonly requireQueryValidationProtocol?: boolean } = {}): Promise<CapturedLocalApplicationWebArtifact | undefined> {
  const build = await readLocalApplicationWebArtifact(entrypoint, options.requireQueryValidationProtocol);
  if (!build) return undefined;
  const { server, files, serverNames, browserNames, capturedEntrypoint } = build;
  const metadata = files.map(({ path, bytes, digest }) => ({ path, bytes, digest }));
  const runtimeModules = observeCompilationSync('source-web-module-analysis', () => capturedServerRuntimeModules(files, serverNames, browserNames, capturedEntrypoint));
  const nativeImportAnchors = await observeCompilationPhase('source-web-native-imports',
    () => captureNativeImportAnchors(files.filter(file => runtimeModules.includes(file.path)), entrypoint));
  const application = resolve(entrypoint);
  const listenerHandoff = server.listenerHandoff ? { listenerHandoff: server.listenerHandoff } : {};
  const localAuthority = server.localWebAuthorityDeclaration ? { localWebAuthorityDeclaration: server.localWebAuthorityDeclaration } : {};
  return { application, entrypoint: capturedEntrypoint, files, runtimeModules, nativeImportAnchors,
    ...(server.queryValidationProtocol !== undefined ? { queryValidationProtocol: server.queryValidationProtocol } : {}),
    ...listenerHandoff, ...localAuthority,
    identity: `sha256:${sha(canonicalJsonV1String({ application, entrypoint: capturedEntrypoint, files: metadata, runtimeModules, nativeImportAnchors, nativeImportRecipe: capturedNativeImportRecipe, queryValidationProtocol: server.queryValidationProtocol ?? null, ...listenerHandoff, ...localAuthority }))}` };
}

async function readLocalApplicationWebArtifact(entrypoint: string, requireQueryValidationProtocol = false) {
  const serverPath = await findStartArtifactManifest(dirname(resolve(entrypoint)));
  if (!serverPath) return undefined;
  const projectRoot = await realpath(applicationArtifactRoot(serverPath));
  assertInside(await realpath(serverPath), projectRoot);
  const server = parseManifest(await readManifest(serverPath), 'server');
  if (requireQueryValidationProtocol && server.queryValidationProtocol !== jsonSchemaCallableValidationProtocol) {
    throw new Error('LOCAL_WEB_QUERY_VALIDATION_ARTIFACT_VERSION_UNSUPPORTED');
  }
  await assertWebArtifactApplication(server.application, serverPath, entrypoint, declaredWebArtifactSourceRoot());
  if (!server.entrypoint || !server.artifacts.some(file => file.path === server.entrypoint)) {
    throw new Error('Local web artifact requires its built server entrypoint in the artifact inventory.');
  }
  const manifests = [server];
  const browserPath = join(projectRoot, '.archimancy', 'web-artifacts', 'browser.json');
  try {
    await access(browserPath);
    assertInside(await realpath(browserPath), projectRoot);
    const browser = parseManifest(await readManifest(browserPath), 'browser');
    if (declaredWebArtifactSourceRoot() && browser.queryValidationProtocol !== jsonSchemaCallableValidationProtocol) {
      throw new Error('LOCAL_WEB_QUERY_VALIDATION_ARTIFACT_VERSION_UNSUPPORTED');
    }
    await assertWebArtifactApplication(browser.application, browserPath, entrypoint, declaredWebArtifactSourceRoot());
    manifests.push(browser);
  } catch (error) {
    if (!error || typeof error !== 'object' || Reflect.get(error, 'code') !== 'ENOENT') throw error;
  }
  const roots = await Promise.all(manifests.map(async manifest => {
    const output = resolve(projectRoot, manifest.output);
    const physical = await realpath(output);
    assertInside(physical, projectRoot);
    return physical;
  }));
  const first = roots[0];
  if (!first) throw new Error('Local web artifact has no output root.');
  let common = first;
  while (roots.some(root => !inside(root, common))) common = dirname(common);
  const files: (WebFile & { readonly content: Buffer })[] = [];
  const names = new Map<string, WebFile>();
  const serverNames = new Set<string>(), browserNames = new Set<string>();
  for (const [index, manifest] of manifests.entries()) {
    const root = roots[index];
    if (!root) throw new Error('Local web artifact output root is missing.');
    const manifestNames = new Set<string>();
    for (const file of manifest.artifacts) {
      const source = resolve(root, file.path);
      assertInside(source, root);
      assertInside(await realpath(source), root);
      const path = relative(common, source).split(sep).join('/');
      (manifest.target === 'server' ? serverNames : browserNames).add(path);
      if (manifestNames.has(path)) throw new Error(`Local web artifact has duplicate file ${path} within one manifest.`);
      manifestNames.add(path);
      const existing = names.get(path);
      if (existing) {
        if (existing.bytes !== file.bytes || existing.digest !== file.digest) {
          throw new Error(`Local web artifact has conflicting inventory identity for ${path}.`);
        }
        // A final server build may inventory the complete .output tree while
        // the browser manifest inventories its public subtree. The same exact
        // path/bytes/hash is one file, not a competing artifact or precedence.
        continue;
      }
      names.set(path, file);
      const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size !== file.bytes) throw new Error(`Local web artifact ${path} byte size does not match its build manifest.`);
        const content = await handle.readFile();
        if (content.byteLength !== file.bytes || sha(content) !== file.digest) {
          throw new Error(`Local web artifact ${path} digest does not match its build manifest.`);
        }
        files.push({ path, bytes: file.bytes, digest: file.digest, content });
      } finally { await handle.close(); }
    }
  }
  const serverRoot = roots[0];
  if (!serverRoot) throw new Error('Local web artifact server output root is missing.');
  const capturedEntrypoint = relative(common, resolve(serverRoot, server.entrypoint)).split(sep).join('/');
  return { server, files, serverNames, browserNames, capturedEntrypoint };
}

/** Only the current publisher's manifest and every exact bound output byte
 * can supply a declared Local web artifact. The stage path is not its identity. */
export async function verifyDeclaredLocalWebArtifact(entrypoint: string, paths: DeclaredLocalWebArtifactRoot): Promise<DeclaredLocalWebArtifactRoot> {
  const artifact = await withLocalWebArtifacts(paths, () => readLocalApplicationWebArtifact(entrypoint, true));
  if (!artifact) throw new Error('ARCHIMANCY_BUILD_OUTPUT_INVALID');
  const identity = `sha256:${sha(canonicalJsonV1String({
    entrypoint: artifact.capturedEntrypoint, files: artifact.files.map(({ path, bytes, digest }) => ({ path, bytes, digest })),
    queryValidationProtocol: artifact.server.queryValidationProtocol ?? null,
    listenerHandoff: artifact.server.listenerHandoff ?? null,
    localWebAuthorityDeclaration: artifact.server.localWebAuthorityDeclaration ?? null,
  }))}`;
  return Object.freeze({ ...paths, identity });
}

async function readManifest(path: string): Promise<unknown> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error('Local web artifact manifest must be a bounded regular file.');
    return JSON.parse(await handle.readFile('utf8'));
  } finally { await handle.close(); }
}

function parseManifest(value: unknown, target: 'server' | 'browser'): WebManifest {
  if (!record(value) || value.apiVersion !== 'archimancy.webArtifact/v1alpha1' || value.target !== target
    || typeof value.output !== 'string' || !value.output.trim() || /[\\\0\r\n]/u.test(value.output)
    || value.output.split('/').some(part => /^\.env(?:\.|$)/u.test(part))
    || typeof value.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(value.digest)
    || !Array.isArray(value.artifacts) || value.artifacts.length === 0) {
    throw new Error(`Local web artifact requires a valid ${target} build manifest.`);
  }
  const artifacts: WebFile[] = value.artifacts.map(file => {
    if (!record(file) || typeof file.path !== 'string' || !safeRelativePath(file.path)
      || typeof file.bytes !== 'number' || !Number.isSafeInteger(file.bytes) || file.bytes < 0
      || typeof file.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(file.digest)) {
      throw new Error('Local web artifact has an invalid file inventory.');
    }
    return { path: file.path, bytes: file.bytes, digest: file.digest };
  });
  if (`sha256:${sha(JSON.stringify(artifacts))}` !== value.digest) {
    throw new Error('Local web artifact inventory digest does not match its build manifest.');
  }
  const entrypoint = value.entrypoint;
  if (entrypoint !== undefined && (typeof entrypoint !== 'string' || !safeRelativePath(entrypoint))) {
    throw new Error('Local web artifact entrypoint is invalid.');
  }
  const listenerHandoff = value.listenerHandoff;
  if (listenerHandoff !== undefined && (target !== 'server' || listenerHandoff !== 'loopback-http')) {
    throw new Error('LOCAL_WEB_APPLICATION_LISTENER_HANDOFF_INVALID');
  }
  const authority = value.localWebAuthorityDeclaration;
  if (authority !== undefined && (target !== 'server' || typeof authority !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(authority))) {
    throw new Error(localWebAuthorityBindingInvalid);
  }
  return { application: value.application, output: value.output, target, digest: value.digest, artifacts,
    ...(listenerHandoff ? { listenerHandoff } : {}),
    ...(authority ? { localWebAuthorityDeclaration: authority } : {}),
    ...(typeof value.queryValidationProtocol === 'string' ? { queryValidationProtocol: value.queryValidationProtocol } : {}),
    ...(typeof entrypoint === 'string' ? { entrypoint } : {}) };
}

function safeRelativePath(path: string): boolean {
  return Boolean(path) && !isAbsolute(path) && !/[\\\0\r\n]/u.test(path)
    && path.split('/').every(part => part !== '' && part !== '.' && part !== '..' && !/^\.env(?:\.|$)/u.test(part));
}
function inside(path: string, root: string): boolean {
  const value = relative(root, path);
  return value === '' || value !== '..' && !value.startsWith(`..${sep}`) && !isAbsolute(value);
}
function assertInside(path: string, root: string): void {
  if (!inside(path, root)) throw new Error('Local web artifact escapes its declared build root.');
}
function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function sha(value: string | Buffer): string { return createHash('sha256').update(value).digest('hex'); }
