import { readFileSync } from 'node:fs';
import { dirname, relative, sep } from 'node:path';
import type { Plugin } from 'esbuild';
import ts from 'typescript';
import type { SatelliteSourceAnalysis } from './analysis.js';
import { isDestructuredHubReference, isHandlerParameter, resolveSatelliteModule } from './analysis.js';

/**
 * The satellite build's source transform (design 01, 3.3). It rewrites only
 * what reaches the hub, so the bundle carries the generated stubs and never
 * the hub's members module or its role module:
 *
 * - `import * as hub from '<members>'` becomes the generated stubs object;
 * - the role import becomes a reference by name;
 * - `context.hub` (and a destructured `hub`) becomes the stubs object;
 * - `context.me` becomes the install identity from `@archimancy/runtime-satellite/hub`.
 *
 * Pass 1 has already refused every shape this transform doesn't handle.
 */

const hubLocal = '__archimancySatelliteHub';
const meLocal = '__archimancySatelliteMe';

interface Edit { readonly start: number; readonly end: number; readonly text: string }

function specifier(fromFile: string, target: string): string {
  const path = relative(dirname(fromFile), target).split(sep).join('/');
  return path.startsWith('.') ? path : `./${path}`;
}

/** Rewrites one satellite source file. `stubsModule` is the absolute path of the generated stubs module. */
export function transformSatelliteSource(file: string, contents: string, analysis: SatelliteSourceAnalysis, stubsModule: string): string {
  const source = ts.createSourceFile(file, contents, ts.ScriptTarget.ES2022, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const edits: Edit[] = [];
  let needsHub = false;
  let needsMe = false;
  const prelude: string[] = [];

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || !statement.importClause || statement.importClause.isTypeOnly) continue;
    const module = resolveSatelliteModule(file, statement.moduleSpecifier.text);
    const { namedBindings, name } = statement.importClause;
    if (file === analysis.entry && module === analysis.membersModule && namedBindings && ts.isNamespaceImport(namedBindings)) {
      edits.push({ start: statement.getStart(), end: statement.getEnd(), text: `import ${namedBindings.name.text} from ${JSON.stringify(specifier(file, stubsModule))};` });
      continue;
    }
    if (module === analysis.role.module && namedBindings && ts.isNamedImports(namedBindings)) {
      const role = namedBindings.elements.find(element => (element.propertyName ?? element.name).text === analysis.role.export);
      if (!role) continue;
      prelude.push(`const ${role.name.text} = Object.freeze({ kind: 'applicationSatelliteHubRole', export: ${JSON.stringify(analysis.role.export)} });`);
      const kept = namedBindings.elements.filter(element => element !== role).map(element => element.getText());
      const clause = [name?.text, kept.length > 0 ? `{ ${kept.join(', ')} }` : undefined].filter(Boolean).join(', ');
      edits.push({ start: statement.getStart(), end: statement.getEnd(), text: clause ? `import ${clause} from ${statement.moduleSpecifier.getText()};` : '' });
    }
  }

  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && isHandlerParameter(node.expression)) {
      if (node.name.text === 'hub') {
        edits.push({ start: node.getStart(), end: node.getEnd(), text: hubLocal });
        needsHub = true;
        return;
      }
      if (node.name.text === 'me') {
        edits.push({ start: node.getStart(), end: node.getEnd(), text: `${meLocal}()` });
        needsMe = true;
        return;
      }
    }
    if (ts.isIdentifier(node) && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node && isDestructuredHubReference(node)) {
      edits.push({ start: node.getStart(), end: node.getEnd(), text: hubLocal });
      needsHub = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  if (needsHub) prelude.unshift(`import ${hubLocal} from ${JSON.stringify(specifier(file, stubsModule))};`);
  if (needsMe) prelude.unshift(`import { satelliteMe as ${meLocal} } from '@archimancy/runtime-satellite/hub';`);
  let output = contents;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) output = `${output.slice(0, edit.start)}${edit.text}${output.slice(edit.end)}`;
  return prelude.length > 0 ? `${prelude.join('\n')}\n${output}` : output;
}

/** Applies the transform to every file of the satellite's directory while esbuild bundles it. */
export function satelliteSourcePlugin(analysis: SatelliteSourceAnalysis, stubsModule: string, instrument: (file: string, source: string) => string = (_file, source) => source): Plugin {
  const files = new Set(analysis.files);
  return {
    name: 'archimancy-satellite-source',
    setup(build) {
      build.onLoad({ filter: /\.(m?ts|tsx)$/ }, (args) => {
        if (!files.has(args.path)) return undefined;
        // The runtime's callbacks are instrumented as transformed, so the source they carry is the source that runs.
        const contents = instrument(args.path, transformSatelliteSource(args.path, readFileSync(args.path, 'utf8'), analysis, stubsModule));
        return { contents, loader: args.path.endsWith('x') ? 'tsx' : 'ts', resolveDir: dirname(args.path) };
      });
    },
  };
}
