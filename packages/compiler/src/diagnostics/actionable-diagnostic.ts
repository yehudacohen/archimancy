import type ts from 'typescript';

export interface ActionableCompilerSourceSpan {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface ActionableCompilerDiagnostic {
  readonly code?: string | undefined;
  readonly summary: string;
  readonly location?: ActionableCompilerSourceSpan | undefined;
  readonly reason: string;
  readonly expression?: string | undefined;
  readonly hint: string;
  readonly example?: string | undefined;
}

/**
 * Formats a compiler error with Rust/TypeScript-grade actionability while
 * keeping the existing summary/code intact on the first line so downstream
 * error-code matchers and test assertions remain 100% backward-compatible.
 */
export function formatActionableCompilerDiagnostic(
  diagnostic: ActionableCompilerDiagnostic,
): string {
  const summary = diagnostic.code && !diagnostic.summary.startsWith(diagnostic.code)
    ? `${diagnostic.code}: ${diagnostic.summary}`
    : diagnostic.summary;
  const lines: string[] = [summary];
  if (diagnostic.location) {
    const col = diagnostic.location.column !== undefined
      ? `:${diagnostic.location.column}`
      : '';
    lines.push(`  at: ${diagnostic.location.file}:${diagnostic.location.line}${col}`);
  }
  const expressionSuffix = diagnostic.expression
    ? ` (expression: \`${compactSnippet(diagnostic.expression)}\`)`
    : '';
  lines.push(`  why: ${diagnostic.reason}${expressionSuffix}`);
  lines.push(`  fix: ${diagnostic.hint}`);
  if (diagnostic.example) {
    lines.push('  example:');
    for (const exampleLine of diagnostic.example.trim().split('\n')) {
      lines.push(`    ${exampleLine}`);
    }
  }
  return lines.join('\n');
}

/** Extracts a 1-based file:line:column span from a TypeScript AST node. */
export function sourceSpanFromTsNode(
  file: ts.SourceFile,
  node: ts.Node,
  sourceFilePath?: string,
): ActionableCompilerSourceSpan {
  const position = file.getLineAndCharacterOfPosition(node.getStart(file));
  return {
    file: sourceFilePath ?? file.fileName,
    line: position.line + 1,
    column: position.character + 1,
  };
}

/** Extracts a 1-based span from an ApplicationGraph node's optional sourceLocation. */
export function sourceSpanFromGraphLocation(
  location: {
    readonly file?: string;
    readonly line?: number;
    readonly column?: number;
  } | undefined,
): ActionableCompilerSourceSpan | undefined {
  if (!location?.file || typeof location.line !== 'number') return undefined;
  return {
    file: location.file,
    line: location.line,
    ...(typeof location.column === 'number' ? { column: location.column } : {}),
  };
}

function compactSnippet(value: string): string {
  const singleLine = value.replace(/\s+/gu, ' ').trim();
  return singleLine.length > 100 ? `${singleLine.slice(0, 97)}...` : singleLine;
}
