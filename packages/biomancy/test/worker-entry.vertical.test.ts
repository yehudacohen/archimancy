import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('keeps the worker entry free of Alchemy and Effect', async () => {
  const result = await build({ entryPoints: [fileURLToPath(new URL('../src/member-slot.ts', import.meta.url))], write: false,
    bundle: true, metafile: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent',
    tsconfig: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) });
  const inputs = Object.keys(result.metafile.inputs);
  expect(inputs.some(input => input.includes('node_modules/biomancy/') || input.includes('/biomancy/dist/') || input.includes('/biomancy/src/runtime/member-slot'))).toBe(true);
  expect(inputs.filter(input => /(?:^|\/)node_modules\/(?:alchemy|effect|@effect)\//u.test(input) || input.includes('member-update'))).toEqual([]);
});
