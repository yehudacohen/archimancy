// A generated runtime that hosts the operation authority stays independent of its location: the deploy
// intent comes from the process environment, never from a lookup of the `process` global itself.
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { localRuntimeModuleLocationRefusal, observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';

const runtime = new URL('../../operations/src/runtime.ts', import.meta.url).pathname;

it('reads the activation intent without making a bundle location-dependent', async () => {
  const result = await build({
    stdin: { contents: `export { createApplicationOperationAuthorityRuntime } from ${JSON.stringify(runtime)};\n`, loader: 'ts', resolveDir: '/' },
    bundle: true, format: 'esm', platform: 'node', target: 'node22', minify: true, write: false, logLevel: 'silent',
    packages: 'external',
  });
  const observation = observeLocalRuntimeModuleLocation(result.outputFiles[0]?.text ?? '');
  expect(localRuntimeModuleLocationRefusal(observation)?.reason).toBeUndefined();
  expect(observation).toEqual({ independent: true });
});
