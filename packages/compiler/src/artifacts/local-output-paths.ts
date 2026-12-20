import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Metafile } from 'esbuild';

function outputMember(root: string, path: string): string | undefined {
  const member = relative(root, path);
  if (member === '..' || member.startsWith(`..${sep}`) || isAbsolute(member)) return undefined;
  return member || '.';
}

const outputMetafilePrefix = '<output>/';

/** Resolve an exact output member from retained esbuild metadata. */
export function resolveLocalOutputMetafileMember(root: string, value: string): string | undefined {
  if (!value.startsWith(outputMetafilePrefix)) return;
  const member = value.slice(outputMetafilePrefix.length);
  const path = resolve(root, member);
  return outputMember(root, path) === member ? path : undefined;
}

// Only compiler-owned path fields are rewritten. Application declarations,
// digests, and paths to sources outside the output are preserved.
const manifestPaths = new Set([
  'path', 'manifest', 'source', 'localSource', 'outDir', 'entrypoint', 'sourceMap',
  'contextPath', 'dockerfilePath', 'sqlFile', 'drizzleMigrationsPath',
]);

export function serializeLocalOutputManifest(root: string, path: string, manifest: unknown): string {
  return `${JSON.stringify(manifest, (key, value: unknown) => {
    if (!manifestPaths.has(key) || typeof value !== 'string' || !isAbsolute(value) || outputMember(root, value) === undefined) return value;
    return relative(dirname(path), value) || '.';
  }, 2)}\n`;
}

/** Metadata in the Local debug capsule uses output-relative labels for files
 * under the compiler output. The SDK's live witness keeps its original paths. */
export function localOutputMetafile(root: string, metafile: Metafile, includeSourceMaps: boolean): Metafile {
  const path = (value: string): string => {
    if (value.startsWith('file://')) {
      try {
        const url = new URL(value);
        const member = outputMember(root, fileURLToPath(url));
        return member === undefined ? value : `file:${outputMetafilePrefix}${member}${url.search}${url.hash}`;
      } catch { return value; }
    }
    const namespace = /^([\w-]+:)(?=\/|\.\.?\/)/u.exec(value)?.[1] ?? '';
    const member = outputMember(root, resolve(value.slice(namespace.length)));
    return member === undefined ? value : `${namespace}${outputMetafilePrefix}${member}`;
  };
  const imports = <T extends { path: string; original?: string; external?: boolean }>(entries: readonly T[]): T[] =>
    entries.map(entry => ({ ...entry, path: path(entry.path),
      ...(entry.original === undefined ? {} : { original: path(entry.original) }) }));
  const ordered = <T>(entries: [string, T][]): Record<string, T> =>
    Object.fromEntries(entries.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
  return {
    inputs: ordered(Object.entries(metafile.inputs).map(([name, entry]) =>
      [path(name), { ...entry, imports: imports(entry.imports) }])),
    // esbuild reports temporary map sizes before the compiler applies its map
    // policy. Discarded maps can include paths of different lengths per root.
    outputs: ordered(Object.entries(metafile.outputs).filter(([name]) => includeSourceMaps || !name.endsWith('.map')).map(([name, entry]) => [path(name), {
      ...entry,
      ...(entry.entryPoint === undefined ? {} : { entryPoint: path(entry.entryPoint) }),
      inputs: ordered(Object.entries(entry.inputs).map(([input, contribution]) => [path(input), contribution])),
      imports: imports(entry.imports),
      ...(entry.cssBundle === undefined ? {} : { cssBundle: path(entry.cssBundle) }),
    }])),
  };
}
