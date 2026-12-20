import { expect, it, vi } from 'vitest';
const eraser = vi.hoisted(() => vi.fn((source: string) => source.replaceAll(': number', '').replaceAll(': string', '')));
vi.mock('node:module', async importOriginal => ({ ...await importOriginal<typeof import('node:module')>(), stripTypeScriptTypes: eraser }));
import { transpileApplicationCallbackExpression, transpileApplicationRouteModuleForDependencies } from '../src/application-route-source-utilities.js';
it('reuses only exact pure transform input and mode without caching callback identity or bindings', () => {
  const source = 'export function neutralCache(value: number) { return value + 1; }';
  expect(transpileApplicationRouteModuleForDependencies(source, 'first.ts')).toBe('export function neutralCache(value) { return value + 1; }');
  expect(transpileApplicationRouteModuleForDependencies(source, 'second.ts')).toBe('export function neutralCache(value) { return value + 1; }');
  expect(eraser).toHaveBeenCalledTimes(1);
  expect(transpileApplicationRouteModuleForDependencies(source.replace('+ 1', '+ 2'), 'first.ts')).toContain('+ 2');
  expect(eraser).toHaveBeenCalledTimes(2);
  expect(transpileApplicationRouteModuleForDependencies(source, 'first.js')).toBe(source);
  expect(eraser).toHaveBeenCalledTimes(2);
  const callback = '(value: number) => value + 10';
  expect(Function(`return (${transpileApplicationCallbackExpression(callback)});`)()(3)).toBe(13);
  expect(Function(`return (${transpileApplicationCallbackExpression(callback)});`)()(3)).toBe(13);
  expect(eraser).toHaveBeenCalledTimes(3);
  expect(transpileApplicationCallbackExpression('(value: number) => value + 11')).toContain('+ 11');
  expect(eraser).toHaveBeenCalledTimes(4);
});
it('does not retain failed transforms or an input/output larger than the host cache policy', () => {
  const source = 'const neutralRetry: number = 5;';
  eraser.mockImplementationOnce(() => { throw new Error('failed transform'); });
  expect(transpileApplicationRouteModuleForDependencies(source, 'retry.ts')).toBe(source);
  const count = eraser.mock.calls.length;
  expect(transpileApplicationRouteModuleForDependencies(source, 'retry.ts')).toBe('const neutralRetry = 5;');
  expect(eraser).toHaveBeenCalledTimes(count + 1);
  const large = '/*' + 'x'.repeat(5 * 1024 * 1024) + '*/ const neutralLarge: number = 1;';
  transpileApplicationRouteModuleForDependencies(large, 'large.ts');
  const before = eraser.mock.calls.length;
  transpileApplicationRouteModuleForDependencies(large, 'large.ts');
  expect(eraser).toHaveBeenCalledTimes(before + 1);
});


it('bounds small entries as well as bytes and safely recomputes evicted source', () => {
  const source = 'const neutralOldest: number = 0;';
  transpileApplicationRouteModuleForDependencies(source, 'oldest.ts');
  for (let index = 0; index < 129; index += 1) {
    transpileApplicationRouteModuleForDependencies(`const neutralEvict${index}: number = ${index};`, 'evict.ts');
  }
  const before = eraser.mock.calls.length;
  expect(transpileApplicationRouteModuleForDependencies(source, 'oldest.ts')).toBe('const neutralOldest = 0;');
  expect(eraser).toHaveBeenCalledTimes(before + 1);
});
