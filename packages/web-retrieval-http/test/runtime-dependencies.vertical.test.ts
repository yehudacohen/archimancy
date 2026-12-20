import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

describe('HTTP retrieval runtime package boundary', () => {
  it('bundles retrieval without application authoring or unrelated provider clients', async () => {
    const result = await build({
      absWorkingDir: fileURLToPath(new URL('../../..', import.meta.url)),
      entryPoints: ['packages/web-retrieval-http/src/runtime.ts'],
      bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022',
      external: ['node:*', ...builtinModules], metafile: true, logLevel: 'silent',
    });
    const output = Object.values(result.metafile.outputs)[0];
    if (!output) throw new Error('Missing retrieval bundle');
    const contributing = Object.entries(output.inputs).filter(([, value]) => value.bytesInOutput > 0).map(([path]) => path);
    expect(contributing.filter(path => path.includes('packages/archimancy/') || path.includes('@kubernetes') || path.includes('/postgres/'))).toEqual([]);
    expect([...new Set(output.imports.map(item => item.path))].sort()).toEqual([
      'node:crypto', 'node:dns/promises', 'node:http', 'node:https', 'node:net',
    ]);
  });
});
