// typecast-file-boundary: Package manifests and compiler source are repository
// inputs; this generator validates their relevant fields before inventorying
// the public contract surface.
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import ts from 'typescript';
import {
  assertPublicPublicationExcludesPrivatePackages,
  publicPackageDirectories,
  publicPackageManifestPaths,
} from './publishable-packages.mjs';
import { parseDiagnosticPackageScope, diagnosticSourceWithinScope, assertDiagnosticPrefixScope } from './public-diagnostic-scope.mjs';
import { classifyEnvironmentVariables, environmentVariableUsage, optionRoot, type EnvironmentVariableAudience } from './public-environment-variables.js';

interface PackageManifest {
  readonly name?: string;
  readonly version?: string;
  readonly private?: boolean;
  readonly description?: string;
  readonly bin?: string | Readonly<Record<string, string>>;
  readonly exports?: Readonly<Record<string, string | {
    readonly types?: string;
    readonly import?: string;
    readonly default?: string;
  }>>;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

interface ResolvedEntrypoint {
  readonly name: string;
  readonly source: string;
}

type PublicContractMaturity =
  | 'stable-1.0-candidate'
  | 'beta'
  | 'preview'
  | 'experimental'
  | 'deprecated'
  | 'internal';
type PublicContractCompatibility =
  | 'authoring'
  | 'artifact'
  | 'runtime'
  | 'generated-source'
  | 'provider'
  | 'lifecycle';
type PublicContractStability =
  | 'stable'
  | 'additive'
  | 'informational'
  | 'experimental'
  | 'opaque';

interface PublicContractDispositionGroup {
  readonly id: string;
  readonly owner: string;
  readonly maturity: PublicContractMaturity;
  readonly compatibility: readonly PublicContractCompatibility[];
  readonly stability: PublicContractStability;
  readonly evidence: readonly string[];
  readonly packages: readonly string[];
}

interface PublicContractDispositionManifest {
  readonly schemaVersion: 1;
  readonly release: '0.1.0';
  readonly status: 'candidate-review-ready' | 'frozen';
  readonly documentation: string;
  readonly overrides?: readonly PublicContractOverride[];
  readonly groups: readonly PublicContractDispositionGroup[];
}

interface PublicContractOverride {
  readonly id: string;
  readonly package: string;
  readonly entrypoints: readonly string[];
  /** Exact exported symbols. Prefer this for reviewed umbrella-root APIs. */
  readonly symbols?: readonly string[];
  readonly symbolPrefixes?: readonly string[];
  readonly maturity: PublicContractMaturity;
  readonly stability: PublicContractStability;
  readonly owner: string;
  readonly evidence: readonly string[];
  readonly reason: string;
}

const root = resolve(new URL('..', import.meta.url).pathname);
const outputPath = resolve(root, 'docs/v0.9-public-contract.json');
const diagnosticRegistryPath = resolve(
  root,
  'packages/compiler/src/diagnostics/public-diagnostic-registry.ts',
);
// Each code's reference entry lives on the page of the package that owns it.
const diagnosticReferenceUrl = 'https://archimancy.com/reference/diagnostics/';
const packageCatalog = await readFile(resolve(root, 'docs/packages.md'), 'utf8');
const dispositionManifest = JSON.parse(
  await readFile(resolve(root, 'docs/v0.9-public-contract-dispositions.json'), 'utf8'),
) as PublicContractDispositionManifest;
if (
  dispositionManifest.schemaVersion !== 1
  || dispositionManifest.release !== '0.1.0'
  || !['candidate-review-ready', 'frozen'].includes(dispositionManifest.status)
) {
  throw new Error('PUBLIC_CONTRACT_DISPOSITION_IDENTITY_INVALID');
}
await assertPublicPublicationExcludesPrivatePackages(publicPackageDirectories, { root });
const manifests = await Promise.all(publicPackageManifestPaths.map(async (manifestPath) => {
  const manifest = JSON.parse(await readFile(resolve(root, manifestPath), 'utf8')) as PackageManifest;
  if (manifest.private === true) {
    throw new Error(`PUBLIC_CONTRACT_PRIVATE_PACKAGE_FORBIDDEN:${manifestPath}`);
  }
  if (!manifest.name?.startsWith('@archimancy/') && manifest.name !== 'create-archimancy') {
    throw new Error(`${manifestPath} does not identify an Archimancy public package.`);
  }
  if (!manifest.version || !manifest.description?.trim() || (!manifest.exports && !manifest.bin)) {
    throw new Error(`${manifestPath} lacks version, description, or a public export/command required by the public inventory.`);
  }
  const directory = dirname(manifestPath);
  const entrypoints = await resolveEntrypoints(directory, manifest.exports ?? {});
  return { manifestPath, directory, manifest, entrypoints };
}));

const compilerOptions = readCompilerOptions();
const sourcePaths = [...new Set(manifests.flatMap(({ entrypoints }) => entrypoints.map(({ source }) => resolve(root, source))))];
const diagnosticsOnly = process.argv.includes('--diagnostics-only');
if (process.argv.includes('--diagnostic-package') && !diagnosticsOnly) throw new Error('PUBLIC_DIAGNOSTIC_PACKAGE_SCOPE_INVALID');
const program = diagnosticsOnly ? undefined : ts.createProgram(sourcePaths, compilerOptions);
const packageByDirectory = new Map(manifests.map(({ directory, manifest }) => [directory, manifest.name as string]));
const dispositionByPackage = packageDispositions(
  dispositionManifest,
  manifests.map(({ manifest }) => manifest.name as string),
);
const contractOverrides = validateContractOverrides(
  dispositionManifest.overrides ?? [],
  manifests.map(({ manifest }) => manifest.name as string),
);

// Diagnostic-only updates do not require allocating the workspace type checker.
// They reuse the same reachable source program and owner/disposition collector;
// other inventory fields remain unchanged and still require the full CI check.
if (process.argv.includes('--diagnostics-only')) {
  const previous: unknown = JSON.parse(await readFile(outputPath, 'utf8'));
  if (!previous || typeof previous !== 'object' || Array.isArray(previous)
    || Reflect.get(previous, 'schemaVersion') !== 1 || Reflect.get(previous, 'release') !== '0.1.0') {
    throw new Error('PUBLIC_CONTRACT_INVENTORY_INVALID');
  }
  const prefixIndex = process.argv.indexOf('--diagnostic-prefix');
  const prefix = prefixIndex < 0 ? undefined : process.argv[prefixIndex + 1];
  if (prefixIndex >= 0 && (prefix === undefined || !/^[A-Z][A-Z0-9_]{0,127}$/u.test(prefix))) throw new Error('PUBLIC_DIAGNOSTIC_PREFIX_INVALID');
  const scopedDirectory = parseDiagnosticPackageScope(process.argv, diagnosticsOnly, prefix, manifests);
  const collected = [...collectDiagnostics(scopedDirectory)];
  const oldDiagnostics: unknown = Reflect.get(previous, 'diagnostics');
  if (!Array.isArray(oldDiagnostics) || oldDiagnostics.some(value => !value || typeof value !== 'object' || typeof Reflect.get(value, 'code') !== 'string')) throw new Error('PUBLIC_DIAGNOSTIC_INVENTORY_INVALID');
  if (scopedDirectory !== undefined) assertDiagnosticPrefixScope(oldDiagnostics, prefix, scopedDirectory);
  // A package-scoped family update is partial. Full mode remains authoritative.
  // A named-family update preserves unrelated generated records. Full mode
  // remains required to qualify the complete inventory at its release gate.
  const diagnostics = (prefix === undefined ? collected : [
    ...oldDiagnostics.filter(value => !String(Reflect.get(value, 'code')).startsWith(prefix)),
    ...collected.filter(value => value.code.startsWith(prefix)),
  ]).sort((left, right) => left.code.localeCompare(right.code));
  const updated = { ...previous, diagnostics };
  const files = [
    { path: outputPath, text: `${JSON.stringify(updated, null, 2)}\n` },
    { path: diagnosticRegistryPath, text: renderDiagnosticRegistry(diagnostics) },
  ];
  for (const file of files) {
    if (process.argv.includes('--write')) await writeFile(file.path, file.text, 'utf8');
    else if (await readFile(file.path, 'utf8') !== file.text) {
      throw new Error('PUBLIC_DIAGNOSTIC_INVENTORY_DIRTY: run the diagnostic-only generator and commit the result.');
    }
  }
  console.log(JSON.stringify({ diagnostics: diagnostics.length, scope: 'diagnostics-only; exports/CLI/environment inventory unchanged', ...(prefix === undefined ? {} : { prefix }) }));
  process.exit(0);
}

const packages = manifests
  .map(({ directory, manifest, entrypoints }) => {
    const name = manifest.name as string;
    const disposition = dispositionByPackage.get(name);
    if (!disposition) throw new Error(`PUBLIC_CONTRACT_PACKAGE_UNCLASSIFIED:${name}`);
    const contract = inheritedContract(disposition, dispositionManifest.documentation);
    return {
      name,
      version: manifest.version as string,
      directory,
      description: manifest.description as string,
      contract,
      replacement: { status: 'canonical', aliases: [] as readonly string[] },
      commands: typeof manifest.bin === 'string'
        ? [manifest.name as string]
        : Object.keys(manifest.bin ?? {}).sort(),
      dependencies: [...new Set([
        ...Object.keys(manifest.dependencies ?? {}),
        ...Object.keys(manifest.peerDependencies ?? {}),
      ].filter((dependency) => dependency.startsWith('@archimancy/')))].sort(),
      entrypoints: entrypoints.map(({ name: entrypoint, source }) => {
        const symbols = exportedSymbols(resolve(root, source));
        const overrides = contractOverrides.filter(candidate =>
          candidate.package === name && candidate.entrypoints.includes(entrypoint)
        );
        const entrypointOverride = overrides.find(candidate => !candidate.symbolPrefixes && !candidate.symbols);
        const symbolContracts = symbols.flatMap(symbol => {
          const override = overrides.find(candidate =>
            candidate.symbols?.includes(symbol)
            || candidate.symbolPrefixes?.some(prefix => symbol.startsWith(prefix))
          );
          return override ? [{ name: symbol, contract: explicitOverrideContract(override) }] : [];
        });
        return {
          name: entrypoint,
          source,
          kind: symbols.length === 0 ? 'side-effect' : 'module',
          contract: entrypointOverride
            ? explicitOverrideContract(entrypointOverride)
            : { inherits: `package:${name}` },
          symbols,
          symbolContract: { inherits: `entrypoint:${name}:${entrypoint}` },
          ...(symbolContracts.length > 0 ? { symbolContracts } : {}),
        };
      }),
    };
  })
  .sort((left, right) => left.name.localeCompare(right.name));

for (const override of contractOverrides) {
  const packageContract = packages.find(candidate => candidate.name === override.package);
  const matchedEntrypoints = packageContract?.entrypoints.filter(candidate =>
    override.entrypoints.includes(candidate.name)
  ) ?? [];
  if (matchedEntrypoints.length !== override.entrypoints.length) {
    throw new Error(`PUBLIC_CONTRACT_OVERRIDE_ENTRYPOINT_STALE:${override.id}`);
  }
  for (const prefix of override.symbolPrefixes ?? []) {
    if (!matchedEntrypoints.some(entrypoint => entrypoint.symbols.some(symbol => symbol.startsWith(prefix)))) {
      throw new Error(`PUBLIC_CONTRACT_OVERRIDE_SYMBOL_PREFIX_STALE:${override.id}:${prefix}`);
    }
  }
  for (const symbol of override.symbols ?? []) {
    if (!matchedEntrypoints.some(entrypoint => entrypoint.symbols.includes(symbol))) {
      throw new Error(`PUBLIC_CONTRACT_OVERRIDE_SYMBOL_STALE:${override.id}:${symbol}`);
    }
  }
}

for (const entry of packages) {
  for (const entrypoint of entry.entrypoints) {
    if (entrypoint.name === './internal' || entrypoint.name.startsWith('./internal/')) {
      throw new Error(`PUBLIC_CONTRACT_INTERNAL_ENTRYPOINT_EXPORTED:${entry.name}:${entrypoint.name}`);
    }
  }
  const escaped = entry.name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  if (!new RegExp(`^\\| ${'`'}${escaped}${'`'} \\|`, 'mu').test(packageCatalog)) {
    throw new Error(`docs/packages.md does not document ${entry.name}.`);
  }
}

const diagnostics = [...collectDiagnostics()]
  .sort((left, right) => left.code.localeCompare(right.code));
const cli = collectCliContracts();
const environmentVariables = collectEnvironmentVariableContracts();
const foundation = JSON.parse(await readFile(resolve(root, 'docs/v0.9-foundation.json'), 'utf8')) as {
  readonly contracts?: readonly unknown[];
};

const inventory = {
  schemaVersion: 1,
  release: '0.1.0',
  status: dispositionManifest.status,
  derivation: {
    packages: 'scripts/publishable-packages.mjs + packages/*/package.json',
    entrypoints: 'package export maps',
    symbols: 'TypeScript module exports resolved from entrypoint source',
    diagnostics: 'typed literal diagnostic/error positions in public package source',
    cli: 'Commander command and option declarations in the public CLI source',
    environmentVariables: 'process.env reads reachable from public package source; audience from generated code, Commander options and @environment comments (scripts/public-environment-variables.ts)',
    dispositions: 'docs/v0.9-public-contract-dispositions.json',
    documentation: 'docs/packages.md',
  },
  compatibility: {
    inheritance: 'Every entrypoint inherits its package contract and every exported symbol inherits its entrypoint contract unless a future explicit symbol override is recorded.',
    disposition: 'Every public package is assigned exactly one owner, maturity, compatibility set, stability class, documentation authority, evidence set, and replacement policy. Freezing a candidate requires maintainer approval.',
  },
  packages,
  diagnostics,
  cli,
  environmentVariables,
  contracts: foundation.contracts ?? [],
};

const serialized = `${JSON.stringify(inventory, null, 2)}\n`;
const diagnosticRegistry = renderDiagnosticRegistry(diagnostics);
if (process.argv.includes('--write')) {
  await writeFile(outputPath, serialized, 'utf8');
  await writeFile(diagnosticRegistryPath, diagnosticRegistry, 'utf8');
  console.log(`Wrote ${relative(root, outputPath)} with ${packages.length} packages, ${packages.reduce((count, entry) => count + entry.entrypoints.length, 0)} entrypoints, and ${diagnostics.length} diagnostics.`);
} else {
  const current = await readFile(outputPath, 'utf8').catch(() => '');
  if (current !== serialized) {
    throw new Error('PUBLIC_CONTRACT_INVENTORY_DIRTY: run bun run generate:v09:public-contracts and commit the result.');
  }
  const currentDiagnosticRegistry = await readFile(
    diagnosticRegistryPath,
    'utf8',
  ).catch(() => '');
  if (currentDiagnosticRegistry !== diagnosticRegistry) {
    throw new Error(
      'PUBLIC_DIAGNOSTIC_REGISTRY_DIRTY: run bun run generate:v09:public-contracts and commit the result.',
    );
  }
  console.log(JSON.stringify({
    packages: packages.length,
    entrypoints: packages.reduce((count, entry) => count + entry.entrypoints.length, 0),
    symbols: packages.reduce((count, entry) => count + entry.entrypoints.reduce((sum, item) => sum + item.symbols.length, 0), 0),
    diagnostics: diagnostics.length,
    cliCommands: cli.commands.length,
    cliOptions: cli.options.length,
    environmentVariables: environmentVariables.length,
    status: inventory.status,
  }, null, 2));
}

function packageDispositions(
  manifest: PublicContractDispositionManifest,
  packageNames: readonly string[],
): ReadonlyMap<string, PublicContractDispositionGroup> {
  const known = new Set(packageNames);
  const output = new Map<string, PublicContractDispositionGroup>();
  for (const group of manifest.groups) {
    if (!group.id || !group.owner || group.compatibility.length === 0 || group.evidence.length === 0) {
      throw new Error(`PUBLIC_CONTRACT_DISPOSITION_INCOMPLETE:${group.id || '<empty>'}`);
    }
    for (const name of group.packages) {
      if (!known.has(name)) throw new Error(`PUBLIC_CONTRACT_DISPOSITION_UNKNOWN_PACKAGE:${name}`);
      if (output.has(name)) throw new Error(`PUBLIC_CONTRACT_DISPOSITION_DUPLICATED:${name}`);
      output.set(name, group);
    }
  }
  for (const name of known) {
    if (!output.has(name)) throw new Error(`PUBLIC_CONTRACT_PACKAGE_UNCLASSIFIED:${name}`);
  }
  return output;
}

function validateContractOverrides(
  overrides: readonly PublicContractOverride[],
  packageNames: readonly string[],
): readonly PublicContractOverride[] {
  const knownPackages = new Set(packageNames);
  const ids = new Set<string>();
  for (const override of overrides) {
    if (!override.id || ids.has(override.id)) {
      throw new Error(`PUBLIC_CONTRACT_OVERRIDE_ID_INVALID:${override.id || '<empty>'}`);
    }
    ids.add(override.id);
    if (
      override.maturity === 'internal'
      && (override.symbols === undefined
        || override.entrypoints.some(entrypoint => entrypoint !== '.'))
    ) {
      throw new Error(`PUBLIC_CONTRACT_INTERNAL_ENTRYPOINT_CLASSIFIED:${override.id}`);
    }
    if (!knownPackages.has(override.package)) {
      throw new Error(`PUBLIC_CONTRACT_OVERRIDE_PACKAGE_UNKNOWN:${override.id}:${override.package}`);
    }
    if (
      override.entrypoints.length === 0
      || !override.owner
      || override.evidence.length === 0
      || !override.reason.trim()
      || override.symbols?.some(symbol => !symbol)
      || override.symbolPrefixes?.some(prefix => !prefix)
      || (override.symbols !== undefined && override.symbolPrefixes !== undefined)
    ) {
      throw new Error(`PUBLIC_CONTRACT_OVERRIDE_INCOMPLETE:${override.id}`);
    }
  }
  return overrides;
}

function explicitOverrideContract(override: PublicContractOverride) {
  return {
    override: override.id,
    owner: override.owner,
    maturity: override.maturity,
    stability: override.stability,
    evidence: override.evidence,
    reason: override.reason,
  } as const;
}

function inheritedContract(
  disposition: PublicContractDispositionGroup,
  documentation: string,
) {
  return {
    disposition: disposition.id,
    owner: disposition.owner,
    maturity: disposition.maturity,
    compatibility: [...disposition.compatibility],
    stability: disposition.stability,
    documentation,
    evidence: [...disposition.evidence],
  } as const;
}

function readCompilerOptions(): ts.CompilerOptions {
  const configPath = ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json');
  if (!configPath) throw new Error('Cannot find root tsconfig.json.');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  return ts.parseJsonConfigFileContent(config.config, ts.sys, root).options;
}

async function resolveEntrypoints(
  directory: string,
  exportsMap: NonNullable<PackageManifest['exports']>,
): Promise<readonly ResolvedEntrypoint[]> {
  const output: ResolvedEntrypoint[] = [];
  for (const [name, contract] of Object.entries(exportsMap).sort(([left], [right]) => left.localeCompare(right))) {
    const typesPath = typeof contract === 'string' ? contract : contract.types;
    if (!typesPath?.startsWith('./dist/') || !typesPath.endsWith('.d.ts')) {
      throw new Error(`${directory} export ${name} lacks a conventional public declaration target.`);
    }
    const sourcePattern = `${directory}/src/${typesPath.slice('./dist/'.length, -'.d.ts'.length)}.ts`;
    if (name.includes('*') || sourcePattern.includes('*')) {
      const sourceDirectory = dirname(sourcePattern);
      const basenamePattern = sourcePattern.slice(sourceDirectory.length + 1);
      const [prefix, suffix] = basenamePattern.split('*');
      for (const file of (await readdir(resolve(root, sourceDirectory))).sort()) {
        if (!file.startsWith(prefix ?? '') || !file.endsWith(suffix ?? '')) continue;
        const wildcard = file.slice((prefix ?? '').length, file.length - (suffix ?? '').length);
        output.push({ name: name.replace('*', wildcard), source: `${sourceDirectory}/${file}` });
      }
      continue;
    }
    if (!(await exists(resolve(root, sourcePattern)))) {
      throw new Error(`${directory} export ${name} resolves to missing source ${sourcePattern}.`);
    }
    output.push({ name, source: sourcePattern });
  }
  return output;
}

function exportedSymbols(path: string): readonly string[] {
  if (!program) throw new Error('PUBLIC_CONTRACT_EXPORT_CHECK_UNAVAILABLE');
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(path);
  const module = source && checker.getSymbolAtLocation(source);
  if (!module) throw new Error(`Cannot resolve TypeScript module exports for ${relative(root, path)}.`);
  return checker.getExportsOfModule(module).map(({ name }) => name).sort();
}

/** Diagnostic-only traversal resolves the same package import closure without
 * retaining vendor declaration ASTs or building a TypeScript type checker.
 * Full mode remains the authority for exports/CLI/environment CI checks. */
function* diagnosticSourceFiles(scopedDirectory?: string): Iterable<ts.SourceFile> {
  if (program) { yield* program.getSourceFiles(); return; }
  const pending = [...sourcePaths], visited = new Set<string>();
  while (pending.length) {
    const path = pending.pop(); if (!path || visited.has(path)) continue;
    visited.add(path);
    const relativePath = relative(root, path);
    if (!relativePath.startsWith('packages/') || relativePath.includes('/dist/') || relativePath.includes('/test/') || !diagnosticSourceWithinScope(relativePath, scopedDirectory)) continue;
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const imports: string[] = [];
    const visit = (node: ts.Node): void => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
      else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) imports.push(node.argument.literal.text);
      else if (ts.isCallExpression(node)) {
        const first = node.arguments[0];
        if ((node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
          && node.arguments.length === 1 && first && ts.isStringLiteralLike(first)) imports.push(first.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    for (const specifier of imports) {
      const resolved = ts.resolveModuleName(specifier, path, compilerOptions, ts.sys).resolvedModule?.resolvedFileName;
      if (resolved) pending.push(resolve(resolved));
    }
    yield source;
  }
}

function collectDiagnostics(scopedDirectory?: string): readonly {
  readonly code: string;
  readonly owner: string;
  readonly sources: readonly string[];
  /** The message a site raises with the code, with interpolations shown as `…`; absent when no site has one. */
  readonly message?: string;
  readonly maturity: PublicContractMaturity;
  readonly compatibility: readonly PublicContractCompatibility[];
  readonly stability: PublicContractStability;
  readonly documentation: string;
  readonly evidence: readonly string[];
}[] {
  const sourcesByCode = new Map<string, Set<string>>();
  // The first message in source order (path, then position), so every traversal mode picks the same one.
  const messageByCode = new Map<string, { readonly path: string; readonly position: number; readonly text: string }>();
  for (const source of diagnosticSourceFiles(scopedDirectory)) {
    const path = relative(root, source.fileName);
    if (
      !path.startsWith('packages/')
      || path.includes('/dist/')
      || path.includes('/test/')
      || path === 'packages/compiler/src/diagnostics/public-diagnostic-registry.ts'
    ) continue;
    visit(source, source);
  }
  return [...sourcesByCode.entries()].map(([code, sources]) => {
    const packagesForDiagnostic = [...new Set([...sources].map(packageForSource))]
      .filter((name) => name !== 'unknown');
    const disposition = mostConservativeDisposition(packagesForDiagnostic);
    const owner = packagesForDiagnostic.length === 1 ? `package:${packagesForDiagnostic[0]}` : 'workspace:cross-package';
    const message = messageByCode.get(code)?.text;
    return {
      code,
      owner,
      sources: [...sources].sort(),
      ...(message === undefined ? {} : { message }),
      maturity: disposition.maturity,
      compatibility: ['runtime'] as const,
      stability: disposition.stability,
      documentation: diagnosticDocumentation(code, owner),
      evidence: [...disposition.evidence],
    };
  });

  function visit(node: ts.Node, source: ts.SourceFile): void {
    const path = relative(root, source.fileName);
    const record = (code: string, message: string | undefined): void => {
      const sources = sourcesByCode.get(code) ?? new Set<string>();
      sources.add(path);
      sourcesByCode.set(code, sources);
      const text = message === undefined ? undefined : readableMessage(code, message);
      if (text === undefined) return;
      const position = node.getStart(source);
      const current = messageByCode.get(code);
      if (!current || path < current.path || (path === current.path && position < current.position)) {
        messageByCode.set(code, { path, position, text });
      }
    };
    if (ts.isStringLiteralLike(node) && /^[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+$/u.test(node.text) && isDiagnosticPosition(node)) {
      record(node.text, messageBesideCode(node));
    }
    // An error message that leads with its code: `new Error(`CODE: what happened`)`.
    const messageHead = ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node) ? node.head.text : undefined;
    const leadingCode = messageHead === undefined ? undefined : /^([A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+):/u.exec(messageHead)?.[1];
    if (leadingCode && isErrorMessageArgument(node)) {
      const continued = ts.isBinaryExpression(node.parent) && node.parent.left === node;
      const text = ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) ? staticMessage(node) : undefined;
      record(leadingCode, text === undefined ? undefined : `${text}${continued ? '…' : ''}`);
    }
    ts.forEachChild(node, (child) => visit(child, source));
  }
}

/** The message declared next to a code: `{ code, message }` or `fail(code, message)`. */
function messageBesideCode(node: ts.StringLiteralLike): string | undefined {
  const parent = node.parent;
  if (ts.isPropertyAssignment(parent) && ts.isObjectLiteralExpression(parent.parent)) {
    const message = parent.parent.properties.find((property): property is ts.PropertyAssignment =>
      ts.isPropertyAssignment(property) && propertyName(property.name) === 'message');
    return message ? staticMessage(message.initializer) : undefined;
  }
  if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.[0] === node) {
    return staticMessage(parent.arguments[1]);
  }
  return undefined;
}

/** The text of a string-valued expression, with each interpolated or computed part shown as `…`. */
function staticMessage(node: ts.Expression | undefined): string | undefined {
  if (!node) return undefined;
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span => `…${span.literal.text}`).join('');
  if (ts.isParenthesizedExpression(node)) return staticMessage(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticMessage(node.left);
    const right = staticMessage(node.right);
    return left === undefined && right === undefined ? undefined : `${left ?? '…'}${right ?? '…'}`;
  }
  return undefined;
}

/** A message a reader can use: without the leading code, on one line, and with words besides placeholders. */
function readableMessage(code: string, message: string): string | undefined {
  const text = message
    .replace(new RegExp(`^${code}:?\\s*`, 'u'), '')
    .replace(/\s+/gu, ' ')
    .replace(/…(?:\s*…)+/gu, '…')
    .trim();
  return /[A-Za-z]{3,}/u.test(text.replaceAll('…', ' ')) ? text : undefined;
}

function diagnosticAnchor(code: string): string {
  return `diagnostic-${code.toLowerCase().replaceAll('_', '-')}`;
}

/** The reference page of an owner: its package name, or `cross-package` for a code several packages raise. */
function diagnosticPage(owner: string): string {
  if (owner === 'workspace:cross-package') return 'cross-package';
  const page = /^package:(?:@archimancy\/)?([a-z0-9][a-z0-9-]*)$/u.exec(owner)?.[1];
  if (!page) throw new Error(`PUBLIC_DIAGNOSTIC_OWNER_UNPAGED:${owner}`);
  return page;
}

function diagnosticDocumentation(code: string, owner: string): string {
  return `${diagnosticReferenceUrl}${diagnosticPage(owner)}/#${diagnosticAnchor(code)}`;
}

function renderDiagnosticRegistry(
  diagnostics: readonly {
    readonly code: string;
    readonly owner: string;
    readonly sources: readonly string[];
    readonly documentation: string;
  }[],
): string {
  const rows = diagnostics
    .map(({ code, owner, sources, documentation }) => {
      const tuple = documentation === diagnosticDocumentation(code, owner)
        ? [code, owner, sources]
        : [code, owner, sources, documentation];
      return `  ${JSON.stringify(tuple)},`;
    })
    .join('\n');
  return `// Generated by scripts/generate-v09-public-contract-inventory.ts.
// Do not edit by hand.
export interface PublicDiagnosticRecord {
  readonly code: string;
  readonly owner: string;
  readonly sources: readonly string[];
  /** The code's entry in the public diagnostics reference. */
  readonly documentation: string;
}

type CompactDiagnosticRow = readonly [
  code: string,
  owner: string,
  sources: readonly string[],
  documentation?: string,
];

const diagnosticReferenceUrl = ${JSON.stringify(diagnosticReferenceUrl)};

/** Each code is documented on the page of the package that owns it. */
function diagnosticDocumentation(code: string, owner: string): string {
  const page = owner === 'workspace:cross-package' ? 'cross-package' : owner.replace(/^package:(?:@archimancy\\/)?/u, '');
  return \`\${diagnosticReferenceUrl}\${page}/#diagnostic-\${code.toLowerCase().replaceAll('_', '-')}\`;
}

const compactDiagnosticRows: readonly CompactDiagnosticRow[] = [
${rows}
];

export const publicDiagnosticRecords: readonly PublicDiagnosticRecord[] = Object.freeze(
  compactDiagnosticRows.map(([code, owner, sources, documentation]) =>
    Object.freeze({
      code,
      owner,
      sources: Object.freeze(sources),
      documentation: documentation ?? diagnosticDocumentation(code, owner),
    }),
  ),
);
`;
}

function collectCliContracts(): {
  readonly commands: readonly {
    readonly name: string;
    readonly source: string;
    readonly contract: ReturnType<typeof inheritedContract>;
  }[];
  readonly options: readonly {
    readonly flags: string;
    readonly required: boolean;
    /** The command the option is declared on; the inventory is keyed by symbol, not by source line. */
    readonly command?: string;
    readonly source: string;
    readonly contract: ReturnType<typeof inheritedContract>;
  }[];
} {
  const disposition = dispositionByPackage.get('@archimancy/cli');
  if (!disposition) throw new Error('PUBLIC_CONTRACT_PACKAGE_UNCLASSIFIED:@archimancy/cli');
  const contract = inheritedContract(disposition, dispositionManifest.documentation);
  const commands = new Map<string, { name: string; source: string; contract: typeof contract }>();
  const options = new Map<string, { flags: string; required: boolean; command?: string; source: string; contract: typeof contract }>();
  for (const source of program?.getSourceFiles() ?? []) {
    const path = relative(root, source.fileName);
    if (!path.startsWith('packages/cli/src/') || path.includes('/dist/')) continue;
    visit(source, source, path);
  }
  return {
    commands: [...commands.values()].sort((left, right) => left.name.localeCompare(right.name) || left.source.localeCompare(right.source)),
    options: [...options.values()].sort((left, right) => left.flags.localeCompare(right.flags) || left.source.localeCompare(right.source)
      || (left.command ?? '').localeCompare(right.command ?? '')),
  };

  function visit(node: ts.Node, source: ts.SourceFile, path: string): void {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const first = node.arguments[0];
      if (first && ts.isStringLiteralLike(first)) {
        if (method === 'command') {
          commands.set(`${first.text}\0${path}`, { name: first.text, source: path, contract });
        }
        if (method === 'option' || method === 'requiredOption') addOption(node, first.text, method === 'requiredOption', source, path);
      }
      // `.addOption(new Option('--flags', ...))` declares the same option with a builder.
      const builder = method === 'addOption' && first ? optionRoot(first) : undefined;
      if (builder && ts.isNewExpression(builder) && builder.expression.getText(source) === 'Option') {
        const flags = builder.arguments?.[0];
        if (flags && ts.isStringLiteralLike(flags)) addOption(node, flags.text, false, source, path);
      }
    }
    ts.forEachChild(node, (child) => visit(child, source, path));
  }

  function addOption(node: ts.CallExpression, flags: string, required: boolean, source: ts.SourceFile, path: string): void {
    const owners = owningCommands(ts.isPropertyAccessExpression(node.expression) ? node.expression.expression : node.expression, source, new Set());
    for (const command of owners.length > 0 ? owners : [undefined]) {
      options.set(`${flags}\0${path}\0${command ?? ''}`, { flags, required, ...(command ? { command } : {}), source: path, contract });
    }
  }

  /**
   * The `.command('<name>')` calls a chained option belongs to. The chain may pass through a helper that takes the
   * command (`withOptions(program.command('x'))`), a variable that holds it, or a helper parameter, whose owners
   * are the commands passed at each call site.
   */
  function owningCommands(start: ts.Expression, source: ts.SourceFile, seen: Set<ts.Node>): readonly string[] {
    let current: ts.Expression = start;
    while (!seen.has(current)) {
      seen.add(current);
      if (ts.isParenthesizedExpression(current)) { current = current.expression; continue; }
      if (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)) {
        const [name] = current.arguments;
        if (current.expression.name.text === 'command' && name && ts.isStringLiteralLike(name)) return [name.text];
        current = current.expression.expression;
        continue;
      }
      if (ts.isCallExpression(current) && ts.isIdentifier(current.expression) && current.arguments[0]) {
        current = current.arguments[0];
        continue;
      }
      if (ts.isIdentifier(current)) return identifierOwners(current, source, seen);
      return [];
    }
    return [];
  }

  function identifierOwners(identifier: ts.Identifier, source: ts.SourceFile, seen: Set<ts.Node>): readonly string[] {
    const symbol = program?.getTypeChecker().getSymbolAtLocation(identifier);
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return [];
    if (ts.isVariableDeclaration(declaration) && declaration.initializer) {
      return owningCommands(declaration.initializer, declaration.getSourceFile(), seen);
    }
    if (ts.isParameter(declaration) && ts.isFunctionLike(declaration.parent)) {
      const fn = declaration.parent;
      const index = fn.parameters.indexOf(declaration);
      const fnName = ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name) ? fn.parent.name
        : ts.isFunctionDeclaration(fn) && fn.name ? fn.name : undefined;
      const fnSymbol = fnName && program?.getTypeChecker().getSymbolAtLocation(fnName);
      if (!fnSymbol || index < 0) return [];
      const owners = new Set<string>();
      const scan = (candidate: ts.Node): void => {
        if (ts.isCallExpression(candidate) && ts.isIdentifier(candidate.expression)
          && program?.getTypeChecker().getSymbolAtLocation(candidate.expression) === fnSymbol && candidate.arguments[index]) {
          for (const owner of owningCommands(candidate.arguments[index], source, new Set(seen))) owners.add(owner);
        }
        ts.forEachChild(candidate, scan);
      };
      scan(source);
      return [...owners].sort();
    }
    return [];
  }
}

function collectEnvironmentVariableContracts(): readonly {
  readonly name: string;
  readonly audience: EnvironmentVariableAudience;
  readonly description?: string;
  readonly owners: readonly string[];
  /** The packages that read the variable as a user setting. */
  readonly settingOwners: readonly string[];
  readonly sources: readonly string[];
  readonly maturity: PublicContractMaturity;
  readonly compatibility: readonly ['runtime'];
  readonly stability: PublicContractStability;
  readonly documentation: string;
  readonly evidence: readonly string[];
}[] {
  const files = [];
  const checker = program?.getTypeChecker();
  for (const source of program?.getSourceFiles() ?? []) {
    const path = relative(root, source.fileName);
    if (!path.startsWith('packages/') || path.includes('/dist/') || path.includes('/test/')) continue;
    files.push(environmentVariableUsage(source, path, checker));
  }
  const packagesOf = (sources: readonly string[]) => [...new Set(sources.map(packageForSource))]
    .filter((owner) => owner !== 'unknown')
    .sort();
  return classifyEnvironmentVariables(files).map(({ name, audience, description, sources, settingSources }) => {
    const owners = packagesOf(sources);
    const settingOwners = packagesOf(settingSources);
    // A user setting's contract is held by the packages that read it as one.
    const disposition = mostConservativeDisposition(audience === 'user' ? settingOwners : owners);
    return {
      name,
      audience,
      ...(description ? { description } : {}),
      owners,
      settingOwners,
      sources: [...sources],
      maturity: disposition.maturity,
      compatibility: ['runtime'] as const,
      stability: disposition.stability,
      documentation: dispositionManifest.documentation,
      evidence: [...disposition.evidence],
    };
  });
}

function mostConservativeDisposition(
  packageNames: readonly string[],
): PublicContractDispositionGroup {
  const dispositions = packageNames
    .map((name) => dispositionByPackage.get(name))
    .filter((value): value is PublicContractDispositionGroup => value !== undefined);
  if (dispositions.length === 0) {
    throw new Error(`PUBLIC_CONTRACT_OWNER_UNAVAILABLE:${packageNames.join(',') || '<none>'}`);
  }
  const rank: Readonly<Record<PublicContractMaturity, number>> = {
    internal: 0,
    deprecated: 1,
    experimental: 2,
    preview: 3,
    beta: 4,
    'stable-1.0-candidate': 5,
  };
  return [...dispositions].sort((left, right) => rank[left.maturity] - rank[right.maturity] || left.id.localeCompare(right.id))[0] as PublicContractDispositionGroup;
}

function isNonDiagnosticLiteralTypeOwnerName(name: string): boolean {
  return (
    name === 'name'
    || name === 'key'
    || name === 'env'
    || name === 'environment'
    || name === 'environmentName'
    || name === 'connectionEnvironmentName'
    || name === 'secretKey'
    || name === 'variable'
    || name === 'variableName'
    || name === 'header'
    || name === 'headerName'
  );
}

function isNonDiagnosticLiteralType(literalType: ts.LiteralTypeNode): boolean {
  let owner: ts.Node = literalType.parent;
  while (
    ts.isUnionTypeNode(owner)
    || ts.isParenthesizedTypeNode(owner)
    || ts.isArrayTypeNode(owner)
    || ts.isTypeOperatorNode(owner)
  ) {
    owner = owner.parent;
  }
  if (ts.isPropertySignature(owner)) {
    const field = propertyName(owner.name);
    return field !== undefined && isNonDiagnosticLiteralTypeOwnerName(field);
  }
  if (ts.isParameter(owner) && ts.isIdentifier(owner.name)) {
    return isNonDiagnosticLiteralTypeOwnerName(owner.name.text);
  }
  return false;
}

function isDiagnosticPosition(node: ts.StringLiteralLike): boolean {
  const parent = node.parent;
  if (ts.isLiteralTypeNode(parent)) return !isNonDiagnosticLiteralType(parent);
  if (ts.isArrayLiteralExpression(parent)) {
    let owner: ts.Node = parent;
    while (ts.isAsExpression(owner.parent) || ts.isSatisfiesExpression(owner.parent)) owner = owner.parent;
    if (ts.isVariableDeclaration(owner.parent) && ts.isIdentifier(owner.parent.name)
      && /(?:REFUSAL|REPROOF)_CODES$/u.test(owner.parent.name.text)) return true;
  }

  // `{ code: 'CODE' }` and a typed error class's `readonly code = 'CODE'`.
  if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) && parent.initializer === node
    && propertyName(parent.name) === 'code') return true;
  if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.[0] === node) {
    const callee = ts.isCallExpression(parent) ? parent.expression.getText() : parent.expression.getText();
    return /error|diagnostic|fail|reject/iu.test(callee);
  }
  return false;
}

function isErrorMessageArgument(node: ts.Node): boolean {
  // The message may be the left side of a concatenation, a branch of a conditional, or parenthesized.
  let current: ts.Node = node;
  for (;;) {
    const parent: ts.Node = current.parent;
    // A template that opens with the interpolation: `${condition ? 'CODE: ...' : ...}...`.
    if (ts.isTemplateSpan(parent) && ts.isTemplateExpression(parent.parent) && parent.parent.head.text === ''
      && parent.parent.templateSpans[0] === parent) {
      current = parent.parent;
      continue;
    }
    if (ts.isParenthesizedExpression(parent)
      || (ts.isConditionalExpression(parent) && parent.condition !== current)
      || (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken && parent.left === current)) {
      current = parent;
      continue;
    }
    return (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.arguments?.[0] === current
      && /error|diagnostic|fail|reject/iu.test(parent.expression.getText());
  }
}

function propertyName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined;
}

function packageForSource(source: string): string {
  const match = /^(packages\/[^/]+)/u.exec(source);
  return (match?.[1] && packageByDirectory.get(match[1])) ?? 'unknown';
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
