// Every example application must assemble: importing it builds its application graph, which catches the errors
// the type checker cannot see (a view without an order, a missing provider, a refused declaration).
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applicationGraphFor } from '@archimancy/archimancy';
import { describe, expect, it, vi } from 'vitest';

const examples = fileURLToPath(new URL('../examples', import.meta.url));
const applications: string[] = [];
const walk = (directory: string) => {
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (name === 'node_modules') continue;
    if (statSync(path).isDirectory()) walk(path);
    else if (name === 'application.ts') applications.push(path);
  }
};
walk(examples);

// An example exports its application, or its composition (a callable TypeKro composition).
const isObject = (value: unknown): value is object =>
  (typeof value === 'object' || typeof value === 'function') && value !== null;
const graphOf = (value: unknown) => {
  if (!isObject(value)) return undefined;
  const composition = 'composition' in value && isObject(value.composition) ? value.composition : value;
  return applicationGraphFor(composition);
};

// Examples that wait on a framework fix. Each must fail with exactly this message; when the fix lands the test
// fails, and the entry is removed.
const pendingFrameworkFixes: Readonly<Record<string, RegExp>> = {
};

describe('documentation example applications', () => {
  for (const file of applications) {
    const name = relative(examples, file);
    const pending = pendingFrameworkFixes[name];
    if (pending) {
      it(`${name} waits on a framework fix`, async () => {
        await expect(import(file)).rejects.toThrow(pending);
      });
      continue;
    }
    it(`${name} assembles`, async () => {
      vi.resetModules();
      const module: Record<string, unknown> = await import(file);
      const graphs = Object.values(module).map(graphOf).filter(graph => graph !== undefined);
      expect(graphs.length, `exports an application or its composition (exports: ${Object.keys(module).join(', ')})`)
        .toBeGreaterThan(0);
      for (const graph of graphs) expect(graph.nodes.length).toBeGreaterThan(0);
    });
  }
});
