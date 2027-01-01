import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { standaloneEntryMetafile } from '../src/bundling/standalone-metafile.js';

it('scopes each real standalone build to its reachable inputs including parsed tree-shaken modules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-workflow-meta-'));
  try {
    const unusedSentinel = '__UNREACHABLE_PARSED_ONLY_SENTINEL__';
    await writeFile(join(root, 'shared.mjs'), 'export const shared = 4;');
    await writeFile(join(root, 'parsed-only.mjs'), `export const unused = '${unusedSentinel}';`);
    await writeFile(join(root, 'first.mjs'), "import { shared } from './shared.mjs'; import { unused } from './parsed-only.mjs'; export const result = shared + 1;");
    await writeFile(join(root, 'second.mjs'), "import { shared } from './shared.mjs'; export const result = shared + 2;");
    const result = await build({ entryPoints: [{ in: join(root, 'first.mjs'), out: 'first/worker' }, { in: join(root, 'second.mjs'), out: 'second/worker' }],
      outdir: root, outExtension: { '.js': '.mjs' }, bundle: true, splitting: false, format: 'esm', platform: 'node', treeShaking: true,
      sourcemap: 'external', sourcesContent: false, metafile: true });
    const physicalRoot = await realpath(root);
    const first = standaloneEntryMetafile(result.metafile, join(physicalRoot, 'first.mjs'), join(root, 'first/worker.mjs'), join(root, 'first/worker.mjs.map'));
    const second = standaloneEntryMetafile(result.metafile, join(physicalRoot, 'second.mjs'), join(root, 'second/worker.mjs'), join(root, 'second/worker.mjs.map'));
    expect(Object.keys(first.inputs).map(path => resolve(path))).toEqual(expect.arrayContaining([join(physicalRoot, 'first.mjs'), join(physicalRoot, 'shared.mjs'), join(physicalRoot, 'parsed-only.mjs')]));
    expect(Object.keys(first.inputs).map(path => resolve(path))).not.toContain(join(physicalRoot, 'second.mjs'));
    expect(Object.keys(second.inputs).map(path => resolve(path))).not.toContain(join(physicalRoot, 'parsed-only.mjs'));
    expect(Object.keys(first.outputs)).toHaveLength(2); expect(Object.keys(second.outputs)).toHaveLength(2);
    expect(Object.values(first.outputs).every(output => output.imports.length === 0)).toBe(true);
    const firstOutput = await readFile(join(root, 'first/worker.mjs'), 'utf8');
    const firstCodeOnly = firstOutput.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n');
    expect(firstOutput).not.toContain(unusedSentinel);
    expect(firstCodeOnly).not.toMatch(/\bunused\b/u);
    const logical = await build({ entryPoints: [{ in: join(root, 'first.mjs'), out: 'logical/worker' }], outdir: root,
      outExtension: { '.js': '.mjs' }, bundle: true, splitting: false, format: 'esm', platform: 'node',
      sourcemap: 'external', sourcesContent: false, metafile: true,
      plugins: [{ name: 'neutral-logical-path', setup(context) { context.onResolve({ filter: /^\/.*\.mjs$/ }, args => ({ path: args.path })); } }] });
    const logicalScoped = standaloneEntryMetafile(logical.metafile, join(root, 'first.mjs'), join(root, 'logical/worker.mjs'),
      join(root, 'logical/worker.mjs.map'), join(physicalRoot, 'first.mjs'));
    expect(Object.keys(logicalScoped.outputs)).toHaveLength(2);
    expect(Object.values(logicalScoped.outputs).some(output => output.entryPoint && resolve(output.entryPoint) === join(root, 'first.mjs'))).toBe(true);
    expect(() => standaloneEntryMetafile(logical.metafile, join(root, 'foreign.mjs'), join(root, 'logical/worker.mjs'), join(root, 'logical/worker.mjs.map')))
      .toThrow('WORKFLOW_RUNTIME_BATCH_ENTRY_UNRESOLVED');

    const source = Object.keys(first.outputs).find(path => resolve(path) === join(root, 'first/worker.mjs'));
    if (!source) throw new Error('Missing own output');
    const widened = structuredClone(result.metafile);
    const output = widened.outputs[source];
    if (!output) throw new Error('Missing copied output');
    output.imports.push({ path: '../second/worker.mjs', kind: 'import-statement', external: false });
    expect(() => standaloneEntryMetafile(widened, join(physicalRoot, 'first.mjs'), join(root, 'first/worker.mjs'), join(root, 'first/worker.mjs.map')))
      .toThrow('WORKFLOW_RUNTIME_BATCH_SHARED_CHUNK_FORBIDDEN');
  } finally { await rm(root, { recursive: true, force: true }); }
});
