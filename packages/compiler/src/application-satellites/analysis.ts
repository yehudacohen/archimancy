import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { type ApplicationStaticCall, applicationStaticCallSite } from '../application-call-sites.js';

/**
 * Pass 1 of the satellite build (design 01, 3.3): a static reading of one
 * satellite directory. Nothing here evaluates satellite code, because a
 * satellite file imports the hub's members module first.
 *
 * It finds the `satellite(hub, name, { role, scope })` declaration, every hub
 * member the satellite reaches (`sat.hub.X` in declarations, `context.hub.X`
 * in handlers, hub handles in a plain record), the events it emits, and which
 * of those are relayed contracts. Hub access must be static; anything the
 * analysis can't follow is refused, so the inferred grant is always complete.
 */

export type SatelliteDiagnosticCode =
  | 'SATELLITE_DECLARATION_INVALID'
  | 'SATELLITE_DYNAMIC_HUB_ACCESS'
  | 'SATELLITE_HUB_ESCAPES'
  | 'SATELLITE_HUB_CALL_IN_TRANSACTION'
  | 'SATELLITE_CONTRACTS_MODULE_INVALID'
  | 'SATELLITE_SUBSCRIPTION_ID_CONFLICT'
  | 'SATELLITE_SUBSCRIPTION_HANDLER_UNNAMED'
  | 'SATELLITE_PREDICATE_INVALID'
  | 'SATELLITE_HUB_MEMBER_UNKNOWN'
  | 'SATELLITE_HUB_MEMBER_USE_INVALID'
  | 'SATELLITE_HUB_MEMBER_NOT_GRANTED'
  | 'SATELLITE_EVENT_PRODUCER_CONFLICT'
  | 'SATELLITE_MODULE_UNRESOLVED'
  | 'SATELLITE_MODULE_CONTEXT_HUB'
  | 'SATELLITE_PROVIDER_SITE_REQUIRED';

export interface SatelliteDiagnostic {
  readonly code: SatelliteDiagnosticCode;
  readonly message: string;
  /** Workspace-relative file, when the diagnostic has a source site. */
  readonly file?: string;
  readonly line?: number;
}

export type SatelliteHubUseKind = 'call' | 'pull' | 'mirror' | 'handle';

export interface SatelliteHubUse {
  readonly member: string;
  readonly use: SatelliteHubUseKind;
  /** For a pull: `<satellite>.<handler name>`. For a mirror: `<satellite>.mirror.<member>`. */
  readonly subscription?: string;
  /** Optional explicit scope assertion on `sat.mirror(source, { scope })` (G14). */
  readonly mirrorScope?: 'shared' | 'workspace' | 'site';
  /**
   * For a pull with `where(...)`: the predicate as standalone JavaScript, a
   * function expression the hub's build compiles in (design 3.4, G13).
   */
  readonly predicate?: string;
  readonly file: string;
  readonly line: number;
}

export interface SatelliteRelayedContract {
  /** Export name in its contracts module. */
  readonly export: string;
  /** Absolute path of the contracts module. */
  readonly module: string;
  /** Event id as declared, for example `neutral.reading-taken.v1`. */
  readonly eventId: string;
  /** Contract name the outbox carries: the id without its trailing version. */
  readonly name: string;
  readonly version: string;
}

/**
 * A call of a qualified provider token's member: `Token.named('n').member(input, options?)`,
 * directly or through a `const` holding `Token.named('n')`. The build keeps
 * the call-first ones (their tokens' graph contracts list the member) and
 * checks their sites, because each call's id is derived from its call site.
 */
export interface SatelliteProviderCall {
  /** The token's import: absolute path or bare specifier, and its export name. */
  readonly token: { readonly module: string; readonly export: string };
  readonly qualifier: string;
  readonly member: string;
  /** The outermost function the call is in, as `<file>:<offset>`. */
  readonly handler: string;
  readonly site: ApplicationStaticCall['site'];
  readonly file: string;
  readonly line: number;
}

export interface SatelliteSourceAnalysis {
  readonly name: string;
  /** Absolute satellite directory. */
  readonly directory: string;
  /** Absolute satellite entry (`satellite.ts`). */
  readonly entry: string;
  /** The export that holds the satellite builder. */
  readonly satelliteExport: string;
  /** The hub's members module: absolute path, or a bare specifier. */
  readonly membersModule: string;
  readonly role: { readonly export: string; readonly module: string };
  readonly scope: Readonly<Record<string, string>>;
  /** Satellite source files (absolute), the input to the release digest. */
  readonly files: readonly string[];
  /**
   * Satellite modules the satellite includes from outside its directory
   * (design 3.7): their files are read like the satellite's own and join the
   * release digest, but the bundle imports them as they are.
   */
  readonly moduleFiles: readonly string[];
  /** Hub modules the included satellite modules require, by module name. */
  readonly requires: readonly string[];
  readonly hubUses: readonly SatelliteHubUse[];
  readonly relayed: readonly SatelliteRelayedContract[];
  /** Event ids declared and emitted inside the satellite: they never leave the machine. */
  readonly localEvents: readonly string[];
  readonly usesMe: boolean;
  readonly providerCalls: readonly SatelliteProviderCall[];
  readonly diagnostics: readonly SatelliteDiagnostic[];
}

const sourceExtensions = ['.ts', '.tsx', '.mts'];

/** Resolves a relative specifier the way the bundler does for TypeScript sources. */
export function resolveSatelliteModule(fromFile: string, specifier: string): string {
  if (!specifier.startsWith('.')) return specifier;
  const base = resolve(dirname(fromFile), specifier);
  const stripped = base.replace(/\.(m?js|jsx)$/u, '');
  const candidates = [base, ...sourceExtensions.map(extension => `${stripped}${extension}`), ...sourceExtensions.map(extension => join(stripped, `index${extension}`))];
  return candidates.find(candidate => existsSync(candidate) && statSync(candidate).isFile()) ?? base;
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

function satelliteFiles(directory: string): string[] {
  const files: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (sourceExtensions.some(extension => entry.name.endsWith(extension)) && !/\.(test|spec)\.tsx?$/u.test(entry.name) && !entry.name.endsWith('.d.ts')) files.push(path);
    }
  };
  walk(directory);
  return files;
}

function inside(directory: string, file: string): boolean {
  return file === directory || file.startsWith(`${directory}${sep}`);
}

interface ImportBinding { readonly module: string; readonly imported: string | '*' }

function importBindings(source: ts.SourceFile): Map<string, ImportBinding> {
  const bindings = new Map<string, ImportBinding>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !statement.importClause || statement.importClause.isTypeOnly) continue;
    const module = resolveSatelliteModule(source.fileName, statement.moduleSpecifier.text);
    const { name, namedBindings } = statement.importClause;
    if (name) bindings.set(name.text, { module, imported: 'default' });
    if (namedBindings && ts.isNamespaceImport(namedBindings)) bindings.set(namedBindings.name.text, { module, imported: '*' });
    if (namedBindings && ts.isNamedImports(namedBindings)) {
      for (const element of namedBindings.elements) {
        if (element.isTypeOnly) continue;
        bindings.set(element.name.text, { module, imported: (element.propertyName ?? element.name).text });
      }
    }
  }
  return bindings;
}

function unwrap(node: ts.Node): ts.Node {
  let current = node;
  while (current.parent && (ts.isNonNullExpression(current.parent) || ts.isParenthesizedExpression(current.parent))) current = current.parent;
  return current;
}

function enclosingFunction(node: ts.Node): ts.SignatureDeclaration | undefined {
  for (let current = node.parent; current; current = current.parent) {
    // typecast: TypeScript's isFunctionLike guard narrows to a union the signature helpers accept.
    if (ts.isFunctionLike(current)) return current as ts.SignatureDeclaration;
  }
  return undefined;
}

function bindsName(name: ts.BindingName, text: string): boolean {
  if (ts.isIdentifier(name)) return name.text === text;
  return name.elements.some(element => !ts.isOmittedExpression(element) && bindsName(element.name, text));
}

/** The nearest function that declares `identifier` as a parameter (or destructured parameter). */
function parameterOwner(identifier: ts.Identifier): ts.SignatureDeclaration | undefined {
  for (let fn = enclosingFunction(identifier); fn; fn = enclosingFunction(fn)) {
    if (fn.parameters.some(parameter => bindsName(parameter.name, identifier.text))) return fn;
  }
  return undefined;
}

/** True when `identifier` is the `hub` property destructured from a context parameter or variable. */
function isDestructuredHub(identifier: ts.Identifier): boolean {
  const owner = parameterOwner(identifier);
  const declarations: ts.BindingElement[] = [];
  const collect = (node: ts.Node) => {
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name) && node.name.text === identifier.text
      && ((node.propertyName && ts.isIdentifier(node.propertyName) && node.propertyName.text === 'hub') || (!node.propertyName && node.name.text === 'hub'))) declarations.push(node);
    ts.forEachChild(node, collect);
  };
  if (owner) for (const parameter of owner.parameters) collect(parameter);
  for (let fn = enclosingFunction(identifier); fn && declarations.length === 0; fn = enclosingFunction(fn)) {
    // typecast: every function-like enclosing node has an optional body.
    const body = (fn as ts.FunctionLikeDeclarationBase).body;
    if (body) {
      ts.forEachChild(body, function visit(node) {
        if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && ts.isIdentifier(node.initializer) && parameterOwner(node.initializer)) collect(node.name);
        if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit);
      });
    }
  }
  return declarations.length > 0;
}

/** True for an identifier that refers to a binding, not a property name or a declaration name. */
function isReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertySignature(parent)) && parent.name === node) return false;
  if (ts.isBindingElement(parent) || ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent) || ts.isImportSpecifier(parent)) return false;
  return true;
}

/** `<param>.hub` and `<param>.me` are the handler context's satellite members. */
export function isHandlerParameter(identifier: ts.Identifier): boolean {
  return parameterOwner(identifier) !== undefined;
}

/** A `hub` destructured from a handler context, used as `hub.Member`. */
export function isDestructuredHubReference(identifier: ts.Identifier): boolean {
  return isReference(identifier) && isDestructuredHub(identifier);
}

function inTypePosition(node: ts.Node): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isTypeNode(current) || ts.isModuleDeclaration(current) || ts.isTypeAliasDeclaration(current) || ts.isInterfaceDeclaration(current)) return true;
    if (ts.isStatement(current) || ts.isSourceFile(current)) return false;
  }
  return false;
}

function calleeName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  if (ts.isIdentifier(callee)) return callee.text;
  return undefined;
}

/** Globals a pulled predicate may read: values, never I/O or the satellite's own state. */
const predicateGlobals = new Set(['undefined', 'NaN', 'Infinity', 'Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'JSON', 'Date', 'RegExp', 'Set', 'Map']);

/**
 * A pulled predicate runs on the hub (design 3.4, T4), so it must be one named
 * function that reads only its own parameters, its own locals and value
 * globals. Returns it as standalone JavaScript, or why it can't be compiled in.
 */
function pulledPredicate(node: ts.Expression | undefined, source: ts.SourceFile): { readonly source: string } | { readonly reason: string } {
  let fn: ts.FunctionExpression | ts.FunctionDeclaration | undefined;
  if (node && ts.isFunctionExpression(node)) fn = node;
  else if (node && ts.isIdentifier(node)) {
    fn = source.statements.find((statement): statement is ts.FunctionDeclaration => ts.isFunctionDeclaration(statement) && statement.name?.text === node.text);
  }
  if (!fn?.name || !fn.body) return { reason: 'where(...) takes one named function, written inline or declared in the same file.' };
  if (fn.asteriskToken || fn.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword)) return { reason: `predicate ${fn.name.text} must be a plain synchronous function.` };
  const declared = new Set<string>([fn.name.text]);
  const bind = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) declared.add(name.text);
    else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bind(element.name);
  };
  const collect = (current: ts.Node) => {
    if (ts.isParameter(current) || ts.isVariableDeclaration(current) || ts.isBindingElement(current)) bind(current.name);
    if ((ts.isFunctionDeclaration(current) || ts.isFunctionExpression(current)) && current.name) declared.add(current.name.text);
    ts.forEachChild(current, collect);
  };
  collect(fn);
  const free: string[] = [];
  const visit = (current: ts.Node) => {
    if (ts.isTypeNode(current)) return;
    if (ts.isIdentifier(current) && !declared.has(current.text) && !predicateGlobals.has(current.text)) {
      const parent = current.parent;
      const isName = (ts.isPropertyAccessExpression(parent) && parent.name === current)
        || (ts.isPropertyAssignment(parent) && parent.name === current)
        || (ts.isBindingElement(parent) && parent.propertyName === current)
        || ((ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isBindingElement(parent) || ts.isFunctionExpression(parent) || ts.isFunctionDeclaration(parent)) && parent.name === current);
      if (!isName) free.push(current.text);
    }
    if (current.kind === ts.SyntaxKind.ThisKeyword) free.push('this');
    if (ts.isCallExpression(current) && current.expression.kind === ts.SyntaxKind.ImportKeyword) free.push('import');
    ts.forEachChild(current, visit);
  };
  visit(fn.body);
  for (const parameter of fn.parameters) if (parameter.initializer) visit(parameter.initializer);
  if (free.length > 0) {
    return { reason: `predicate ${fn.name.text} runs on the hub, so it may read only its parameters, its own locals and value globals, not ${[...new Set(free)].join(', ')}.` };
  }
  const text = source.text.slice(fn.getStart(source), fn.end).replace(/^export\s+(default\s+)?/u, '');
  // A declaration in parentheses is the same function as an expression.
  const output = ts.transpileModule(`export default (${text});`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true } }).outputText;
  return { source: output.replace(/^export default\s+/mu, '').replace(/;\s*$/u, '').trim() };
}

function functionName(node: ts.Expression | undefined, source: ts.SourceFile): string | undefined {
  if (!node) return undefined;
  if ((ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) && node.name) return node.name.text;
  if (ts.isIdentifier(node)) {
    for (const statement of source.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === node.text) return node.text;
    }
  }
  return undefined;
}

interface Collector {
  readonly analysisRoot: string;
  diagnostic(code: SatelliteDiagnosticCode, message: string, node?: ts.Node): void;
}

function site(collector: Collector, node: ts.Node): { file: string; line: number } {
  const source = node.getSourceFile();
  return { file: relative(collector.analysisRoot, source.fileName), line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 };
}

/**
 * Resolves a bare specifier (a package's satellite module) to a file the
 * analysis can read: the TypeScript source when the project maps it, else the
 * package's JavaScript beside its declarations.
 */
function resolvePackageModule(fromFile: string, specifier: string): string | undefined {
  const configPath = ts.findConfigFile(dirname(fromFile), ts.sys.fileExists);
  const options = configPath
    ? ts.parseJsonConfigFileContent(ts.readConfigFile(configPath, ts.sys.readFile).config, ts.sys, dirname(configPath)).options
    : { moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext };
  const resolved = ts.resolveModuleName(specifier, fromFile, options, ts.sys).resolvedModule?.resolvedFileName;
  if (!resolved) return undefined;
  if (resolved.endsWith('.d.ts')) {
    const javascript = resolved.replace(/\.d\.ts$/u, '.js');
    return existsSync(javascript) ? javascript : undefined;
  }
  return resolved;
}

/** The file that declares `exported` when `file` re-exports it, followed through `export ... from`. */
function declaringFile(file: string, exported: string, depth = 0): string | undefined {
  if (depth > 8 || !existsSync(file)) return undefined;
  const source = parse(file);
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement) && statement.declarationList.declarations.some(variable => ts.isIdentifier(variable.name) && variable.name.text === exported)) return file;
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === exported) return file;
  }
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const target = moduleFile(file, statement.moduleSpecifier.text);
    if (!target) continue;
    const clause = statement.exportClause;
    if (!clause) {
      const found = declaringFile(target, exported, depth + 1);
      if (found) return found;
    } else if (ts.isNamedExports(clause)) {
      const element = clause.elements.find(candidate => candidate.name.text === exported);
      if (element) return declaringFile(target, (element.propertyName ?? element.name).text, depth + 1);
    }
  }
  return undefined;
}

function moduleFile(fromFile: string, specifier: string): string | undefined {
  if (specifier.startsWith('.')) {
    const resolved = resolveSatelliteModule(fromFile, specifier);
    return existsSync(resolved) ? resolved : undefined;
  }
  return resolvePackageModule(fromFile, specifier);
}

/**
 * A satellite module declaration in `source`: `satelliteModule.forHub(...)(name, options, (sat) => ...)`.
 * Returns the setup's satellite parameter and the module's `requires`.
 */
function satelliteModuleDeclaration(source: ts.SourceFile): { readonly alias: string; readonly requires: readonly string[]; readonly node: ts.Node } | undefined {
  let found: { alias: string; requires: string[]; node: ts.Node } | undefined;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(node) && ts.isCallExpression(node.expression) && ts.isPropertyAccessExpression(node.expression.expression)
      && node.expression.expression.name.text === 'forHub') {
      const setup = node.arguments[2];
      const parameter = setup && (ts.isArrowFunction(setup) || ts.isFunctionExpression(setup)) ? setup.parameters[0] : undefined;
      const requires: string[] = [];
      const [requirements] = node.expression.arguments;
      if (requirements && ts.isObjectLiteralExpression(requirements)) {
        for (const property of requirements.properties) {
          if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'requires' && ts.isArrayLiteralExpression(property.initializer)) {
            for (const element of property.initializer.elements) if (ts.isStringLiteralLike(element)) requires.push(element.text);
          }
        }
      }
      if (parameter && ts.isIdentifier(parameter.name)) found = { alias: parameter.name.text, requires, node };
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** `Token.named('<literal>')` (or `ns.Token.named(...)`) on an imported token: its import and qualifier. */
function qualifiedToken(expression: ts.Expression, imports: ReadonlyMap<string, ImportBinding>): Omit<SatelliteProviderCall, 'member' | 'handler' | 'site' | 'file' | 'line'> | undefined {
  if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression) || expression.expression.name.text !== 'named') return undefined;
  const [qualifier] = expression.arguments;
  if (!qualifier || !ts.isStringLiteralLike(qualifier)) return undefined;
  const target = expression.expression.expression;
  let token: SatelliteProviderCall['token'] | undefined;
  if (ts.isIdentifier(target)) {
    const binding = imports.get(target.text);
    if (binding && binding.imported !== '*') token = { module: binding.module, export: binding.imported };
  } else if (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression)) {
    const binding = imports.get(target.expression.text);
    if (binding?.imported === '*') token = { module: binding.module, export: target.name.text };
  }
  return token ? { token, qualifier: qualifier.text } : undefined;
}

function outermostFunction(node: ts.Node): ts.SignatureDeclaration | undefined {
  let outer: ts.SignatureDeclaration | undefined;
  for (let fn = enclosingFunction(node); fn; fn = enclosingFunction(fn)) outer = fn;
  return outer;
}

export interface AnalyzeSatelliteOptions {
  /** Absolute path of `satellites/<name>/satellite.ts`. */
  readonly entry: string;
  /** Root that diagnostics are reported relative to (the hub project). */
  readonly root: string;
}

/** Reads one satellite statically. Diagnostics are returned, not thrown. */
export function analyzeApplicationSatellite(options: AnalyzeSatelliteOptions): SatelliteSourceAnalysis {
  const entry = resolve(options.entry);
  const directory = dirname(entry);
  const diagnostics: SatelliteDiagnostic[] = [];
  const collector: Collector = {
    analysisRoot: options.root,
    diagnostic(code, message, node) {
      diagnostics.push(Object.freeze({ code, message, ...(node ? site(collector, node) : {}) }));
    },
  };
  const entrySource = parse(entry);
  const entryImports = importBindings(entrySource);
  const declaration = findSatelliteDeclaration(entrySource, entryImports, collector);
  const files = satelliteFiles(directory);
  if (!files.includes(entry)) files.unshift(entry);
  const name = declaration?.name ?? relative(dirname(directory), directory);
  const hubUses: SatelliteHubUse[] = [];
  const providerCalls: SatelliteProviderCall[] = [];
  const emitted = new Map<string, { readonly node: ts.Identifier; readonly source: ts.SourceFile }>();
  let usesMe = false;
  const moduleFiles: string[] = [];
  const requires = new Set<string>();
  const pending = [...files];

  // Included modules append their files; the array iterator reaches them too.
  for (const file of pending) {
    const source = file === entry ? entrySource : parse(file);
    const imports = file === entry ? entryImports : importBindings(source);
    const satelliteNames = new Set<string>();
    if (file === entry && declaration) satelliteNames.add(declaration.exportName);
    // A satellite module: its setup's parameter is the including satellite.
    const satelliteModule = satelliteModuleDeclaration(source);
    if (satelliteModule) {
      satelliteNames.add(satelliteModule.alias);
      for (const required of satelliteModule.requires) requires.add(required);
    }
    const isModuleFile = !inside(directory, file);
    for (const [local, binding] of imports) {
      if (binding.module === entry && declaration && binding.imported === declaration.exportName) satelliteNames.add(local);
      if (declaration && binding.module === declaration.membersModule && !(file === entry && local === declaration.hubNamespace)) {
        collector.diagnostic('SATELLITE_HUB_ESCAPES', `${relative(options.root, file)} imports the hub members module directly; reach the hub through ${declaration.exportName}.hub or context.hub.`, source);
      }
    }
    const contextsUsingHub = new Set<ts.SignatureDeclaration>();
    const hubAliases = new Set<string>();
    ts.forEachChild(source, function aliases(node) {
      if (ts.isBindingElement(node) && ts.isIdentifier(node.name)
        && ((node.propertyName && ts.isIdentifier(node.propertyName) && node.propertyName.text === 'hub') || (!node.propertyName && node.name.text === 'hub'))) hubAliases.add(node.name.text);
      ts.forEachChild(node, aliases);
    });
    const passedContexts: { readonly fn: ts.SignatureDeclaration; readonly node: ts.Identifier }[] = [];
    // `const printer = Token.named('n')`: calls through the const are the token's calls.
    const qualifiedConsts = new Map<string, NonNullable<ReturnType<typeof qualifiedToken>>>();
    ts.forEachChild(source, function consts(node) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isVariableDeclarationList(node.parent) && (node.parent.flags & ts.NodeFlags.Const) !== 0) {
        const qualified = qualifiedToken(node.initializer, imports);
        if (qualified) qualifiedConsts.set(node.name.text, qualified);
      }
      ts.forEachChild(node, consts);
    });

    const visit = (node: ts.Node): void => {
      if (declaration && file === entry && ts.isIdentifier(node) && node.text === declaration.hubNamespace && node !== declaration.hubArgument
        && !ts.isNamespaceImport(node.parent) && !inTypePosition(node) && isReference(node) && !isDestructuredHub(node)) {
        collector.diagnostic('SATELLITE_HUB_ESCAPES', `the hub members module is passed only to satellite(...); use ${declaration.exportName}.hub instead.`, node);
      }
      // `<base>.hub` where base is the satellite or a handler context; or a destructured `hub`.
      let hubNode: ts.Expression | undefined;
      let base: 'satellite' | 'context' | undefined;
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'hub' && ts.isIdentifier(node.expression)) {
        if (satelliteNames.has(node.expression.text)) base = 'satellite';
        else if (parameterOwner(node.expression)) base = 'context';
        if (base) hubNode = node;
        if (base === 'context') {
          const owner = parameterOwner(node.expression);
          if (owner) contextsUsingHub.add(owner);
        }
      } else if (ts.isIdentifier(node) && !ts.isBindingElement(node.parent) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
        && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && hubAliases.has(node.text) && isDestructuredHub(node)) {
        base = 'context';
        hubNode = node;
      }
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'me' && ts.isIdentifier(node.expression) && (satelliteNames.has(node.expression.text) || parameterOwner(node.expression))) usesMe = true;
      if (hubNode && base === 'context' && isModuleFile) {
        collector.diagnostic('SATELLITE_MODULE_CONTEXT_HUB', `a satellite module reaches the hub through its satellite (${[...satelliteNames][0] ?? 'sat'}.hub.Member), not context.hub: module code is used as published, not rewritten.`, hubNode);
        hubNode = undefined;
      }
      if (hubNode && base) recordHubUse(hubNode, base);
      // `sat.include(module)` or `sat.include(factory(...))`: read a satellite module from outside the directory like the satellite's own files.
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'include'
        && ts.isIdentifier(node.expression.expression) && satelliteNames.has(node.expression.expression.text)) {
        const [argument] = node.arguments;
        const callee = argument && ts.isCallExpression(argument) ? argument.expression : argument;
        const binding = callee && ts.isIdentifier(callee) ? imports.get(callee.text) : undefined;
        if (binding && binding.imported !== '*' && binding.imported !== 'default') {
          const start = moduleFile(file, binding.module) ?? (binding.module.startsWith('/') && existsSync(binding.module) ? binding.module : undefined);
          const declared = start ? declaringFile(start, binding.imported) : undefined;
          if (!declared) {
            collector.diagnostic('SATELLITE_MODULE_UNRESOLVED', `${binding.module} (${binding.imported}) can't be read, so its hub uses can't join the grant.`, node);
          } else if (!pending.includes(declared)) {
            if (!satelliteModuleDeclaration(parse(declared))) {
              collector.diagnostic('SATELLITE_MODULE_UNRESOLVED', `${binding.imported} from ${binding.module} isn't a satellite module (satelliteModule.forHub(...)(name, options, setup)).`, node);
            } else {
              pending.push(declared);
              if (!inside(directory, declared)) moduleFiles.push(declared);
            }
          }
        }
      }

      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const holder = node.expression.expression;
        const qualified = qualifiedToken(holder, imports) ?? (ts.isIdentifier(holder) ? qualifiedConsts.get(holder.text) : undefined);
        if (qualified) {
          const handler = outermostFunction(node);
          providerCalls.push(Object.freeze({
            ...qualified, member: node.expression.name.text,
            handler: `${relative(options.root, file)}:${handler ? handler.getStart() : 'module'}`,
            site: applicationStaticCallSite(node.arguments[1]), ...site(collector, node),
          }));
        }
      }
      if (ts.isCallExpression(node)) {
        const callee = calleeName(node);
        if (callee === 'emit' && node.arguments[0] && ts.isIdentifier(node.arguments[0])) emitted.set(node.arguments[0].text, { node: node.arguments[0], source });
        if (callee === 'operation') {
          for (const argument of node.arguments) {
            if (!ts.isObjectLiteralExpression(argument)) continue;
            for (const property of argument.properties) {
              if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'events' && ts.isArrayLiteralExpression(property.initializer)) {
                for (const element of property.initializer.elements) if (ts.isIdentifier(element)) emitted.set(element.text, { node: element, source });
              }
            }
          }
        }
        for (const argument of node.arguments) {
          if (!ts.isIdentifier(argument)) continue;
          const owner = parameterOwner(argument);
          if (owner) passedContexts.push({ fn: owner, node: argument });
        }
      }
      ts.forEachChild(node, visit);
    };

    const recordHubUse = (hubNode: ts.Expression, base: 'satellite' | 'context') => {
      const outer = unwrap(hubNode);
      const parent = outer.parent;
      if (ts.isElementAccessExpression(parent) && parent.expression === outer) {
        collector.diagnostic('SATELLITE_DYNAMIC_HUB_ACCESS', 'hub members must be reached by static member access (hub.Member), so the inferred grant is complete.', parent);
        return;
      }
      if (!ts.isPropertyAccessExpression(parent) || parent.expression !== outer) {
        collector.diagnostic('SATELLITE_HUB_ESCAPES', 'the hub object can only be used as hub.Member; passing it on would hide what the satellite reaches.', outer);
        return;
      }
      const member = parent.name.text;
      const access = unwrap(parent);
      const holder = access.parent;
      const at = site(collector, parent);
      if (ts.isCallExpression(holder) && holder.expression === access) {
        if (base === 'context') {
          const handler = enclosingFunction(parent);
          const call = handler?.parent;
          if (handler && call && ts.isCallExpression(call) && ['operation', 'beforeCommit'].includes(calleeName(call) ?? '') && call.arguments.at(-1) === handler) {
            collector.diagnostic('SATELLITE_HUB_CALL_IN_TRANSACTION', `hub member ${member} is called inside an operation's transaction; call the hub before the operation, never while a local transaction is open.`, parent);
          }
        }
        hubUses.push(Object.freeze({ member, use: 'call', ...at }));
        return;
      }
      if (base === 'satellite' && ts.isCallExpression(holder) && holder.arguments[0] === access
        && ts.isPropertyAccessExpression(holder.expression) && holder.expression.name.text === 'mirror'
        && ts.isIdentifier(holder.expression.expression) && satelliteNames.has(holder.expression.expression.text)) {
        let mirrorScope: 'shared' | 'workspace' | 'site' | undefined;
        const second = holder.arguments[1];
        if (second && ts.isObjectLiteralExpression(second)) {
          for (const property of second.properties) {
            if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'scope' && ts.isStringLiteral(property.initializer)) {
              const scopeValue = property.initializer.text;
              if (scopeValue === 'shared' || scopeValue === 'workspace' || scopeValue === 'site') mirrorScope = scopeValue;
            }
          }
        }
        const satelliteName = declaration?.name ?? 'satellite';
        hubUses.push(Object.freeze({
          member,
          use: 'mirror',
          subscription: `${satelliteName}.mirror.${member}`,
          ...(mirrorScope ? { mirrorScope } : {}),
          ...at,
        }));
        return;
      }
      if (ts.isPropertyAccessExpression(holder) && holder.expression === access && ['onEvent', 'where'].includes(holder.name.text)) {
        if (base === 'context') {
          collector.diagnostic('SATELLITE_HUB_ESCAPES', `pulled subscriptions are declarations: write ${declaration?.exportName ?? '<satellite>'}.hub.${member}.onEvent(...) at module level.`, holder);
          return;
        }
        let chain: ts.Node = holder;
        let onEvent: ts.CallExpression | undefined;
        let where: ts.CallExpression | undefined;
        while (chain.parent) {
          const call = chain.parent;
          if (!ts.isCallExpression(call) || call.expression !== chain) break;
          if (ts.isPropertyAccessExpression(chain) && chain.name.text === 'onEvent') { onEvent = call; break; }
          if (ts.isPropertyAccessExpression(chain) && chain.name.text === 'where') where = call;
          const next = call.parent;
          if (!next || !ts.isPropertyAccessExpression(next) || next.expression !== call) break;
          chain = next;
        }
        const handler = onEvent ? functionName(onEvent.arguments.at(-1), holder.getSourceFile()) : undefined;
        if (!onEvent || !handler) {
          collector.diagnostic('SATELLITE_SUBSCRIPTION_HANDLER_UNNAMED', `the subscription on hub member ${member} needs onEvent(options?, function name(...) {...}): a named handler gives it a stable id.`, holder);
          return;
        }
        const predicate = where ? pulledPredicate(where.arguments[0], holder.getSourceFile()) : undefined;
        if (predicate && 'reason' in predicate) {
          collector.diagnostic('SATELLITE_PREDICATE_INVALID', predicate.reason, where);
          return;
        }
        hubUses.push(Object.freeze({ member, use: 'pull', subscription: `${name}.${handler}`, ...(predicate ? { predicate: predicate.source } : {}), ...at }));
        return;
      }
      if (ts.isPropertyAssignment(holder) && holder.initializer === access && ts.isObjectLiteralExpression(holder.parent)) {
        const mixed = holder.parent.properties.some(property => !ts.isPropertyAssignment(property) || !isSatelliteHubHandle(property.initializer));
        if (mixed || base === 'context') {
          collector.diagnostic('SATELLITE_HUB_ESCAPES', 'hub handles may be passed only in a plain record that holds nothing but hub handles.', holder.parent);
          return;
        }
        hubUses.push(Object.freeze({ member, use: 'handle', ...at }));
        return;
      }
      collector.diagnostic('SATELLITE_HUB_ESCAPES', `hub member ${member} is used in a way the analysis can't follow; call it, pull it, or pass it in a plain record of hub handles.`, parent);
    };

    const isSatelliteHubHandle = (expression: ts.Expression): boolean => {
      let current = expression;
      while (ts.isNonNullExpression(current) || ts.isParenthesizedExpression(current)) current = current.expression;
      return ts.isPropertyAccessExpression(current) && ts.isPropertyAccessExpression(current.expression) && current.expression.name.text === 'hub'
        && ts.isIdentifier(current.expression.expression) && satelliteNames.has(current.expression.expression.text);
    };

    visit(source);
    for (const passed of passedContexts) {
      if (contextsUsingHub.has(passed.fn) && passed.fn.parameters.some(parameter => ts.isIdentifier(parameter.name) && parameter.name.text === passed.node.text)) {
        collector.diagnostic('SATELLITE_HUB_ESCAPES', `${passed.node.text} reaches the hub and is passed to a function the analysis can't see; destructure what the callee needs instead.`, passed.node);
      }
    }
  }

  const subscriptions = new Map<string, SatelliteHubUse>();
  for (const use of hubUses) {
    if (use.use !== 'pull' || !use.subscription) continue;
    const previous = subscriptions.get(use.subscription);
    if (previous) diagnostics.push({ code: 'SATELLITE_SUBSCRIPTION_ID_CONFLICT', message: `two pulled subscriptions have id ${use.subscription} (${previous.file}:${previous.line}); name their handlers differently.`, file: use.file, line: use.line });
    else subscriptions.set(use.subscription, use);
  }

  const { relayed, localEvents } = classifyEmits(emitted, { directory, membersModule: declaration?.membersModule, collector, files });
  moduleFiles.sort();
  return Object.freeze({
    name,
    directory,
    entry,
    satelliteExport: declaration?.exportName ?? '',
    membersModule: declaration?.membersModule ?? '',
    role: declaration?.role ?? { export: '', module: '' },
    scope: declaration?.scope ?? {},
    files,
    moduleFiles: Object.freeze(moduleFiles),
    requires: Object.freeze([...requires].sort()),
    hubUses: Object.freeze(hubUses.sort((a, b) => a.member.localeCompare(b.member) || a.use.localeCompare(b.use) || a.file.localeCompare(b.file) || a.line - b.line)),
    relayed: Object.freeze(relayed),
    localEvents: Object.freeze(localEvents),
    usesMe,
    providerCalls: Object.freeze(providerCalls),
    diagnostics: Object.freeze(diagnostics),
  });
}

interface SatelliteDeclaration {
  readonly exportName: string;
  readonly name: string;
  readonly hubNamespace: string;
  readonly hubArgument: ts.Identifier;
  readonly membersModule: string;
  readonly role: { readonly export: string; readonly module: string };
  readonly scope: Readonly<Record<string, string>>;
}

function findSatelliteDeclaration(source: ts.SourceFile, imports: ReadonlyMap<string, ImportBinding>, collector: Collector): SatelliteDeclaration | undefined {
  const satelliteLocal = [...imports].find(([, binding]) => binding.module === '@archimancy/archimancy' && binding.imported === 'satellite')?.[0];
  if (!satelliteLocal) {
    collector.diagnostic('SATELLITE_DECLARATION_INVALID', `${source.fileName} must import satellite from @archimancy/archimancy and export one satellite(...) declaration.`);
    return undefined;
  }
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const variable of statement.declarationList.declarations) {
      const call = variable.initializer;
      if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || call.expression.text !== satelliteLocal || !ts.isIdentifier(variable.name)) continue;
      const [hubArgument, nameArgument, optionsArgument] = call.arguments;
      const hubBinding = hubArgument && ts.isIdentifier(hubArgument) ? imports.get(hubArgument.text) : undefined;
      if (!hubArgument || !ts.isIdentifier(hubArgument) || hubBinding?.imported !== '*') {
        collector.diagnostic('SATELLITE_DECLARATION_INVALID', 'the first argument of satellite(...) must be the hub members module, imported as a namespace (import * as hub from ...).', call);
        return undefined;
      }
      if (!nameArgument || !ts.isStringLiteralLike(nameArgument)) {
        collector.diagnostic('SATELLITE_DECLARATION_INVALID', 'the satellite name must be a string literal.', call);
        return undefined;
      }
      if (!optionsArgument || !ts.isObjectLiteralExpression(optionsArgument)) {
        collector.diagnostic('SATELLITE_DECLARATION_INVALID', 'satellite(...) options must be an object literal with role and scope.', call);
        return undefined;
      }
      let role: SatelliteDeclaration['role'] | undefined;
      const scope: Record<string, string> = {};
      for (const property of optionsArgument.properties) {
        const key = property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ? property.name.text : undefined;
        if (key === 'role') {
          const value = ts.isPropertyAssignment(property) ? property.initializer : ts.isShorthandPropertyAssignment(property) ? property.name : undefined;
          const binding = value && ts.isIdentifier(value) ? imports.get(value.text) : undefined;
          if (!binding || binding.imported === '*' || binding.imported === 'default') {
            collector.diagnostic('SATELLITE_DECLARATION_INVALID', 'role must be a hub role imported by name from the hub module that declares it.', property);
            return undefined;
          }
          role = { export: binding.imported, module: binding.module };
        } else if (key === 'scope' && ts.isPropertyAssignment(property) && ts.isObjectLiteralExpression(property.initializer)) {
          for (const entry of property.initializer.properties) {
            if (ts.isPropertyAssignment(entry) && ts.isIdentifier(entry.name) && ts.isStringLiteralLike(entry.initializer)) scope[entry.name.text] = entry.initializer.text;
            else collector.diagnostic('SATELLITE_DECLARATION_INVALID', 'scope maps workspace and store to hub trusted-context keys as string literals.', entry);
          }
        } else {
          collector.diagnostic('SATELLITE_DECLARATION_INVALID', `satellite(...) options accept role and scope${key ? `, not ${key}` : ''}.`, property);
        }
      }
      if (!role) {
        collector.diagnostic('SATELLITE_DECLARATION_INVALID', 'satellite(...) needs the hub role its operators hold.', call);
        return undefined;
      }
      return { exportName: variable.name.text, name: nameArgument.text, hubNamespace: hubArgument.text, hubArgument, membersModule: hubBinding.module, role, scope };
    }
  }
  collector.diagnostic('SATELLITE_DECLARATION_INVALID', `${relative(collector.analysisRoot, source.fileName)} must export one satellite(...) declaration (export const name = satellite(hub, 'name', { role })).`);
  return undefined;
}

const eventIdPattern = /^(?<name>.+)\.(?<version>v\d+)$/u;

function classifyEmits(
  emitted: ReadonlyMap<string, { readonly node: ts.Identifier; readonly source: ts.SourceFile }>,
  context: { readonly directory: string; readonly membersModule: string | undefined; readonly collector: Collector; readonly files: readonly string[] },
): { relayed: SatelliteRelayedContract[]; localEvents: string[] } {
  const relayed = new Map<string, SatelliteRelayedContract>();
  const localEvents = new Set<string>();
  for (const [local, { node, source }] of emitted) {
    const binding = importBindings(source).get(local);
    if (!binding) {
      const id = eventIdIn(source, local);
      if (id) localEvents.add(id);
      continue;
    }
    if (binding.imported === '*' || binding.imported === 'default' || !binding.module.startsWith('/')) continue;
    const contracts = binding.module;
    const declared = eventIdIn(parse(contracts), binding.imported);
    if (!declared) continue;
    if (inside(context.directory, contracts)) { localEvents.add(declared); continue; }
    const problem = contractsModuleProblem(contracts, context);
    if (problem) {
      context.collector.diagnostic('SATELLITE_CONTRACTS_MODULE_INVALID', `relayed event ${declared} is declared in ${relative(context.collector.analysisRoot, contracts)}, which ${problem}. `
        + 'A contracts module holds event(...) and type(...) only, so both the satellite and the hub handlers can import it without a cycle.', node);
      continue;
    }
    const match = eventIdPattern.exec(declared);
    relayed.set(declared, Object.freeze({
      export: binding.imported, module: contracts, eventId: declared,
      name: match?.groups?.name ?? declared, version: match?.groups?.version ?? 'v1',
    }));
  }
  return { relayed: [...relayed.values()].sort((a, b) => a.eventId.localeCompare(b.eventId)), localEvents: [...localEvents].sort() };
}

function eventIdIn(source: ts.SourceFile, exportName: string): string | undefined {
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const variable of statement.declarationList.declarations) {
      if (!ts.isIdentifier(variable.name) || variable.name.text !== exportName || !variable.initializer || !ts.isCallExpression(variable.initializer)) continue;
      const [id] = variable.initializer.arguments;
      if (calleeName(variable.initializer) === 'event' && id && ts.isStringLiteralLike(id)) return id.text;
    }
  }
  return undefined;
}

/** A contracts module may not reach the hub members module or the satellite, directly or through local imports. */
function contractsModuleProblem(module: string, context: { readonly directory: string; readonly membersModule: string | undefined }): string | undefined {
  const seen = new Set<string>();
  const pending = [module];
  while (pending.length > 0 && seen.size < 64) {
    const current = pending.pop();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    if (current === context.membersModule) return current === module ? 'is the hub members module' : 'imports the hub members module';
    if (inside(context.directory, current)) return 'imports the satellite';
    if (!current.startsWith('/') || !existsSync(current)) continue;
    for (const binding of importBindings(parse(current)).values()) pending.push(binding.module);
    for (const statement of parse(current).statements) {
      if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) pending.push(resolveSatelliteModule(current, statement.moduleSpecifier.text));
    }
  }
  return undefined;
}

/** `satellites/<name>/satellite.ts` under the hub project root, sorted by name. */
export function discoverApplicationSatelliteEntries(root: string): string[] {
  const directory = join(root, 'satellites');
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join(directory, entry.name, 'satellite.ts'))
    .filter(entry => existsSync(entry))
    .sort();
}
