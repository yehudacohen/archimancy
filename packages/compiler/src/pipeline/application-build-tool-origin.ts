import ts from 'typescript';
import { pathToFileURL } from 'node:url';

/**
 * Discovery/host-composition only: preserve this package-owned authoring
 * facade's module origin when its source is bundled into detached output.
 * The caller selects the fixed facade through its normal source resolver.
 * This is a Source transform, not a runtime resolver or a module-read grant.
 */
export function preserveApplicationBuildToolOrigin(source: string, sourceFile: string): string {
  const file = ts.createSourceFile(sourceFile, source, ts.ScriptTarget.Latest, true);
  let changed = false;
  const transformed = ts.transform(file, [context => {
    const visit: ts.Visitor = node => {
      const argument = ts.isCallExpression(node) ? node.arguments[0] : undefined;
      if (ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === 1
        && argument !== undefined && ts.isStringLiteral(argument) && argument.text === '@archimancy/archimancy'
        && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'resolve'
        && !node.expression.questionDotToken
        && ts.isMetaProperty(node.expression.expression)
        && node.expression.expression.keywordToken === ts.SyntaxKind.ImportKeyword) {
        changed = true;
        return context.factory.createStringLiteral(pathToFileURL(sourceFile).href);
      }
      return ts.visitEachChild(node, visit, context);
    };
    return root => ts.visitEachChild(root, visit, context);
  }]);
  try {
    const output = transformed.transformed[0];
    if (!output) throw new Error('APPLICATION_BUILD_TOOL_ORIGIN_TRANSFORM_INVALID');
    return changed ? ts.createPrinter().printFile(output) : source;
  } finally { transformed.dispose(); }
}
