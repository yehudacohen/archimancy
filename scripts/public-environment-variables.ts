// Who sets each environment variable the public packages read: a person (a user setting) or Archimancy and the
// platform it runs on (runtime). The audience is decided where the variable is read, never in a list kept
// beside the generator:
// - A read inside a string literal is in code the compiler or a runtime generates for a process it starts, and
//   that process gets exactly the environment its starter writes. Such a read is `runtime` by construction.
// - Assigning or deleting `process.env.NAME` is Archimancy setting it: `runtime`.
// - A Commander option's `.env(NAME)` is a user setting; the option's description is its description.
// - Any other read declares its audience in a comment in the same file, next to the read:
//     // @environment user NAME: What setting it changes, for the configuration reference.
//     // @environment runtime NAME: Who sets it (optional; not published).
//   A user setting needs a description in exactly one of its declarations.
// A variable read by generated code cannot also be a user setting: the starter passes generated code an exact
// environment, so a person's value never reaches that read. It can when the code that builds that environment
// writes the setting into it, and says so next to the write:
//     // @environment forwards NAME: Where the value comes from.
import ts from 'typescript';

export type EnvironmentVariableAudience = 'user' | 'runtime';

export interface EnvironmentVariableRead {
  readonly name: string;
  readonly path: string;
  readonly line: number;
  /** Set for a read whose audience its own shape decides: generated code or a Commander option. */
  readonly audience?: EnvironmentVariableAudience;
  /** The read is in code generated for a process Archimancy starts. */
  readonly generated?: true;
  readonly description?: string;
}

export interface EnvironmentVariableDeclaration {
  readonly name: string;
  readonly audience: EnvironmentVariableAudience;
  readonly description?: string;
  readonly path: string;
  readonly line: number;
}

/** A file that writes a person's setting into the environment of a process Archimancy starts. */
export interface EnvironmentVariableForwarding {
  readonly name: string;
  readonly path: string;
  readonly line: number;
}

export interface EnvironmentVariableAudienceEntry {
  readonly name: string;
  readonly audience: EnvironmentVariableAudience;
  /** User settings only. */
  readonly description?: string;
  /** Every file that reads the variable. */
  readonly sources: readonly string[];
  /** The files that read it as a user setting. */
  readonly settingSources: readonly string[];
}

const variableName = /^[A-Z][A-Z0-9_]*$/u;
const generatedRead = /process\.env(?:\.([A-Z][A-Z0-9_]*)|\[['"]([A-Z][A-Z0-9_]*)['"]\])/gu;

/** The environment variable reads, writes and `@environment` declarations of one source file. */
export function environmentVariableUsage(source: ts.SourceFile, path: string, checker?: ts.TypeChecker): {
  readonly reads: readonly EnvironmentVariableRead[];
  readonly declarations: readonly EnvironmentVariableDeclaration[];
  readonly forwards: readonly EnvironmentVariableForwarding[];
  /** Names this file writes into an environment: `process.env.NAME = …`, `{ NAME: … }` or `{ name: 'NAME', … }`. */
  readonly writes: readonly string[];
} {
  const reads: EnvironmentVariableRead[] = [];
  const writes = new Set<string>();
  const line = (position: number): number => source.getLineAndCharacterOfPosition(position).line + 1;
  const visit = (node: ts.Node): void => {
    const name = processEnvironmentRead(node);
    // Assigning or deleting `process.env.NAME` is this process setting the variable for itself and what it starts.
    const written = name !== undefined && ((ts.isBinaryExpression(node.parent) && node.parent.left === node
      && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) || ts.isDeleteExpression(node.parent));
    if (name) reads.push({ name, path, line: line(node.getStart(source)), ...(written ? { audience: 'runtime' as const } : {}) });
    if (name && written) writes.add(name);
    const entry = environmentEntryName(node);
    if (entry) writes.add(entry);
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      generatedRead.lastIndex = 0;
      for (const match of node.text.matchAll(generatedRead)) {
        const name = match[1] ?? match[2];
        if (name) reads.push({ name, path, line: line(node.getStart(source)), audience: 'runtime', generated: true });
      }
    }
    const option = commanderOptionEnvironment(node, source, checker);
    if (option) reads.push({ ...option, path, line: line(node.getStart(source)), audience: 'user' });
    ts.forEachChild(node, visit);
  };
  visit(source);
  const tags = environmentDeclarations(source, path);
  return {
    reads,
    declarations: tags.flatMap(tag => tag.audience === 'forwards' ? [] : [{ ...tag, audience: tag.audience }]),
    forwards: tags.flatMap(({ name, audience, line }) => audience === 'forwards' ? [{ name, path, line }] : []),
    writes: [...writes].sort(),
  };
}

/** The variable an environment entry names: a `NAME: value` property, or `name: 'NAME'` in `{ name, value }`. */
function environmentEntryName(node: ts.Node): string | undefined {
  if (!ts.isPropertyAssignment(node)) return undefined;
  const key = ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name) ? node.name.text : undefined;
  if (key && variableName.test(key)) return key;
  if (key === 'name' && ts.isStringLiteralLike(node.initializer) && variableName.test(node.initializer.text)) return node.initializer.text;
  return undefined;
}

/**
 * Decides every variable's audience from the reads and declarations of all public source files. Throws one error
 * that names each variable read without an audience, each user setting without a description, each declaration
 * that matches no read in its file, and each user setting that generated code also reads unless a file forwards
 * the setting into the environment it builds.
 */
export function classifyEnvironmentVariables(files: readonly {
  readonly reads: readonly EnvironmentVariableRead[];
  readonly declarations: readonly EnvironmentVariableDeclaration[];
  readonly forwards?: readonly EnvironmentVariableForwarding[];
  readonly writes?: readonly string[];
}[]): readonly EnvironmentVariableAudienceEntry[] {
  const problems: string[] = [];
  const byName = new Map<string, {
    sources: Set<string>;
    settingSources: Set<string>;
    descriptions: { text: string; at: string }[];
    /** Where generated code reads it, and where a person sets it. */
    generatedAt: string[];
    settingAt: string[];
    forwardedAt: string[];
  }>();
  const entry = (name: string) => {
    const existing = byName.get(name);
    if (existing) return existing;
    const descriptions: { text: string; at: string }[] = [];
    const value = { sources: new Set<string>(), settingSources: new Set<string>(), descriptions, generatedAt: [], settingAt: [], forwardedAt: [] };
    byName.set(name, value);
    return value;
  };
  for (const file of files) {
    for (const forward of file.forwards ?? []) {
      if (!file.writes?.includes(forward.name)) {
        problems.push(`${forward.path}:${forward.line} declares that it forwards ${forward.name}, but that file writes no ${forward.name} into an environment; remove the declaration.`);
        continue;
      }
      entry(forward.name).forwardedAt.push(`${forward.path}:${forward.line}`);
    }
    const declared = new Map<string, EnvironmentVariableDeclaration>();
    for (const declaration of file.declarations) {
      const previous = declared.get(declaration.name);
      if (previous) {
        problems.push(`${declaration.name} is declared twice in ${declaration.path} (lines ${previous.line} and ${declaration.line}); keep one \`@environment\` comment per file.`);
        continue;
      }
      declared.set(declaration.name, declaration);
    }
    const undeclared = new Map<string, EnvironmentVariableRead>();
    const used = new Set<string>();
    for (const read of file.reads) {
      const variable = entry(read.name);
      variable.sources.add(read.path);
      if (read.generated) variable.generatedAt.push(`${read.path}:${read.line}`);
      if (read.audience === 'runtime') continue;
      if (read.audience === 'user') {
        variable.settingSources.add(read.path);
        variable.settingAt.push(`${read.path}:${read.line}`);
        if (read.description) variable.descriptions.push({ text: read.description, at: `${read.path}:${read.line}` });
        else problems.push(`${read.name} is read by a command-line option at ${read.path}:${read.line} that has no description; describe the option.`);
        continue;
      }
      const declaration = declared.get(read.name);
      if (!declaration) {
        if (!undeclared.has(read.name)) undeclared.set(read.name, read);
        continue;
      }
      used.add(read.name);
      if (declaration.audience === 'user') {
        variable.settingSources.add(read.path);
        variable.settingAt.push(`${read.path}:${read.line}`);
        if (declaration.description && !variable.descriptions.some(({ at }) => at === `${declaration.path}:${declaration.line}`)) {
          variable.descriptions.push({ text: declaration.description, at: `${declaration.path}:${declaration.line}` });
        }
      }
    }
    for (const read of undeclared.values()) {
      problems.push(`${read.name} is read at ${read.path}:${read.line} without an audience. Declare who sets it in that file, next to the read: \`// @environment user ${read.name}: <what the setting changes>\` for a setting people make, or \`// @environment runtime ${read.name}\` when Archimancy or the platform sets it for the process.`);
    }
    for (const declaration of declared.values()) {
      if (!used.has(declaration.name)) {
        problems.push(`${declaration.path}:${declaration.line} declares ${declaration.name}, which that file does not read outside generated code; remove the declaration.`);
      }
    }
  }
  const entries: EnvironmentVariableAudienceEntry[] = [];
  for (const [name, variable] of byName) {
    const user = variable.settingSources.size > 0;
    if (user && variable.descriptions.length === 0) {
      problems.push(`${name} is a user setting without a description. Add it to the \`@environment user ${name}: <description>\` comment in ${[...variable.settingSources].sort().join(' or ')}.`);
    }
    const [generatedAt] = variable.generatedAt;
    const [settingAt] = variable.settingAt;
    if (variable.forwardedAt.length > 0 && !settingAt) {
      problems.push(`${variable.forwardedAt[0]} declares that it forwards ${name}, which no person sets; declare it \`@environment runtime ${name}\` where it is read, or remove the declaration.`);
    }
    if (generatedAt && settingAt && variable.forwardedAt.length === 0) {
      problems.push(`${name} is read by generated code at ${generatedAt} and set by a person at ${settingAt}. The process that runs generated code gets an exact environment, so the setting never reaches that read: rename one of them, or have the code that builds that environment write the setting into it, next to a \`// @environment forwards ${name}: <where the value comes from>\` comment.`);
    }
    if (variable.descriptions.length > 1) {
      problems.push(`${name} is described more than once (${variable.descriptions.map(({ at }) => at).join(', ')}); keep the description in one declaration.`);
    }
    entries.push({
      name,
      audience: user ? 'user' : 'runtime',
      ...(user && variable.descriptions[0] ? { description: variable.descriptions[0].text } : {}),
      sources: [...variable.sources].sort(),
      settingSources: [...variable.settingSources].sort(),
    });
  }
  if (problems.length > 0) {
    throw new Error(`PUBLIC_CONTRACT_ENVIRONMENT_VARIABLE_AUDIENCE:\n- ${problems.sort().join('\n- ')}`);
  }
  return entries.sort((left, right) => left.name.localeCompare(right.name));
}

/** `process.env.NAME` or `process.env['NAME']` in code. */
function processEnvironmentRead(node: ts.Node): string | undefined {
  const isProcessEnv = (expression: ts.Expression): boolean => ts.isPropertyAccessExpression(expression)
    && expression.name.text === 'env' && ts.isIdentifier(expression.expression) && expression.expression.text === 'process';
  if (ts.isPropertyAccessExpression(node) && isProcessEnv(node.expression) && variableName.test(node.name.text)) return node.name.text;
  if (ts.isElementAccessExpression(node) && isProcessEnv(node.expression) && ts.isStringLiteralLike(node.argumentExpression)
    && variableName.test(node.argumentExpression.text)) return node.argumentExpression.text;
  return undefined;
}

/** A Commander option that reads its default from the environment: `new Option(flags, description).env(NAME)`. */
function commanderOptionEnvironment(node: ts.Node, source: ts.SourceFile, checker: ts.TypeChecker | undefined): {
  readonly name: string;
  readonly description?: string;
} | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'env') return undefined;
  const option = optionRoot(node.expression.expression);
  if (!ts.isNewExpression(option) || option.expression.getText(source) !== 'Option') return undefined;
  const [argument] = node.arguments;
  let name: string | undefined;
  if (argument && ts.isStringLiteralLike(argument)) name = argument.text;
  else if (argument && checker) {
    const type = checker.getTypeAtLocation(argument);
    if (type.isStringLiteral()) name = type.value;
  }
  if (!name) return undefined;
  const [flags, help] = option.arguments ?? [];
  if (!flags || !ts.isStringLiteralLike(flags) || !help || !ts.isStringLiteralLike(help) || !help.text.trim()) return { name };
  const flag = flags.text.split(/[\s,]+/u).find(part => part.startsWith('--')) ?? flags.text;
  const command = owningCommand(node);
  const text = help.text.trim();
  return {
    name,
    description: `Sets \`${command ? `archimancy ${command} ` : ''}${flag}\` when the flag is not passed: ${text}${/[.!?]$/u.test(text) ? '' : '.'}`,
  };
}

/** The `new Option(...)` at the root of a builder chain such as `new Option(...).env(NAME).argParser(parse)`. */
export function optionRoot(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)) current = current.expression.expression;
  return current;
}

/** The command path (`studio branch`) an `.addOption(...)` argument is chained to: each `.command('<name>')` in the
 *  chain, following a receiver held in a `const` of the same file back to its initializer. */
function owningCommand(node: ts.Node): string | undefined {
  let current: ts.Node = node;
  while (current.parent && !(ts.isCallExpression(current.parent) && current.parent.arguments.some(argument => argument === current))) current = current.parent;
  const call = current.parent;
  if (!call || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'addOption') return undefined;
  const names: string[] = [];
  const seen = new Set<string>();
  let receiver: ts.Expression = call.expression.expression;
  for (;;) {
    if (ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression)) {
      const [first] = receiver.arguments;
      if (receiver.expression.name.text === 'command' && first && ts.isStringLiteralLike(first)) names.unshift(first.text.split(/\s/u)[0] ?? first.text);
      receiver = receiver.expression.expression;
      continue;
    }
    const initializer = ts.isIdentifier(receiver) && !seen.has(receiver.text) ? constInitializer(receiver) : undefined;
    if (!initializer || !ts.isIdentifier(receiver)) break;
    seen.add(receiver.text);
    receiver = initializer;
  }
  return names.length > 0 ? names.join(' ') : undefined;
}

/** The initializer of the `const` an identifier names in its own source file. */
function constInitializer(identifier: ts.Identifier): ts.Expression | undefined {
  let found: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Const) !== 0) {
      for (const declaration of node.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === identifier.text && declaration.initializer) found = declaration.initializer;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(identifier.getSourceFile());
  return found;
}

/** `@environment <user|runtime> NAME[: description]` tags in the file's comments. A tag's text runs to the next
 *  tag, a blank comment line or the end of the comment. */
type EnvironmentVariableTag = Omit<EnvironmentVariableDeclaration, 'audience'> & { readonly audience: EnvironmentVariableAudience | 'forwards' };

function environmentDeclarations(source: ts.SourceFile, path: string): readonly EnvironmentVariableTag[] {
  const text = source.getFullText();
  const seen = new Set<number>();
  const declarations: EnvironmentVariableTag[] = [];
  const comments: ts.CommentRange[] = [];
  // Every token's leading comments, keywords included, so a comment before `finally` or `else` counts.
  const collect = (node: ts.Node): void => {
    for (const range of ts.getLeadingCommentRanges(text, node.getFullStart()) ?? []) {
      if (!seen.has(range.pos)) { seen.add(range.pos); comments.push(range); }
    }
    for (const child of node.getChildren(source)) collect(child);
  };
  collect(source);
  // Consecutive `//` comments read as one block.
  comments.sort((left, right) => left.pos - right.pos);
  const blocks: { start: number; lines: string[] }[] = [];
  let previousEnd = -1;
  for (const range of comments) {
    const body = text.slice(range.pos, range.end);
    const lines = range.kind === ts.SyntaxKind.SingleLineCommentTrivia
      ? [body.replace(/^\/\/\s?/u, '')]
      : body.replace(/^\/\*+/u, '').replace(/\*+\/$/u, '').split('\n').map(part => part.replace(/^\s*\*?\s?/u, ''));
    const last = blocks.at(-1);
    if (range.kind === ts.SyntaxKind.SingleLineCommentTrivia && last && /^\s*$/u.test(text.slice(previousEnd, range.pos))
      && text.slice(previousEnd, range.pos).split('\n').length <= 2) last.lines.push(...lines);
    else blocks.push({ start: range.pos, lines });
    previousEnd = range.end;
  }
  for (const block of blocks) {
    const startLine = source.getLineAndCharacterOfPosition(block.start).line + 1;
    let current: { name: string; audience: EnvironmentVariableTag['audience']; text: string[]; line: number } | undefined;
    const flush = (): void => {
      if (!current) return;
      const description = current.text.join(' ').replace(/\s+/gu, ' ').trim();
      declarations.push({
        name: current.name,
        audience: current.audience,
        ...(current.audience === 'user' && description ? { description } : {}),
        path,
        line: current.line,
      });
      current = undefined;
    };
    block.lines.forEach((line, index) => {
      const tag = /^\s*@environment\s+(user|runtime|forwards)\s+([A-Z][A-Z0-9_]*)\s*(?::\s*(.*))?$/u.exec(line);
      const [, audience, name, text] = tag ?? [];
      if ((audience === 'user' || audience === 'runtime' || audience === 'forwards') && name) {
        flush();
        current = { audience, name, text: text ? [text] : [], line: startLine + index };
        return;
      }
      if (/^\s*@environment\b/u.test(line)) {
        throw new Error(`PUBLIC_CONTRACT_ENVIRONMENT_VARIABLE_AUDIENCE: ${path}:${startLine + index} has a malformed \`@environment\` tag; write \`@environment user NAME: description\`, \`@environment runtime NAME\` or \`@environment forwards NAME\`.`);
      }
      if (!current) return;
      if (!line.trim() || /^\s*@/u.test(line)) flush();
      else current.text.push(line.trim());
    });
    flush();
  }
  return declarations;
}
