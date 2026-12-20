import { isBuiltin } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Metafile } from 'esbuild';
import type { ArtifactFileWitness, ArtifactWitnessSnapshot } from './artifact-build-witnesses.js';
import { decodeApplicationBuildResolutionRows } from './application-build-resolution-coverage.js';
import { applicationBuildResolutionWire } from './application-build-resolution-wire.js';
import type { GeneratedBuildInput } from './generated-build-input.js';

function descendant(root: string, path: string): boolean {
  const suffix = relative(root, path);
  return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith('..' + sep);
}

export type LocalArtifactBuildLayout =
  | { readonly family: 'http'; readonly generatedEntry: 'http.generated.ts' }
  | { readonly family: 'reactive'; readonly generatedEntry: 'gateway.generated.ts' | 'feed-worker.generated.ts'
    | 'projection.generated.ts' | 'search-projection.generated.ts' | 'schedule-control.generated.ts' | 'stream-processor.generated.ts' | 'group.generated.ts' }
  | { readonly family: 'processors'; readonly generatedEntry: 'processor.generated.ts' }
  | { readonly family: 'agents'; readonly generatedEntry: 'agent.generated.ts' }
  | { readonly family: 'lakehouse-publishers'; readonly generatedEntry: 'publisher.local.generated.ts' }
  | { readonly family: 'mcp'; readonly generatedEntry: 'mcp.generated.ts'; readonly runtimeEntry: 'runtime.mjs' }
  | { readonly family: 'application-host'; readonly generatedEntry: 'host.generated.ts' }
  | { readonly family: 'jobs'; readonly generatedEntry: 'job-controller.generated.ts' };
const httpLayout: LocalArtifactBuildLayout = { family: 'http', generatedEntry: 'http.generated.ts' };

/** Exact native directory shape. Arbitrary placement roots never gain a
 * sibling or path binding from cached metadata. */
export function localArtifactBuildGenerationRoot(runtime: string, directory: string, target: string,
  layout: LocalArtifactBuildLayout = httpLayout): string | undefined {
  const suffix = relative(runtime, directory).split(sep);
  const [generation, group, family, name] = suffix;
  const single = family === 'jobs' || family === 'application-host';
  if (group !== 'typekro' || family !== layout.family
    || (single ? suffix.length !== 3 : suffix.length !== 4 || name !== target)
    || !generation
    || !/^[a-f0-9]{64}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(generation)) return;
  const root = join(runtime, generation);
  const familyDirectory = join(root, 'typekro', layout.family);
  const expectedDirectory = single ? familyDirectory : join(familyDirectory, target);
  return expectedDirectory === directory ? root : undefined;
}

export function prepareLocalArtifactBuildPlacement(input: {
  readonly runtime: string; readonly currentDirectory: string; readonly target: string;
  readonly entrypoints: readonly string[];
  readonly generated: readonly GeneratedBuildInput[]; readonly previous: ArtifactWitnessSnapshot;
  readonly layout?: LocalArtifactBuildLayout;
  readonly workspace?: { readonly current: string; readonly previous: string; readonly manifest?: ArtifactFileWitness };
}) {
  const layout = input.layout ?? httpLayout;
  const decoded = decodeApplicationBuildResolutionRows(input.previous.resolutions, input.entrypoints.length);
  const previousEntries = new Set(decoded?.queries.filter(query => query.kind === 'entry-point').map(query => query.specifier));
  const oldEntry = [...previousEntries].find(path => basename(path) === layout.generatedEntry);
  if (!oldEntry || !decoded) return;
  const oldDirectory = dirname(oldEntry), current = input.currentDirectory;
  const declared = new Map(input.generated.map(row => [row.path, row]));
  const oldEntries = input.entrypoints.map(path => join(oldDirectory, relative(current, path)));
  if (!input.entrypoints.every(path => descendant(current, path) && declared.has(path))
    || !oldEntries.every(path => previousEntries.delete(path)) || previousEntries.size) return;
  const workspace = input.workspace && input.workspace.current !== input.workspace.previous ? input.workspace : undefined;
  if (oldDirectory === current) return workspace ? undefined : { snapshot: input.previous, oldEntries, oldDirectory };
  const old = localArtifactBuildGenerationRoot(input.runtime, oldDirectory, input.target, layout);
  const next = localArtifactBuildGenerationRoot(input.runtime, current, input.target, layout);
  if (!old || !next || old === next) return;
  const previousWorkspace = workspace?.previous;
  if (workspace && (descendant(old, workspace.previous) || descendant(workspace.previous, old)
    || descendant(next, workspace.current) || descendant(workspace.current, next)
    || descendant(workspace.previous, workspace.current) || descendant(workspace.current, workspace.previous))) return;
  const relocate = (path: string) => {
    if (!isAbsolute(path)) return path;
    if (descendant(old, path)) return join(next, relative(old, path));
    if (workspace && descendant(workspace.previous, path)) return join(workspace.current, relative(workspace.previous, path));
    return path;
  };
  const files = [];
  for (const row of input.previous.files) {
    if (!descendant(old, row.path) && !descendant(old, row.realPath)) {
      const path = relocate(row.path), realPath = relocate(row.realPath);
      // The root manifest can change its dependency declarations alone. If
      // it was imported as data, its exact old bytes still have to match.
      const projected = workspace?.manifest;
      files.push(projected && path === projected.path && row.path === row.realPath
        && !decoded.files.includes(row.path) ? projected : Object.freeze({ ...row, path, realPath }));
      continue;
    }
    const name = relocate(row.path), expected = declared.get(name);
    if (!expected || row.path !== row.realPath || !descendant(oldDirectory, row.path)
      || expected.bytes !== row.bytes || expected.digest !== row.digest) return;
    files.push(Object.freeze({ ...row, path: name, realPath: name }));
  }
  const probes = [];
  for (const row of input.previous.probes) {
    if (descendant(old, row.path) && row.present) return;
    probes.push(Object.freeze({ ...row, path: relocate(row.path) }));
  }
  if (input.previous.links.some(row => descendant(old, row.path) || descendant(old, row.realPath))) return;
  const links = input.previous.links.map(row => ({ path: relocate(row.path), realPath: relocate(row.realPath) }));
  // An absolute authored import would still ask for the original path on a
  // byte-identical generated entry. Replaying a translated specifier would
  // prove a different request from the one the successor would actually make.
  if (previousWorkspace && decoded.queries.some(query => isAbsolute(query.specifier)
    && descendant(previousWorkspace, query.specifier))) return;
  // The emitted code/map only qualifies when moving the generated inputs
  // preserves their order against every other SDK input file.
  const ordered = decoded?.files.map(relocate);
  if (!ordered || ordered.some((path, n) => n > 0 && path <= (ordered[n - 1] ?? ''))) return;
  const resolutions = input.previous.resolutions.map((row, index) => {
    const query = decoded.queries[index];
    if (!query) throw Error('LOCAL_ARTIFACT_CACHE_RESOLUTION_UNAVAILABLE');
    // The bounded decoder above already checked this exact wire tuple.
    const [path, namespace, suffix, external, sideEffects] = JSON.parse(row.outcome);
    return applicationBuildResolutionWire({
      ...query, specifier: relocate(query.specifier), importer: relocate(query.importer),
      resolveDir: relocate(query.resolveDir),
    }, { path: relocate(path), namespace, suffix, external, sideEffects });
  }).sort((a, b) => a.query < b.query ? -1 : a.query > b.query ? 1 : 0);
  const byPath = <T extends { path: string }>(a: T, b: T) => a.path.localeCompare(b.path);
  if ([files, probes, links].some(rows => new Set(rows.map(row => row.path)).size !== rows.length)
    || new Set(resolutions.map(row => row.query)).size !== resolutions.length) return;
  const snapshot = Object.freeze({
    ...input.previous, files: Object.freeze(files.sort(byPath)), probes: Object.freeze(probes.sort(byPath)),
    links: Object.freeze(links.sort(byPath)),
    resolutions: Object.freeze(resolutions),
  });
  return { snapshot, oldEntries, oldDirectory, relocated: { old, next, relocate, ...(previousWorkspace ? { previousWorkspace } : {}) } };
}

export function relocateLocalArtifactMetafile(
  metafile: Metafile, cwd: string, placement: NonNullable<ReturnType<typeof prepareLocalArtifactBuildPlacement>>,
): Metafile | undefined {
  if (!placement.relocated) return metafile;
  const { relocate } = placement.relocated;
  const coordinate = (path: string) => {
    const absolute = resolve(cwd, path), replacement = relocate(absolute);
    if (replacement === absolute) return path;
    return isAbsolute(path) ? replacement : relative(cwd, replacement).split(sep).join('/');
  };
  const inputs: Metafile['inputs'] = Object.create(null);
  for (const [name, row] of Object.entries(metafile.inputs)) {
    const path = coordinate(name);
    if (Object.hasOwn(inputs, path)) return;
    inputs[path] = {
      ...row, imports: row.imports.map(edge => edge.external ? edge : { ...edge, path: coordinate(edge.path) }),
    };
  }
  const outputs: Metafile['outputs'] = Object.create(null);
  for (const [name, row] of Object.entries(metafile.outputs)) {
    if (row.cssBundle || row.imports.some(edge => !edge.external || !isBuiltin(edge.path))) return;
    const path = coordinate(name);
    if (Object.hasOwn(outputs, path)) return;
    outputs[path] = {
      ...row, inputs: Object.fromEntries(Object.entries(row.inputs).map(([path, value]) => [coordinate(path), value])),
      ...(row.entryPoint ? { entryPoint: coordinate(row.entryPoint) } : {}),
    };
  }
  return { inputs, outputs };
}

/** The exact map must still name each same input after relocation and the
 * output cannot embed the retired generation in executable or map text. */
export function mappedLocalArtifactSourceMap(
  code: Uint8Array, map: Uint8Array, output: string, directory: string,
  placement: NonNullable<ReturnType<typeof prepareLocalArtifactBuildPlacement>>,
): Uint8Array | undefined {
  if (!placement.relocated) return map;
  const currentDirectory = dirname(output), { old, relocate, previousWorkspace } = placement.relocated;
  const oldDirectory = join(placement.oldDirectory, relative(directory, currentDirectory));
  const retiredName = basename(old);
  if (map.byteLength > 4 * 1024 * 1024) return;
  const contents = Buffer.from(map.buffer, map.byteOffset, map.byteLength);
  const executable = Buffer.from(code.buffer, code.byteOffset, code.byteLength);
  if (executable.includes(retiredName) || contents.includes(retiredName)
    || previousWorkspace && executable.includes(basename(previousWorkspace))) return;
  try {
    const value = JSON.parse(contents.toString('utf8'));
    if (value?.version !== 3 || value.sourceRoot !== undefined || value.sourcesContent !== undefined
      || !Array.isArray(value.sources) || value.sources.length > 16384) return;
    const sources = [];
    let changed = false;
    for (const path of value.sources) {
      if (typeof path !== 'string' || path.length > 4096) return;
      const destination = relocate(resolve(oldDirectory, path));
      if (resolve(currentDirectory, path) === destination) sources.push(path);
      else {
        if (!previousWorkspace || !descendant(previousWorkspace, resolve(oldDirectory, path))) return;
        sources.push(relative(currentDirectory, destination).split(sep).join('/'));
        changed = true;
      }
    }
    return changed ? Buffer.from(JSON.stringify({ ...value, sources })) : map;
  } catch { return; }
}
