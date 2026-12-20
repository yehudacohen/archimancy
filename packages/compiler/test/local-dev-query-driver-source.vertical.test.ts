// Syntax-only validation of the actual generated neutral parent driver bytes.
// No imports of those bytes, Node child, file I/O, probe, signal or provider call.
import ts from 'typescript';
import { expect, it } from 'vitest';
import { localDevQueryParentDriverSource } from './fixtures/local-dev-query-parent-driver.js';

it('produces parseable ESM for a maintained compiler URL, including spaces and quoted path characters', () => {
  for (const url of ['file:///private/tmp/compiler/dist/index.js', 'file:///private/tmp/compiler%20with%20spaces/dist/index.js',
    'file:///private/tmp/neutral%27quoted/dist/index.js']) {
    const source = localDevQueryParentDriverSource(url);
    const parsed = ts.createSourceFile('parent.mjs', source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
    const diagnostics: unknown = Reflect.get(parsed, 'parseDiagnostics');
    expect(diagnostics).toEqual([]);
    // Parse the actual string token's value: receipts terminate with LF, not a
    // literal backslash-n that would make retained JSON unreadable by the gate.
    const values: string[] = [];
    const visit = (node: ts.Node) => { if (ts.isStringLiteral(node)) values.push(node.text); ts.forEachChild(node, visit); };
    visit(parsed); expect(values).toContain('\n');
  }
});
