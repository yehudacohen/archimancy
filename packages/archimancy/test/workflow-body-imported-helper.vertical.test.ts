import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import { analyzeApplicationServerRouteSource } from '../src/application-route-source.js';
import { workflowHandlerSerialization } from '../src/application-workflow-serialization.js';

// A workflow body that loops over a page and then calls an imported helper
// in a later statement. The helper must reach the generated worker.
const body = `async function runPages(input, context) {
  let checkpoint = await context.child('start', { request: input });
  try {
    while (true) {
      const page = await context.child('prepare', { pageId: stableKey('page', { id: input.id, at: checkpoint.next }) });
      let delivered = checkpoint.delivered;
      for (const itemId of page.itemIds) {
        const result = await context.child('deliver', { itemId });
        if (result.ok) delivered += 1;
      }
      checkpoint = await context.child('settle', {
        settlementId: stableKey('settle', { id: input.id, at: checkpoint.next }),
        delivered,
      });
      if (checkpoint.done) return { delivered };
    }
  } catch (error) {
    await context.child('fail', { failureId: stableKey('fail', { code: diagnose(error) }) });
    throw error;
  }
}`;

describe('workflow body helper capture', () => {
  let root: string;
  let file: string;
  beforeAll(async () => {
    root = await mkdtemp(join(await workspaceScratchRoot(), 'workflow-body-helper-'));
    file = join(root, 'pages.ts');
    await writeFile(join(root, 'keys.ts'), 'export function stableKey(scope: string, value: object) { return scope + JSON.stringify(value); }\n');
    await writeFile(file, `import { stableKey } from './keys';\nfunction diagnose(error: unknown) { return error instanceof Error ? error.message : 'failed'; }\nexport const runPages = ${body};\n`);
  });
  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('keeps a helper called after a for-of loop free instead of declared', () => {
    const analysis = analyzeApplicationServerRouteSource(body);
    expect([...analysis.freeIdentifiers].sort()).toEqual(['diagnose', 'stableKey']);
    expect(analysis.declaredIdentifiers.has('itemId')).toBe(true);
    expect(analysis.declaredIdentifiers.has('stableKey')).toBe(false);
  });

  it('bundles an imported helper used inside a workflow body', () => {
    const callback = async (_input: object, _context: object) => undefined;
    Object.defineProperty(callback, Symbol.for('archimancy.applicationCallbackSource'), {
      value: { file, line: 3, column: 25, source: body },
    });
    const serialized = workflowHandlerSerialization('workflow', 'neutral.pages.v1', callback, true);
    expect(serialized.dependencies?.source).toMatch(/import\s*\{\s*stableKey\s*\}\s*from\s*['"]\.\/keys['"]/u);
    expect(serialized.dependencies?.source).toContain('function diagnose');
  });
});
