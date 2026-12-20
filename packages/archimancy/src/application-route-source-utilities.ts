import * as nodeModule from 'node:module';
import { applicationBuildToolFailurePhase, type ApplicationBuildToolFailurePhase, applicationTransformSync } from './application-build-tool.js';

// Host-owned process-local cache of pure syntax transforms, never bindings,
// callback identities, credentials, locations or authority. Exact input bytes
// and loader/mode determine an entry; changing authored source cannot reuse it.
const maximumSyntaxTransformCacheEntries = 128;
const maximumSyntaxTransformCacheBytes = 8 * 1024 * 1024;
const syntaxTransformCache = new Map<string, { readonly output: string; readonly bytes: number }>();
let syntaxTransformCacheBytes = 0;
function cachedSyntaxTransform(kind: string, source: string, transform: () => string): string {
  const key = kind + '\0' + source;
  const found = syntaxTransformCache.get(key);
  if (found) return found.output;
  const output = transform();
  const bytes = Buffer.byteLength(key) + Buffer.byteLength(output);
  if (bytes <= maximumSyntaxTransformCacheBytes) {
    while (syntaxTransformCacheBytes + bytes > maximumSyntaxTransformCacheBytes
      || syntaxTransformCache.size >= maximumSyntaxTransformCacheEntries) {
      const oldest = syntaxTransformCache.keys().next().value;
      if (oldest === undefined) break;
      const prior = syntaxTransformCache.get(oldest); syntaxTransformCache.delete(oldest);
      syntaxTransformCacheBytes -= prior?.bytes ?? 0;
    }
    syntaxTransformCache.set(key, { output, bytes }); syntaxTransformCacheBytes += bytes;
  }
  return output;
}

export function normalizeSerializableFunctionSource(source: string): string {
  if (/^(?:async\s+)?function(?![\w$])/.test(source)) return source;
  if (/^async\s*\(/.test(source)) {
    return source.replace(/^async\s*\(/, 'async (');
  }
  // An async method shorthand (`async name(...) {}`) is an async function expression once named as one.
  if (/^async\s+[$A-Z_a-z][$\w]*\s*\(/.test(source)) return source.replace(/^async\s+/, 'async function ');
  return /^[$A-Z_a-z][$\w]*\s*\(/.test(source) ? `function ${source}` : source;
}

export function transpileApplicationCallbackExpression(source: string): string {
  const normalized = normalizeSerializableFunctionSource(source.trim());
  try {
    Function(`return (${normalized});`);
    return normalized;
  } catch {
    // Authored callback metadata can retain TypeScript annotations. Production
    // Node runtimes have a built-in syntax eraser, while Bun-based authoring
    // and older supported tool hosts fall back to the package's build-time
    // esbuild dependency. Resolve esbuild dynamically so it is not bundled
    // into every generated operation image (where its worker-thread bootstrap
    // is both unnecessary and invalid inside a single-file ESM artifact).
  }
  const wrapped = `const __archimancyRouteHandler = (${source});\nexport { __archimancyRouteHandler };\n`;
  const stripTypeScriptTypes = Reflect.get(nodeModule, 'stripTypeScriptTypes');
  const output = cachedSyntaxTransform('callback-ts', wrapped, () => typeof stripTypeScriptTypes === 'function'
    ? stripTypeScriptTypesQuietly(stripTypeScriptTypes, wrapped).trim()
    : applicationBuildToolTransform(wrapped, 'ts'));
  const prefix = 'const __archimancyRouteHandler = ';
  const start = output.indexOf(prefix);
  const end = output.lastIndexOf(';\nexport');
  if (start < 0 || end < 0 || end <= start + prefix.length) {
    throw new Error('Generated server route source transform did not produce the expected wrapper.');
  }
  return output.slice(start + prefix.length, end).trim();
}

/**
 * Node reports `stripTypeScriptTypes` as an experimental feature on its first
 * call in each process or worker thread. Archimancy erases authored callback and
 * route module types with it knowingly, so that one notice is withheld for the duration of
 * this synchronous call; every other warning is emitted as usual.
 */
export function stripTypeScriptTypesQuietly(strip: (...args: never[]) => unknown, source: string): string {
  const emitWarning: unknown = Reflect.get(process, 'emitWarning');
  if (typeof emitWarning !== 'function') return String(Reflect.apply(strip, undefined, [source, { mode: 'transform' }]));
  Reflect.set(process, 'emitWarning', function emitOtherWarnings(this: unknown, warning: unknown, ...rest: unknown[]) {
    const [options] = rest;
    const type = typeof options === 'string' ? options : options !== null && typeof options === 'object' ? Reflect.get(options, 'type') : undefined;
    if (type === 'ExperimentalWarning' && typeof warning === 'string' && warning.startsWith('stripTypeScriptTypes ')) return;
    return Reflect.apply(emitWarning, process, [warning, ...rest]);
  });
  try { return String(Reflect.apply(strip, undefined, [source, { mode: 'transform' }])); }
  finally { Reflect.set(process, 'emitWarning', emitWarning); }
}

function applicationBuildToolTransform(
  source: string,
  loader: 'js' | 'jsx' | 'ts' | 'tsx',
): string {
  return applicationTransformSync(
    source,
    { loader, format: 'esm', target: 'node22' },
  ).code.trim();
}

/** @internal Exact host transform policy; a different host must miss prepared syntax. */
export function applicationRouteModuleTransformIdentity(file: string): string {
  if (/\.[cm]?js$/u.test(file)) return 'javascript/v1';
  const native = !file.endsWith('.tsx') && !file.endsWith('.jsx')
    && typeof Reflect.get(nodeModule, 'stripTypeScriptTypes') === 'function';
  return native ? `node-type-transform/v1:${process.versions.node}`
    : `esbuild-type-transform/v1:${process.versions.node}:${process.versions.bun ?? ''}`;
}

export interface ApplicationRouteModuleTransformResult {
  readonly source: string;
  readonly loader: 'js' | 'jsx' | 'ts' | 'tsx';
  readonly transformer: 'javascript' | 'node-typescript' | 'esbuild' | 'unavailable';
  readonly outcome: 'complete' | 'fallback';
  /** Source-owned authoring facade frontier only, never a tool error or cause. */
  readonly failurePhase?: ApplicationBuildToolFailurePhase;
}

/** @internal The existing syntax-only transform, with a closed passive outcome.
 * Failures retain the original fallback; no exception/source text is projected
 * and no different parser, loader or resolution authority is selected. */
export function transpileApplicationRouteModuleWithOutcome(source: string, file: string): ApplicationRouteModuleTransformResult {
  const loader = file.endsWith('.tsx') ? 'tsx' : file.endsWith('.jsx') ? 'jsx'
    : /\.[cm]?js$/u.test(file) ? 'js' : 'ts';
  let transformer: ApplicationRouteModuleTransformResult['transformer'] = loader === 'js' ? 'javascript' : 'unavailable';
  try {
    if (loader === 'js') return Object.freeze({ source, loader, transformer, outcome: 'complete' });
    const stripTypeScriptTypes = Reflect.get(nodeModule, 'stripTypeScriptTypes');
    transformer = loader === 'ts' && typeof stripTypeScriptTypes === 'function' ? 'node-typescript' : 'esbuild';
    const output = loader === 'ts' && typeof stripTypeScriptTypes === 'function'
      ? cachedSyntaxTransform('module-ts', source, () => stripTypeScriptTypesQuietly(stripTypeScriptTypes, source))
      : cachedSyntaxTransform('module-' + loader, source, () => applicationBuildToolTransform(source, loader));
    return Object.freeze({ source: output, loader, transformer, outcome: 'complete' });
  } catch (cause) {
    const failurePhase = transformer === 'esbuild' ? applicationBuildToolFailurePhase(cause) : undefined;
    return Object.freeze({ source, loader, transformer, outcome: 'fallback', ...(failurePhase ? { failurePhase } : {}) });
  }
}

export function transpileApplicationRouteModuleForDependencies(source: string, file: string): string {
  return transpileApplicationRouteModuleWithOutcome(source, file).source;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

export function lineCommentEnd(source: string, start: number): number {
  const end = source.indexOf('\n', start + 2);
  return end < 0 ? source.length : end + 1;
}

export function blockCommentEnd(source: string, start: number): number {
  const end = source.indexOf('*/', start + 2);
  return end < 0 ? source.length : end + 2;
}

export function regexLiteralEnd(source: string, start: number): number {
  let index = start + 1;
  let inCharacterClass = false;
  while (index < source.length) {
    const character = source[index];
    if (character === '\\') {
      index += 2;
      continue;
    }
    if (character === '[') {
      inCharacterClass = true;
    } else if (character === ']') {
      inCharacterClass = false;
    } else if (character === '/' && !inCharacterClass) {
      index += 1;
      while (index < source.length && /[a-z]/i.test(source[index] ?? '')) index += 1;
      return index;
    } else if (character === '\n' || character === '\r') {
      return start + 1;
    }
    index += 1;
  }
  return source.length;
}

export function isRegexLiteralStart(source: string, index: number): boolean {
  const previous = previousNonWhitespace(source, index);
  if (previous === undefined || ['(', ',', '=', ':', '[', '{', '!', '?', ';', '&', '|'].includes(previous)) return true;
  if (previous === '>' && /=>\s*$/.test(source.slice(0, index))) return true;
  return /(?:^|[^\w$])(?:return|throw|case|delete|typeof|void|yield|await)\s*$/.test(source.slice(0, index));
}

export function previousNonWhitespace(source: string, index: number): string | undefined {
  for (let position = index - 1; position >= 0; position -= 1) {
    if (!/\s/.test(source[position] ?? '')) return source[position];
  }
  return undefined;
}

export function nextNonWhitespace(source: string, index: number): string | undefined {
  for (let position = index; position < source.length; position += 1) {
    if (!/\s/.test(source[position] ?? '')) return source[position];
  }
  return undefined;
}

export function isDeclarationIdentifier(source: string, index: number, name: string): boolean {
  const start = Math.max(0, index - 32);
  const prefix = source.slice(start, index);
  const keyword = /(?<![\w$])(?:const|let|var|function)\s+$|(?<![\w$])catch\s*\(\s*$|(?<![\w$])for\s*\(\s*(?:const|let|var)\s+$/.exec(prefix);
  const keywordStart = keyword ? start + keyword.index : undefined;
  const realKeyword = keywordStart !== undefined
    && !/[\w$]/.test(source[keywordStart - 1] ?? '')
    && previousNonWhitespace(source, keywordStart) !== '.';
  return realKeyword || prefix.endsWith(`${name}.`);
}

export function splitTopLevelArguments(source: string): readonly string[] {
  const args: string[] = [];
  let start = 0;
  let index = 0;
  let parens = 0;
  let braces = 0;
  let brackets = 0;
  while (index < source.length) {
    const character = source[index];
    if (character === '\'' || character === '"') {
      index = quotedSourceEnd(source, index, character);
      continue;
    }
    if (character === '`') {
      index = templateSourceEnd(source, index);
      continue;
    }
    if (character === '/' && source[index + 1] === '/') {
      index = lineCommentEnd(source, index);
      continue;
    }
    if (character === '/' && source[index + 1] === '*') {
      index = blockCommentEnd(source, index);
      continue;
    }
    if (character === '/' && isRegexLiteralStart(source, index)) {
      index = regexLiteralEnd(source, index);
      continue;
    }
    if (character === '(') parens += 1;
    else if (character === ')') parens -= 1;
    else if (character === '{') braces += 1;
    else if (character === '}') braces -= 1;
    else if (character === '[') brackets += 1;
    else if (character === ']') brackets -= 1;
    else if (character === ',' && parens === 0 && braces === 0 && brackets === 0) {
      args.push(source.slice(start, index));
      start = index + 1;
    }
    index += 1;
  }
  args.push(source.slice(start));
  return args;
}

export function matchingDelimiter(
  source: string,
  openIndex: number,
  open: string,
  close: string,
): number | undefined {
  let depth = 0;
  let index = openIndex;
  while (index < source.length) {
    const character = source[index];
    if (character === '\'' || character === '"') {
      index = quotedSourceEnd(source, index, character);
      continue;
    }
    if (character === '`') {
      index = templateSourceEnd(source, index);
      continue;
    }
    if (character === '/' && source[index + 1] === '/') {
      index = lineCommentEnd(source, index);
      continue;
    }
    if (character === '/' && source[index + 1] === '*') {
      index = blockCommentEnd(source, index);
      continue;
    }
    if (character === '/' && isRegexLiteralStart(source, index)) {
      index = regexLiteralEnd(source, index);
      continue;
    }
    if (character === open) depth += 1;
    else if (character === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return undefined;
}

export function quotedSourceEnd(source: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2;
      continue;
    }
    if (source[index] === quote) return index + 1;
    index += 1;
  }
  return source.length;
}

export function templateSourceEnd(source: string, start: number): number {
  let index = start + 1;
  while (index < source.length) {
    if (source[index] === '\\') {
      index += 2;
      continue;
    }
    if (source[index] === '$' && source[index + 1] === '{') {
      index = templateExpressionSourceEnd(source, index + 2);
      continue;
    }
    if (source[index] === '`') return index + 1;
    index += 1;
  }
  return source.length;
}

function templateExpressionSourceEnd(source: string, start: number): number {
  let depth = 1;
  let index = start;
  while (index < source.length) {
    const character = source[index];
    if (character === '\'' || character === '"') {
      index = quotedSourceEnd(source, index, character);
      continue;
    }
    if (character === '`') {
      index = templateSourceEnd(source, index);
      continue;
    }
    if (character === '/' && source[index + 1] === '/') {
      index = lineCommentEnd(source, index);
      continue;
    }
    if (character === '/' && source[index + 1] === '*') {
      index = blockCommentEnd(source, index);
      continue;
    }
    if (character === '/' && isRegexLiteralStart(source, index)) {
      index = regexLiteralEnd(source, index);
      continue;
    }
    if (character === '{') depth += 1;
    else if (character === '}') {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return source.length;
}
