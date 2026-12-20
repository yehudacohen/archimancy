import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('bundles the SearXNG fetch runtime without provider authoring or Node dependencies', async () => {
  const result = await build({
    absWorkingDir: fileURLToPath(new URL('../../..', import.meta.url)),
    entryPoints: ['packages/web-search-searxng/src/runtime.ts'],
    bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022',
    external: ['node:*', ...builtinModules], metafile: true, logLevel: 'silent',
  });
  const output = Object.values(result.metafile.outputs)[0];
  if (!output) throw new Error('Missing search runtime bundle');
  expect(output.imports).toEqual([]);
  const contributing = Object.entries(output.inputs).filter(([, entry]) => entry.bytesInOutput > 0).map(([path]) => path);
  expect(contributing.every(path => path.includes('web-search/src/contracts.ts') || path.includes('web-search-searxng/src/runtime.ts'))).toBe(true);
});
