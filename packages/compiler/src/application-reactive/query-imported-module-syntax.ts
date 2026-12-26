import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

interface IncludedModel {
  readonly exported: string;
  readonly receiver: string;
  readonly tableBinding: string;
}
interface QueryImportedModuleSyntax {
  readonly applications: readonly string[];
  readonly tables: readonly { readonly exported: string; readonly name: string }[];
  readonly includedModels: readonly IncludedModel[];
  readonly databases: readonly { readonly exported: string; readonly name: string }[];
  readonly models: readonly { readonly exported: string; readonly modelName?: string; readonly tableBinding: string }[];
  readonly imports: readonly { readonly specifier: string; readonly bindings: readonly { readonly local: string; readonly imported: string }[] }[];
}

// Only detached syntax facts are retained. Every lookup reads the selected
// file again, and the caller still resolves the required relative imports in
// the actual module's directory. Neither paths nor resolver results are keys.
const syntaxByDigest = new Map<string, { readonly bytes: number; readonly syntax: QueryImportedModuleSyntax }>();
const maximumEntries = 128;
const maximumInputBytes = 4 * 1024 * 1024;
let retainedInputBytes = 0;

export function queryImportedModuleSyntax(path: string): QueryImportedModuleSyntax {
  const bytes = readFileSync(path);
  if (bytes.byteLength > maximumInputBytes) return parseSyntax(bytes.toString('utf8'));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const cached = syntaxByDigest.get(digest);
  if (cached) return cached.syntax;
  const syntax = parseSyntax(bytes.toString('utf8'));
  while (syntaxByDigest.size >= maximumEntries || retainedInputBytes + bytes.byteLength > maximumInputBytes) {
    const oldest = syntaxByDigest.entries().next().value;
    if (!oldest) break;
    syntaxByDigest.delete(oldest[0]);
    retainedInputBytes -= oldest[1].bytes;
  }
  syntaxByDigest.set(digest, { bytes: bytes.byteLength, syntax });
  retainedInputBytes += bytes.byteLength;
  return syntax;
}

/** Accept only a literal schema/return pair naming the same lexical value.
 * Decline computed properties, spreads, duplicates and return alternatives. */
function objectBindings(expression: ts.Expression | undefined): ReadonlyMap<string, string> | undefined {
  while (expression && ts.isParenthesizedExpression(expression)) expression = expression.expression;
  if (!expression || !ts.isObjectLiteralExpression(expression)) return;
  const bindings = new Map<string, string>();
  for (const property of expression.properties) {
    if (ts.isShorthandPropertyAssignment(property) && !property.objectAssignmentInitializer) {
      if (bindings.has(property.name.text)) return;
      bindings.set(property.name.text, property.name.text);
    } else if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
      && ts.isIdentifier(property.initializer)) {
      if (bindings.has(property.name.text)) return;
      bindings.set(property.name.text, property.initializer.text);
    } else return;
  }
  return bindings;
}

export function includedModuleSchemaBindings(call: ts.CallExpression): ReadonlyMap<string, string> {
  const [, options, setup] = call.arguments;
  if (!options || !ts.isObjectLiteralExpression(options) || options.properties.length !== 1
    || !setup || (!ts.isArrowFunction(setup) && !ts.isFunctionExpression(setup))) return new Map();
  const schema = options.properties[0];
  if (!schema || !ts.isPropertyAssignment(schema) || !ts.isIdentifier(schema.name) || schema.name.text !== 'schema') return new Map();
  const declared = objectBindings(schema.initializer);
  if (!declared) return new Map();
  const shadowed = new Set<string>();
  const mark = (name: ts.BindingName | undefined) => {
    if (name && ts.isIdentifier(name)) shadowed.add(name.text);
    else if (name) for (const element of name.elements) if (ts.isBindingElement(element)) mark(element.name);
  };
  if (ts.isFunctionExpression(setup)) mark(setup.name);
  for (const parameter of setup.parameters) mark(parameter.name);
  let returns = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isVariableDeclaration(node)) mark(node.name);
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) returns++;
    ts.forEachChild(node, visit);
  };
  const last = ts.isBlock(setup.body) ? setup.body.statements.at(-1) : undefined;
  if (ts.isBlock(setup.body)) visit(setup.body);
  const returned = ts.isBlock(setup.body)
    ? (returns === 1 && last && ts.isReturnStatement(last) ? objectBindings(last.expression) : undefined)
    : objectBindings(setup.body);
  return new Map([...declared].filter(([member, binding]) => returned?.get(member) === binding && !shadowed.has(binding)));
}

function parseSyntax(source: string): QueryImportedModuleSyntax {
  const file = ts.createSourceFile('query-imported-module.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const databases: QueryImportedModuleSyntax['databases'][number][] = [];
  const models: QueryImportedModuleSyntax['models'][number][] = [];
  const imports: QueryImportedModuleSyntax['imports'][number][] = [];
  const applications: string[] = [];
  const tables: QueryImportedModuleSyntax['tables'][number][] = [];
  const includedModels: IncludedModel[] = [];
  const appFactories = new Set<string>();
  const moduleFactories = new Set<string>();
  const tableFactories = new Set<string>();
  const modules = new Map<string, ReadonlyMap<string, string>>();
  const inclusions = new Map<string, { readonly receiver: string; readonly tables: ReadonlyMap<string, string> }>();
  const include = (expression: ts.Expression) => {
    if (ts.isIdentifier(expression)) return inclusions.get(expression.text);
    if (!ts.isCallExpression(expression) || expression.arguments.length !== 1
      || !ts.isPropertyAccessExpression(expression.expression) || expression.expression.name.text !== 'include'
      || !ts.isIdentifier(expression.expression.expression)) return;
    const moduleArg = expression.arguments[0];
    const tables = moduleArg && ts.isIdentifier(moduleArg)
      ? modules.get(moduleArg.text)
      : moduleArg && ts.isCallExpression(moduleArg) && ts.isIdentifier(moduleArg.expression) && moduleFactories.has(moduleArg.expression.text)
        ? includedModuleSchemaBindings(moduleArg)
        : undefined;
    return tables && { receiver: expression.expression.expression.text, tables };
  };
  const addIncluded = (exported: string, modelName: string, inclusion: ReturnType<typeof include>) => {
    const binding = inclusion?.tables.get(modelName);
    if (inclusion && binding) includedModels.push(Object.freeze({ exported, receiver: inclusion.receiver, tableBinding: binding }));
  };
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)
      || statement.importClause?.isTypeOnly) continue;
    const specifier = statement.moduleSpecifier.text;
    if (specifier !== '@archimancy/archimancy' && specifier !== '@archimancy/archimancy/drizzle' && specifier !== 'drizzle-orm/pg-core') continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      if (element.isTypeOnly) continue;
      const original = (element.propertyName ?? element.name).text;
      if (specifier === '@archimancy/archimancy' && original === 'app') appFactories.add(element.name.text);
      if (specifier === '@archimancy/archimancy' && original === 'module') moduleFactories.add(element.name.text);
      if ((specifier === '@archimancy/archimancy/drizzle' && original === 'model')
        || (specifier === 'drizzle-orm/pg-core' && original === 'pgTable')) tableFactories.add(element.name.text);
    }
  }
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)
      && statement.moduleSpecifier.text.startsWith('.') && !statement.importClause?.isTypeOnly) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        imports.push(Object.freeze({ specifier: statement.moduleSpecifier.text,
          bindings: Object.freeze(bindings.elements.filter(element => !element.isTypeOnly).map(element =>
            Object.freeze({ local: element.name.text, imported: element.propertyName?.text ?? element.name.text }))) }));
      }
    }
    if (!ts.isVariableStatement(statement)) continue;
    const exported = statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
    const stable = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!initializer) continue;
      if (stable && ts.isIdentifier(name) && ts.isCallExpression(initializer) && ts.isIdentifier(initializer.expression)) {
        if (moduleFactories.has(initializer.expression.text)) modules.set(name.text, includedModuleSchemaBindings(initializer));
        if (exported && appFactories.has(initializer.expression.text)) applications.push(name.text);
        const tableName = initializer.arguments[0];
        if (exported && tableFactories.has(initializer.expression.text) && tableName && ts.isStringLiteral(tableName)) {
          tables.push(Object.freeze({ exported: name.text, name: tableName.text }));
        }
      }
      if (stable && ts.isIdentifier(name)) {
        const inclusion = include(initializer);
        if (inclusion) inclusions.set(name.text, inclusion);
        if (exported && ts.isPropertyAccessExpression(initializer)) {
          addIncluded(name.text, initializer.name.text, include(initializer.expression));
        }
      }
      if (stable && exported && ts.isObjectBindingPattern(name)) {
        const inclusion = include(initializer);
        for (const element of name.elements) {
          const member = element.propertyName ?? element.name;
          if (!element.dotDotDotToken && !element.initializer && ts.isIdentifier(element.name)
            && (ts.isIdentifier(member) || ts.isStringLiteral(member))) addIncluded(element.name.text, member.text, inclusion);
        }
      }
      if (!exported || !ts.isIdentifier(name) || !ts.isCallExpression(initializer)) continue;
      const callee = initializer.expression.getText(file);
      const argument = initializer.arguments[0];
      if (argument && ts.isStringLiteral(argument) && /\.database\.(?:postgres|bind)$/.test(callee)) {
        databases.push(Object.freeze({ exported: name.text, name: argument.text }));
      }
      if (argument && ts.isIdentifier(argument) && /\.model$/.test(callee)) {
        const modelName = objectLiteralStringProperty(initializer.arguments[1], 'name');
        models.push(Object.freeze({ exported: name.text, ...(modelName ? { modelName } : {}), tableBinding: argument.text }));
      }
    }
  }
  return Object.freeze({ databases: Object.freeze(databases), models: Object.freeze(models), imports: Object.freeze(imports),
    applications: Object.freeze(applications), tables: Object.freeze(tables), includedModels: Object.freeze(includedModels) });
}

export function objectLiteralStringProperty(node: ts.Expression | undefined, name: string): string | undefined {
  if (!node || !ts.isObjectLiteralExpression(node)) return undefined;
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property) || property.name.getText().replace(/^["']|["']$/g, '') !== name || !ts.isStringLiteral(property.initializer)) continue;
    return property.initializer.text;
  }
  return undefined;
}
