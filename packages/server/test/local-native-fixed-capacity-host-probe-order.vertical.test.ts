import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('the maintained selected-capacity issuer invokes its host probe before expensive compilation', async () => {
  const path = new URL('../src/local-native-compiler-issuer.ts', import.meta.url);
  const source = await readFile(path, 'utf8');
  const parsed = ts.createSourceFile(path.pathname, source, ts.ScriptTarget.Latest, true);
  const calls: { name: string; start: number; text: string }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) calls.push({ name: node.expression.getText(parsed), start: node.getStart(parsed), text: node.getText(parsed) });
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  const probes = calls.filter(call => call.name === 'fixedBackingHostPreflight.check');
  const compilers = calls.filter(call => call.name === 'compileApiLocalApplicationRuntime');
  expect(probes).toHaveLength(1); expect(compilers.length).toBeGreaterThan(0);
  for (const compiler of compilers) expect(probes[0]?.start).toBeLessThan(compiler.start);
  expect(probes[0]?.text).toBe('fixedBackingHostPreflight.check()');
  expect(source).toContain('[...eventAllocations, ...objectAllocations].some(value => value.fixedCapacityBacking)');
  expect(source).toContain('await fixedBackingHostPreflight.check();');
  expect(source).toContain('fixedBackingHostPreflight.close(),');
});
