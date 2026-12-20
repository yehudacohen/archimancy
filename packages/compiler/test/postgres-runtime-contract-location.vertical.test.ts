// A generated runtime that reads its PostgreSQL pool ceiling stays independent of its location: the ceiling comes
// from the process environment, never from a global object lookup a relocated module could not reproduce.
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';

const contract = new URL('../../archimancy/src/postgres-runtime-contract.ts', import.meta.url).pathname;

it('reads the pool ceiling without making a bundle location-dependent', async () => {
  const result = await build({
    stdin: { contents: `import { applicationPostgresProcessPoolMax } from ${JSON.stringify(contract)};\nexport const ceiling = applicationPostgresProcessPoolMax();\n`, loader: 'ts', resolveDir: '/' },
    bundle: true, format: 'esm', platform: 'node', target: 'node22', minify: true, write: false, logLevel: 'silent',
  });
  expect(observeLocalRuntimeModuleLocation(result.outputFiles[0]?.text ?? '')).toEqual({ independent: true });
});
