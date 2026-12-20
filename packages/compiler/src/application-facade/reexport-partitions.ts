import ts from 'typescript';

type ExportReference = { readonly local: string } | { readonly from: string; readonly name: string };
interface ModuleExports {
  readonly imports: ReadonlyMap<string, { readonly from: string; readonly name: string }>;
  readonly named: ReadonlyMap<string, ExportReference>;
  readonly stars: readonly string[];
}
export interface ApplicationFacadeReexportPartition {
  readonly file: string;
  readonly exports: readonly { readonly name: string; readonly facadeName: string }[];
}

/** Build metadata only. A syntax relationship never grants operation or
 * execution authority: candidates are intersected with the selected facade's
 * already-published entrypoint names. No module or emitted code is evaluated.
 * Loader/resolver are the adapter's normal source I/O and resolution, not an
 * application-supplied runtime or alternate graph discovery. */
export async function applicationFacadeReexportPartitions(input: {
  readonly entrypoint: string;
  readonly publishedBindings: readonly { readonly name: string; readonly facadeName: string }[];
  readonly readSource: (file: string) => Promise<string | undefined>;
  readonly resolveSource: (specifier: string, importer: string) => Promise<string | undefined>;
}): Promise<readonly ApplicationFacadeReexportPartition[]> {
  const modules = new Map<string, ModuleExports>();
  const resolutions = new Map<string, string | undefined>();
  let sourceBytes = 0;
  const key = (file: string, name: string) => JSON.stringify([file, name]);
  const resolve = async (specifier: string, importer: string) => {
    const id = key(importer, specifier);
    if (resolutions.has(id)) return resolutions.get(id);
    const file = await input.resolveSource(specifier, importer);
    resolutions.set(id, file);
    return file;
  };
  async function load(file: string, depth: number): Promise<void> {
    if (modules.has(file)) return;
    if (depth > 32 || modules.size >= 128) throw Error('APPLICATION_FACADE_REEXPORT_GRAPH_CAPACITY');
    const source = await input.readSource(file);
    if (source === undefined) return;
    const bytes = Buffer.byteLength(source);
    sourceBytes += bytes;
    if (bytes > 1_048_576 || sourceBytes > 8_388_608) throw Error('APPLICATION_FACADE_REEXPORT_SOURCE_CAPACITY');
    const parsed = parseModule(source, file);
    modules.set(file, parsed); // cycles never evaluate or recursively reload a module
    const specifiers = new Set(parsed.stars);
    for (const reference of parsed.named.values()) {
      if ('from' in reference) specifiers.add(reference.from);
      else {
        const imported = parsed.imports.get(reference.local);
        if (imported) specifiers.add(imported.from);
      }
    }
    for (const specifier of specifiers) {
      const dependency = await resolve(specifier, file);
      if (dependency !== undefined) await load(dependency, depth + 1);
    }
  }
  await load(input.entrypoint, 0);
  const ambiguous = Symbol('ambiguous-export');
  type Origin = string | typeof ambiguous | undefined;
  function origin(file: string, name: string, seen: ReadonlySet<string>): Origin {
    const pair = key(file, name);
    if (seen.has(pair)) return undefined;
    const module = modules.get(file);
    if (!module) return undefined;
    const next = new Set(seen); next.add(pair);
    const follow = (from: string, importedName: string) => {
      const target = resolutions.get(key(file, from));
      return target === undefined ? undefined : origin(target, importedName, next);
    };
    const named = module.named.get(name);
    if (named) {
      if ('from' in named) return follow(named.from, named.name);
      const imported = module.imports.get(named.local);
      return imported ? follow(imported.from, imported.name) : key(file, named.local);
    }
    if (name === 'default') return undefined; // export * never forwards default
    let found: Origin;
    for (const from of module.stars) {
      const candidate = follow(from, name);
      if (candidate === ambiguous || (candidate !== undefined && found !== undefined && candidate !== found)) return ambiguous;
      if (candidate !== undefined) found = candidate;
    }
    return found;
  }
  const published = new Map<string, string>();
  for (const binding of [...input.publishedBindings].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    const source = origin(input.entrypoint, binding.name, new Set());
    if (typeof source === 'string' && !published.has(source)) published.set(source, binding.facadeName);
  }
  const candidates = new Set([...modules.values()].flatMap(module => [...module.named.keys()]));
  const result: ApplicationFacadeReexportPartition[] = [];
  for (const file of modules.keys()) {
    if (file === input.entrypoint) continue;
    const exports: { name: string; facadeName: string }[] = [];
    for (const name of [...candidates].sort()) {
      if (name === 'default') continue;
      const source = origin(file, name, new Set());
      const facadeName = typeof source === 'string' ? published.get(source) : undefined;
      if (facadeName !== undefined) exports.push({ name, facadeName });
    }
    if (exports.length > 0) result.push({ file, exports });
  }
  return result;
}

function parseModule(source: string, file: string): ModuleExports {
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') || file.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const imports = new Map<string, { from: string; name: string }>();
  const named = new Map<string, ExportReference>();
  const stars: string[] = [];
  function localNames(name: ts.BindingName): readonly string[] {
    if (ts.isIdentifier(name)) return [name.text];
    return name.elements.flatMap(element => ts.isOmittedExpression(element) ? [] : localNames(element.name));
  }
  for (const node of parsed.statements) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)
      && node.importClause && !node.importClause.isTypeOnly) {
      const from = node.moduleSpecifier.text, clause = node.importClause;
      if (clause.name) imports.set(clause.name.text, { from, name: 'default' });
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) if (!element.isTypeOnly) {
          imports.set(element.name.text, { from, name: element.propertyName?.text ?? element.name.text });
        }
      }
      continue;
    }
    if (ts.isExportDeclaration(node) && !node.isTypeOnly) {
      const from = node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined;
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        for (const element of node.exportClause.elements) if (!element.isTypeOnly) {
          const name = element.propertyName?.text ?? element.name.text;
          named.set(element.name.text, from === undefined ? { local: name } : { from, name });
        }
      } else if (!node.exportClause && from !== undefined) stars.push(from);
      // Namespace reexports are objects, not flattened operation handles.
      continue;
    }
    if (ts.isExportAssignment(node) && !node.isExportEquals) {
      named.set('default', { local: ts.isIdentifier(node.expression) ? node.expression.text : '*default*' });
      continue;
    }
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    if (!modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const isDefault = modifiers.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        for (const name of localNames(declaration.name)) named.set(name, { local: name });
      }
    } else if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isEnumDeclaration(node)) {
      const name = node.name?.text ?? '*default*';
      named.set(isDefault ? 'default' : name, { local: name });
    }
  }
  return { imports, named, stars };
}
