// Synthetic SDK metadata DATA and the actual production closure extractor only.
// No SDK import/build, emitted code, graph/runtime/provider or filesystem read.
import type { Metafile } from 'esbuild';
import { expect, it } from 'vitest';
import { standaloneEntryMetafile } from '../src/bundling/standalone-metafile.js';
const root = '/neutral/target-inputs';
const path = (name: string) => `${root}/${name}.ts`;
function required<T>(value: T | undefined): T { if (value === undefined) throw Error('NEUTRAL_METADATA_ROW_REQUIRED'); return value; }
function input(imports: string[] = []): Metafile['inputs'][string] {
  return { bytes: 1, imports: imports.map(path => ({ path, kind: 'import-statement', external: false })) };
}
function fixture(inputs: Metafile['inputs'], entry = path('alpha')): Metafile {
  return { inputs, outputs: {
    [`${root}/alpha.mjs`]: { bytes: 1, inputs: { [entry]: { bytesInOutput: 1 } }, imports: [], exports: [], entryPoint: entry },
    [`${root}/alpha.mjs.map`]: { bytes: 1, inputs: {}, imports: [], exports: [] },
    [`${root}/beta.mjs`]: { bytes: 1, inputs: {}, imports: [], exports: [], entryPoint: path('beta') },
  } };
}
const scoped = (meta: Metafile) => standaloneEntryMetafile(meta, path('alpha'), `${root}/alpha.mjs`, `${root}/alpha.mjs.map`);

it('keeps all parsed transitive inputs, including tree-shaken helpers, and excludes an unrelated sibling', () => {
  const meta = fixture({ [path('alpha')]: input([path('shared'), path('parsed-only')]), [path('shared')]: input([path('transitive')]),
    [path('parsed-only')]: input(), [path('transitive')]: input(), [path('beta')]: input() });
  const before = JSON.stringify(meta), result = scoped(meta);
  expect(Object.keys(result.inputs)).toEqual([path('alpha'), path('shared'), path('transitive'), path('parsed-only')]);
  expect(Object.keys(result.outputs)).toEqual([`${root}/alpha.mjs`, `${root}/alpha.mjs.map`]);
  expect(JSON.stringify(meta)).toBe(before);
});
it('preserves original depth-first order across diamonds, repeated imports and cycles', () => {
  const result = scoped(fixture({ [path('alpha')]: input([path('b'), path('c'), path('b')]), [path('b')]: input([path('d')]),
    [path('c')]: input([path('d')]), [path('d')]: input([path('alpha')]) }));
  expect(Object.keys(result.inputs)).toEqual(['alpha', 'b', 'd', 'c'].map(path));
});
it('walks a 32768-module chain and back-edge without using the JavaScript call stack', () => {
  const inputs: Metafile['inputs'] = Object.create(null);
  for (let index = 0; index < 32768; index++) inputs[path(index === 0 ? 'alpha' : `module-${index}`)] = input([
    path(index === 32767 ? 'module-100' : `module-${index + 1}`),
  ]);
  expect(Object.keys(scoped(fixture(inputs)).inputs)).toHaveLength(32768);
});
it('does not traverse external imports or relabel their metadata as a closed resolution proof', () => {
  const node = input(); node.imports.push({ path: 'unresolved-package', kind: 'import-statement', external: true });
  const result = scoped(fixture({ [path('alpha')]: node }));
  expect(Object.keys(result.inputs)).toEqual([path('alpha')]); expect(result.inputs[path('alpha')]?.imports).toEqual(node.imports);
});
it.each(['entry', 'dependency'])('keeps the original missing %s input refusal', missing => {
  const meta = fixture(missing === 'entry' ? {} : { [path('alpha')]: input([path('missing')]) });
  expect(() => scoped(meta)).toThrow('WORKFLOW_RUNTIME_BATCH_INPUT_UNRESOLVED');
});
it('retains output membership, shared-chunk and entrypoint refusals', () => {
  const meta = fixture({ [path('alpha')]: input() });
  const sharing = structuredClone(meta); required(sharing.outputs[`${root}/alpha.mjs`]).imports.push({ path: './shared.mjs', kind: 'import-statement', external: false });
  expect(() => scoped(sharing)).toThrow('WORKFLOW_RUNTIME_BATCH_SHARED_CHUNK_FORBIDDEN');
  const noMap = structuredClone(meta); delete noMap.outputs[`${root}/alpha.mjs.map`]; expect(() => scoped(noMap)).toThrow('WORKFLOW_RUNTIME_BATCH_OUTPUT_UNRESOLVED');
  expect(() => standaloneEntryMetafile(meta, path('foreign'), `${root}/alpha.mjs`, `${root}/alpha.mjs.map`)).toThrow('WORKFLOW_RUNTIME_BATCH_ENTRY_UNRESOLVED');
});
it('retains the existing logical-to-canonical entrypoint correspondence', () => {
  const meta = fixture({ [path('alpha')]: input() });
  const result = standaloneEntryMetafile(meta, '/neutral/logical.ts', `${root}/alpha.mjs`, `${root}/alpha.mjs.map`, path('alpha'));
  expect(Object.keys(result.inputs)).toEqual([path('alpha')]);
});
it('matches the prior depth-first input order on forty deterministic cyclic and shared graphs', () => {
  let seed = 731; const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
  for (let sample = 0; sample < 40; sample++) {
    const inputs: Metafile['inputs'] = Object.create(null), names = ['alpha', ...Array.from({ length: 63 }, (_, i) => `node-${i}`)].map(path);
    for (const name of names) inputs[name] = input(Array.from({ length: next() % 5 }, () => required(names[next() % names.length])));
    const expected = new Set<string>();
    const visit = (name: string) => { if (expected.has(name)) return; expected.add(name); for (const edge of required(inputs[name]).imports) visit(edge.path); };
    visit(path('alpha')); expect(Object.keys(scoped(fixture(inputs)).inputs)).toEqual([...expected]);
  }
});

it('does not silently discard a malformed sparse import row', () => {
  const node = input(); node.imports.length = 1;
  expect(() => scoped(fixture({ [path('alpha')]: node }))).toThrow();
});
