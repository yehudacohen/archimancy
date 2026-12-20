import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as esbuild from 'esbuild';
import type { Metafile, OnLoadResult, PluginBuild } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { handlerSourceMetadataPlugin } from '../src/pipeline/entrypoint-handler-instrumentation.js';
import { ArtifactWitnessSession } from '../src/bundling/artifact-build-witnesses.js';
import { applicationBuildInputLoader } from '../src/bundling/application-build-input-loader.js';
import { witnessApplicationBuildFileTransforms } from '../src/bundling/application-build-transform-witness.js';

const reads = vi.hoisted(() => ({ paths: new Array<string>() }));
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, readFile: async (...args: Parameters<typeof fs.readFile>) => {
    reads.paths.push(String(args[0])); return fs.readFile(...args);
  } };
});

function loader(entrypoint: string, witness?: ArtifactWitnessSession, metadata = handlerSourceMetadataPlugin(entrypoint)) {
  const callbacks: Parameters<PluginBuild['onLoad']>[1][] = [];
  const starts: Parameters<PluginBuild['onStart']>[0][] = [], ends: Parameters<PluginBuild['onEnd']>[0][] = [];
  const transforms = witness && witnessApplicationBuildFileTransforms(metadata, witness);
  const plugins = witness && transforms
    ? [transforms.plugin, applicationBuildInputLoader(witness, undefined, [], transforms.transformedFiles)]
    : [metadata];
  const owner: PluginBuild = {
    initialOptions: { absWorkingDir: dirname(entrypoint), plugins }, esbuild,
    resolve: async () => { throw new Error('Unexpected resolver registration'); },
    onStart: callback => { starts.push(callback); },
    onEnd: callback => { ends.push(callback); },
    onResolve: () => { throw new Error('Unexpected resolve registration'); },
    onDispose: () => { throw new Error('Unexpected disposal registration'); },
    onLoad: (_options, callback) => { callbacks.push(callback); },
  };
  return {
    async start() {
      for (const plugin of plugins) await plugin.setup(owner);
      for (const start of starts) await start();
      expect(callbacks).toHaveLength(witness ? 2 : 1);
    },
    async load(path: string) {
      for (const callback of callbacks) {
        const returned = await callback({ path, namespace: 'file', suffix: '', pluginData: undefined, with: {} });
        if (returned) return returned;
      }
      return undefined;
    },
    async finish(inputs: Metafile['inputs']) {
      for (const callback of ends) await callback({
        metafile: { inputs, outputs: {} }, errors: [], warnings: [], outputFiles: undefined, mangleCache: undefined,
      });
    },
  };
}

const source = (id: string) => `import { defineApplicationProvider as makeToken,
  defineApplicationProviderRuntime as privateRuntime } from '@archimancy/archimancy';
function acceptsNeutral(candidate: unknown): candidate is { kind: 'neutral' } {
  return Boolean(candidate && typeof candidate === 'object' && Reflect.get(candidate, 'kind') === 'neutral');
}
const Token = makeToken({ interface: 'Neutral', version: 'v1alpha1', accepts: acceptsNeutral });
privateRuntime(Token, { construct: async () => ({ kind: 'neutral', id: '${id}' }), validate: Token.accepts });`;

it('avoids plugin reads for generated factories while retaining authored byte-sensitive capture', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-generated-load-'));
  try {
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'neutral-handler-load', type: 'module' }));
    const authored = join(root, 'app.ts');
    await writeFile(authored, source('first'));
    const observed = loader(authored);
    await observed.start();
    const { load } = observed;
    reads.paths.length = 0;
    for (const suffix of ['ts', 'mts', 'cts', 'tsx', 'js', 'mjs', 'cjs', 'jsx']) {
      const generated = join(root, `worker.generated.${suffix}`);
      await writeFile(generated, source('generated'));
      expect(await load(generated)).toBeUndefined();
    }
    expect(reads.paths).toEqual([]);
    const first = await load(authored);
    expect(reads.paths).toEqual([authored]);
    expect(first?.contents).toBeDefined();
    expect(first?.contents).not.toBe(source('first'));
    await writeFile(authored, source('second'));
    const second = await load(authored);
    expect(reads.paths).toEqual([authored, authored]);
    expect(second?.contents).not.toBe(first?.contents);
    expect(String(second?.contents)).toContain('second');
    expect(String(second?.contents)).not.toContain("id: 'first'");
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['exact', 'wrong-size', 'missing'] as const)('checks transformed handler bytes against %s metafile membership', async caseName => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-generated-load-')));
  try {
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'neutral-handler-witness', type: 'module' }));
    const authored = join(root, 'app.ts'), generated = join(root, 'worker.generated.ts');
    const generatedBody = 'export const value = 1;';
    await writeFile(authored, source('witnessed'), { mode: 0o600 });
    await writeFile(generated, generatedBody, { mode: 0o600 });
    const witness = new ArtifactWitnessSession();
    const observed = loader(authored, witness);
    await observed.start();
    const actual = (await observed.load(authored))?.contents;
    if (typeof actual !== 'string') throw Error('Transformed handler source was not supplied to the parser');
    expect(actual).not.toBe(source('witnessed'));
    expect((await observed.load(generated))?.contents).toEqual(Buffer.from(generatedBody));
    const inputs: Metafile['inputs'] = {
      'worker.generated.ts': { bytes: Buffer.byteLength(generatedBody), imports: [] },
    };
    if (caseName !== 'missing') {
      inputs['app.ts'] = { bytes: Buffer.byteLength(actual) + (caseName === 'wrong-size' ? 1 : 0), imports: [] };
    }
    await observed.finish(inputs);
    const snapshot = witness.snapshot();
    expect(snapshot.virtual).toHaveLength(2);
    expect(snapshot.virtual.find(row => row.label.startsWith('transformed-file:'))?.digest).toBe(createHash('sha256').update(actual).digest('hex'));
    expect(snapshot.ineligible).toEqual(caseName === 'exact' ? [] : ['plugin-unclosed']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('leaves protected paths out of the witness while preserving the original plugin return', async () => {
  const entrypoint = '/neutral/.env.synthetic.ts', witness = new ArtifactWitnessSession();
  const returned: OnLoadResult = { contents: 'export {};', loader: 'ts', resolveDir: '/neutral' };
  const fixture = loader(entrypoint, witness, { name: 'neutral-transform', setup(owner) {
    owner.onLoad({ filter: /.*/ }, () => returned);
  } });
  await fixture.start();
  expect(await fixture.load(entrypoint)).toBe(returned);
  expect(witness.snapshot().virtual).toEqual([]);
  expect(witness.snapshot().ineligible).toEqual(['plugin-unclosed']);
});
