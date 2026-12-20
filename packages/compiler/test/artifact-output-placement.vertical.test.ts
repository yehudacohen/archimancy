import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import type { ArtifactBuildOutput } from '../src/bundling/artifact-build-cache.js';
import { expect, it } from 'vitest';
import { describeArtifactOutputPlacement as describe } from '../src/bundling/artifact-output-placement.js';
import { createPrivateArtifactOutputPublisher } from '../src/bundling/artifact-output-publisher.js';

const bytes = (text: string) => Buffer.from(text);
const outputs = (root: string) => [
  { path: root + '/runtime.mjs', mode: 0o600, contents: bytes('export const value=1;') },
  { path: root + '/assets/schema.json', mode: 0o644, contents: bytes('{"kind":"neutral"}') },
] satisfies [ArtifactBuildOutput, ArtifactBuildOutput];

it('keeps generation directories out of byte identity while preserving the complete supplied relative layout', () => {
  const first = describe('/private/neutral/a', '/private/neutral/a/runtime.mjs', outputs('/private/neutral/a'));
  const second = describe('/private/neutral/b', '/private/neutral/b/runtime.mjs', outputs('/private/neutral/b').reverse());
  expect(second).toEqual(first);
  expect(first.entries.map(x => x.path)).toEqual(['assets/schema.json', 'runtime.mjs']);
  expect(Object.isFrozen(first)).toBe(true); expect(Object.isFrozen(first.entries[0])).toBe(true);
});

it('changes identity for entry selection, any sidecar bytes, mode or relative name', () => {
  const root = '/private/neutral/a', source = outputs(root), first = describe(root, root + '/runtime.mjs', source);
  expect(describe(root, root + '/assets/schema.json', source).digest).not.toBe(first.digest);
  const asset = source[1];
  for (const replacement of [{ ...asset, contents: bytes('{"kind":"changed"}') }, { ...asset, mode: 0o600 },
    { ...asset, path: root + '/assets/other.json' }]) {
    expect(describe(root, root + '/runtime.mjs', [source[0], replacement]).digest).not.toBe(first.digest);
  }
  source[0].contents.fill(0);
  expect(describe(root, root + '/runtime.mjs', source).digest).not.toBe(first.digest);
  expect(first.entries.find(x => x.path === 'runtime.mjs')?.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
});

it('refuses an absent entry, duplicate, escaping/noncanonical path and unsupported mode without filesystem effects', () => {
  const root = '/private/neutral/a', source = outputs(root);
  expect(() => describe(root, root + '/missing.mjs', source)).toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
  expect(() => describe(root, root + '/runtime.mjs', [...source, source[0]])).toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
  for (const path of ['/private/neutral/a-other/runtime.mjs', root + '/../outside.mjs', root + '/x/../runtime.mjs', root]) {
    expect(() => describe(root, root + '/runtime.mjs', [...source, { ...source[1], path }])).toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
  }
  expect(() => describe(root, root + '/runtime.mjs', [{ ...source[0], mode: 0o777 }])).toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
});

it('enforces host output/byte bounds at the exact edge and rejects concurrently writable shared bytes', () => {
  const root = '/private/neutral/a', source = outputs(root), size = source.reduce((n, x) => n + x.contents.byteLength, 0);
  expect(describe(root, root + '/runtime.mjs', source, { maximumOutputs: 2, maximumOutputBytes: size }).logicalBytes).toBe(size);
  for (const bounds of [{ maximumOutputs: 1, maximumOutputBytes: size }, { maximumOutputs: 2, maximumOutputBytes: size - 1 },
    { maximumOutputs: NaN, maximumOutputBytes: size }]) expect(() => describe(root, root + '/runtime.mjs', source, bounds)).toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
  expect(() => describe(root, root + '/runtime.mjs', [{ ...source[0], contents: new Uint8Array(new SharedArrayBuffer(4)) }])).toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
});

it('refuses file-directory conflicts and over-deep output names before any placement I/O', () => {
  const root = '/private/neutral/a', source = outputs(root);
  expect(() => describe(root, root + '/runtime.mjs', [...source, { ...source[1], path: root + '/runtime.mjs/child' }])).toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
  expect(() => describe(root, root + '/runtime.mjs', [...source, { ...source[1], path: root + '/' + 'd/'.repeat(32) + 'child' }])).toThrow('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
});

it('publishes identical HTTP-shaped code and maps once across run directories and distinguishes changed map paths', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'neutral-http-placement-')));
  const store = join(home, 'outputs');
  const dependency = join(home, 'dependency.ts');
  const compile = async (directory: string) => {
    const root = join(home, directory), entry = join(root, 'entry.ts'), output = join(root, 'http.mjs');
    await mkdir(root, { recursive: true });
    await writeFile(entry, `import { value } from ${JSON.stringify(dependency)}; export const body = (input: number) => value(input);`);
    const { outputFiles } = await build({
      absWorkingDir: home, entryPoints: [entry], outfile: output, bundle: true, platform: 'node',
      format: 'esm', minify: true, keepNames: true, legalComments: 'none', sourcemap: 'external',
      sourcesContent: false, write: false,
    });
    const files = outputFiles.map(file => ({ path: file.path, contents: file.contents, mode: 0o600 }));
    return { root, output, files };
  };
  try {
    await writeFile(dependency, 'export const value = (input: number) => Math.sin(input);');
    const first = await compile('run-one'), second = await compile('run-two');
    const deeper = await compile('run-three/nested');
    const placement = describe(first.root, first.output, first.files);
    expect(placement.entries.map(file => file.path)).toEqual(['http.mjs', 'http.mjs.map']);
    expect(describe(second.root, second.output, second.files)).toEqual(placement);
    const changed = describe(deeper.root, deeper.output, deeper.files);
    expect(changed.entries[0]).toEqual(placement.entries[0]);
    expect(changed.entries[1]?.digest).not.toBe(placement.entries[1]?.digest);

    const writer = await createPrivateArtifactOutputPublisher(store);
    const original = await (async () => {
      try { return await writer.publish(first.root, first.output, first.files); }
      finally { await writer.close(); }
    })();
    const reader = await createPrivateArtifactOutputPublisher(store);
    try {
      const reopened = await reader.publish(second.root, second.output, second.files);
      expect(reopened).toEqual(original);
      expect((await readdir(store)).filter(name => name.startsWith('object-'))).toEqual(['object-' + original.reference]);
      const pin = await reader.pin(reopened);
      try { await pin.assertCurrent(); } finally { pin.release(); }
    } finally { await reader.close(); }
  } finally { await rm(home, { force: true, recursive: true }); }
});
