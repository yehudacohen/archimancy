import ts from 'typescript';
import { isStaticHandlerIdentifierReference } from './static-dispatcher.js';

const maximumBytes = 8 * 1024 * 1024, maximumNodes = 100_000;
interface Scope { readonly free: ReadonlySet<string>; readonly declared: ReadonlySet<string>; }

/** No lib, import resolution, file reads or app evaluation. The TypeScript
 * binder supplies lexical identity; this deliberately does not typecheck values.
 * Unknown globals are compared with the captured baseline, not granted from a
 * second supplier-maintained global allowlist. */
function inspect(source: string): Scope | undefined {
  if (Buffer.byteLength(source) > maximumBytes) return;
  const name = '/archimancy-dev-body-scope.ts';
  const options: ts.CompilerOptions = { noEmit: true, noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext };
  const tree = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  // Refuse oversized ASTs before creating/binding a TypeScript program.
  const nodes: ts.Node[] = [tree], references: ts.Identifier[] = [];
  const free = new Set<string>(), declared = new Set<string>();
  for (let index = 0; index < nodes.length; index++) {
    if (nodes.length > maximumNodes) return;
    const node = nodes[index]; if (!node) return;
    // These need a separate receiver/module contract, not a lexical shortcut.
    if (node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword || ts.isPrivateIdentifier(node)
      || ts.isMetaProperty(node) || ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) return;
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      if ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)
        || ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent) || ts.isClassExpression(parent)
        || ts.isImportClause(parent) || ts.isImportSpecifier(parent) || ts.isNamespaceImport(parent)) && parent.name === node) declared.add(node.text);
      if (isStaticHandlerIdentifierReference(node)) references.push(node);
    }
    ts.forEachChild(node, child => { nodes.push(child); });
  }
  const host = ts.createCompilerHost(options);
  host.getSourceFile = file => file === name ? tree : undefined;
  host.fileExists = file => file === name;
  host.readFile = file => file === name ? source : undefined;
  host.getCurrentDirectory = () => '/';
  host.getDirectories = () => [];
  host.directoryExists = () => false;
  host.realpath = file => file;
  host.writeFile = () => { throw new Error('LOCAL_DEV_SCOPE_EMIT_FORBIDDEN'); };
  const program = ts.createProgram([name], options, host);
  if (program.getSourceFiles().length !== 1 || program.getSyntacticDiagnostics(tree).length) return;
  const checker = program.getTypeChecker();
  for (const node of references) {
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    if (!symbol) free.add(node.text);
  }
  return { free, declared };
}

/** @internal Additional checkpoint guard only. Binding escapes and new free
 * globals refuse. An unchanged free global is still subject to the maintained
 * captured closure, selected envelope and native resolver gates; this returns
 * no origin/currentness/authority proof and does not load helper imports. */
export function localDevBodyPreservesLexicalScope(baseline: string, next: string, dependencies = ''): boolean {
  if (typeof baseline !== 'string' || typeof next !== 'string' || typeof dependencies !== 'string'
    || Buffer.byteLength(dependencies) > maximumBytes || Buffer.byteLength(baseline) > maximumBytes || Buffer.byteLength(next) > maximumBytes) return false;
  try {
    const before = inspect(`${dependencies}\n;(${baseline});\nexport {};`);
    const after = inspect(`${dependencies}\n;(${next});\nexport {};`);
    if (!before || !after) return false;
    // A name declared in another block/function must not be mistaken for a
    // supported ambient global merely because the legacy materializer flattened it.
    if ([...before.free].some(name => before.declared.has(name)) || [...after.free].some(name => after.declared.has(name))) return false;
    return [...after.free].every(name => before.free.has(name));
  } catch { return false; }
}

/** The independently linked factory receives only the compiler's database
 * bindings. Refuse any other lexical dependency or module-context feature. */
export function localDevBodyHasClosedLinkScope(source: string, bindings: readonly string[]): boolean {
  try {
    if (Buffer.byteLength(source) > maximumBytes) return false;
    const expression = `(${bindings.join(', ')}) => (${source})`;
    const text = `const factory = (${expression});`;
    const tree = ts.createSourceFile('local-query-member.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const statement = tree.statements[0];
    if (tree.statements.length !== 1 || !statement || !ts.isVariableStatement(statement)
      || statement.declarationList.declarations.length !== 1) return false;
    const factory = statement.declarationList.declarations[0]?.initializer;
    if (!factory || !ts.isParenthesizedExpression(factory) || !ts.isArrowFunction(factory.expression)
      || !ts.isParenthesizedExpression(factory.expression.body)) return false;
    const value = factory.expression.body.expression;
    if (!ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) return false;
    const unsupported = (node: ts.Node): boolean => ts.isTypeNode(node) || ts.isAsExpression(node)
      || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)
      || ts.forEachChild(node, child => unsupported(child) || undefined) === true;
    if (unsupported(value)) return false;
    const scope = inspect(text);
    return scope?.free.size === 0;
  } catch {
    return false;
  }
}

/** @internal Free names of a callback expression (module-level helpers,
 * captured bindings and globals), sorted. Undefined for a body that needs a
 * receiver, module-context feature or type-only syntax. */
export function localDevBodyFreeNames(source: string): readonly string[] | undefined {
  try {
    if (Buffer.byteLength(source) > maximumBytes) return undefined;
    const text = `const factory = (${source});`;
    const tree = ts.createSourceFile('local-query-member.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const statement = tree.statements[0];
    if (tree.statements.length !== 1 || !statement || !ts.isVariableStatement(statement)
      || statement.declarationList.declarations.length !== 1) return undefined;
    const initializer = statement.declarationList.declarations[0]?.initializer;
    const value = initializer && ts.isParenthesizedExpression(initializer) ? initializer.expression : undefined;
    if (!value || !ts.isArrowFunction(value) && !ts.isFunctionExpression(value)) return undefined;
    const unsupported = (node: ts.Node): boolean => ts.isTypeNode(node) || ts.isAsExpression(node)
      || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)
      || ts.forEachChild(node, child => unsupported(child) || undefined) === true;
    if (unsupported(value)) return undefined;
    const scope = inspect(text);
    if (!scope || [...scope.free].some(name => scope.declared.has(name))) return undefined;
    return Object.freeze([...scope.free].sort());
  } catch { return undefined; }
}
