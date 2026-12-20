import { parse } from 'acorn';
import {
  blockCommentEnd,
  isDeclarationIdentifier,
  isRegexLiteralStart,
  lineCommentEnd,
  matchingDelimiter,
  nextNonWhitespace,
  previousNonWhitespace,
  quotedSourceEnd,
  regexLiteralEnd,
  splitTopLevelArguments,
  templateSourceEnd,
  transpileApplicationCallbackExpression,
  transpileApplicationRouteModuleForDependencies,
  unique,
} from './application-route-source-utilities.js';
import { type ApplicationServerMemberCall, type ApplicationServerMethodAlias } from './application-route-source.js';


export interface ApplicationRouteTopLevelBinding {
  readonly name: string;
  readonly source: string;
  readonly analysisSource: string;
  readonly kind: 'declaration' | 'import';
  readonly position: number;
}

export interface ApplicationRouteProviderSetup {
  readonly providerIdentifier: string;
  readonly source: string;
  readonly analysisSource: string;
  readonly position: number;
}

interface ApplicationRouteTopLevelBindings {
  readonly bindings: ReadonlyMap<string, ApplicationRouteTopLevelBinding>;
  readonly providerSetups: readonly ApplicationRouteProviderSetup[];
}


export function routeMemberCalls(source: string): readonly ApplicationServerMemberCall[] {
  const calls: ApplicationServerMemberCall[] = [];
  for (const match of source.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
    calls.push({ objectName: match[1] ?? '', methodName: match[2] ?? '' });
  }
  return calls.filter((call) => call.objectName.length > 0 && call.methodName.length > 0);
}

export function routeMethodAliases(source: string): readonly ApplicationServerMethodAlias[] {
  const aliases: ApplicationServerMethodAlias[] = [];
  for (const match of source.matchAll(/(?<![\w$])(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)(?![\w$])/g)) {
    aliases.push({ aliasName: match[1] ?? '', objectName: match[2] ?? '', methodName: match[3] ?? '' });
  }
  for (const match of source.matchAll(/(?<![\w$])(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*([A-Za-z_$][\w$]*)(?![\w$])/g)) {
    const objectName = match[2] ?? '';
    for (const property of splitTopLevelArguments(match[1] ?? '')) {
      const binding = /^\s*([A-Za-z_$][\w$]*)(?:\s*:\s*([A-Za-z_$][\w$]*))?\s*$/u.exec(property);
      if (!binding) continue;
      aliases.push({
        aliasName: binding[2] ?? binding[1] ?? '',
        objectName,
        methodName: binding[1] ?? '',
      });
    }
  }
  return aliases.filter((alias) => alias.aliasName.length > 0 && alias.objectName.length > 0 && alias.methodName.length > 0);
}

export function routeFunctionCalls(source: string): ReadonlySet<string> {
  const calls = new Set<string>();
  for (const match of source.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = match[1] ?? '';
    const index = match.index ?? 0;
    if (!name || previousNonWhitespace(source, index) === '.') {
      continue;
    }
    calls.add(name);
  }
  return calls;
}

function astRouteReferenceIdentifiers(originalSource: string): ReadonlySet<string> | undefined {
  let tree: unknown;
  for (const candidate of [originalSource, `(${originalSource})`]) {
    try {
      tree = parse(candidate, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        allowAwaitOutsideFunction: true,
        allowReturnOutsideFunction: true,
      });
      break;
    } catch {
      // Fall through to the expression wrapper or regex fallback for non-JS snippets.
    }
  }
  if (!tree || typeof tree !== 'object') return undefined;

  const references = new Set<string>();
  const isNode = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === 'object' && typeof Reflect.get(value, 'type') === 'string');

  const visitPattern = (node: unknown): void => {
    if (!isNode(node)) return;
    switch (node.type) {
      case 'Identifier':
        return;
      case 'ObjectPattern':
        if (Array.isArray(node.properties)) {
          for (const property of node.properties) {
            if (!isNode(property)) continue;
            if (property.type === 'RestElement') {
              visitPattern(property.argument);
            } else if (property.type === 'Property') {
              if (property.computed === true) visitExpression(property.key);
              visitPattern(property.value);
            }
          }
        }
        return;
      case 'ArrayPattern':
        if (Array.isArray(node.elements)) {
          for (const element of node.elements) visitPattern(element);
        }
        return;
      case 'AssignmentPattern':
        visitPattern(node.left);
        visitExpression(node.right);
        return;
      case 'RestElement':
        visitPattern(node.argument);
        return;
      default:
        visitExpression(node);
    }
  };

  const visitExpression = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visitExpression(item);
      return;
    }
    if (!isNode(node)) return;
    switch (node.type) {
      case 'Identifier':
        if (typeof node.name === 'string') references.add(node.name);
        return;
      case 'MetaProperty':
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
      case 'BreakStatement':
      case 'ContinueStatement':
        return;
      case 'LabeledStatement':
        visitExpression(node.body);
        return;
      case 'MemberExpression':
        visitExpression(node.object);
        if (node.computed === true) visitExpression(node.property);
        return;
      case 'Property':
        if (node.computed === true) visitExpression(node.key);
        visitExpression(node.value);
        return;
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (node.computed === true) visitExpression(node.key);
        visitExpression(node.value);
        return;
      case 'VariableDeclarator':
        visitPattern(node.id);
        visitExpression(node.init);
        return;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        if (Array.isArray(node.params)) {
          for (const param of node.params) visitPattern(param);
        }
        visitExpression(node.body);
        return;
      case 'ClassDeclaration':
      case 'ClassExpression':
        visitExpression(node.superClass);
        visitExpression(node.body);
        return;
      case 'CatchClause':
        visitPattern(node.param);
        visitExpression(node.body);
        return;
      case 'ExportNamedDeclaration':
        visitExpression(node.declaration);
        if (!node.source && Array.isArray(node.specifiers)) {
          for (const specifier of node.specifiers) {
            if (isNode(specifier)) visitExpression(specifier.local);
          }
        }
        return;
      case 'ExportDefaultDeclaration':
        visitExpression(node.declaration);
        return;
      case 'ObjectPattern':
        if (Array.isArray(node.properties)) {
          for (const property of node.properties) {
            if (!isNode(property)) continue;
            if (property.type === 'RestElement') {
              visitExpression(property.argument);
            } else if (property.type === 'Property') {
              if (property.computed === true) visitExpression(property.key);
              visitExpression(property.value);
            }
          }
        }
        return;
      default:
        for (const [key, value] of Object.entries(node)) {
          if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
          visitExpression(value);
        }
    }
  };

  visitExpression(tree);
  return references;
}

function isColonPropertyOrLabel(source: string, index: number): boolean {
  const previous = previousNonWhitespace(source, index);
  if (previous === undefined || previous === '{' || previous === ',' || previous === ';' || previous === '}') {
    return true;
  }
  return false;
}

export function routeFreeIdentifiers(
  source: string,
  declared: ReadonlySet<string>,
  originalSource?: string,
): readonly string[] {
  if (originalSource !== undefined) {
    const astReferences = astRouteReferenceIdentifiers(originalSource);
    if (astReferences !== undefined) {
      const unsupported = new Set<string>();
      for (const name of astReferences) {
        if (declared.has(name) || routeKeywords.has(name)) continue;
        unsupported.add(name);
      }
      return [...unsupported].sort();
    }
  }
  const unsupported = new Set<string>();
  // JavaScript identifiers include dollars; word boundaries truncate them and can alias a free name to a global.
  const identifiers = source.matchAll(/(?<![\w$])[A-Za-z_$][\w$]*(?![\w$])/g);
  for (const match of identifiers) {
    const name = match[0];
    const index = match.index ?? 0;
    if (declared.has(name) || routeKeywords.has(name)) {
      continue;
    }
    const previous = previousNonWhitespace(source, index);
    const next = nextNonWhitespace(source, index + name.length);
    // Spread operands are lexical references, unlike names after member access.
    // The analyzed source has comments/literals blanked, preserving token offsets.
    let previousIndex = index - 1;
    while (previousIndex >= 0 && /\s/.test(source[previousIndex] ?? '')) previousIndex -= 1;
    const memberAccess = previous === '.' && source.slice(Math.max(0, previousIndex - 2), previousIndex + 1) !== '...';
    const colonKeyOrLabel = next === ':' && isColonPropertyOrLabel(source, index);
    if (memberAccess || colonKeyOrLabel || isDeclarationIdentifier(source, index, name)) {
      continue;
    }
    unsupported.add(name);
  }
  return [...unsupported].sort();
}

export function applicationRouteTopLevelBindings(
  source: string,
  bindingNames: ReadonlySet<string>,
  file: string,
): ApplicationRouteTopLevelBindings {
  // Parse the transpiled module rather than individual declaration substrings.
  // A substring scanner cannot reliably distinguish a function body from an
  // object default (`options = {}`) or an object-shaped return type. Module-
  // level transpilation strips type-only identifiers and preserves executable
  // imports/declarations for the generated runtime dependency bundle.
  source = transpileApplicationRouteModuleForDependencies(source, file);
  const bindings = new Map<string, ApplicationRouteTopLevelBinding>();
  const providerSetups: ApplicationRouteProviderSetup[] = [];
  let index = 0;
  while (index < source.length) {
    index = topLevelStatementStart(source, index);
    if (index >= source.length) break;
    const importBinding = topLevelImportBindingAt(source, index);
    if (importBinding) {
      for (const name of importBinding.names) {
        bindings.set(name, { name, source: importBinding.source, analysisSource: importBinding.source, kind: 'import', position: index });
      }
      index = importBinding.end;
      continue;
    }
    const declaration = topLevelDeclarationBindingAt(source, index, bindingNames);
    if (declaration) {
      for (const name of declaration.names) {
        bindings.set(name, { name, source: declaration.source, analysisSource: declaration.source, kind: 'declaration', position: index });
      }
      index = declaration.end;
      continue;
    }
    const providerSetup = topLevelApplicationProviderSetupAt(source, index);
    if (providerSetup) providerSetups.push(providerSetup);
    const end = statementSourceEnd(source, index);
    index = end > index ? end : index + 1;
  }
  // The statement scanner intentionally fails closed around complex regex and
  // template syntax. Recover only real module-scope function declarations
  // from a same-length lexical projection. The raw-source depth check prevents
  // declarations inside callback bodies or template interpolations from being
  // promoted into the generated runtime dependency bundle.
  const lexicalSource = stripCommentsAndStrings(source);
  for (const match of lexicalSource.matchAll(
    /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)(?![\w$])/gmu,
  )) {
    const name = match[1];
    const position = match.index;
    if (
      !name
      || position === undefined
      || bindingNames.has(name)
      || bindings.has(name)
      || !topLevelSourcePosition(source, position)
    ) {
      continue;
    }
    const declaration = topLevelDeclarationBindingAt(
      source,
      position,
      bindingNames,
    );
    if (!declaration || !declaration.names.includes(name)) continue;
    bindings.set(name, {
      name,
      source: declaration.source,
      analysisSource: declaration.source,
      kind: 'declaration',
      position,
    });
  }
  return { bindings, providerSetups };
}

export function topLevelSourcePosition(source: string, position: number): boolean {
  let parens = 0;
  let braces = 0;
  let brackets = 0;
  let index = 0;
  while (index < position) {
    const character = source[index] ?? '';
    let skipped: number | undefined;
    if (character === '\'' || character === '"') {
      skipped = quotedSourceEnd(source, index, character);
    } else if (character === '`') {
      skipped = templateSourceEnd(source, index);
    } else if (character === '/' && source[index + 1] === '/') {
      skipped = lineCommentEnd(source, index);
    } else if (character === '/' && source[index + 1] === '*') {
      skipped = blockCommentEnd(source, index);
    } else if (character === '/' && isRegexLiteralStart(source, index)) {
      skipped = regexLiteralEnd(source, index);
    }
    if (skipped !== undefined) {
      if (skipped > position) return false;
      index = skipped;
      continue;
    }
    if (character === '(') parens += 1;
    else if (character === ')') parens = Math.max(0, parens - 1);
    else if (character === '{') braces += 1;
    else if (character === '}') braces = Math.max(0, braces - 1);
    else if (character === '[') brackets += 1;
    else if (character === ']') brackets = Math.max(0, brackets - 1);
    index += 1;
  }
  return parens === 0 && braces === 0 && brackets === 0;
}

function topLevelStatementStart(source: string, start: number): number {
  let index = start;
  while (index < source.length) {
    if (/\s/.test(source[index] ?? '')) {
      index += 1;
      continue;
    }
    if (source[index] === '/' && source[index + 1] === '/') {
      index = lineCommentEnd(source, index);
      continue;
    }
    if (source[index] === '/' && source[index + 1] === '*') {
      index = blockCommentEnd(source, index);
      continue;
    }
    break;
  }
  return index;
}

function topLevelApplicationProviderSetupAt(
  source: string,
  index: number,
): ApplicationRouteProviderSetup | undefined {
  if (!/[A-Za-z_$]/.test(source[index] ?? '')) return undefined;
  if (/[A-Za-z0-9_$]/.test(source[index - 1] ?? '')) return undefined;
  const end = statementSourceEnd(source, index);
  if (end <= index) return undefined;
  const statement = source.slice(index, end).trim();
  const exhaustiveProvision = /\.\s*provide\s*\(/.test(statement)
    && /\.\s*exhaustive\s*\(/.test(statement);
  const profileOverride = /\.\s*override\s*\(/.test(statement);
  if (!exhaustiveProvision && !profileOverride) return undefined;
  const providerIdentifier = statement.match(
    /\.\s*(?:provide|override)\s*\(\s*([A-Za-z_$][\w$]*)/,
  )?.[1];
  if (!providerIdentifier) return undefined;
  return {
    providerIdentifier,
    source: statement,
    analysisSource: statement,
    position: index,
  };
}

function topLevelImportBindingAt(source: string, index: number): { readonly names: readonly string[]; readonly source: string; readonly end: number } | undefined {
  if (!keywordAt(source, index, 'import') || source.slice(index).match(/^import\s*\(/)) {
    return undefined;
  }
  const end = statementSourceEnd(source, index);
  const importSource = source.slice(index, end).trim();
  if (/^import\s+type\b/.test(importSource)) {
    return { names: [], source: importSource, end };
  }
  return { names: importedLocalNames(importSource), source: importSource, end };
}

export function topLevelDeclarationBindingAt(source: string, index: number, bindingNames: ReadonlySet<string>): { readonly names: readonly string[]; readonly source: string; readonly end: number } | undefined {
  const snippet = source.slice(index);
  const functionMatch = snippet.match(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)(?![\w$])/);
  if (functionMatch) {
    const parameterOpen = source.indexOf('(', index + functionMatch[0].length);
    const parameterClose = parameterOpen >= 0 ? matchingDelimiter(source, parameterOpen, '(', ')') : undefined;
    const open = parameterClose === undefined ? -1 : source.indexOf('{', parameterClose + 1);
    const close = open >= 0 ? matchingDelimiter(source, open, '{', '}') : undefined;
    const end = close === undefined ? statementSourceEnd(source, index) : close + 1;
    const names = [functionMatch[1] ?? ''].filter((name) => name && !bindingNames.has(name));
    return { names, source: stripTopLevelExport(source.slice(index, end).trim()), end };
  }
  const classMatch = snippet.match(/^(?:export\s+)?class\s+([A-Za-z_$][\w$]*)(?![\w$])/);
  if (classMatch) {
    const open = source.indexOf('{', index + classMatch[0].length);
    const close = open >= 0 ? matchingDelimiter(source, open, '{', '}') : undefined;
    const end = close === undefined ? statementSourceEnd(source, index) : close + 1;
    const names = [classMatch[1] ?? ''].filter((name) => name && !bindingNames.has(name));
    return { names, source: stripTopLevelExport(source.slice(index, end).trim()), end };
  }
  const variableMatch = snippet.match(/^(?:export\s+)?(?:const|let|var)\s+/);
  if (variableMatch) {
    const end = statementSourceEnd(source, index);
    const declarationSource = stripTopLevelExport(source.slice(index, end).trim());
    const names = variableDeclarationNames(declarationSource).filter((name) => !bindingNames.has(name));
    return { names, source: declarationSource, end };
  }
  return undefined;
}

function importedLocalNames(source: string): readonly string[] {
  const names: string[] = [];
  const defaultMatch = source.match(/^import\s+([A-Za-z_$][\w$]*)\s*(?:,|from\b)/);
  if (defaultMatch?.[1]) {
    names.push(defaultMatch[1]);
  }
  const namespaceMatch = source.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
  if (namespaceMatch?.[1]) {
    names.push(namespaceMatch[1]);
  }
  const named = source.match(/\{([^}]*)\}/)?.[1];
  if (named) {
    for (const part of named.split(',')) {
      const match = part.trim().match(/^(?:type\s+)?[A-Za-z_$][\w$]*(?:\s+as\s+([A-Za-z_$][\w$]*))?$/);
      const local = match?.[1] ?? part.trim().replace(/^type\s+/, '').split(/\s+/)[0];
      if (local && /^[A-Za-z_$][\w$]*$/.test(local)) {
        names.push(local);
      }
    }
  }
  return unique(names);
}

function variableDeclarationNames(source: string): readonly string[] {
  const names = new Set<string>();
  const body = source.replace(/^(?:const|let|var)\s+/, '').replace(/;\s*$/, '');
  for (const part of splitTopLevelArguments(body)) {
    const declaration = part.trim();
    const assignment = topLevelCharacterIndex(declaration, '=');
    // A for-of/for-in head declares only the binding before `of`/`in`.
    const binding = assignment >= 0
      ? declaration.slice(0, assignment)
      : declaration.replace(/\s+(?:of|in)\s[\s\S]*$/u, '');
    addBindingPatternIdentifiers(names, binding);
  }
  return [...names];
}

/**
 * `enclosed` ends a declaration where an enclosing `)`, `}` or `]` closes it,
 * as in a `for (const item of items)` head. Without it the scan would run on
 * into the loop body and the next statement and read their identifiers as
 * declarations, hiding real captures.
 */
function statementSourceEnd(source: string, start: number, enclosed = false): number {
  let index = start;
  let parens = 0;
  let braces = 0;
  let brackets = 0;
  while (index < source.length) {
    const character = source[index] ?? '';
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
    if (character === '(') {
      parens += 1;
    } else if (character === ')') {
      parens -= 1;
    } else if (character === '{') {
      braces += 1;
    } else if (character === '}') {
      braces -= 1;
    } else if (character === '[') {
      brackets += 1;
    } else if (character === ']') {
      brackets -= 1;
    } else if (character === ';' && parens === 0 && braces === 0 && brackets === 0) {
      return index + 1;
    }
    if (enclosed && (parens < 0 || braces < 0 || brackets < 0)) return index;
    index += 1;
  }
  return source.length;
}

function stripTopLevelExport(source: string): string {
  return source.replace(/^export\s+/, '');
}

function keywordAt(source: string, index: number, keyword: string): boolean {
  return source.startsWith(keyword, index) && !/[A-Za-z0-9_$]/.test(source[index - 1] ?? '') && !/[A-Za-z0-9_$]/.test(source[index + keyword.length] ?? '');
}

export const routeKeywords = new Set([
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'delete',
  'do',
  'else',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'import',
  'in',
  'instanceof',
  'let',
  'new',
  'null',
  'of',
  'return',
  'switch',
  'super',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
]);

export function stripCommentsAndStrings(source: string): string {
  const output = [...source];
  const blank = (start: number, end: number): void => {
    for (let position = start; position < end; position += 1) {
      if (output[position] !== '\n' && output[position] !== '\r') {
        output[position] = ' ';
      }
    }
  };
  const scanQuotedString = (start: number, quote: string): number => {
    let position = start + 1;
    while (position < source.length) {
      if (source[position] === '\\') {
        position += 2;
        continue;
      }
      if (source[position] === quote) {
        position += 1;
        break;
      }
      position += 1;
    }
    blank(start, position);
    return position;
  };
  const scanRegexLiteral = (start: number): number => {
    let position = start + 1;
    let inCharacterClass = false;
    while (position < source.length) {
      const character = source[position];
      if (character === '\\') {
        position += 2;
        continue;
      }
      if (character === '[') {
        inCharacterClass = true;
      } else if (character === ']') {
        inCharacterClass = false;
      } else if (character === '/' && !inCharacterClass) {
        position += 1;
        while (/[A-Za-z]/.test(source[position] ?? '')) {
          position += 1;
        }
        break;
      }
      position += 1;
    }
    blank(start, position);
    return position;
  };
  const scanTemplate = (start: number): number => {
    output[start] = ' ';
    let position = start + 1;
    while (position < source.length) {
      const character = source[position];
      if (character === '\\') {
        blank(position, Math.min(position + 2, source.length));
        position += 2;
        continue;
      }
      if (character === '`') {
        output[position] = ' ';
        return position + 1;
      }
      if (character === '$' && source[position + 1] === '{') {
        blank(position, position + 2);
        const close = scanRange(position + 2, true);
        if (close < source.length) {
          output[close] = ' ';
          position = close + 1;
          continue;
        }
        return close;
      }
      output[position] = character === '\n' || character === '\r' ? character : ' ';
      position += 1;
    }
    return position;
  };
  const scanRange = (start: number, stopOnBrace: boolean): number => {
    let position = start;
    while (position < source.length) {
      const character = source[position];
      const next = source[position + 1];
      if (stopOnBrace && character === '}') {
        return position;
      }
      if (character === '/' && next === '/') {
        let end = position + 2;
        while (end < source.length && source[end] !== '\n' && source[end] !== '\r') {
          end += 1;
        }
        blank(position, end);
        position = end;
        continue;
      }
      if (character === '/' && next === '*') {
        const end = source.indexOf('*/', position + 2);
        const commentEnd = end === -1 ? source.length : end + 2;
        blank(position, commentEnd);
        position = commentEnd;
        continue;
      }
      if (character === '/' && isRegexLiteralStart(source, position)) {
        position = scanRegexLiteral(position);
        continue;
      }
      if (character === '\'' || character === '"') {
        position = scanQuotedString(position, character);
        continue;
      }
      if (character === '`') {
        position = scanTemplate(position);
        continue;
      }
      if (stopOnBrace && character === '{') {
        const close = scanRange(position + 1, true);
        position = close < source.length ? close + 1 : close;
        continue;
      }
      position += 1;
    }
    return position;
  };
  scanRange(0, false);
  return output.join('');
}

export function declaredRouteIdentifiers(source: string, originalSource: string): ReadonlySet<string> {
  const declared = new Set<string>();
  addParameterIdentifiers(declared, leadingRouteParameterList(source));
  addArrowParameterIdentifiers(declared, source);
  for (const match of source.matchAll(/(?<![\w$])(?:const|let|var)\s+/g)) {
    const start = match.index ?? 0;
    const end = statementSourceEnd(source, start, true);
    for (const name of variableDeclarationNames(source.slice(start, end))) declared.add(name);
  }
  for (const match of source.matchAll(/(?<![\w$])function(?:\s+([A-Za-z_$][\w$]*))?\s*\(/g)) {
    if (previousNonWhitespace(source, match.index ?? 0) === '.') continue;
    declared.add(match[1] ?? '');
    const open = source.indexOf('(', match.index ?? 0);
    const close = open >= 0
      ? matchingDelimiter(source, open, '(', ')')
      : undefined;
    if (open >= 0 && close !== undefined) {
      addParameterIdentifiers(declared, source.slice(open + 1, close));
    }
  }
  addObjectMethodRouteIdentifiers(declared, source, originalSource);
  for (const match of source.matchAll(/(?<![\w$])catch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) {
    if (previousNonWhitespace(source, match.index ?? 0) === '.') continue;
    declared.add(match[1] ?? '');
  }
  for (const match of source.matchAll(/(?<![\w$])for\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) {
    if (previousNonWhitespace(source, match.index ?? 0) === '.') continue;
    declared.add(match[1] ?? '');
  }
  addClassRouteIdentifiers(declared, source);
  declared.delete('');
  return declared;
}

function addObjectMethodRouteIdentifiers(
  declared: Set<string>,
  source: string,
  originalSource: string,
): void {
  if (!/(?:^|[,{])\s*(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\(/m.test(source)) return;
  // A control statement such as `if (action === 'start') {}` has the same
  // superficial shape as a method. Parse authored syntax before admitting any
  // method parameters as local declarations; guessing can hide a free capture.
  let parsedSource = originalSource;
  let tree: unknown;
  for (const candidate of [originalSource, `(${originalSource})`]) {
    try {
      tree = parse(candidate, { ecmaVersion: 'latest', sourceType: 'module', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true });
      parsedSource = candidate;
      break;
    } catch { /* A bare callback expression may need the expression wrapper. */ }
  }
  // TypeScript authoring is erased by the existing supported transform, rather
  // than teaching a second parser the application's type syntax.
  if (!tree) {
    parsedSource = transpileApplicationRouteModuleForDependencies(originalSource, 'callback.ts');
    try { tree = parse(parsedSource, { ecmaVersion: 'latest', sourceType: 'module', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true }); }
    catch {
      parsedSource = `(${transpileApplicationCallbackExpression(originalSource)})`;
      tree = parse(parsedSource, { ecmaVersion: 'latest', sourceType: 'module', allowAwaitOutsideFunction: true });
    }
  }
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const child of node) visit(child); return; }
    if (Reflect.get(node, 'type') === 'Property'
      && (Reflect.get(node, 'method') === true || ['get', 'set'].includes(Reflect.get(node, 'kind')))) {
      const value = Reflect.get(node, 'value');
      const key = Reflect.get(node, 'key');
      if (key && Reflect.get(key, 'type') === 'Identifier' && !Reflect.get(node, 'computed')) {
        declared.add(Reflect.get(key, 'name'));
      }
      if (value && Array.isArray(Reflect.get(value, 'params'))) {
        for (const parameter of Reflect.get(value, 'params')) {
          addBindingPatternIdentifiers(declared, parsedSource.slice(parameter.start, parameter.end));
        }
      }
    }
    for (const key of Object.keys(node)) visit(Reflect.get(node, key));
  };
  visit(tree);
}

function addClassRouteIdentifiers(
  declared: Set<string>,
  source: string,
): void {
  for (const match of source.matchAll(/(?<![\w$])class\s+([A-Za-z_$][\w$]*)[^{]*\{/g)) {
    if (previousNonWhitespace(source, match.index ?? 0) === '.') continue;
    const className = match[1];
    if (className) declared.add(className);
    const open = source.indexOf('{', match.index ?? 0);
    const close = open >= 0
      ? matchingDelimiter(source, open, '{', '}')
      : undefined;
    if (open < 0 || close === undefined) continue;
    let position = open + 1;
    while (position < close) {
      while (position < close && /\s/.test(source[position] ?? '')) {
        position += 1;
      }
      if (position >= close) break;
      const memberStart = position;
      let parentheses = 0;
      while (position < close) {
        const character = source[position] ?? '';
        if (character === '(') parentheses += 1;
        else if (character === ')') parentheses = Math.max(0, parentheses - 1);
        if (parentheses === 0 && (character === ';' || character === '{')) {
          const header = source.slice(memberStart, position).trim();
          const method = header.match(
            /^(?:(?:static|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*\((.*)\)$/s,
          );
          if (method) {
            if (method[1]) declared.add(method[1]);
            addParameterIdentifiers(declared, method[2] ?? '');
          } else {
            const field = header.match(
              /^(?:(?:static|readonly|declare)\s+)*([A-Za-z_$][\w$]*)(?![\w$])/,
            );
            if (field?.[1]) declared.add(field[1]);
          }
          if (character === '{') {
            const memberClose = matchingDelimiter(source, position, '{', '}');
            position = memberClose === undefined ? close : memberClose + 1;
          } else {
            position += 1;
          }
          break;
        }
        position += 1;
      }
    }
  }
}

function addArrowParameterIdentifiers(declared: Set<string>, source: string): void {
  for (const arrow of source.matchAll(/=>/g)) {
    let end = (arrow.index ?? 0) - 1;
    while (end >= 0 && /\s/.test(source[end] ?? '')) end -= 1;
    if (end < 0) continue;
    if (source[end] === ')') {
      const open = matchingOpeningDelimiter(source, end, '(', ')');
      if (open !== undefined) addParameterIdentifiers(declared, source.slice(open + 1, end));
      continue;
    }
    const prefix = source.slice(0, end + 1);
    const name = prefix.match(/([A-Za-z_$][\w$]*)$/)?.[1];
    if (name) declared.add(name);
  }
}

function matchingOpeningDelimiter(source: string, closeIndex: number, open: string, close: string): number | undefined {
  let depth = 0;
  for (let index = closeIndex; index >= 0; index -= 1) {
    const character = source[index];
    if (character === close) depth += 1;
    else if (character === open) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return undefined;
}

function leadingRouteParameterList(source: string): string {
  const trimmed = source.trimStart();
  const withoutAsync = trimmed.startsWith('async ') ? trimmed.slice(6).trimStart() : trimmed;
  if (withoutAsync.startsWith('function')) {
    const open = withoutAsync.indexOf('(');
    const close = open >= 0 ? matchingDelimiter(withoutAsync, open, '(', ')') : undefined;
    return close === undefined ? '' : withoutAsync.slice(open + 1, close);
  }
  if (withoutAsync.startsWith('(')) {
    const close = matchingDelimiter(withoutAsync, 0, '(', ')');
    if (close !== undefined && withoutAsync.slice(close + 1).trimStart().startsWith('=>')) {
      return withoutAsync.slice(1, close);
    }
    if (close !== undefined && withoutAsync.slice(close + 1).trim().replace(/;$/, '') === '') {
      return leadingRouteParameterList(withoutAsync.slice(1, close));
    }
  }
  const simpleArrow = withoutAsync.match(/^([A-Za-z_$][\w$]*)\s*=>/);
  return simpleArrow?.[1] ?? '';
}

function addParameterIdentifiers(declared: Set<string>, parameters: string): void {
  for (const part of splitTopLevelArguments(parameters)) {
    addBindingPatternIdentifiers(declared, part);
  }
}

function addBindingPatternIdentifiers(declared: Set<string>, pattern: string): void {
  // Drop only this binding's own default. A default nested inside an object or
  // array pattern (`{ a, b = 1 }`) belongs to that field and is handled below.
  const unspread = pattern.trim().replace(/^\.\.\./, '');
  const defaultIndex = topLevelCharacterIndex(unspread, '=');
  const normalized = (defaultIndex >= 0 ? unspread.slice(0, defaultIndex) : unspread).trim();
  if (!normalized) {
    return;
  }
  if (normalized.startsWith('{')) {
    const close = matchingDelimiter(normalized, 0, '{', '}');
    if (close === undefined) {
      return;
    }
    for (const field of splitTopLevelArguments(normalized.slice(1, close))) {
      const fieldPattern = field.trim().replace(/^\.\.\./, '');
      const aliasIndex = topLevelCharacterIndex(fieldPattern, ':');
      addBindingPatternIdentifiers(declared, aliasIndex >= 0 ? fieldPattern.slice(aliasIndex + 1) : fieldPattern);
    }
    return;
  }
  if (normalized.startsWith('[')) {
    const close = matchingDelimiter(normalized, 0, '[', ']');
    if (close === undefined) {
      return;
    }
    for (const element of splitTopLevelArguments(normalized.slice(1, close))) {
      addBindingPatternIdentifiers(declared, element);
    }
    return;
  }
  const name = normalized.match(/^([A-Za-z_$][\w$]*)/)?.[1];
  if (name) {
    declared.add(name);
  }
}

function topLevelCharacterIndex(source: string, target: string): number {
  let parens = 0;
  let braces = 0;
  let brackets = 0;
  let index = 0;
  while (index < source.length) {
    const character = source[index] ?? '';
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
    if (character === '(') {
      parens += 1;
    } else if (character === ')') {
      parens -= 1;
    } else if (character === '{') {
      braces += 1;
    } else if (character === '}') {
      braces -= 1;
    } else if (character === '[') {
      brackets += 1;
    } else if (character === ']') {
      brackets -= 1;
    } else if (character === target && parens === 0 && braces === 0 && brackets === 0) {
      return index;
    }
    index += 1;
  }
  return -1;
}
