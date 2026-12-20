import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applicationTransformSync } from './application-build-tool.js';
import {
  blockCommentEnd,
  isRegexLiteralStart,
  lineCommentEnd,
  matchingDelimiter,
  quotedSourceEnd,
  regexLiteralEnd,
  templateSourceEnd,
} from './application-route-source-utilities.js';

/**
 * Rejects a stale stack-derived callsite before it can replace the callback
 * that was actually passed at runtime. Both forms are normalized by the same
 * TypeScript/esbuild parser so harmless formatting and downlevel syntax do not
 * obscure a genuine callback mismatch.
 */
export function applicationCallbackSourceMatchesRuntime(
  authoredSource: string,
  runtimeSource: string,
  authoredFile?: string,
): boolean {
  try {
    const aliases = authoredFile ? sourceImportAliases(authoredFile) : undefined;
    const canonical = (source: string, runtime = false) =>
      applicationTransformSync(
        `const __archimancyCallback = (${normalizeSafeOptimizerDeclarations(normalizeBundledImportAccess(source, runtime ? aliases : undefined))});`,
        {
          loader: 'ts',
          target: 'es2022',
          format: 'esm',
          minifyIdentifiers: false,
          minifySyntax: true,
          minifyWhitespace: true,
        },
      ).code;
    const authored = canonical(authoredSource);
    const runtime = canonical(runtimeSource, true);
    if (authored === runtime) return true;

    // Vite/esbuild may remove `new` from the intrinsic Error constructor.
    // Error(...) and new Error(...) are equivalent, but this exception must
    // not weaken source matching for Date, application classes, or members.
    // String, template, regex, and comment text is never executable
    // construction, so the rewrite stays inside executable code.
    const normalizeIntrinsicErrorConstruction = (source: string) =>
      mapExecutableCodeSegments(source, (code) =>
        code.replace(/\bnew Error(?=\()/gu, 'Error'));
    const authoredIntrinsic = normalizeIntrinsicErrorConstruction(authored);
    const runtimeIntrinsic = normalizeIntrinsicErrorConstruction(runtime);
    if (authoredIntrinsic === runtimeIntrinsic) return true;

    // Bun may constant-fold an exact numeric product before Function#toString,
    // while the esbuild version available to a pristine consumer only shortens
    // its operands. Normalize only finite numeric literals/products outside
    // string and template literals; identifiers and executable structure must
    // still match exactly.
    const authoredNumeric = normalizeBundlerBooleanSyntax(
      normalizeBundlerNumericConstants(authoredIntrinsic),
    );
    const runtimeNumeric = normalizeBundlerBooleanSyntax(
      normalizeBundlerNumericConstants(runtimeIntrinsic),
    );
    if (authoredNumeric === runtimeNumeric) return true;
    // Bun's direct-import optimizer can join consecutive `const` declarations
    // with a comma.  Splitting that syntax is evaluation-preserving: each
    // declaration is still evaluated in source order and retains its original
    // binding pattern.  We deliberately do not expand destructuring into
    // repeated member reads (or do the reverse): a getter/Proxy makes those
    // forms observably different.
    return normalizeSafeOptimizerDeclarations(authoredNumeric) === normalizeSafeOptimizerDeclarations(runtimeNumeric);
  } catch {
    return false;
  }
}

function normalizeJoinedConstDeclarations(source: string): string {
  return source.replace(/const((?:[^;{}]|\{[^{}]*\})+);/gu, (whole, declaration: string) => {
    const parts: string[] = [];
    let start = 0, depth = 0;
    for (let index = 0; index < declaration.length; index += 1) {
      const character = declaration[index] ?? '';
      if (character === '(' || character === '[' || character === '{') depth += 1;
      else if (character === ')' || character === ']' || character === '}') depth -= 1;
      else if (character === ',' && depth === 0) {
        parts.push(declaration.slice(start, index)); start = index + 1;
      }
    }
    parts.push(declaration.slice(start));
    // Identifier, simple array, and simple-object bindings are intentionally
    // the only forms
    // admitted here.  Defaults, rest, nested patterns and object patterns
    // remain source-strict, because loosening them can alter observable
    // property reads or evaluation order.
    if (parts.length < 2 || parts.some(part => !/^\s*(?:[$\w]+|\[[$\w]+(?:,[$\w]+)*\]|\{[$\w]+(?::\s*[$\w]+)?(?:,[$\w]+(?::\s*[$\w]+)?)*\})\s*=\s*[^=]+$/u.test(part))) return whole;
    return parts.map(part => `const ${part.trim()};`).join('');
  });
}

function normalizeSafeOptimizerDeclarations(source: string): string {
  // A lexical local is already evaluated. Expanding a plain object binding
  // from that local preserves property order and does not repeat an external
  // getter base. Defaults, aliases, rest, nested and computed patterns remain
  // source-strict.
  let normalized = normalizeJoinedConstDeclarations(source).replace(
    /const\s*\{([^{}]+)\}\s*=\s*([A-Za-z_$][\w$]*)\s*;/gu,
    (whole, fields: string, local: string) => {
      const entries = fields.split(',').map(field => field.trim());
      if (!entries.every(field => /^[A-Za-z_$][\w$]*(?:\s*:\s*[A-Za-z_$][\w$]*)?$/u.test(field))) return whole;
      return entries.map((field) => {
      const [property, binding = property] = field.split(':').map(value => value.trim());
      return `const ${binding}=${local}.${property};`;
      }).join('');
    },
  );
  // Bun can inline a lexical digest binding into the immediately following
  // comparison. The initializer is still evaluated once at the same program
  // point, so this is safe for calls and throws; broader inlining remains
  // deliberately forbidden.
  normalized = normalized.replace(
    /const([$_\w]+)=([^;{}]+);if\(\1(!==|===)/gu,
    (_whole, binding: string, expression: string, operator: string) => `if(${expression}${operator}`,
  );
  return normalized;
}

function normalizeBundlerBooleanSyntax(source: string): string {
  // `booleanCondition ? value : false` and `booleanCondition && value` are
  // equivalent. Bun eagerly performs this rewrite; older consumer esbuild
  // releases can retain the ternary. The rewrite applies only when the whole
  // condition is provably boolean: every top-level `&&`/`||` operand must be
  // a comparison, a negation, or a boolean literal, so a composite condition
  // with a leading or trailing non-boolean operand (whose falsy value is not
  // `false`) can never be folded. The ternary pattern can match starting at
  // the last comparison segment, so the candidate is first extended leftward
  // across `&&`/`||` to the true condition start within the same syntactic
  // region before validation. Matching runs on executable code with string,
  // template, regex, and comment text masked out, and replacements are
  // spliced back into the original at the same indices.
  let normalized = source;
  for (;;) {
    const masked = maskNonExecutableSpans(normalized);
    const falseTernary =
      /([$.\w]+(?:===|!==|==|!=|<=|>=|<|>)[^?:,;{}()]+)\?([^?:,;{}()]+):!1/gu;
    let applied = false;
    for (;;) {
      const match = falseTernary.exec(masked);
      if (!match || match[0].length === 0) break;
      const suffix = match[1] ?? '';
      const value = match[2] ?? '';
      const start = extendFalseTernaryConditionStart(masked, match.index);
      const condition = masked.slice(start, match.index + suffix.length);
      if (!isProvablyBooleanCondition(condition)) continue;
      const end = match.index + match[0].length;
      // `&&` binds tighter than `||`/`??`, so a folded side carrying a
      // top-level `||`/`??` must keep explicit parentheses: without them the
      // fold would accept divergent paren-less text while rejecting the real
      // parenthesized bundler output. `&&`-only sides stay flat to match the
      // real output exactly.
      const conditionText = normalized.slice(start, start + condition.length);
      const valueText = normalized.slice(end - value.length - 3, end - 3);
      const foldedCondition = hasTopLevelAlternative(condition) ? `(${conditionText})` : conditionText;
      const foldedValue = hasTopLevelAlternative(masked.slice(end - value.length - 3, end - 3))
        ? `(${valueText})`
        : valueText;
      normalized = `${normalized.slice(0, start)}${foldedCondition}&&${foldedValue}${normalized.slice(end)}`;
      applied = true;
      break;
    }
    if (!applied) return normalized;
  }
}

/**
 * The false-ternary pattern can match starting at the last comparison
 * segment of a composite condition, leaving a leading `&&`/`||` operand
 * unexamined. Extend the candidate leftward across `&&`/`||` (and any nested
 * parenthesized or bracketed groups) to the true condition start within the
 * same syntactic region, so validation runs over the whole span. Masked
 * string/template/regex/comment spans surface as whitespace and are crossed
 * transparently; they cannot introduce a region boundary.
 */
function extendFalseTernaryConditionStart(masked: string, matchIndex: number): number {
  let depth = 0;
  let index = matchIndex - 1;
  while (index >= 0) {
    const character = masked[index] ?? '';
    if (character === ')' || character === ']') {
      depth += 1;
      index -= 1;
      continue;
    }
    if (character === '(' || character === '[') {
      if (depth === 0) return index + 1;
      depth -= 1;
      index -= 1;
      continue;
    }
    if (depth > 0) {
      index -= 1;
      continue;
    }
    if (
      character === '?' || character === ':' || character === ','
      || character === ';' || character === '{' || character === '}'
    ) return index + 1;
    if (character === '>') {
      // The `>` of an arrow (`=>`) ends the region; any other `>` belongs
      // to a comparison inside the condition.
      if ((masked[index - 1] ?? '') === '=') return index + 1;
      index -= 1;
      continue;
    }
    if (character === '=') {
      const left = masked[index - 1] ?? '';
      const right = masked[index + 1] ?? '';
      // An `=` adjacent to another operator character belongs to a
      // comparison (`===`, `!==`, `<=`, `>=`, ...); a bare `=` (assignment
      // or the `=` of `=>`) ends the region.
      if (left === '=' || left === '!' || left === '<' || left === '>' || right === '=') {
        index -= 1;
        continue;
      }
      return index + 1;
    }
    index -= 1;
  }
  return 0;
}

/**
 * Every top-level `&&`/`||` operand of the masked ternary condition must be
 * provably boolean. Masked string/template/regex/comment spans surface as
 * whitespace, which can never satisfy the boolean tests below.
 */
function isProvablyBooleanCondition(condition: string): boolean {
  const expression = condition.trim();
  if (expression === '') return false;
  // A single-character bitwise operator produces a number, not a Boolean.
  // That numeric falsy value can escape a logical conjunction and differ from
  // the literal `false` returned by the ternary. Reject it across the whole
  // condition, including parenthesized and negated forms, before considering
  // the syntactic Boolean shortcuts below.
  if (hasUnprovenBitwiseOperator(expression)) return false;
  if (expression.startsWith('!')) return true;
  if (/^(?:true|false)$/.test(expression)) return true;
  if (expression.startsWith('(')) {
    const close = matchingDelimiter(expression, 0, '(', ')');
    if (close === expression.length - 1) {
      return isProvablyBooleanCondition(expression.slice(1, -1));
    }
  }
  const operands = splitTopLevelLogicalOperands(expression);
  if (operands.length > 1) return operands.every(isProvablyBooleanCondition);
  if (hasTopLevelNullishCoalescing(expression)) return false;
  return hasTopLevelComparison(expression);
}

function hasUnprovenBitwiseOperator(expression: string): boolean {
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index];
    if (character !== '&' && character !== '|') continue;
    const previous = expression[index - 1] ?? '';
    const next = expression[index + 1] ?? '';
    if (previous !== character && next !== character) return true;
  }
  return false;
}

/**
 * A folded `&&` join misparses when the spliced side carries a top-level
 * `||` or `??`, since `&&` binds tighter. Runs on the masked fragment so
 * `||`/`??` inside string/template/regex/comment text cannot force parens.
 */
function hasTopLevelAlternative(fragment: string): boolean {
  let depth = 0;
  for (let index = 0; index < fragment.length; index += 1) {
    const character = fragment[index];
    if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (
      depth === 0
      && (fragment.startsWith('||', index) || fragment.startsWith('??', index))
    ) return true;
  }
  return false;
}

function splitTopLevelLogicalOperands(expression: string): string[] {
  const operands: string[] = [];
  let depth = 0;
  let start = 0;
  let index = 0;
  while (index < expression.length) {
    const character = expression[index];
    if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (
      depth === 0
      && (expression.startsWith('&&', index) || expression.startsWith('||', index))
    ) {
      operands.push(expression.slice(start, index));
      index += 2;
      start = index;
      continue;
    }
    index += 1;
  }
  operands.push(expression.slice(start));
  return operands;
}

function hasTopLevelNullishCoalescing(expression: string): boolean {
  let depth = 0;
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index];
    if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (depth === 0 && expression.startsWith('??', index)) return true;
  }
  return false;
}

function hasTopLevelComparison(expression: string): boolean {
  let depth = 0;
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index];
    if (character === '(') {
      depth += 1;
      continue;
    }
    if (character === ')') {
      depth -= 1;
      continue;
    }
    if (depth !== 0) continue;
    const rest = expression.slice(index);
    if (/^(?:===|!==|==|!=|<=|>=)/.test(rest)) return true;
    if (character === '<' && expression[index + 1] !== '=' && expression[index - 1] !== '=') return true;
    if (character === '>' && expression[index - 1] !== '=' && expression[index + 1] !== '=') return true;
  }
  return false;
}

function normalizeBundlerNumericConstants(source: string): string {
  return mapExecutableCodeSegments(source, normalizeNumericCode);
}

/**
 * Applies a rewrite to executable code only. String, template (including
 * interpolations, conservatively), regex, and comment spans pass through
 * verbatim so numeric folding and constructor normalization can never enter
 * program-adjacent text such as a regex program or a message literal.
 */
function mapExecutableCodeSegments(source: string, map: (code: string) => string): string {
  let mapped = '';
  let codeStart = 0;
  for (const span of nonExecutableSpans(source)) {
    mapped += map(source.slice(codeStart, span.start)) + source.slice(span.start, span.end);
    codeStart = span.end;
  }
  return mapped + map(source.slice(codeStart));
}

/** Masks string/template/regex/comment spans with spaces, preserving length. */
function maskNonExecutableSpans(source: string): string {
  let masked = '';
  let codeStart = 0;
  for (const span of nonExecutableSpans(source)) {
    masked += source.slice(codeStart, span.start) + ' '.repeat(span.end - span.start);
    codeStart = span.end;
  }
  return masked + source.slice(codeStart);
}

function nonExecutableSpans(source: string): { readonly start: number; readonly end: number }[] {
  const spans: { start: number; end: number }[] = [];
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    if (character === '\'' || character === '"') {
      const end = quotedSourceEnd(source, index, character);
      spans.push({ start: index, end });
      index = end;
      continue;
    }
    if (character === '`') {
      const end = templateSourceEnd(source, index);
      spans.push({ start: index, end });
      index = end;
      continue;
    }
    if (character === '/' && source[index + 1] === '/') {
      const end = lineCommentEnd(source, index);
      spans.push({ start: index, end });
      index = end;
      continue;
    }
    if (character === '/' && source[index + 1] === '*') {
      const end = blockCommentEnd(source, index);
      spans.push({ start: index, end });
      index = end;
      continue;
    }
    if (character === '/' && isRegexLiteralStart(source, index)) {
      const end = regexLiteralEnd(source, index);
      if (end > index + 1) {
        spans.push({ start: index, end });
        index = end;
        continue;
      }
    }
    index += 1;
  }
  return spans;
}

function normalizeNumericCode(source: string): string {
  const numeric = /(?<![$.\w])(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?![$\w])/giu;
  let normalized = source.replace(numeric, (literal) => String(Number(literal)));
  const product = /(?<![$.\w])(\d+(?:\.\d+)?(?:e[+-]?\d+)?)\*(\d+(?:\.\d+)?(?:e[+-]?\d+)?)(?![$\w])/giu;
  for (;;) {
    const next = normalized.replace(product, (expression, left: string, right: string) => {
      const value = Number(left) * Number(right);
      return Number.isFinite(value) ? String(value) : expression;
    });
    if (next === normalized) return normalized;
    normalized = next;
  }
}

/**
 * Vite's SSR transform preserves the imported export name but routes it
 * through an implementation-owned namespace object. Comparing that wrapper
 * literally would reject the exact authored callback during source-tree tests
 * and development even though the production compiler sees the original
 * source. Keep the normalization deliberately narrow: only Vite's generated
 * namespace identifier is removed, while the referenced export name and the
 * rest of the callback must still match exactly.
 */
export function normalizeBundledImportAccess(
  source: string,
  aliases?: ReadonlyMap<string, string>,
): string {
  return source.replace(
    /\b__vite_ssr_import_\d+__\.([$A-Z_a-z][$\w]*)/g,
    (_match, exportedName: string) => aliases?.get(exportedName) ?? exportedName,
  );
}

function sourceImportAliases(file: string): ReadonlyMap<string, string> {
  const aliases = new Map<string, string>();
  try {
    const path = file.startsWith('file:') ? fileURLToPath(file) : file;
    const source = readFileSync(path, 'utf8');
    for (const match of source.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*['"][^'"]+['"]/gu)) {
      for (const rawSpecifier of (match[1] ?? '').split(',')) {
        const specifier = rawSpecifier.trim().replace(/^type\s+/u, '');
        const parsed = /^([$A-Z_a-z][$\w]*)(?:\s+as\s+([$A-Z_a-z][$\w]*))?$/u.exec(specifier);
        if (parsed?.[1]) aliases.set(parsed[1], parsed[2] ?? parsed[1]);
      }
    }
    for (const match of source.matchAll(/\bimport\s+([$A-Z_a-z][$\w]*)\s*(?:,|from\s*['"])/gu)) {
      if (match[1]) aliases.set('default', match[1]);
    }
  } catch {
    // A missing source file keeps the strict exported-name comparison.
  }
  return aliases;
}
