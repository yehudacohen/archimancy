// Internal parse-only entry. It never imports or evaluates application code.
import { createHash, randomBytes } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { isOwnedNativeRuntimeFile } from '../bundling/native-runtime-package.js';
import { snapshotGeneratedRuntimeModuleMembers } from './local-runtime-module-members.js';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
import { build, transform } from '../bundling/compiler-esbuild-api.js';
import ts from 'typescript';
import { assertGeneratedRuntimeBindingsClosed } from './generated-runtime-binding-preflight.js';
import { splitTopLevelJavaScriptChunks } from './local-runtime-preflight-chunks.js';
import type { LocalRuntimePreflightTiming } from './compilation-observation.js';

export interface LocalRuntimePreflightObservedImport {
  readonly path: string;
  readonly kind: 'import-statement' | 'dynamic-import' | 'require-call' | 'require-resolve';
  readonly hasWith: boolean;
}
const maximumObservedImports = 512;
const observedImportKinds = new Set(['import-statement', 'dynamic-import', 'require-call', 'require-resolve']);

function synthesizeImportProbeSource(imports: readonly LocalRuntimePreflightObservedImport[]): string | undefined {
  if (imports.length > maximumObservedImports) return undefined;
  const lines: string[] = [];
  for (const entry of imports) {
    if (typeof entry.path !== 'string' || !entry.path || entry.path.length > 4096 || /[\0\r\n]/u.test(entry.path)
      || !observedImportKinds.has(entry.kind) || typeof entry.hasWith !== 'boolean') return undefined;
    const spec = JSON.stringify(entry.path);
    if (entry.kind === 'import-statement') {
      lines.push(entry.hasWith ? `import ${spec} with { type: "json" };` : `import ${spec};`);
    } else if (entry.kind === 'dynamic-import') {
      lines.push(entry.hasWith ? `void import(${spec}, { with: { type: "json" } });` : `void import(${spec});`);
    } else if (entry.kind === 'require-call') {
      lines.push(`void require(${spec});`);
    } else {
      lines.push(`void require.resolve(${spec});`);
    }
  }
  return `${lines.join('\n')}\nexport {};\n`;
}

// Process-local positive lexical proofs only. No source, paths, imports,
// authority or mutable resolver result is retained. The loaded parser/toolchain
// is fixed for this process; a restarted service starts empty. Future warm
// services own this cache lifetime. Current one-request children get no hit.
// The isolated batch may also reuse a completed exact closed-module syntax
// result from its own API lifetime. It still checks bytes and imports here.
const successfulLexicalChecks = new Map<string, readonly LocalRuntimePreflightObservedImport[] | undefined>();
const maximumLexicalChecks = 256;
// Search successfully parsed canonical JS for whole ASCII words. A loader
// identifier always has these boundaries. Strings and non-ASCII neighbors
// can still produce false positives and take the ordinary marking pass.
const possibleLoaderGlobal = /\b(?:module|exports|require|__dirname|__filename)\b/u;
function rememberLexicalCheck(key: string, imports?: readonly LocalRuntimePreflightObservedImport[]): void {
  const existing = successfulLexicalChecks.get(key);
  successfulLexicalChecks.delete(key);
  successfulLexicalChecks.set(key, imports ?? existing);
  while (successfulLexicalChecks.size > maximumLexicalChecks) {
    const oldest = successfulLexicalChecks.keys().next().value;
    if (oldest === undefined) break;
    successfulLexicalChecks.delete(oldest);
  }
}

const preflightChunkBytes = 128 * 1024;

function hasParseDiagnostics(tree: ts.SourceFile): boolean {
  const diagnostics: unknown = Reflect.get(tree, 'parseDiagnostics');
  return Array.isArray(diagnostics) && diagnostics.length > 0;
}

function collectLoaderAnalysisEdits(
  text: string,
  offset: number,
  markers: ReadonlySet<string>,
  prefix: string,
  edits: { start: number; end: number; text: string }[],
): boolean {
  const tree = ts.createSourceFile('entry.mjs', text, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
  if (hasParseDiagnostics(tree)) return false;
  const visit = (node: ts.Node, parent: ts.Node | undefined): void => {
    if (ts.isTypeOfExpression(node) && ts.isIdentifier(node.expression) && markers.has(node.expression.text)) {
      edits.push({ start: offset + node.getStart(tree), end: offset + node.end, text: '"undefined"' });
      return;
    }
    ts.forEachChild(node, child => visit(child, node));
    if (ts.isBlock(node) && parent && ts.isFunctionLike(parent)
      && parent.parameters.some(parameter => parameter.initializer !== undefined)) {
      // The sentinel prevents folding a called empty function together with
      // its default-parameter effects. Separate it from any trailing statement or trivia.
      const close = node.end - 1;
      if (text[close] !== '}') throw new Error('LOCAL_RUNTIME_ENTRYPOINT_INVALID');
      edits.push({ start: offset + close, end: offset + close, text: `\n;${prefix}parameter_effect();\n` });
    }
  };
  visit(tree, undefined);
  return true;
}

/** Rewrite only the two analysis sites in esbuild's parsed JavaScript.
 * AST positions preserve the surrounding source and avoid printing a whole
 * transformed tree for a few loader markers. Parses bounded top-level chunks
 * so large bundles stay well inside the isolated child heap ceiling. */
function loaderAnalysisSource(
  source: string,
  markers: ReadonlySet<string>,
  prefix: string,
  targetChunkBytes = preflightChunkBytes,
): string {
  let edits: { start: number; end: number; text: string }[] = [];
  const chunks = splitTopLevelJavaScriptChunks(source, targetChunkBytes);
  let chunkedOk = chunks !== undefined;
  if (chunks) {
    for (const chunk of chunks) {
      const slice = chunk.start === 0 && chunk.end === source.length ? source : source.slice(chunk.start, chunk.end);
      if (!slice.includes(prefix) && !slice.includes('=')) continue;
      if (!collectLoaderAnalysisEdits(slice, chunk.start, markers, prefix, edits)) {
        chunkedOk = false;
        break;
      }
    }
  }
  if (!chunkedOk) {
    edits = [];
    collectLoaderAnalysisEdits(source, 0, markers, prefix, edits);
  }
  if (edits.length === 0) return source;
  const output: string[] = [];
  let cursor = 0;
  for (const edit of edits.sort((left, right) => left.start - right.start)) {
    if (edit.start < cursor) throw new Error('LOCAL_RUNTIME_ENTRYPOINT_INVALID');
    output.push(source.slice(cursor, edit.start), edit.text);
    cursor = edit.end;
  }
  output.push(source.slice(cursor));
  return output.join('');
}

function scanChunkForUnsafeLoaderMarkers(
  text: string,
  markers: ReadonlySet<string>,
  markerNames: ReadonlyMap<string, string>,
): { readonly ok: boolean; readonly unsafe?: string } {
  const tree = ts.createSourceFile('folded.mjs', text, ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
  if (hasParseDiagnostics(tree)) return { ok: false };
  let unsafe: string | undefined;
  const ancestors: ts.Node[] = [];
  const scan = (node: ts.Node, functionDepth = 0): void => {
    if (unsafe !== undefined) return;
    if (ts.isIdentifier(node) && markers.has(node.text)) {
      const name = markerNames.get(node.text);
      // Free loader markers are preserved before optimization. Additional
      // loader checks cover the direct module body and direct IIFEs only.
      // Functions, constructors, callbacks and instance initializers
      // invoked during or after initialization remain unqualified.
      if (name === 'module' || name === 'exports' || functionDepth === 0) {
        unsafe = name;
        return;
      }
    }
    let callee: ts.Node = node;
    let parentIndex = ancestors.length - 1;
    while (parentIndex >= 0) {
      const parent = ancestors[parentIndex];
      if (!parent || !ts.isParenthesizedExpression(parent)) break;
      callee = parent;
      parentIndex--;
    }
    if (parentIndex >= 0) {
      const parent = ancestors[parentIndex];
      if (parent && ts.isPropertyAccessExpression(parent)
        && (parent.name.text === 'call' || parent.name.text === 'apply')) {
        callee = parent;
        parentIndex--;
      }
    }
    const callParent = parentIndex >= 0 ? ancestors[parentIndex] : undefined;
    const immediatelyCalled = callParent !== undefined && ts.isCallExpression(callParent) && callParent.expression === callee;
    ancestors.push(node);
    ts.forEachChild(node, child => {
      if (unsafe !== undefined) return;
      const deferredFunctionPart = ts.isFunctionLike(node) && !immediatelyCalled
        && (('body' in node && child === node.body) || node.parameters.some(parameter => parameter === child));
      const deferredInstanceField = ts.isPropertyDeclaration(node) && child === node.initializer
        && !node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword);
      scan(child, functionDepth + (deferredFunctionPart || deferredInstanceField ? 1 : 0));
    });
    ancestors.pop();
  };
  scan(tree);
  return { ok: true, ...(unsafe === undefined ? {} : { unsafe }) };
}

function collectLoaderMarkerOffsets(source: string, prefix: string): number[] {
  const hits: number[] = [];
  for (let pos = source.indexOf(prefix); pos !== -1; pos = source.indexOf(prefix, pos + prefix.length)) {
    const digit = source.charCodeAt(pos + prefix.length);
    // Match only real loader markers (`${prefix}0..4`), ignoring `${prefix}parameter_effect`.
    if (digit >= 48 && digit <= 57) hits.push(pos);
  }
  return hits;
}

function scanFoldedLoaderMarkers(
  source: string,
  markers: ReadonlySet<string>,
  markerNames: ReadonlyMap<string, string>,
  prefix: string,
  targetChunkBytes = preflightChunkBytes,
): string | undefined {
  const hits = collectLoaderMarkerOffsets(source, prefix);
  const hasEscape = source.includes('\\u');
  if (hits.length === 0 && !hasEscape) return undefined;
  // When splitTopLevelJavaScriptChunks succeeds, there are no escaped
  // identifiers outside strings/comments/regexes (any `\` in identifier
  // position returns undefined and triggers the full-file scan below).
  const chunks = source.length > targetChunkBytes ? splitTopLevelJavaScriptChunks(source, targetChunkBytes) : undefined;
  if (chunks) {
    if (hits.length === 0) return undefined;
    let hitIndex = 0;
    let allParsed = true;
    for (const chunk of chunks) {
      while (hitIndex < hits.length && (hits[hitIndex] ?? -1) < chunk.start) hitIndex++;
      const hit = hits[hitIndex];
      if (hit === undefined || hit >= chunk.end) continue;
      const slice = chunk.start === 0 && chunk.end === source.length ? source : source.slice(chunk.start, chunk.end);
      const scanned = scanChunkForUnsafeLoaderMarkers(slice, markers, markerNames);
      if (!scanned.ok) { allParsed = false; break; }
      if (scanned.unsafe) return scanned.unsafe;
    }
    if (allParsed) return undefined;
  }
  return scanChunkForUnsafeLoaderMarkers(source, markers, markerNames).unsafe;
}

/** Parse/resolve only. Never imports or executes application/dependency code.
 * Checks literal emitted imports and free CommonJS globals in normalized ESM.
 * Dynamic computed imports, native ABI and application initialization require
 * runtime qualification; this is not a portable dependency-closure receipt. */
export async function assertLocalRuntimeEntrypointInParser(input: {
  readonly workload: string; readonly source: string; readonly digest: string;
  /** Captured CommonJS keeps its genuine loader globals. Default generated entrypoints are ESM. */
  readonly moduleFormat?: 'esm' | 'commonjs';
  /** Captured syntax-and-bytes entries keep known generated-binding checks; bytes-only replay verifies integrity without parsing. */
  readonly validation?: 'syntax-and-bytes' | 'bytes-only';
  /** Complete captured inventory; assets need byte integrity, not JavaScript parsing. */
  readonly expectedBytes?: number;
  readonly importRoot?: string;
  readonly allowedExternalFiles?: readonly string[];
  readonly allowedModuleFiles?: readonly string[];
  readonly nativePackageOwner?: string;
}, timing?: LocalRuntimePreflightTiming, retainSyntax = false,
  retainedImports?: readonly LocalRuntimePreflightObservedImport[],
  onObservedImports?: (imports: readonly LocalRuntimePreflightObservedImport[]) => void): Promise<void> {
  const workload = input.workload.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?');
  // A specifier keeps `+`, which Bun's and pnpm's package stores put in their directory names.
  const fail = (code: string, specifier?: string, cause?: unknown): never => {
    throw new Error(`${code}: workload=${workload}${specifier === undefined ? '' : ` specifier=${specifier.slice(0, 256).replace(/[^A-Za-z0-9._:/@+-]/gu, '?')}`}`, cause === undefined ? undefined : { cause });
  };
  const modules = input.allowedModuleFiles === undefined ? undefined
    : snapshotGeneratedRuntimeModuleMembers(input.allowedModuleFiles, input.importRoot, input.source);
  if (input.nativePackageOwner !== undefined && !modules) fail('LOCAL_RUNTIME_ENTRYPOINT_INVALID');
  if (input.allowedModuleFiles !== undefined && (!modules || input.validation !== undefined
    || input.moduleFormat === 'commonjs' || input.allowedExternalFiles !== undefined)) fail('LOCAL_RUNTIME_ENTRYPOINT_INVALID');
  const byteCheckStarted = timing ? performance.now() : 0;
  if (input.validation === 'bytes-only') {
    const expectedBytes = input.expectedBytes, importRoot = input.importRoot;
    if (expectedBytes === undefined || !Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || !importRoot) return fail('LOCAL_RUNTIME_ENTRYPOINT_INVALID');
    const root = await realpath(importRoot);
    const inside = async () => {
      const child = relative(root, await realpath(input.source));
      if (child === '..' || child.startsWith('../') || isAbsolute(child)) fail('LOCAL_RUNTIME_ENTRYPOINT_INVALID');
    };
    await inside();
    const handle = await open(input.source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.size !== expectedBytes) fail('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
      const hash = createHash('sha256'), buffer = Buffer.alloc(64 * 1024); let count = 0;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
        if (!bytesRead) break;
        count += bytesRead; if (count > expectedBytes) fail('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
        hash.update(buffer.subarray(0, bytesRead));
      }
      const after = await handle.stat(), named = await lstat(input.source);
      await inside();
      if (count !== expectedBytes || 'sha256:' + hash.digest('hex') !== input.digest
        || !named.isFile() || named.isSymbolicLink() || named.dev !== before.dev || named.ino !== before.ino
        || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) fail('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
    } finally { await handle.close(); }
    if (timing) timing.bytesMs += performance.now() - byteCheckStarted;
    return;
  }
  const metadata = await lstat(input.source);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 64 * 1024 * 1024) fail('LOCAL_RUNTIME_ENTRYPOINT_INVALID');
  const bytes = await readFile(input.source);
  if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== input.digest) fail('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
  const source = bytes.toString('utf8');
  const expectedBytes = bytes.byteLength;
  if (timing) timing.bytesMs += performance.now() - byteCheckStarted;
  const assertFinalDigest = async () => {
    const started = timing ? performance.now() : 0;
    // This re-read hashes the entire executable, with one extra byte to
    // detect growth. It does not need to allocate a second parser input.
    const hash = createHash('sha256');
    let observed = 0;
    for await (const chunk of createReadStream(input.source, { start: 0, end: expectedBytes, highWaterMark: 64 * 1024 })) {
      hash.update(chunk);
      observed += chunk.length;
    }
    if (observed !== expectedBytes || `sha256:${hash.digest('hex')}` !== input.digest) fail('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
    if (timing) timing.bytesMs += performance.now() - started;
  };
  // Digest is independently checked above, never trusted as a caller's cache
  // assertion. Module format changes the genuine wrapper and must miss.
  const lexicalKey = `${input.moduleFormat === 'commonjs' ? 'commonjs' : 'esm'}:${input.digest}`;
  if (!retainSyntax && !successfulLexicalChecks.has(lexicalKey)) {
    const started = timing ? performance.now() : 0;
    try {
      // Scope-aware marking distinguishes safe typeof feature detection from
      // actual free loader-global access; no application code is executed.
      const base = { loader: 'js' as const, platform: 'node' as const, // typecast: Preserve fixed esbuild option literals when sharing options between transforms.
        target: 'node22', sourcefile: input.moduleFormat === 'commonjs' ? 'entry.cjs' : 'entry.mjs', minify: true, ignoreAnnotations: true, legalComments: 'none' as const, logLevel: 'silent' as const };
      if (input.moduleFormat === 'commonjs') {
        // Compile the genuine Node CommonJS wrapper without running it. This
        // rejects static ESM/top-level await while preserving loader globals.
        new Script('(function(exports,require,module,__filename,__dirname){\n' + source + '\n})');
      }
      // Keep discarded-result reads until the AST can protect their observation.
      const lexical = { ...base, minify: false, treeShaking: false };
      const ordinary = await transform(source, lexical);
      // Supplier-generated startup bindings must be closed in every parsed
      // JavaScript entry, including captured syntax-only and CommonJS entries.
      // Bytes-only inventory/replay stays integrity-only, including non-code assets.
      {
        try { await assertGeneratedRuntimeBindingsClosed(source, 'js', ordinary.code); }
        catch (cause) {
          if (cause instanceof Error && cause.message.startsWith('LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING:')) {
            fail('LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING', 'workflow-worker-registration');
          }
          throw cause;
        }
      }
      const names = ['module', 'exports', 'require', '__dirname', '__filename'];
      // Only the successfully parsed canonical output may rule out these ASCII
      // identifiers: esbuild expands escaped identifier spellings here. A raw
      // source search would miss them. Strings or properties can keep
      // the full checker unnecessarily; they never grant a lexical success.
      // Generated-binding checks above, import resolution and final byte reads
      // below remain mandatory even when no loader-global candidate is present.
      if (input.moduleFormat !== 'commonjs' && possibleLoaderGlobal.test(ordinary.code)) {
        let prefix: string | undefined;
        // Canonical parsing expands escaped names. Bounded fresh markers avoid
        // collisions without a source-controlled repeated-prefix scan.
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const candidate = `__ARCHIMANCY_ESM_UNBOUND_${randomBytes(16).toString('hex')}_`;
          if (!ordinary.code.includes(candidate)) { prefix = candidate; break; }
        }
        if (!prefix) return fail('LOCAL_RUNTIME_ENTRYPOINT_INVALID');
        const markerNames = new Map(names.map((name, index) => [`${prefix}${index}`, name]));
        const markers = new Set(markerNames.keys());
        const definitions = Object.fromEntries(names.map((name, index) => [name, `${prefix}${index}`]));
        const marked = await transform(source, { ...lexical, define: definitions });
        if (marked.code !== ordinary.code) {
          const analysisSource = loaderAnalysisSource(marked.code, markers, prefix);
          const folded = await transform(analysisSource, { ...base, treeShaking: true });
          const unsafe = scanFoldedLoaderMarkers(folded.code, markers, markerNames, prefix);
          if (unsafe) fail('LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED', unsafe === 'module' || unsafe === 'exports' ? 'module/exports' : unsafe);
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('LOCAL_RUNTIME_ENTRYPOINT_')) throw error;
      fail('LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID', undefined, error);
    }
    // Remember only completed syntax/generated-binding/loader-global checks.
    // Even an import-resolution failure below may retain this *lexical* proof;
    // all resolution and final-byte checks still run on every request.
    rememberLexicalCheck(lexicalKey);
    if (timing) timing.lexicalMs += performance.now() - started;
  }
  if (input.validation === 'syntax-and-bytes') {
    await assertFinalDigest();
    return;
  }
  const importProbeStarted = timing ? performance.now() : 0;
  const importRoot = input.importRoot ? await realpath(input.importRoot) : undefined;
  // Declared table members by canonical location. The table may spell its root
  // through an ancestor alias (/var or /tmp on macOS); a member that is itself
  // reached through a link inside the root is never declared.
  let declared: Promise<ReadonlyMap<string, string>> | undefined;
  const declaredModules = () => {
    if (!modules) return undefined;
    declared ??= (async () => {
      const rows = new Map<string, string>();
      for (const path of modules) {
        const canonical = await realpath(path).catch(() => undefined);
        const unlinked = input.importRoot && importRoot ? join(importRoot, relative(input.importRoot, path)) : path;
        if (canonical !== undefined && canonical === unlinked) rows.set(canonical, path);
      }
      return rows;
    })();
    return declared;
  };
  let unresolved: string | undefined;
  const nativeFiles = new Map<string, boolean>();
  const effectiveImports = retainSyntax ? (retainedImports ?? successfulLexicalChecks.get(lexicalKey)) : undefined;
  const probeStub = effectiveImports ? synthesizeImportProbeSource(effectiveImports) : undefined;
  const observedImports: LocalRuntimePreflightObservedImport[] = [];
  const seenObservedImports = new Set<string>();
  let observedImportsOverflow = false;
  try {
    await build({ stdin: { contents: probeStub ?? source, resolveDir: dirname(input.source), sourcefile: 'entry.mjs', loader: 'js' },
      bundle: true, write: false, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent',
      // Qualified Node 22.22 default flags also enable node-addons/module-sync.
      // Esbuild supplies node/import/default; an explicit list excludes its
      // bundler-only module condition. Legacy Node lookup uses only main.
      conditions: ['node-addons', 'module-sync'], mainFields: ['main'],
      plugins: [{ name: 'archimancy-emitted-import-availability', setup(context) {
        context.onResolve({ filter: /.*/ }, async args => {
          if (args.pluginData?.validating) return undefined;
          if (!probeStub && !observedImportsOverflow) {
            if (observedImportKinds.has(args.kind) && typeof args.path === 'string' && args.path.length > 0 && args.path.length <= 4096 && !/[\0\r\n]/u.test(args.path)) {
              const hasWith = Object.keys(args.with).length > 0;
              const dedupeKey = `${args.kind}\0${hasWith ? '1' : '0'}\0${args.path}`;
              if (!seenObservedImports.has(dedupeKey)) {
                if (observedImports.length >= maximumObservedImports) {
                  observedImportsOverflow = true;
                } else {
                  seenObservedImports.add(dedupeKey);
                  const kind = args.kind === 'import-statement' || args.kind === 'dynamic-import'
                    || args.kind === 'require-call' || args.kind === 'require-resolve' ? args.kind : undefined;
                  if (kind) observedImports.push(Object.freeze({ path: args.path, kind, hasWith }));
                }
              }
            } else {
              observedImportsOverflow = true;
            }
          }
          if (modules && Object.keys(args.with).length) { unresolved ??= args.path; return { errors: [{ text: 'GENERATED_MODULE_IMPORT_ATTRIBUTES_UNSUPPORTED' }] }; }
          if (isBuiltin(args.path)) return { path: args.path, external: true };
          let requested = args.path;
          try { if (requested.startsWith('file:')) requested = fileURLToPath(requested); }
          catch { unresolved ??= args.path; return { errors: [{ text: 'INVALID_SPECIFIER' }] }; }
          const result = await context.resolve(requested, { resolveDir: args.resolveDir, importer: args.importer,
            namespace: args.namespace, kind: args.kind, pluginData: { validating: true } });
          if (result.errors.length || result.external || result.namespace !== 'file' || !isAbsolute(result.path)) {
            unresolved ??= args.path; return { errors: [{ text: 'UNRESOLVED_SPECIFIER' }] };
          }
          // The emitted module table keeps an exact relative closure. The
          // separate install owner can prove host-native file URLs only.
          let nativeFile = false;
          if (modules && input.nativePackageOwner && args.path.startsWith('file:')) {
            const physical = await realpath(result.path);
            if (physical === result.path) {
              nativeFile = nativeFiles.get(physical) ?? isOwnedNativeRuntimeFile(input.nativePackageOwner, physical);
              nativeFiles.set(physical, nativeFile);
            }
          }
          if (modules && !nativeFile && (!(args.path.startsWith('./') || args.path.startsWith('../'))
            || (await declaredModules())?.get(await realpath(result.path)) === undefined)) {
            unresolved ??= args.path; return { errors: [{ text: 'UNDECLARED_GENERATED_MODULE' }] };
          }
          if (importRoot) {
            const candidate = relative(importRoot, await realpath(result.path));
            const inside = candidate === '' || !candidate.startsWith('..') && !isAbsolute(candidate);
            if (!inside && !nativeFile && !(args.path.startsWith('file:') && input.allowedExternalFiles?.includes(result.path))) {
              unresolved ??= args.path; return { errors: [{ text: 'UNOWNED_CAPTURED_IMPORT' }] };
            }
          }
          return { path: result.path, external: true };
        });
      } }] });
  } catch (cause) { fail('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED', unresolved ?? 'unknown', cause); }
  if (timing) timing.importsMs += performance.now() - importProbeStarted;
  // No source mutation may acquire the successful result of another byte set.
  await assertFinalDigest();
  if (!probeStub && !observedImportsOverflow) {
    const frozenImports = Object.freeze(observedImports);
    rememberLexicalCheck(lexicalKey, frozenImports);
    onObservedImports?.(frozenImports);
  }
}
