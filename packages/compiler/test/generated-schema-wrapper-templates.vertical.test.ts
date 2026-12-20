// Cheap source-template guards only. They inspect actual code-generation
// literals, not comments or a hand-written worker copy. They do not execute
// generator branches, bundle modules or qualify whole-entry startup.
// typecast-file-boundary: The focused esbuild registration facade is erased to
// PluginBuild; the real source resolver callback runs over a minimal workspace.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { OnResolveOptions, PluginBuild } from 'esbuild';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';

const runtime = '@archimancy/archimancy/schema-validation-runtime';
const helper = 'createApplicationSchemaValidationFailure';
const families = [
  { name: 'agents', file: 'application-agents/index.ts', entries: ['generatedAgentSource'], calls: 3 },
  { name: 'Fetch', file: 'application-fetch-gateway/index.ts', entries: ['generatedApplicationFetchGatewayModules'], calls: 6 },
  { name: 'lakehouse', file: 'application-lakehouse-publishers/index.ts', entries: ['publisherSource'], calls: 1 },
  { name: 'managed models', file: 'application-managed-models/index.ts', entries: ['generatedManagedModelSource'], calls: 1 },
  { name: 'command processors', file: 'application-processors/index.ts', entries: ['generatedProcessorSource'], calls: 1 },
  { name: 'reactive', file: 'application-reactive/index.ts', entries: ['generatedGatewaySource', 'generatedStreamProcessorSource'], calls: 3 },
  { name: 'workflow workers', file: 'application-workflows/source.ts', entries: ['workerSource'], calls: 1 },
];
function fragments(node: ts.Node): string {
  const chunks: string[] = [];
  const visit = (current: ts.Node) => {
    if (ts.isStringLiteralLike(current) || ts.isTemplateHead(current) || ts.isTemplateMiddle(current) || ts.isTemplateTail(current)) chunks.push(current.text);
    ts.forEachChild(current, visit);
  };
  visit(node); return chunks.join('\n');
}
function inspect(source: string, family: typeof families[number]) {
  const tree = ts.createSourceFile(family.file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const text = fragments(tree);
  for (const name of family.entries) {
    const entry = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    expect(entry, `${family.name}: maintained generator ${name}`).toBeDefined();
    if (!entry) throw new Error('NEUTRAL_TEMPLATE_ENTRY_MISSING');
    const imports = [...fragments(entry).matchAll(/import\s*\{\s*createApplicationSchemaValidationFailure\s*\}\s*from\s*['"]@archimancy\/archimancy\/schema-validation-runtime['"]/gu)];
    expect(imports, `${family.name}: exactly one focused import in ${name}`).toHaveLength(1);
  }
  expect(text.match(/throw\s+createApplicationSchemaValidationFailure\s*\(/gu) ?? [], `${family.name}: every inventoried schema boundary`).toHaveLength(family.calls);
  expect(text, `${family.name}: no generated schema error flattened to text`).not.toMatch(/throw\s+new\s+Error\s*\([^;]*\b\w+\.error\.message/gu);
}
it.each(families)('$name retains one copier import per entry and all closed schema throws', async family => {
  const source = await readFile(new URL(`../src/${family.file}`, import.meta.url), 'utf8');
  inspect(source, family);
  // In-memory source mutations prove the guard's sensitivity without changing
  // production files or pretending these are emitted-entry execution controls.
  const missing = source.replace(`import { ${helper} } from '${runtime}';`, '');
  expect(missing).not.toBe(source);
  expect(() => inspect(missing, family)).toThrow();
  const flattened = source.replace(`throw ${helper}(`, 'throw new Error(');
  expect(flattened).not.toBe(source);
  expect(() => inspect(flattened, family)).toThrow();
  const added = `${source}\nconst neutralFlattenedTemplate = \`if (!result.ok) throw new Error(result.error.message);\`;`;
  expect(() => inspect(added, family)).toThrow();
});
it('resolves the focused source alias without relying on a package manifest fallback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-schema-runtime-alias-'));
  const target = join(root, 'packages/archimancy/src/schema-validation-runtime.ts');
  const callbacks: { options: OnResolveOptions; use: Parameters<PluginBuild['onResolve']>[1] }[] = [];
  try {
    await mkdir(resolve(target, '..'), { recursive: true });
    await writeFile(target, await readFile(new URL('../../archimancy/src/schema-validation-runtime.ts', import.meta.url)), { mode: 0o600 });
    vi.stubEnv('ARCHIMANCY_WORKSPACE_ROOT', root);
    const facade = { onStart: (start: () => void) => start(), onResolve: (options: OnResolveOptions, use: Parameters<PluginBuild['onResolve']>[1]) => { callbacks.push({ options, use }); } };
    await archimancyWorkspaceSourcePlugin().setup(facade as PluginBuild);
    const callback = callbacks.find(item => item.options.filter.test(runtime));
    if (!callback) throw new Error('NEUTRAL_SOURCE_RESOLVER_MISSING');
    expect(await callback.use({ path: runtime, importer: join(root, 'entry.ts'), namespace: 'file', resolveDir: root,
      kind: 'import-statement', with: {}, pluginData: undefined })).toEqual({ path: target });
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
});
