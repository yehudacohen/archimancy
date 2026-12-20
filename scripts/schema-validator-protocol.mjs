// Maintainer-only source fingerprint. No runtime loader, artifact authority or
// application setting is added. Only the literal's own data bytes are masked.
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const protocolSource = 'packages/sdk/src/schema-runtime.ts';
const roots = [protocolSource, 'packages/archimancy/src/application-query-runtime.ts'];
const aliases = new Map([['@archimancy/sdk/schema-runtime', protocolSource]]);
const prefix = 'archimancy.jsonSchemaCallable/v4+sha256:';
const fail = code => { throw new Error(code); };

function protocolLiteral(source) {
  const module = ts.createSourceFile(protocolSource, source, ts.ScriptTarget.Latest, true);
  const matches = module.statements.filter(ts.isVariableStatement).flatMap(statement =>
    statement.declarationList.declarations.filter(declaration => ts.isIdentifier(declaration.name)
      && declaration.name.text === 'jsonSchemaCallableValidationProtocol').map(declaration => ({ statement, declaration })));
  if (matches.length !== 1) return fail('SCHEMA_VALIDATOR_PROTOCOL_LITERAL_INVALID');
  const { statement, declaration } = matches[0], initializer = declaration.initializer;
  if (!(statement.declarationList.flags & ts.NodeFlags.Const)
    || !statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
    || !initializer || !ts.isAsExpression(initializer) || !ts.isStringLiteral(initializer.expression)
    || !ts.isTypeReferenceNode(initializer.type) || !ts.isIdentifier(initializer.type.typeName)
    || initializer.type.typeName.text !== 'const') return fail('SCHEMA_VALIDATOR_PROTOCOL_LITERAL_INVALID');
  const literal = initializer.expression;
  return { marker: literal.text, start: literal.getStart(module), end: literal.end };
}

function runtimeSpecifiers(module) {
  const specifiers = [];
  for (const statement of module.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause, bindings = clause?.namedBindings;
      const runtime = !clause || !clause.isTypeOnly && (clause.name || bindings && (ts.isNamespaceImport(bindings)
        || bindings.elements.some(element => !element.isTypeOnly)));
      if (runtime) specifiers.push(statement.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && !statement.isTypeOnly) {
      const clause = statement.exportClause;
      if (!clause || !ts.isNamedExports(clause) || clause.elements.some(element => !element.isTypeOnly)) {
        if (!ts.isStringLiteral(statement.moduleSpecifier)) return fail('SCHEMA_VALIDATOR_PROTOCOL_IMPORT_UNACCOUNTED');
        specifiers.push(statement.moduleSpecifier.text);
      }
    }
  }
  const visit = node => {
    if (ts.isImportEqualsDeclaration(node) || ts.isCallExpression(node)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      fail('SCHEMA_VALIDATOR_PROTOCOL_DYNAMIC_IMPORT_UNACCOUNTED');
    }
    ts.forEachChild(node, visit);
  };
  visit(module);
  return specifiers;
}

/** Source-only observer. root is a maintainer/test repository, never app input. */
export async function schemaValidatorProtocolIdentity(root = repositoryRoot, sourceInputs) {
  const pending = [...roots], files = new Map(); let literal;
  while (pending.length) {
    const path = pending.pop();
    if (files.has(path)) continue;
    const absolute = resolve(root, path), local = relative(root, absolute);
    if (isAbsolute(local) || local === '..' || local.startsWith('../') || !path.startsWith('packages/')) {
      return fail('SCHEMA_VALIDATOR_PROTOCOL_SOURCE_OUTSIDE_ROOT');
    }
    const bytes = sourceInputs ? sourceInputs.bytes(absolute) : await readFile(absolute), source = bytes.toString('utf8');
    const module = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    let normalized = bytes;
    if (path === protocolSource) {
      literal = protocolLiteral(source);
      normalized = Buffer.from(source.slice(0, literal.start) + '"__ARCHIMANCY_SCHEMA_VALIDATION_PROTOCOL__"' + source.slice(literal.end));
    }
    files.set(path, { path, sha256: createHash('sha256').update(normalized).digest('hex'),
      mode: path === protocolSource ? 'protocol-literal-masked' : 'exact-bytes' });
    for (const specifier of runtimeSpecifiers(module)) {
      if (aliases.has(specifier)) { pending.push(aliases.get(specifier)); continue; }
      if (!specifier.startsWith('./') && !specifier.startsWith('../')) return fail('SCHEMA_VALIDATOR_PROTOCOL_IMPORT_UNACCOUNTED');
      const dependency = relative(root, resolve(dirname(absolute), specifier.replace(/\.js$/u, '.ts'))).replaceAll('\\', '/');
      if (!dependency.endsWith('.ts')) return fail('SCHEMA_VALIDATOR_PROTOCOL_IMPORT_UNACCOUNTED');
      pending.push(dependency);
    }
  }
  if (!literal) return fail('SCHEMA_VALIDATOR_PROTOCOL_LITERAL_INVALID');
  const inputs = [...files.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const canonical = 'archimancy.schemaValidatorSource/v1\n' + inputs.map(file => file.path + '\0' + file.sha256 + '\n').join('');
  const digest = createHash('sha256').update(canonical).digest('hex');
  return { marker: prefix + digest, observedMarker: literal.marker, digest, inputs };
}

export async function assertSchemaValidatorProtocol(root = repositoryRoot, sourceInputs) {
  const identity = await schemaValidatorProtocolIdentity(root, sourceInputs);
  if (identity.marker !== identity.observedMarker) fail('SCHEMA_VALIDATOR_PROTOCOL_SOURCE_STALE: run node scripts/schema-validator-protocol.mjs --write to change the protocol fingerprint; do not refresh test pins.');
  return identity;
}

/** Explicit maintainer write: refreshing the fingerprint changes the runtime marker. */
export async function updateSchemaValidatorProtocol(root = repositoryRoot) {
  const identity = await schemaValidatorProtocolIdentity(root), path = resolve(root, protocolSource);
  const source = await readFile(path, 'utf8'), literal = protocolLiteral(source);
  await writeFile(path, source.slice(0, literal.start) + JSON.stringify(identity.marker) + source.slice(literal.end));
  return assertSchemaValidatorProtocol(root);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some(argument => !['--check', '--write'].includes(argument)) || new Set(args).size !== args.length || args.length > 1) {
    fail('SCHEMA_VALIDATOR_PROTOCOL_ARGUMENT_INVALID');
  }
  if (args.includes('--write')) {
    await updateSchemaValidatorProtocol();
  }
  const identity = await assertSchemaValidatorProtocol();
  console.log(JSON.stringify({ marker: identity.marker, inputs: identity.inputs }));
}
