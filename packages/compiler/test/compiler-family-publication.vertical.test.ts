import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
// @ts-expect-error The release script is plain JavaScript without declarations.
import { compilerFamilyProblems } from '../../../scripts/check-compiler-family.mjs';

const sha = (bytes: Buffer) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const archive = (files: Record<string, string>) => ({ read: (path: string) => path in files ? Buffer.from(files[path] ?? '') : undefined });
const manifest = (name: string, extra = '') => JSON.stringify({ name, version: '1.0.0', description: extra });
function family(published: { metadata: string; module: string }, installed: { metadata: string; module: string }) {
  const metadata = Buffer.from(published.metadata), module = Buffer.from(published.module);
  const publication = { schema: 'compiler-portable-execution-files/v2', packages: [
    { name: '@archimancy/neutral', version: '1.0.0', metadata: [{ bytes: metadata.length, sha256: sha(metadata) }],
      files: [{ path: 'dist/index.js', bytes: module.length, sha256: sha(module), module: true }] },
    { name: 'external-toolchain', version: '2.0.0', metadata: [{ bytes: 1, sha256: sha(Buffer.from('x')) }], files: [] },
  ] };
  return new Map([
    ['@archimancy/compiler', archive({ 'package.json': manifest('@archimancy/compiler'), 'dist/compiler-execution-unit-portable.json': JSON.stringify(publication) })],
    ['@archimancy/neutral', archive({ 'package.json': installed.metadata, 'dist/index.js': installed.module })],
  ]);
}

it('accepts a family whose compiler publication matches every archive it names', () => {
  const same = { metadata: manifest('@archimancy/neutral'), module: 'export const value = 1;' };
  expect(compilerFamilyProblems(family(same, same))).toEqual([]);
});

it('names a package rebuilt without republishing the compiler, by package.json or file', () => {
  const published = { metadata: manifest('@archimancy/neutral'), module: 'export const value = 1;' };
  expect(compilerFamilyProblems(family(published, { ...published, metadata: manifest('@archimancy/neutral', 'new export') })))
    .toEqual(['@archimancy/neutral: package.json differs from the one the compiler was published with; republish the compiler over this family']);
  expect(compilerFamilyProblems(family(published, { ...published, module: 'export const value = 2;' })))
    .toEqual(['@archimancy/neutral: 1 file(s) differ from the compiler publication (first: dist/index.js); republish the compiler over this family']);
  const missing = family(published, published);
  missing.delete('@archimancy/neutral');
  expect(compilerFamilyProblems(missing)).toEqual(['@archimancy/neutral: named by the compiler publication but not in the family']);
});
