import { generatedRuntimeBanner } from './generated-runtime-banner.js';
import { isBuiltin } from 'node:module';
import { dirname, resolve } from 'node:path';
import { snapshotGeneratedRuntimeModuleMembers } from './pipeline/local-runtime-module-members.js';
import { generatedNativeQueryPrivateProviderFiles, nativeQueryPrivateProviderFilesMember } from './pipeline/generated-native-private-credential-reader.js';
import ts from 'typescript';

const banner = `${generatedRuntimeBanner}\n`;
// Loader/native/config-file APIs can observe outside-context bytes without an
// import declaration. A normal process.env read remains configuration-bound.
// Closed supported builtin families only. Unknown/new Node builtins must not
// silently acquire placement eligibility (for example inspector/repl evaluate
// code, v8 writes snapshots, and sqlite opens arbitrary database files). This
// remains a conservative syntax screen, not a JavaScript sandbox.
const supportedBuiltins = new Set([
  'assert', 'assert/strict', 'async_hooks', 'buffer', 'console', 'crypto',
  'dgram', 'dns', 'dns/promises', 'events', 'http', 'http2', 'https', 'net',
  'os', 'perf_hooks', 'punycode', 'querystring', 'stream', 'stream/consumers',
  'stream/promises', 'stream/web', 'string_decoder', 'timers', 'timers/promises',
  'tls', 'url', 'util', 'util/types', 'zlib',
]);
const processLocationMembers = new Set(['argv', 'execArgv', 'cwd', 'chdir', 'mainModule',
  'getBuiltinModule', 'binding', '_linkedBinding', 'dlopen', 'loadEnvFile']);

export type LocalRuntimeModuleLocationReason = 'import-meta' | 'module-resolution' | 'location-builtin'
  | 'require-or-dynamic-code' | 'global-object-access' | 'process-location-access';
export type LocalRuntimeModuleLocationObservation = Readonly<{ independent: true }>
  | Readonly<{ independent: false; reason: LocalRuntimeModuleLocationReason }>;

export interface LocalRuntimeModuleLocationRefusal {
  readonly reason: LocalRuntimeModuleLocationReason;
  readonly line: number;
  readonly column: number;
}
const refusalPositions = new WeakMap<LocalRuntimeModuleLocationObservation, LocalRuntimeModuleLocationRefusal>();

/** Coordinates refer to emitted JavaScript. They carry no path, name or source. */
export function localRuntimeModuleLocationRefusal(observation: LocalRuntimeModuleLocationObservation) {
  return refusalPositions.get(observation);
}

// Exact primitive-source observations only. This bounded process-local cache
// retains no AST, path, descriptor, nominal identity or currentness receipt.
// Callers still read/re-hash/re-prove selected bytes on every boundary.
const maximumCachedSources = 8;
const maximumCachedSourceCodeUnitBytes = 4 * 1024 * 1024;
const sourceObservations = new Map<string, LocalRuntimeModuleLocationObservation>();
let cachedSourceCodeUnitBytes = 0;
/** @internal Read-only closure screening. Closed syntax classes only: no source,
 * import name or value is returned. This is not a nominal launch/currentness proof.
 * Keep the conservative syntax policy identical to launch capture. */
export function observeLocalRuntimeModuleLocation(source: string): LocalRuntimeModuleLocationObservation {
  const retained = sourceObservations.get(source);
  if (retained) {
    sourceObservations.delete(source); sourceObservations.set(source, retained);
    return retained;
  }
  const observation = inspectLocalRuntimeModuleLocation(source), bytes = source.length * 2;
  if (bytes > maximumCachedSourceCodeUnitBytes) return observation;
  while (sourceObservations.size >= maximumCachedSources || cachedSourceCodeUnitBytes + bytes > maximumCachedSourceCodeUnitBytes) {
    const oldest = sourceObservations.keys().next();
    if (oldest.done) break;
    sourceObservations.delete(oldest.value); cachedSourceCodeUnitBytes -= oldest.value.length * 2;
  }
  sourceObservations.set(source, observation); cachedSourceCodeUnitBytes += bytes;
  return observation;
}
/** Closed ESM graph screen. Every body must already have been read and hashed
 * through the original byte owner. Relative imports are accepted only when they
 * name an EXACT member; all old loader/fs/location/global restrictions still
 * apply to EVERY body. The returned observation is not a nominal launch grant. */
export function observeLocalRuntimeModuleGraphLocation(root: string,
  modules: readonly Readonly<{ path: string; source: string }>[], retainedPrivateProviderFiles = false,
  onRefusal?: (refusal: LocalRuntimeModuleLocationRefusal, member: string) => void): LocalRuntimeModuleLocationObservation {
  const paths = snapshotGeneratedRuntimeModuleMembers(modules.map(row => row.path), root, modules[0]?.path);
  if (!paths || modules.reduce((sum, row) => sum + Buffer.byteLength(row.source), 0) > 256 * 1024 * 1024)
    return Object.freeze({ independent: false, reason: 'module-resolution' });
  for (const module of modules) {
    // The private provider reader is the compiler's fixed byte-exact module.
    // An authored module, a matching name alone or any other filesystem import
    // is still subject to the unchanged location check.
    if (retainedPrivateProviderFiles && module.path === resolve(root, nativeQueryPrivateProviderFilesMember)
      && module.source === generatedNativeQueryPrivateProviderFiles()) continue;
    // Reuse ONLY the existing exact-source lexical observation. Shared chunks
    // containing just supported builtins need no new AST pass; relative edges
    // are still checked against this actual graph, never a cached path/root.
    const standalone = observeLocalRuntimeModuleLocation(module.source);
    if (standalone.independent) continue;
    if (standalone.reason !== 'module-resolution') {
      const refusal = localRuntimeModuleLocationRefusal(standalone);
      if (refusal) onRefusal?.(refusal, module.path);
      return standalone;
    }
    const observed = inspectLocalRuntimeModuleLocation(module.source, name => {
      if (!name.startsWith('./') && !name.startsWith('../')) return false;
      if (/[\\\0\r\n?#]/u.test(name) || !name.endsWith('.mjs')) return false;
      return paths.includes(resolve(dirname(module.path), name));
    });
    if (!observed.independent) {
      const refusal = localRuntimeModuleLocationRefusal(observed);
      if (refusal) onRefusal?.(refusal, module.path);
      return observed;
    }
  }
  return Object.freeze({ independent: true });
}
function inspectLocalRuntimeModuleLocation(source: string, relativeMember?: (name: string) => boolean): LocalRuntimeModuleLocationObservation {
  // Only the emitter's exact unused require banner is exempt. Any actual require
  // reference below it, even an alias, conservatively keeps location identity.
  const body = source.startsWith(banner) ? source.slice(banner.length) : source;
  const module = ts.createSourceFile('runtime.mjs', body, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let reason: LocalRuntimeModuleLocationReason | undefined;
  let refusalNode: ts.Node | undefined;
  const symbolNames = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && symbolCall(node.initializer)) symbolNames.add(node.name.text);
    ts.forEachChild(node, collect);
  };
  const symbolCall = (node: ts.Node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Symbol' && node.expression.name.text === 'for'
    && node.arguments.length === 1 && node.arguments[0] !== undefined && ts.isStringLiteral(node.arguments[0]);
  collect(module);
  const symbolKey = (node: ts.Node | undefined) => node && (symbolCall(node) || ts.isIdentifier(node) && symbolNames.has(node.text));
  const globalUse = (node: ts.Identifier): boolean => {
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return !['process', 'require', 'module', 'eval', 'Function'].includes(parent.name.text);
    if (ts.isElementAccessExpression(parent) && parent.expression === node) return Boolean(symbolKey(parent.argumentExpression));
    if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)
      && ts.isIdentifier(parent.expression.expression) && parent.expression.expression.text === 'Reflect'
      && ['get', 'set', 'deleteProperty'].includes(parent.expression.name.text) && parent.arguments[0] === node) return Boolean(symbolKey(parent.arguments[1]));
    if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) {
      const name = parent.name.text; let scope: ts.Node = parent;
      while (scope.parent && !ts.isFunctionLike(scope)) scope = scope.parent;
      let safe = true;
      const inspect = (member: ts.Node): void => {
        if (ts.isIdentifier(member) && member.text === name && member !== parent.name) {
          const use = member.parent;
          if (!ts.isElementAccessExpression(use) || use.expression !== member || !symbolKey(use.argumentExpression)) safe = false;
        }
        ts.forEachChild(member, inspect);
      };
      inspect(scope); return safe;
    }
    return false;
  };
  const specifier = (value: ts.Node | undefined) => value && ts.isStringLiteral(value)
    && (isBuiltin(value.text) && supportedBuiltins.has(value.text.replace(/^node:/u, '')) || relativeMember?.(value.text) === true);
  const visit = (node: ts.Node): void => {
    if (reason) return;
    if (relativeMember && ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.attributes
      || ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length !== 1)) reason = 'module-resolution';
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) reason = 'import-meta';
    const imported = ts.isImportDeclaration(node) ? node.moduleSpecifier
      : ts.isExportDeclaration(node) ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined;
    if (ts.isImportDeclaration(node) && !specifier(node.moduleSpecifier)
      || ts.isExportDeclaration(node) && node.moduleSpecifier && !specifier(node.moduleSpecifier)
      || ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && !specifier(node.arguments[0])) {
      reason ??= imported && ts.isStringLiteral(imported) && isBuiltin(imported.text) ? 'location-builtin' : 'module-resolution';
    }
    // A static object-literal property name is data, not a variable lookup.
    // Shorthand properties, computed keys, values, bindings and methods retain
    // the conservative refusal. In particular { global: global } still refuses.
    const staticObjectKey = ts.isIdentifier(node) && ts.isPropertyAssignment(node.parent) && node.parent.name === node;
    if (ts.isIdentifier(node) && !staticObjectKey && ['require', '__dirname', '__filename', 'eval', 'Function', 'global'].includes(node.text)) reason ??= 'require-or-dynamic-code';
    if (ts.isIdentifier(node) && node.text === 'globalThis' && !globalUse(node)) reason ??= 'global-object-access';
    if (ts.isIdentifier(node) && node.text === 'process') {
      const parent = node.parent;
      if (!ts.isPropertyAccessExpression(parent) || parent.expression !== node
        || processLocationMembers.has(parent.name.text)) reason ??= 'process-location-access';
    }
    if (reason) refusalNode = node;
    else ts.forEachChild(node, visit);
  };
  visit(module);
  if (!reason) return Object.freeze({ independent: true });
  const observation = Object.freeze({ independent: false, reason } as const);
  if (refusalNode) {
    const { line, character } = module.getLineAndCharacterOfPosition(refusalNode.getStart(module));
    refusalPositions.set(observation, Object.freeze({
      reason, line: line + (source.startsWith(banner) ? 2 : 1), column: character + 1,
    }));
  }
  return observation;
}

