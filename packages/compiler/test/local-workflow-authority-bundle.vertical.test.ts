import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { bundleApplicationCompositionRuntimeEntrypoint } from '../src/pipeline/runtime-entrypoint.js';

it('bundles the real local authority entrypoint and preserves exact authenticated startup without a listener', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-authority-bundle-control-'));
  try {
    const entrypoint = new URL('../../server/src/local-resource-authority-process.ts', import.meta.url).pathname;
    const output = await bundleApplicationCompositionRuntimeEntrypoint(entrypoint, join(directory, 'authority.mjs'));
    const source = await readFile(output, 'utf8');
    const parsed = ts.createSourceFile(output, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    expect(parsed.statements.filter(ts.isImportDeclaration).every(statement => {
      const specifier = statement.moduleSpecifier;
      return ts.isStringLiteral(specifier) && (specifier.text.startsWith('node:') || specifier.text.startsWith('file:'));
    })).toBe(true);
    expect(source).not.toContain('from "./local-resource-authority.js"');
    const authorityStatement = parsed.statements.findIndex(statement => ts.isVariableStatement(statement)
      && statement.declarationList.declarations.some(declaration => declaration.initializer
        && ts.isAwaitExpression(declaration.initializer) && ts.isCallExpression(declaration.initializer.expression)
        && declaration.initializer.expression.expression.getText(parsed).startsWith('startArchimancyLocalResourceAuthority')));
    expect(authorityStatement).toBeGreaterThan(-1);
    // Only the actual entrypoint tail is evaluated. Its dependencies and process
    // surface are mocks; bundled library initializers never run.
    const entrypointTail = parsed.statements.slice(authorityStatement).map(statement => statement.getText(parsed)).join('\n');
    const declarations = parsed.statements.slice(authorityStatement).filter(ts.isVariableStatement)
      .flatMap(statement => [...statement.declarationList.declarations]);
    // typecast: Controlled fixture members and tuple cases exercise exact custody, readiness and refusal semantics.
    const authorityCall = declarations.find(declaration => declaration.initializer && ts.isAwaitExpression(declaration.initializer)
      && ts.isCallExpression(declaration.initializer.expression)
      && declaration.initializer.expression.expression.getText(parsed).startsWith('startArchimancyLocalResourceAuthority'))!;
    // typecast: Controlled fixture members and tuple cases exercise exact custody, readiness and refusal semantics.
    const operatorCall = declarations.find(declaration => declaration.initializer && ts.isAwaitExpression(declaration.initializer)
      && ts.isCallExpression(declaration.initializer.expression)
      && declaration.initializer.expression.expression.getText(parsed).startsWith('startArchimancyLocalOperatorRuntime'))!;
    if (!authorityCall.initializer || !ts.isAwaitExpression(authorityCall.initializer)
      || !ts.isCallExpression(authorityCall.initializer.expression) || !operatorCall.initializer
      || !ts.isAwaitExpression(operatorCall.initializer) || !ts.isCallExpression(operatorCall.initializer.expression)) throw new Error('Missing emitted authority entrypoint');
    const startAuthorityName = authorityCall.initializer.expression.expression.getText(parsed);
    const startOperatorsName = operatorCall.initializer.expression.expression.getText(parsed);
    const closes: string[] = [], signals = new Map<string, () => void>();
    const store = Object.freeze({ fixture: true });
    const authority = { origin: 'http://127.0.0.1:24342', store, close: vi.fn(async () => { closes.push('authority'); }) };
    const operators = { close: vi.fn(() => { closes.push('operators'); }) };
    const startAuthority = vi.fn(async () => authority), startOperators = vi.fn(async () => operators);
    const stdout = vi.fn();
    const environment = { PORT: '24342', ARCHIMANCY_LOCAL_RESOURCE_STATE_PATH: '/private/inert/stable/state.json',
      ARCHIMANCY_LOCAL_RESOURCE_TOKEN: 'inert-private-authority-token', ARCHIMANCY_LOCAL_OPERATOR_ARTIFACTS: '[]' };
    const processSurface = { env: environment, stdout: { write: stdout }, exitCode: undefined,
      once: (signal: string, callback: () => void) => signals.set(signal, callback) };
    const program = `(async () => { ${entrypointTail} })()`;
    await runInNewContext(program, { process: processSurface, [startAuthorityName]: startAuthority, [startOperatorsName]: startOperators });
    expect(startAuthority).toHaveBeenCalledExactlyOnceWith({ statePath: environment.ARCHIMANCY_LOCAL_RESOURCE_STATE_PATH,
      token: environment.ARCHIMANCY_LOCAL_RESOURCE_TOKEN, port: 24342 });
    expect(startOperators).toHaveBeenCalledExactlyOnceWith([], store);
    expect(stdout.mock.calls.flat().join('')).not.toContain(environment.ARCHIMANCY_LOCAL_RESOURCE_TOKEN);
    // typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
    signals.get('SIGTERM')!();
    await Promise.resolve(); await Promise.resolve();
    expect(closes).toEqual(['operators', 'authority']);
    await vi.waitFor(() => expect(processSurface.exitCode).toBe(0));
    startAuthority.mockClear();
    await expect(runInNewContext(program, { process: { ...processSurface, env: { ...environment,
      ARCHIMANCY_LOCAL_RESOURCE_TOKEN: '' } }, [startAuthorityName]: startAuthority, [startOperatorsName]: startOperators }))
      .rejects.toThrow('ARCHIMANCY_LOCAL_RESOURCE_TOKEN is required');
    expect(startAuthority).not.toHaveBeenCalled();
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60_000);
