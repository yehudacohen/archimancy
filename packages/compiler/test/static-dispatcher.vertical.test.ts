// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generatedDispatcherEntrypoint } from '../src/pipeline/static-dispatcher.js';

describe('static dispatcher authored source positions', () => {
  it.each([
    [2, "async () => 'ok'"],
    [3, "function () { return 'anonymous'; }"],
    [4, "async () => (() => 'nested')()"],
  ])('rejects stale authored columns for %s forms', (line) => {
    const handler = async () => 'runtime';
    const registration = { id: 'authored-handler', handler };
    Object.defineProperty(registration, Symbol.for('archimancy.handlerSourceModule'), {
      configurable: true,
      value: {
        file: resolve(import.meta.dirname, 'fixtures/static-dispatcher-source-position.ts'),
        line,
        column: 999,
      },
    });

    const result = generatedDispatcherEntrypoint(
      'fixture.ts',
      {
        name: 'static-dispatcher-source-position',
        resources: {},
        handlers: [registration],
        trustLevel: 'trusted',
      } as never,
      false,
      false,
      'staticSerializable',
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('source position');
  });

  it('preserves identity for two authored callbacks on one line', () => {
    const file = resolve(import.meta.dirname, 'fixtures/static-dispatcher-source-position.ts');
    const source = readFileSync(file, 'utf8');
    const line = source.split('\n').find((value) => value.includes("sameLineFirst"))!;
    const firstColumn = line.indexOf('register') + 1;
    const secondColumn = line.indexOf('register', firstColumn) + 1;
    const makeResult = (column: number) => {
      const handler = async () => 'runtime';
      const registration = { id: 'same-line-handler', handler };
      Object.defineProperty(registration, Symbol.for('archimancy.handlerSourceModule'), { configurable: true, value: { file, line: 5, column } });
      return generatedDispatcherEntrypoint('fixture.ts', { name: 'same-line', resources: {}, handlers: [registration], trustLevel: 'trusted' } as never, false, false, 'staticSerializable');
    };
    const first = makeResult(firstColumn);
    const second = makeResult(secondColumn);
    expect(first.ok && first.value).toContain("() => 'first'");
    expect(second.ok && second.value).toContain("() => 'second'");
    const firstSemicolon = line.indexOf(';');
    const lastInFirst = makeResult(firstSemicolon);
    expect(lastInFirst.ok && lastInFirst.value).toContain("() => 'first'");
    const atFirstEnd = makeResult(firstSemicolon + 1);
    expect(atFirstEnd.ok).toBe(false);
    if (!atFirstEnd.ok) expect(atFirstEnd.error.message).toContain('source position');
    for (const staleColumn of [1, line.length + 1]) {
      const stale = makeResult(staleColumn);
      expect(stale.ok).toBe(false);
      if (!stale.ok) expect(stale.error.message).toContain('source position');
    }
  });

  it('rejects stale coordinates between same-line callbacks', () => {
    const file = resolve(import.meta.dirname, 'fixtures/static-dispatcher-source-position.ts');
    const line = readFileSync(file, 'utf8').split('\n').find((value) => value.includes("sameLineFirst"))!;
    const between = line.indexOf(';') + 2;
    const handler = async () => 'runtime';
    const registration = { id: 'stale-same-line-handler', handler };
    Object.defineProperty(registration, Symbol.for('archimancy.handlerSourceModule'), { configurable: true, value: { file, line: 5, column: between } });
    const result = generatedDispatcherEntrypoint('fixture.ts', { name: 'stale-same-line', resources: {}, handlers: [registration], trustLevel: 'trusted' } as never, false, false, 'staticSerializable');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('does not identify');
  });

  it('keeps multiline and missing-source fallback behavior explicit', () => {
    const file = resolve(import.meta.dirname, 'fixtures/static-dispatcher-source-position.ts');
    const make = (sourceFile: string, line: number, column: number) => {
      const handler = async () => 'runtime';
      const registration = { id: 'fallback-handler', handler };
      Object.defineProperty(registration, Symbol.for('archimancy.handlerSourceModule'), { configurable: true, value: { file: sourceFile, line, column } });
      return generatedDispatcherEntrypoint('fixture.ts', { name: 'fallback', resources: {}, handlers: [registration], trustLevel: 'trusted' } as never, false, false, 'staticSerializable');
    };
    const multilineLine = readFileSync(file, 'utf8').split('\n')[5] ?? '';
    const multiline = make(file, 6, multilineLine.indexOf('register') + 1);
    expect(multiline.ok && multiline.value).toContain("() => 'multi'");
    const missing = make('/missing/authored-handler.ts', 1, 1);
    expect(missing.ok && missing.value).toContain('async () => "runtime"');
  });

  it('rejects nested and ambiguous handler boundaries', () => {
    const file = resolve(import.meta.dirname, 'fixtures/static-dispatcher-source-position.ts');
    const line = readFileSync(file, 'utf8').split('\n').find((value) => value.includes('ambiguousHandler'))!;
    const innerColumn = line.lastIndexOf('register') + 1;
    const handler = async () => 'runtime';
    const registration = { id: 'ambiguous-handler', handler };
    Object.defineProperty(registration, Symbol.for('archimancy.handlerSourceModule'), { configurable: true, value: { file, line: 9, column: innerColumn } });
    const result = generatedDispatcherEntrypoint('fixture.ts', { name: 'ambiguous', resources: {}, handlers: [registration], trustLevel: 'trusted' } as never, false, false, 'staticSerializable');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('ambiguously');
  });
});
