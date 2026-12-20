import { createHash } from 'node:crypto';
import { isBuiltin } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { type InstalledRuntimePackage, inspectInstalledRuntimePackages, packageImportName } from '../bundling/native-runtime-package.js';
import { resolveCapturedPackageEntrypoint } from '../pipeline/runtime-entrypoint.js';

export interface CapturedNativeImportAnchor {
  readonly specifier: string; readonly kind: 'import-statement' | 'dynamic-import';
  readonly owner: string; readonly ownerVersion: string | null; readonly version: string;
  readonly fileUrl: string; readonly digest: string;
  readonly bytes?: number;
  readonly moduleFormat: 'esm' | 'commonjs' | 'native-addon';
  readonly closureMember?: true;
}
export const capturedNativeImportRecipe = 'archimancy.capturedNativeImports/v2';
type NativeLiteral = { readonly specifier: string; readonly kind: 'import-statement' | 'dynamic-import' | 'require';
  readonly start: number; readonly end: number };
// Pure syntax facts only. The weak key retains neither a second source body nor
// its AST; decoding/hash comparison is repeated before reuse. Package resolution,
// dependency versions, file bytes and execution/currentness proofs are never cached.
const capturedNativeSyntax = new WeakMap<Buffer, { readonly sourceDigest: string; readonly literals: readonly NativeLiteral[] }>();

interface CapturedModuleSyntax {
  readonly relativeSpecifiers: readonly string[];
  readonly nativeLiterals: readonly NativeLiteral[];
}

// Captures reopen and hash real files even when their syntax is unchanged.
// Retain only detached parser facts in this process. Relative module lookup
// against the current inventory and native resolution still run on every use.
const maximumSyntaxEntries = 512;
const maximumSyntaxBytes = 4 * 1024 * 1024;
const moduleSyntax = new Map<string, { readonly facts: CapturedModuleSyntax; readonly bytes: number }>();
let retainedSyntaxBytes = 0;

function visitCapturedModuleSyntax(path: string, source: string, sourceDigest: string,
  visitSpecifier: (specifier: string) => void): readonly NativeLiteral[] {
  const key = sha(JSON.stringify([path, sourceDigest]));
  const previous = moduleSyntax.get(key);
  if (previous) {
    moduleSyntax.delete(key);
    moduleSyntax.set(key, previous);
    for (const specifier of previous.facts.relativeSpecifiers) visitSpecifier(specifier);
    return previous.facts.nativeLiterals;
  }

  const parsed = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const literals = nativeLiterals(parsed);
  let bytes = key.length * 2;
  for (const literal of literals) bytes += 128 + literal.specifier.length * 2;
  let relativeSpecifiers: string[] | undefined = bytes <= maximumSyntaxBytes ? [] : undefined;
  const add = (node: ts.Node | undefined) => {
    if (!node || !ts.isStringLiteralLike(node) || !node.text.startsWith('.')) return;
    visitSpecifier(node.text);
    if (!relativeSpecifiers) return;
    bytes += 64 + node.text.length * 2;
    // Continue normal analysis without retaining any partial syntax record.
    if (bytes > maximumSyntaxBytes) { relativeSpecifiers = undefined; return; }
    relativeSpecifiers.push(Buffer.from(node.text, 'utf16le').toString('utf16le'));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || ts.isIdentifier(node.expression) && node.expression.text === 'require')) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(parsed);

  if (relativeSpecifiers) {
    while (moduleSyntax.size >= maximumSyntaxEntries || retainedSyntaxBytes + bytes > maximumSyntaxBytes) {
      const oldest = moduleSyntax.entries().next().value;
      if (!oldest) break;
      moduleSyntax.delete(oldest[0]);
      retainedSyntaxBytes -= oldest[1].bytes;
    }
    moduleSyntax.set(key, { facts: { relativeSpecifiers, nativeLiterals: literals }, bytes });
    retainedSyntaxBytes += bytes;
  }
  return literals;
}

/** Server-only inventory plus its literal captured-module closure. A shared
 * browser/server chunk remains a server dependency when the server imports it.
 * No browser-only entry is evaluated or treated as a server entry by filename. */
export function capturedServerRuntimeModules(files: readonly { readonly path: string; readonly content: Buffer }[],
  serverNames: ReadonlySet<string>, browserNames: ReadonlySet<string>, entrypoint: string): readonly string[] {
  const byPath = new Map(files.map(file => [file.path, file]));
  const modules = new Set(files.filter(file => serverNames.has(file.path) && !browserNames.has(file.path)
    && /\.(mjs|cjs|js)$/u.test(file.path)).map(file => file.path));
  modules.add(entrypoint);
  const queue = [...modules];
  for (let index = 0; index < queue.length; index += 1) {
    const path = queue[index]; if (!path) continue;
    const file = byPath.get(path); if (!file) continue;
    const source = file.content.toString('utf8'), sourceDigest = sha(source);
    let base: string | undefined;
    const literals = visitCapturedModuleSyntax(path, source, sourceDigest, specifier => {
      // Re-resolve against the current inventory, including shared browser
      // chunks that the server now imports. Parsed specifiers are not edges.
      let target: string;
      try {
        base ??= 'file:///capture/' + path.split('/').map(encodeURIComponent).join('/');
        target = fileURLToPath(new URL(specifier, base)).slice('/capture/'.length);
      } catch { return; }
      const resolved = [target, target + '.js', target + '.cjs', target + '.mjs', target + '/index.js', target + '/index.cjs', target + '/index.mjs']
        .find(candidate => byPath.has(candidate));
      if (resolved && /\.(mjs|cjs|js)$/u.test(resolved) && !modules.has(resolved)) { modules.add(resolved); queue.push(resolved); }
    });
    // Unsupported imports still refuse in the original native-import phase.
    capturedNativeSyntax.set(file.content, { sourceDigest, literals });
  }
  return [...modules].sort();
}

type PackageEdge = { readonly name: string; readonly owner: InstalledRuntimePackage; readonly installed: InstalledRuntimePackage };
type NativeImportKind = CapturedNativeImportAnchor['kind'];

/** A captured chunk no longer has its original source importer. Reconstruct
 * ownership through installed declarations from the application and compiler.
 * Accept only a unique selected native installation when a chunk inlined its owner. */
export async function captureNativeImportAnchors(files: readonly { readonly content: Buffer }[],
  applicationEntrypoint: string, lockedPlatformDependency?: (pkg: InstalledRuntimePackage) => boolean): Promise<readonly CapturedNativeImportAnchor[]> {
  const requests = new Map<string, NativeLiteral>();
  for (const file of files) for (const literal of capturedNativeReferences(file.content).references) {
    requests.set(literal.kind + ':' + literal.specifier, literal);
  }
  if (!requests.size) return [];

  const packages = inspectInstalledRuntimePackages();
  const application = packages.containing(applicationEntrypoint);
  const compiler = packages.containing(fileURLToPath(import.meta.url));
  const nestedNames = new Set([...requests.values()].flatMap(request => {
    const name = packageImportName(request.specifier);
    return name && !application?.dependencies.has(name) ? [name] : [];
  }));
  const reachable = new Map<string, Map<string, PackageEdge>>();
  if (nestedNames.size > 0) {
    for (const owner of packages.closure([application, compiler])) {
      for (const name of owner.dependencies.keys()) {
        if (!nestedNames.has(name)) continue;
        const installed = packages.installed(owner, name);
        if (!installed) continue;
        const hits = reachable.get(name) ?? new Map();
        if (!hits.has(installed.root)) hits.set(installed.root, { name, owner, installed });
        reachable.set(name, hits);
      }
    }
  }
  const nativeClosures = new Map<string, boolean>();
  function hasNativeClosure(installed: InstalledRuntimePackage): boolean {
    const prior = nativeClosures.get(installed.root);
    if (prior !== undefined) return prior;
    if (installed.name.startsWith('@archimancy/') && !packages.isNative(installed, lockedPlatformDependency)) {
      nativeClosures.set(installed.root, false);
      return false;
    }
    for (const pkg of packages.closure([installed])) {
      if (packages.isNative(pkg, lockedPlatformDependency)) {
        nativeClosures.set(installed.root, true);
        return true;
      }
    }
    nativeClosures.set(installed.root, false);
    return false;
  }

  const anchors = new Map<string, CapturedNativeImportAnchor>();
  async function addAnchor(edge: PackageEdge, specifier: string, kind: NativeImportKind, closureMember = false) {
    const entry = await resolveCapturedPackageEntrypoint(specifier, kind, edge.owner, edge.installed);
    if (!entry) {
      if (!closureMember) throw new Error('LOCAL_CAPTURED_NATIVE_IMPORT_UNRESOLVED: specifier=' + safe(specifier));
      return;
    }
    const { owner, installed } = edge;
    if (!installed.version) throw new Error('INVALID_NATIVE_PACKAGE_METADATA');
    const fileUrl = pathToFileURL(entry).href;
    const key = closureMember ? fileUrl : kind + ':' + specifier;
    if (anchors.has(key)) return;
    const content = await readFile(entry);
    const isNativeAddon = entry.endsWith('.node');
    anchors.set(key, Object.freeze({ specifier, kind, owner: owner.name, ownerVersion: owner.version ?? null,
      version: installed.version, fileUrl, digest: sha(content),
      ...(isNativeAddon ? { bytes: content.byteLength } : {}),
      ...(closureMember ? { closureMember: true } : {}),
      moduleFormat: isNativeAddon
        ? 'native-addon'
        : entry.endsWith('.cjs') || (!entry.endsWith('.mjs') && installed.type !== 'module') ? 'commonjs' : 'esm' }));
  }

  function isCompatiblePureJsOverride(declared: string, installedVersion: string | undefined): boolean {
    if (!installedVersion) return false;
    const matchDeclared = /^(\d+)\.(\d+)\.(\d+)$/u.exec(declared);
    const matchInstalled = /^(\d+)\.(\d+)\.(\d+)$/u.exec(installedVersion);
    if (!matchDeclared || !matchInstalled) return false;
    const [dMajor, dMinor, dPatch] = [Number(matchDeclared[1]), Number(matchDeclared[2]), Number(matchDeclared[3])];
    const [iMajor, iMinor, iPatch] = [Number(matchInstalled[1]), Number(matchInstalled[2]), Number(matchInstalled[3])];
    if (dMajor === 0 || iMajor !== dMajor) return false;
    return iMinor > dMinor || (iMinor === dMinor && iPatch >= dPatch);
  }

  const proved = new Set<string>();
  async function proveClosure(root: PackageEdge) {
    const pending = [root];
    for (const edge of pending) {
      const { name, owner, installed } = edge;
      const declared = owner.dependencies.get(name);
      if (declared && !owner.peerDependencies.has(name) && /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/u.test(declared) && declared !== installed.version) {
        if (hasNativeClosure(installed) || !isCompatiblePureJsOverride(declared, installed.version)) {
          throw new Error('LOCAL_CAPTURED_NATIVE_DEPENDENCY_VERSION_UNSUPPORTED: package=' + safe(name));
        }
      }
      if (proved.has(installed.root)) continue;
      proved.add(installed.root);
      for (const dependency of installed.dependencies.keys()) {
        const child = packages.installed(installed, dependency);
        if (!child) {
          if (!installed.optionalDependencies.has(dependency) && !installed.peerDependencies.has(dependency)) {
            throw new Error('LOCAL_CAPTURED_NATIVE_IMPORT_UNRESOLVED: specifier=' + safe(dependency));
          }
          continue;
        }
        const next = { name: dependency, owner: installed, installed: child };
        pending.push(next);
        // Binary-only optional packages can legitimately have no JS entry.
        // Keep the syntax and byte check for installed loader modules.
        if (hasNativeClosure(child)) await addAnchor(next, dependency, 'import-statement', true);
      }
    }
  }

  for (const request of requests.values()) {
    const name = packageImportName(request.specifier);
    if (!name) continue;
    const candidates = [...reachable.get(name)?.values() ?? []];
    if (application?.dependencies.has(name)) {
      const installed = packages.installed(application, name);
      if (installed) candidates.push({ name, owner: application, installed });
    }
    const native = candidates.filter(candidate => hasNativeClosure(candidate.installed));
    if (native.length > 1) throw new Error('LOCAL_CAPTURED_NATIVE_OWNER_AMBIGUOUS: package=' + safe(name));
    const [selected] = native;
    if (!selected) continue;
    if (request.kind === 'require') throw new Error('LOCAL_CAPTURED_NATIVE_IMPORT_STYLE_UNSUPPORTED: specifier=' + safe(request.specifier));
    await proveClosure(selected);
    await addAnchor(selected, request.specifier, request.kind);
  }
  return Object.freeze([...anchors.values()].sort((left, right) =>
    (left.kind + left.specifier).localeCompare(right.kind + right.specifier) || left.fileUrl.localeCompare(right.fileUrl)));
}

/** Only module specifier literals change. Comments, strings, relative modules,
 * exports and executable statements retain their original captured bytes. */
export function rewriteCapturedNativeImports(source: string | Buffer, anchors: readonly CapturedNativeImportAnchor[],
  target: (anchor: CapturedNativeImportAnchor) => string = anchor => anchor.fileUrl): string {
  const captured = typeof source === 'string' ? { source, references: nativeReferences(source) } : capturedNativeReferences(source);
  const edits = captured.references.flatMap(reference => {
    const anchor = anchors.find(value => !value.closureMember && value.specifier === reference.specifier
      && (reference.kind === 'require' || value.kind === reference.kind));
    if (anchor && reference.kind === 'require') {
      throw new Error('LOCAL_CAPTURED_NATIVE_IMPORT_STYLE_UNSUPPORTED: specifier=' + safe(reference.specifier));
    }
    return anchor ? [{ start: reference.start, end: reference.end, value: JSON.stringify(target(anchor)) }] : [];
  });
  let result = captured.source;
  for (const edit of edits.sort((left, right) => right.start - left.start)) result = result.slice(0, edit.start) + edit.value + result.slice(edit.end);
  return result;
}
/** Only a captured Buffer can reuse its detached syntax facts. Every use
 * decodes/hashes again and validates the import policy/current anchor vector;
 * no emitted bytes, source string, resolution or anchor authority is cached. */
function capturedNativeReferences(content: Buffer) {
  const source = content.toString('utf8'), cached = capturedNativeSyntax.get(content);
  return { source, references: cached && cached.sourceDigest === sha(source)
    ? cached.literals : nativeReferences(source) };
}
function nativeReferences(source: string) {
  return nativeLiterals(ts.createSourceFile('captured.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS));
}
function nativeLiterals(parsed: ts.SourceFile): readonly NativeLiteral[] {
  const literals: NativeLiteral[] = [];
  const add = (node: ts.Node | undefined, kind: NativeLiteral['kind']) => {
    if (!node || !ts.isStringLiteralLike(node) || isBuiltin(node.text) || !packageImportName(node.text)) return;
    // Detach a parser substring from its backing source while preserving exact
    // UTF-16 code units (including escaped lone surrogates).
    const specifier = Buffer.from(node.text, 'utf16le').toString('utf16le');
    literals.push(Object.freeze({ specifier, kind, start: node.getStart(parsed), end: node.end }));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier, 'import-statement');
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0], 'dynamic-import');
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') add(node.arguments[0], 'require');
    ts.forEachChild(node, visit);
  };
  visit(parsed); return Object.freeze(literals);
}
function sha(value: string | Buffer) { return createHash('sha256').update(value).digest('hex'); }
function safe(value: string) { return value.slice(0, 256).replace(/[^A-Za-z0-9._:/@-]/gu, '?'); }
