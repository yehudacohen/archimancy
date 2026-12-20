import type { ApplicationTaskHandlerNode } from '@archimancy/core';
import ts from 'typescript';
import { formatActionableCompilerDiagnostic, sourceSpanFromTsNode } from '../diagnostics/actionable-diagnostic.js';

export function validateWorkflowExecutionBinding(
  handlerId: string,
  alias: string,
  binding: NonNullable<ApplicationTaskHandlerNode['operations']>[number]['authority']['binding'] | undefined,
): void {
  if (!binding) return;
  const sourceFile = ts.createSourceFile(
    `${handlerId}.${alias}.binding.ts`,
    `const __archimancyProjection = (${binding.projectionSource});`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const declaration = sourceFile.statements[0];
  const initializer = declaration && ts.isVariableStatement(declaration)
    ? declaration.declarationList.declarations[0]?.initializer
    : undefined;
  const expression = initializer && ts.isParenthesizedExpression(initializer)
    ? initializer.expression
    : initializer;
  if (!expression || (!ts.isArrowFunction(expression) && !ts.isFunctionExpression(expression))) {
    throw new Error(formatActionableCompilerDiagnostic({
      summary: `Workflow task ${handlerId} operation ${alias} execution binding must be one serializable projection function.`,
      location: expression ? sourceSpanFromTsNode(sourceFile, expression) : undefined,
      expression: expression?.getText(sourceFile) ?? binding.projectionSource,
      reason: `Expected an arrow function or function expression, but received ${expression ? (ts.SyntaxKind[expression.kind] ?? 'an unsupported expression') : 'no expression'}.`,
      hint: 'Provide a pure single-parameter arrow function returning an object literal with the bound keys.',
      example: `(input) => ({ ${[...binding.boundKeys].sort().map((k) => `${k}: input.${k}`).join(', ')} })`,
    }));
  }
  const parameter = expression.parameters[0];
  if (expression.parameters.length !== 1 || !parameter || !ts.isIdentifier(parameter.name)) {
    throw new Error(formatActionableCompilerDiagnostic({
      summary: `Workflow task ${handlerId} operation ${alias} execution binding must declare exactly one source parameter.`,
      location: sourceSpanFromTsNode(sourceFile, expression),
      expression: expression.getText(sourceFile),
      reason: expression.parameters.length !== 1
        ? `Received ${expression.parameters.length} parameters instead of 1 identifier parameter.`
        : 'Destructured or complex parameter patterns prevent static key-derivation proof.',
      hint: 'Use a single plain identifier parameter (for example `(input) => ({ ... })`).',
      example: `(input) => ({ ${[...binding.boundKeys].sort().map((k) => `${k}: input.${k}`).join(', ')} })`,
    }));
  }
  const sourceName = parameter.name.text;
  if (ts.isBlock(expression.body)) {
    throw new Error(formatActionableCompilerDiagnostic({
      summary: `Workflow task ${handlerId} operation ${alias} execution binding must use an expression body so its complete returned key set is statically provable.`,
      location: sourceSpanFromTsNode(sourceFile, expression.body),
      expression: expression.body.getText(sourceFile),
      reason: 'Block bodies `{ ... }` can contain statements, mutations, or early returns that prevent proving the exact returned key set.',
      hint: `Replace the block body with a parenthesized object-literal expression derived directly from \`${sourceName}\`.`,
      example: `(${sourceName}) => ({ ${[...binding.boundKeys].sort().map((k) => `${k}: ${sourceName}.${k}`).join(', ')} })`,
    }));
  }
  const returned = executionBindingObjectBranches(expression.body);
  if (returned.length === 0) {
    throw new Error(formatActionableCompilerDiagnostic({
      summary: `Workflow task ${handlerId} operation ${alias} execution binding does not return a statically provable object.`,
      location: sourceSpanFromTsNode(sourceFile, expression.body),
      expression: expression.body.getText(sourceFile),
      reason: `Static analysis expects an object literal (or ternary selecting between object literals), but found ${ts.SyntaxKind[expression.body.kind] ?? 'an unsupported expression'}.`,
      hint: `Return an explicit object literal containing every bound key derived from \`${sourceName}\`.`,
      example: `(${sourceName}) => ({ ${[...binding.boundKeys].sort().map((k) => `${k}: ${sourceName}.${k}`).join(', ')} })`,
    }));
  }
  const expected = [...binding.boundKeys].sort();
  for (const branch of returned) {
    const keys = executionBindingObjectKeys(branch, sourceFile, handlerId, alias);
    if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
      const missing = expected.filter((key) => !keys.includes(key));
      const unexpected = keys.filter((key) => !expected.includes(key));
      const diffParts = [
        ...(missing.length > 0 ? [`missing: [${missing.join(', ')}]`] : []),
        ...(unexpected.length > 0 ? [`unexpected: [${unexpected.join(', ')}]`] : []),
      ];
      throw new Error(formatActionableCompilerDiagnostic({
        summary: `Workflow task ${handlerId} operation ${alias} execution binding must return exactly ${expected.join(', ')} on every branch; received ${keys.join(', ')}.`,
        location: sourceSpanFromTsNode(sourceFile, branch),
        expression: branch.getText(sourceFile),
        reason: `Returned object keys do not match the declared bound keys (${diffParts.join('; ')}).`,
        hint: `Include every required bound key (${expected.join(', ')}) and remove extra keys on every returned branch.`,
        example: `(${sourceName}) => ({ ${expected.map((k) => `${k}: ${sourceName}.${k}`).join(', ')} })`,
      }));
    }
    for (const property of branch.properties) {
      if (ts.isPropertyAssignment(property)) assertPureExecutionBindingValue(property.initializer, sourceFile, sourceName, handlerId, alias);
      else if (ts.isShorthandPropertyAssignment(property) && property.name.text !== sourceName) {
        throw new Error(formatActionableCompilerDiagnostic({
          summary: `Workflow task ${handlerId} operation ${alias} execution binding shorthand ${property.name.text} is not derived from its source parameter.`,
          location: sourceSpanFromTsNode(sourceFile, property),
          expression: property.getText(sourceFile),
          reason: `Shorthand property \`${property.name.text}\` references an outer or undeclared identifier rather than \`${sourceName}\`.`,
          hint: `Derive the property explicitly from \`${sourceName}\` as \`${property.name.text}: ${sourceName}.${property.name.text}\`.`,
        }));
      }
    }
  }
}

function executionBindingObjectBranches(expression: ts.Expression): readonly ts.ObjectLiteralExpression[] {
  if (ts.isParenthesizedExpression(expression)) return executionBindingObjectBranches(expression.expression);
  if (ts.isObjectLiteralExpression(expression)) return [expression];
  if (ts.isConditionalExpression(expression)) {
    return [
      ...executionBindingObjectBranches(expression.whenTrue),
      ...executionBindingObjectBranches(expression.whenFalse),
    ];
  }
  return [];
}

function executionBindingObjectKeys(
  value: ts.ObjectLiteralExpression,
  sourceFile: ts.SourceFile,
  handlerId: string,
  alias: string,
): readonly string[] {
  const keys = value.properties.map((property) => {
    if (ts.isSpreadAssignment(property)
      || !('name' in property)
      || !property.name
      || ts.isComputedPropertyName(property.name)
      || (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property))) {
      const construct = ts.isSpreadAssignment(property)
        ? 'object spread (`...`)'
        : 'name' in property && property.name && ts.isComputedPropertyName(property.name)
          ? 'computed property key (`[expr]`)'
          : ts.isMethodDeclaration(property)
            ? 'method shorthand'
            : 'getter/setter accessor';
      throw new Error(formatActionableCompilerDiagnostic({
        summary: `Workflow task ${handlerId} operation ${alias} execution binding cannot use spreads, computed keys, methods, or accessors.`,
        location: sourceSpanFromTsNode(sourceFile, property),
        expression: property.getText(sourceFile),
        reason: `Found ${construct}, which hides the statically provable key set of the returned binding object.`,
        hint: 'List each bound key explicitly as a static `key: source.field` property assignment.',
      }));
    }
    return ts.isIdentifier(property.name) || ts.isStringLiteral(property.name) || ts.isNumericLiteral(property.name)
      ? property.name.text
      : undefined;
  });
  const normalized: string[] = [];
  for (const key of keys) {
    if (key === undefined) {
      throw new Error(`Workflow task ${handlerId} operation ${alias} execution binding contains an unsupported property name.`);
    }
    normalized.push(key);
  }
  if (new Set(normalized).size !== normalized.length) {
    throw new Error(`Workflow task ${handlerId} operation ${alias} execution binding contains duplicate keys.`);
  }
  return normalized.sort();
}

function assertPureExecutionBindingValue(
  expression: ts.Expression,
  sourceFile: ts.SourceFile,
  sourceName: string,
  handlerId: string,
  alias: string,
): void {
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)
      || ts.isNewExpression(node)
      || ts.isAwaitExpression(node)
      || ts.isYieldExpression(node)
      || ts.isDeleteExpression(node)
      || ts.isPostfixUnaryExpression(node)
      || (ts.isPrefixUnaryExpression(node)
        && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken))
      || (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
        && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)) {
      const construct = ts.isCallExpression(node)
        ? 'function call'
        : ts.isNewExpression(node)
          ? '`new` expression'
          : ts.isAwaitExpression(node)
            ? '`await` expression'
            : ts.isYieldExpression(node)
              ? '`yield` expression'
              : ts.isDeleteExpression(node)
                ? '`delete` expression'
                : 'mutating assignment/update expression';
      throw new Error(formatActionableCompilerDiagnostic({
        summary: `Workflow task ${handlerId} operation ${alias} execution binding must be deterministic and side-effect free.`,
        location: sourceSpanFromTsNode(sourceFile, node),
        expression: node.getText(sourceFile),
        reason: `Static analysis rejected a ${construct} inside the execution binding because helper calls and mutations cannot be proven pure across worker boundaries.`,
        hint: `Replace it with pure property access, literals, or conditional expressions derived directly from \`${sourceName}\`.`,
      }));
    }
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const isPropertyName = (ts.isPropertyAccessExpression(parent) && parent.name === node)
        || (ts.isPropertyAssignment(parent) && parent.name === node)
        || (ts.isShorthandPropertyAssignment(parent) && parent.name === node);
      if (!isPropertyName && node.text !== sourceName && node.text !== 'undefined') {
        throw new Error(formatActionableCompilerDiagnostic({
          summary: `Workflow task ${handlerId} operation ${alias} execution binding references undeclared identifier ${node.text}; inline a source-derived expression.`,
          location: sourceSpanFromTsNode(sourceFile, node),
          expression: node.getText(sourceFile),
          reason: `Identifier \`${node.text}\` is outside the binding parameter \`${sourceName}\`, so its value cannot be verified deterministically in the workflow worker.`,
          hint: `Derive the value from \`${sourceName}\` (for example \`${sourceName}.${node.text}\`) or inline a literal constant.`,
        }));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(expression);
}
