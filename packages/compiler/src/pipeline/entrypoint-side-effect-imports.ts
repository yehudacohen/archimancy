import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import ts from 'typescript';

/** Diagnostic code: an application entrypoint imports a local module only for its registration side effects. */
export const applicationEntrypointSideEffectImportCode = 'APPLICATION_ENTRYPOINT_SIDE_EFFECT_IMPORT';

const sourceModuleExtensions = new Set(['', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);

/**
 * Local modules the entrypoint imports with a bare `import './x'`. Their
 * declarations reach the application graph only because the import runs them,
 * at a position fixed by import order, and nothing names what they add. The
 * entrypoint declares a module by re-exporting what it declares or by
 * `application.include(module)`; asset imports are not modules of the graph.
 */
export function applicationEntrypointSideEffectImports(entrypoint: string, source = readFileSync(entrypoint, 'utf8')): readonly string[] {
  const file = ts.createSourceFile(entrypoint, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  return file.statements.flatMap(statement => {
    if (!ts.isImportDeclaration(statement) || statement.importClause || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
    const specifier = statement.moduleSpecifier.text;
    if (!specifier.startsWith('./') && !specifier.startsWith('../')) return [];
    return sourceModuleExtensions.has(extname(specifier)) ? [specifier] : [];
  });
}

/** The refusal message naming each side-effect import and the declared forms that replace it. */
export function applicationEntrypointSideEffectImportMessage(entrypoint: string, specifiers: readonly string[]): string {
  return `${applicationEntrypointSideEffectImportCode}: ${entrypoint} imports ${specifiers.map(specifier => JSON.stringify(specifier)).join(', ')} only for side effects, so the application graph depends on import order and on a line that names nothing. Declare each module in the entrypoint instead: re-export what it declares (export { ... } from '...') or include it (application.include(module)).`;
}
