import { extname, isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilerExecutionUnitContains } from '../bundling/compiler-execution-unit.js';

type CompilerUnit = Parameters<typeof compilerExecutionUnitContains>[0];
const inside = (path: string, roots: readonly string[]) => roots.some(root => {
  const local = relative(root, path); return local !== '..' && !local.startsWith('../') && !isAbsolute(local);
});
const filePath = (value: unknown) => {
  if (typeof value !== 'string' || !value.startsWith('file:')) return undefined;
  try { return fileURLToPath(value); } catch { return undefined; }
};
const loadable = (path: string) => ['.js', '.mjs', '.cjs', '.json', '.node'].includes(extname(path));

/** @internal A resolution row's parent that the warm owner may re-resolve:
 * a sealed compiler unit member, or a file inside the owned read roots. */
export function localDevResolutionParentOwned(unit: CompilerUnit, roots: readonly string[], parent: unknown): boolean {
  if (typeof parent !== 'string') return false;
  if (compilerExecutionUnitContains(unit, parent)) return true;
  const path = filePath(parent); return path !== undefined && inside(path, roots);
}

/** @internal A CommonJS edge the fresh metadata-only resolver re-proves with
 * Node's own `require.resolve`: unit to unit, or an owned parent to an owned,
 * loadable target. Both cold sealing and the warm resolver apply this rule. */
export function localDevRequireEdgeCheckable(unit: CompilerUnit, roots: readonly string[], parent: unknown, target: unknown): boolean {
  if (typeof parent !== 'string' || typeof target !== 'string') return false;
  if (compilerExecutionUnitContains(unit, parent) && compilerExecutionUnitContains(unit, target)) return true;
  const from = filePath(parent), to = filePath(target);
  return from !== undefined && to !== undefined && inside(from, roots) && inside(to, roots) && loadable(to);
}
