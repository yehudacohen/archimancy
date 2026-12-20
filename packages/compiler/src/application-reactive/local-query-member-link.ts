import { createHash } from 'node:crypto';
import ts from 'typescript';
import { localDevBodyHasClosedLinkScope } from '../pipeline/local-dev-body-scope.js';
import { localQueryCallbackArtifactId } from './local-query-members.js';

// This is an emitter-owned lexical binding in the same module (or sibling
// external module) as the SDK output. It takes no path or runtime inputs and
// uses no dynamic module loader.
const linker = '__archimancyLinkLocalQueryMemberV1';
export const localQueryMemberLinksOutput = 'member-links.mjs';
export const localQueryMemberLinksImport = `./${localQueryMemberLinksOutput}`;

const standardLinkGlobals = new Set([
  'Array', 'BigInt', 'Boolean', 'Buffer', 'Date', 'Error', 'Infinity', 'Intl',
  'JSON', 'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise', 'RangeError',
  'RegExp', 'Set', 'String', 'Symbol', 'TypeError', 'URL', 'URLSearchParams',
  'Uint8Array', 'WeakMap', 'WeakSet', 'clearTimeout', 'console', 'crypto',
  'decodeURIComponent', 'encodeURIComponent', 'globalThis', 'isFinite',
  'isNaN', 'parseFloat', 'parseInt', 'setTimeout', 'structuredClone', 'undefined',
]);

export interface LocalQueryMemberLink {
  readonly key: string;
  readonly body: string;
}

type PreparedLink = ReturnType<typeof compileMemberLink>;
const prepared = new WeakMap<object, { baseline?: { identity: string; value: PreparedLink }; edited?: { identity: string; value: PreparedLink } }>();
const verifiedExternalLinks = new Set<string>();
const maximumVerifiedExternalLinks = 256;

function rememberVerifiedExternalLinks(key: string): void {
  verifiedExternalLinks.delete(key);
  verifiedExternalLinks.add(key);
  while (verifiedExternalLinks.size > maximumVerifiedExternalLinks) {
    const oldest = verifiedExternalLinks.values().next().value;
    if (oldest === undefined) break;
    verifiedExternalLinks.delete(oldest);
  }
}

/** Collect top-level lexical bindings declared/imported by a generated dependency prefix. */
export function declaredTopLevelLinkBindings(dependencySource: string): ReadonlySet<string> {
  const declared = new Set<string>();
  if (!dependencySource) return declared;
  const tree = ts.createSourceFile('member-deps.ts', dependencySource, ts.ScriptTarget.ESNext, false, ts.ScriptKind.TS);
  const addBindingName = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) { declared.add(name.text); return; }
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) addBindingName(element.name);
    }
  };
  for (const statement of tree.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) continue;
      if (clause.name) declared.add(clause.name.text);
      const named = clause.namedBindings;
      if (named && ts.isNamespaceImport(named)) declared.add(named.name.text);
      else if (named && ts.isNamedImports(named)) {
        for (const spec of named.elements) if (!spec.isTypeOnly) declared.add(spec.name.text);
      }
    } else if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) addBindingName(decl.name);
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      declared.add(statement.name.text);
    }
  }
  return declared;
}

/** Reuse pure factory emission for this exact graph member. Path, dependency
 * and toolchain currentness remain part of the existing gateway build memo. */
export function prepareLocalQueryMemberLink(
  member: { readonly handlerSource: string },
  key: string,
  source: string,
  bindings: readonly string[],
  databaseIdentifier: string | undefined,
  artifactIdSource: string,
  options?: {
    readonly external?: boolean;
    readonly captureExpressions?: readonly string[];
    readonly allowedGlobals?: ReadonlySet<string>;
  },
): PreparedLink {
  const external = options?.external === true;
  const captureExpressions = options?.captureExpressions;
  const cached = prepared.get(member) ?? {};
  const slot = source === member.handlerSource ? 'baseline' : 'edited';
  const identity = createHash('sha256')
    .update(JSON.stringify([key, source, bindings, databaseIdentifier, artifactIdSource, external, captureExpressions ?? null]))
    .digest('hex');
  const earlier = cached[slot];
  if (earlier?.identity === identity) return earlier.value;
  const value = compileMemberLink(key, source, bindings, databaseIdentifier, artifactIdSource, external, captureExpressions, options?.allowedGlobals);
  cached[slot] = { identity, value };
  prepared.set(member, cached);
  return value;
}

function compileMemberLink(
  key: string,
  source: string,
  bindings: readonly string[],
  databaseIdentifier: string | undefined,
  artifactIdSource: string,
  external: boolean,
  captureExpressions?: readonly string[],
  allowedGlobals?: ReadonlySet<string>,
) {
  if (!/^run-[a-f0-9]{12}$/u.test(key) || source.includes(linker)) return;
  if (captureExpressions) {
    if (captureExpressions.length !== bindings.length
      || bindings.some(name => !/^[A-Za-z_$][\w$]*$/u.test(name))
      || captureExpressions.some(expr => !/^[A-Za-z_$][\w$]*$/u.test(expr))
      || new Set(bindings).size !== bindings.length) return;
  } else if (bindings.length && !databaseIdentifier) {
    return;
  }
  const scopeBindings = allowedGlobals
    ? [...new Set([...bindings, ...allowedGlobals])]
    : bindings;
  if (!localDevBodyHasClosedLinkScope(source, scopeBindings)) return;
  const placeholders = captureExpressions ?? bindings.map(() => databaseIdentifier);
  const reference = `${linker}(${[JSON.stringify(key), ...placeholders].join(', ')})`;
  const artifactId = JSON.stringify(localQueryCallbackArtifactId(artifactIdSource));
  const importLine = external ? `import { ${linker} } from ${JSON.stringify(localQueryMemberLinksImport)};\n` : '';
  return {
    source: `${importLine}export const { callback, memberArtifactId } = ${reference};\n`,
    link: Object.freeze({
      key,
      body: `case ${JSON.stringify(key)}: return ((${bindings.join(', ')}) => ({ callback: (${source}), memberArtifactId: ${artifactId} }))(...captures);\n`,
    }),
  };
}

/** Standard built-in globals safe to leave unbound in the sibling member-links module. */
export function standardLocalQueryLinkGlobals(): ReadonlySet<string> {
  return standardLinkGlobals;
}

function stripJsStringLineContinuations(program: string): string {
  return program.includes('\\\n') || program.includes('\\\r\n')
    ? program.replace(/(?<!\\)\\\r?\n/gu, '')
    : program;
}

/** Append fixed factory declarations after the retained SDK result. Old
 * members have identical factory bytes. The source map of the SDK program
 * retains its original offsets, and the execution-file count stays fixed. */
export function linkLocalQueryMembers(program: string, links: readonly LocalQueryMemberLink[]): string {
  if (!links.length) return program;
  const unsplit = stripJsStringLineContinuations(program);
  const keys = new Set(links.map(link => link.key));
  const uses = [...unsplit.matchAll(/\b__archimancyLinkLocalQueryMemberV1\b/gu)];
  if (keys.size !== links.length || uses.length !== keys.size
    || uses.some(use => {
      const reference = /^\(([\x22\x27])(run-[a-f0-9]{12})\1(?:[,\s)]|$)/u.exec(unsplit.slice(use.index + linker.length));
      return !reference?.[2] || !keys.delete(reference[2]);
    }) || keys.size) throw new Error('LOCAL_QUERY_CALLBACK_LINK_INVALID');
  return `${program}\nfunction ${linker}(key, ...captures) {\nswitch (key) {\n${links.map(link => link.body).join('')}default: throw new Error('LOCAL_QUERY_CALLBACK_LINK_UNKNOWN');\n}\n}\n`;
}

/** Check whether a previously verified (programDigest, link keys) tuple is cached. */
export function hasVerifiedExternalLocalQueryMemberLinks(
  programDigest: string,
  links: readonly LocalQueryMemberLink[],
): boolean {
  if (!links.length) return false;
  const sortedKeys = links.map(link => link.key).sort();
  if (new Set(sortedKeys).size !== links.length) return false;
  return verifiedExternalLinks.has(`${programDigest}:${sortedKeys.join(',')}`);
}

/** Verify an external-linked member program imports the exact sibling linker
 * and calls it once per declared link key, then emit the sibling module. */
export function emitExternalLocalQueryMemberLinks(
  program: string,
  links: readonly LocalQueryMemberLink[],
  programDigest?: string,
): string {
  if (!links.length) throw new Error('LOCAL_QUERY_CALLBACK_LINK_INVALID');
  const sortedKeys = links.map(link => link.key).sort();
  if (new Set(sortedKeys).size !== links.length) throw new Error('LOCAL_QUERY_CALLBACK_LINK_INVALID');
  const cacheKey = programDigest ? `${programDigest}:${sortedKeys.join(',')}` : undefined;
  if (!cacheKey || !verifiedExternalLinks.has(cacheKey)) {
    const unsplit = stripJsStringLineContinuations(program);
    const localNames = new Set<string>();
    let importCount = 0;
    for (const match of unsplit.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']\.\/member-links\.mjs["']/gu)) {
      importCount++;
      const clause = match[1]?.trim() ?? '';
      if (!clause) throw new Error('LOCAL_QUERY_CALLBACK_LINK_INVALID');
      for (const part of clause.split(',')) {
        const spec = part.trim();
        if (!spec) continue;
        const specMatch = /^__archimancyLinkLocalQueryMemberV1(?:\s+as\s+([A-Za-z_$][\w$]*))?$/u.exec(spec);
        if (!specMatch) throw new Error('LOCAL_QUERY_CALLBACK_LINK_INVALID');
        localNames.add(specMatch[1] ?? linker);
      }
    }
    const moduleRefs = unsplit.match(/member-links\.mjs/gu)?.length ?? 0;
    if (importCount === 0 || localNames.size === 0 || moduleRefs !== importCount) {
      throw new Error('LOCAL_QUERY_CALLBACK_LINK_INVALID');
    }
    const keys = new Set(sortedKeys);
    let count = 0;
    for (const match of unsplit.matchAll(/\(\s*(["'])(run-[a-f0-9]{12})\1(?:[,\s)]|$)/gu)) {
      const prefix = unsplit.slice(Math.max(0, match.index - 64), match.index);
      const caller = /(?<![A-Za-z0-9_$.])([A-Za-z_$][\w$]*)$/u.exec(prefix)?.[1];
      if (!caller || !localNames.has(caller)) continue;
      count++;
      const matchedKey = match[2];
      if (!matchedKey || !keys.delete(matchedKey)) throw new Error('LOCAL_QUERY_CALLBACK_LINK_INVALID');
    }
    if (count !== links.length || keys.size !== 0) throw new Error('LOCAL_QUERY_CALLBACK_LINK_INVALID');
    if (cacheKey) rememberVerifiedExternalLinks(cacheKey);
  }
  return `export function ${linker}(key, ...captures) {\nswitch (key) {\n${links.map(link => link.body).join('')}default: throw new Error('LOCAL_QUERY_CALLBACK_LINK_UNKNOWN');\n}\n}\n`;
}
