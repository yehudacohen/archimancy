import { describe, expect, it } from 'vitest';
import { applicationFacadeReexportPartitions } from '../src/application-facade/reexport-partitions.js';

async function partitions(files: Readonly<Record<string, string>>, publishedExports = ['Published']) {
  return applicationFacadeReexportPartitions({
    entrypoint: '/app/entry.ts', publishedBindings: publishedExports.map(name => ({ name, facadeName: name })),
    readSource: async path => files[path],
    resolveSource: async (specifier, importer) => {
      if (!specifier.startsWith('.')) return undefined;
      const parts = importer.split('/'); parts.pop();
      for (const part of specifier.split('/')) {
        if (part === '..') parts.pop(); else if (part !== '.') parts.push(part);
      }
      const path = parts.join('/');
      return files[path] === undefined ? undefined : path;
    },
  });
}

describe('selected application facade reexport partitions', () => {
  it('keeps the original module subset instead of exposing the entire extended facade', async () => {
    expect(await partitions({
      '/app/entry.ts': "export * from './base.ts'; export const Added = makeHandle();",
      '/app/base.ts': 'export const Published = makeHandle(); export const Ordinary = 1;',
    }, ['Published', 'Added'])).toEqual([
      { file: '/app/base.ts', exports: [{ name: 'Published', facadeName: 'Published' }] },
    ]);
  });
  it('preserves actual source aliases across named and imported-binding reexports', async () => {
    expect(await partitions({
      '/app/entry.ts': "import { Original as local } from './base.ts'; export { local as Published };",
      '/app/base.ts': 'export const Original = makeHandle(); export { Original as LocalAlias };',
    })).toEqual([{ file: '/app/base.ts', exports: [
      { name: 'LocalAlias', facadeName: 'Published' }, { name: 'Original', facadeName: 'Published' },
    ] }]);
  });
  it('follows multihop star reexports and cycles without evaluating any module', async () => {
    const rows = await partitions({
      '/app/entry.ts': "throw Error('must never execute'); export * from './middle.ts';",
      '/app/middle.ts': "export * from './base.ts';",
      '/app/base.ts': "export * from './middle.ts'; export const Published = unsafeEffect();",
    });
    expect(rows).toEqual([
      { file: '/app/middle.ts', exports: [{ name: 'Published', facadeName: 'Published' }] },
      { file: '/app/base.ts', exports: [{ name: 'Published', facadeName: 'Published' }] },
    ]);
  });
  it('does not traverse ordinary imports or expose unrelated same-spelled handles', async () => {
    expect(await partitions({
      '/app/entry.ts': "import './unrelated.ts'; export const Published = makeHandle();",
      '/app/unrelated.ts': 'export const Published = anotherHandle();',
    })).toEqual([]);
  });
  it('respects explicit shadowing over stars rather than aliasing a different handle', async () => {
    expect(await partitions({
      '/app/entry.ts': "export * from './base.ts'; export { Published } from './override.ts';",
      '/app/base.ts': 'export const Published = firstHandle();',
      '/app/override.ts': 'export const Published = secondHandle();',
    })).toEqual([{ file: '/app/override.ts', exports: [{ name: 'Published', facadeName: 'Published' }] }]);
  });
  it('refuses ambiguous star bindings and accepts a diamond with the same binding', async () => {
    expect(await partitions({
      '/app/entry.ts': "export * from './a.ts'; export * from './b.ts';",
      '/app/a.ts': 'export const Published = firstHandle();',
      '/app/b.ts': 'export const Published = secondHandle();',
    })).toEqual([]);
    expect(await partitions({
      '/app/entry.ts': "export * from './a.ts'; export * from './b.ts';",
      '/app/a.ts': "export * from './base.ts';",
      '/app/b.ts': "export * from './base.ts';",
      '/app/base.ts': 'export const Published = makeHandle();',
    })).toHaveLength(3);
  });
  it('excludes type-only exports, namespace objects, constants and unpublished operations', async () => {
    expect(await partitions({
      '/app/entry.ts': "export type { Published } from './types.ts'; export * as Namespace from './base.ts'; export const Added = makeHandle();",
      '/app/types.ts': 'export type Published = string;',
      '/app/base.ts': 'export const Published = makeHandle(); export const Other = 1;',
    }, ['Added'])).toEqual([]);
  });
  it('never forwards default via stars and retains named reexports of a default binding', async () => {
    expect(await partitions({
      '/app/entry.ts': "export * from './base.ts';",
      '/app/base.ts': 'const handle = makeHandle(); export default handle;',
    }, ['default'])).toEqual([]);
    expect(await partitions({
      '/app/entry.ts': "export { default as Published } from './base.ts';",
      '/app/base.ts': 'const handle = makeHandle(); export default handle; export { handle as Named };',
    })).toEqual([{ file: '/app/base.ts', exports: [{ name: 'Named', facadeName: 'Published' }] }]);
  });
  it('fails closed on unresolved source relations instead of matching names', async () => {
    expect(await partitions({
      '/app/entry.ts': "export { Published } from './missing.ts';",
    })).toEqual([]);
  });
  it('maps only the authored handle binding when a generated logical name collides with an ordinary constant', async () => {
    const files: Record<string, string> = {
      '/app/entry.ts': "export * from './base.ts';",
      '/app/base.ts': "export const ActualEntries = modelHandle(); export const Entries = 'ordinary';",
    };
    const result = await applicationFacadeReexportPartitions({
      entrypoint: '/app/entry.ts',
      publishedBindings: [{ name: 'ActualEntries', facadeName: 'Entries' }],
      readSource: async path => files[path],
      resolveSource: async specifier => specifier === './base.ts' ? '/app/base.ts' : undefined,
    });
    expect(result).toEqual([{ file: '/app/base.ts', exports: [{ name: 'ActualEntries', facadeName: 'Entries' }] }]);
  });
  it('bounds source bytes before parsing or projection', async () => {
    await expect(partitions({ '/app/entry.ts': ' '.repeat(1_048_577) }))
      .rejects.toThrow('APPLICATION_FACADE_REEXPORT_SOURCE_CAPACITY');
  });
  it('bounds recursive reexport depth', async () => {
    const files: Record<string, string> = { '/app/entry.ts': "export * from './level0.ts';" };
    for (let index = 0; index < 34; index++) files['/app/level' + index + '.ts'] =
      index === 33 ? 'export const Published = makeHandle();' : "export * from './level" + (index + 1) + ".ts';";
    await expect(partitions(files)).rejects.toThrow('APPLICATION_FACADE_REEXPORT_GRAPH_CAPACITY');
  });
});
