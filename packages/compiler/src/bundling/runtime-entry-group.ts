import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve, sep } from 'node:path';
import type { BuildOptions, Metafile } from 'esbuild';
import { build } from './observed-esbuild.js';
import { runtimeSharedChunkDirectory } from './runtime-shared-chunks.js';

export { runtimeSharedChunkDirectory, runtimeSharedChunkPathPattern } from './runtime-shared-chunks.js';

/** One workload program of a runtime family: its generated entry and its output `.mjs` path. */
export interface RuntimeEntryGroupEntry {
  readonly input: string;
  readonly output: string;
}

/** One workload's share of a grouped build: its entry output and every chunk it can load. */
export interface RuntimeEntryGroupMember extends RuntimeEntryGroupEntry {
  /** Entry output, its static and dynamic chunk closure and their maps, with that closure's inputs. */
  readonly metafile: Metafile;
  /** Absolute `.mjs` paths of the chunks the entry can load, statically or lazily, sorted. */
  readonly modules: readonly string[];
}

type GroupOptions = Omit<BuildOptions, 'entryPoints' | 'outdir' | 'outfile' | 'outExtension' | 'splitting' | 'chunkNames' | 'entryNames' | 'format' | 'metafile' | 'write'>;

const inside = (root: string, path: string) => {
  const member = relative(root, path);
  return member !== '' && !isAbsolute(member) && member !== '..' && !member.startsWith('..' + sep);
};

/** Stable 12-hex-char shared-chunk directory name for one workload output set. */
export function runtimeSharedChunkPass(root: string, outputs: readonly string[]): string {
  const base = resolve(root);
  return createHash('sha256')
    .update(JSON.stringify(outputs.map(output => relative(base, resolve(output)).split(sep).join('/')).sort()))
    .digest('hex')
    .slice(0, 12);
}

const retainedSharedChunkGenerations = 2;
const sharedChunkGenerationsFile = '.generations.json';
const sharedChunkPassesFile = '.passes.json';

interface SharedChunkGenerationManifest {
  readonly version: 1;
  readonly generations: readonly (readonly string[])[];
}

function isStringMatrix(value: unknown): value is readonly (readonly string[])[] {
  return Array.isArray(value)
    && value.every((row) => Array.isArray(row) && row.every((entry) => typeof entry === 'string'));
}

async function readGenerationManifest(path: string): Promise<readonly (readonly string[])[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    if (Reflect.get(parsed, 'version') !== 1) return [];
    const generations: unknown = Reflect.get(parsed, 'generations');
    return isStringMatrix(generations) ? generations : [];
  } catch {
    return [];
  }
}

function generationKey(entries: readonly string[]): string {
  return JSON.stringify([...entries].sort());
}

function nextGenerations(
  current: readonly string[],
  previous: readonly (readonly string[])[],
): readonly (readonly string[])[] {
  if (current.length === 0) {
    return [current, ...previous].slice(0, retainedSharedChunkGenerations);
  }
  const currentKey = generationKey(current);
  return [
    current,
    ...previous.filter((entry) => generationKey(entry) !== currentKey),
  ].slice(0, retainedSharedChunkGenerations);
}

async function writeGenerationManifest(path: string, generations: readonly (readonly string[])[]): Promise<void> {
  const payload: SharedChunkGenerationManifest = { version: 1, generations };
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, JSON.stringify(payload), 'utf8');
    await rename(tempPath, path);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Remove stale files inside one pass's shared chunk directory after a build
 * succeeds, retaining the current generation and the immediate previous
 * generation (so an incumbent process can still lazily import previous chunks
 * during a member replacement or after a failed deploy). Sibling pass
 * directories are left untouched.
 */
async function pruneStaleSharedChunks(
  sharedRoot: string,
  byPath: ReadonlyMap<string, unknown>,
): Promise<void> {
  let rootStat: Awaited<ReturnType<typeof lstat>>;
  try {
    rootStat = await lstat(sharedRoot);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return;
  const current: string[] = [];
  for (const path of byPath.keys()) {
    if (inside(sharedRoot, path)) {
      const rel = relative(sharedRoot, path).split(sep).join('/');
      if (rel !== sharedChunkGenerationsFile) current.push(rel);
    }
  }
  current.sort();
  const manifestPath = resolve(sharedRoot, sharedChunkGenerationsFile);
  const previousGenerations = await readGenerationManifest(manifestPath);
  const generations = nextGenerations(current, previousGenerations);
  const keep = new Set<string>();
  for (const generation of generations) {
    for (const rel of generation) {
      const target = resolve(sharedRoot, rel);
      if (inside(sharedRoot, target) && rel !== sharedChunkGenerationsFile) {
        keep.add(target);
      }
    }
  }
  if (keep.size === 0) {
    await rm(sharedRoot, { recursive: true, force: true });
    return;
  }
  await writeGenerationManifest(manifestPath, generations);
  keep.add(manifestPath);
  const pruneDirectory = async (directory: string): Promise<boolean> => {
    let retained = false;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const entryPath = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        if (await pruneDirectory(entryPath)) {
          retained = true;
        } else {
          await rm(entryPath, { recursive: true, force: true });
        }
      } else if (keep.has(entryPath)) {
        retained = true;
      } else {
        await rm(entryPath, { recursive: true, force: true });
      }
    }
    return retained;
  };
  await pruneDirectory(sharedRoot);
}

/**
 * Remove obsolete sibling pass directories under `<root>/shared/` after a full
 * exclusive family emit completes, retaining the current pass set and the
 * immediate previous pass generation. Callers must own `<root>/shared/`
 * exclusively (for example per-family subdirectories inside composition
 * emission), never standalone emitters that may share an `outDir` concurrently.
 */
export async function pruneOtherSharedChunkPasses(
  root: string,
  keepPasses: ReadonlySet<string>,
): Promise<void> {
  const sharedDir = resolve(root, runtimeSharedChunkDirectory);
  let dirStat: Awaited<ReturnType<typeof lstat>>;
  try {
    dirStat = await lstat(sharedDir);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return;
    throw error;
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;
  const manifestPath = resolve(sharedDir, sharedChunkPassesFile);
  const existingEntries = await readdir(sharedDir, { withFileTypes: true });
  const current = [...keepPasses].filter((name) => name !== '' && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\')).sort();
  const hasManifest = existingEntries.some((entry) => entry.name === sharedChunkPassesFile);
  let previousGenerations: readonly (readonly string[])[];
  if (hasManifest) {
    previousGenerations = await readGenerationManifest(manifestPath);
  } else {
    // Seed the previous generation with at most one existing sibling pass directory
    // when adopting retention on an existing output directory (most recent mtime first).
    const siblings = existingEntries
      .filter((entry) => entry.isDirectory() && !keepPasses.has(entry.name))
      .map((entry) => entry.name);
    if (siblings.length > 0) {
      const stats = await Promise.all(
        siblings.map(async (name) => {
          const info = await lstat(resolve(sharedDir, name)).catch(() => undefined);
          return { name, mtimeMs: info?.mtimeMs ?? 0 };
        }),
      );
      stats.sort((left, right) => right.mtimeMs - left.mtimeMs || left.name.localeCompare(right.name));
      previousGenerations = stats[0] ? [[stats[0].name]] : [];
    } else {
      previousGenerations = [];
    }
  }
  const generations = nextGenerations(current, previousGenerations);
  const keep = new Set<string>();
  for (const generation of generations) {
    for (const name of generation) {
      if (name && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\')) {
        keep.add(name);
      }
    }
  }
  if (keep.size > 0) {
    await writeGenerationManifest(manifestPath, generations);
  }
  for (const entry of existingEntries) {
    if (entry.name === sharedChunkPassesFile && keep.size > 0) continue;
    if (keep.has(entry.name)) continue;
    await rm(resolve(sharedDir, entry.name), { recursive: true, force: true });
  }
}

/**
 * Bundle every workload program of one runtime family in a single esbuild
 * pass. Code that more than one program reaches, and every lazily imported
 * module, is emitted once under `<root>/shared/`; each program's own output
 * imports it by a relative path, so a workload runs from its entry plus the
 * chunks in its closure, with no path outside the family root.
 */
export async function buildRuntimeEntryGroup(options: GroupOptions, root: string, entries: readonly RuntimeEntryGroupEntry[],
  bundle: (options: BuildOptions & { readonly metafile: true }) => Promise<{ readonly metafile: Metafile }> = build): Promise<{
  readonly metafile: Metafile;
  readonly members: readonly RuntimeEntryGroupMember[];
}> {
  const base = resolve(root);
  if (!entries.length) throw new Error('RUNTIME_ENTRY_GROUP_EMPTY');
  const outputs = new Set<string>(), inputs = new Set<string>();
  for (const entry of entries) {
    if (!isAbsolute(entry.input) || !isAbsolute(entry.output) || !entry.output.endsWith('.mjs') || !inside(base, entry.output)
      || relative(base, entry.output).split(sep)[0] === runtimeSharedChunkDirectory
      || outputs.has(entry.output) || inputs.has(entry.input)) throw new Error('RUNTIME_ENTRY_GROUP_LAYOUT_INVALID');
    outputs.add(entry.output); inputs.add(entry.input);
  }
  const workingDirectory = options.absWorkingDir ?? process.cwd();
  // This pass's own chunk directory, stable for the same workload set.
  const pass = runtimeSharedChunkPass(base, entries.map(entry => entry.output));
  // Split builds share esbuild's global identifier-frequency table across all
  // entries when minifyIdentifiers is enabled, which causes a small edit in one
  // workload to rename variables across every unchanged sibling workload. Keep
  // whitespace and syntax minification while disabling identifier mangling so
  // unchanged workloads remain byte-identical and content-addressed images hit cache.
  const { minify, ...restOptions } = options;
  const stableMinify = minify === true && options.minifyIdentifiers === undefined
    ? { minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: false }
    : (minify !== undefined ? { minify } : {});
  const result = await bundle({
    ...restOptions,
    ...stableMinify,
    entryPoints: entries.map(entry => ({ in: entry.input, out: relative(base, entry.output).slice(0, -'.mjs'.length).split(sep).join('/') })),
    outdir: base, outExtension: { '.js': '.mjs' }, format: 'esm', splitting: true,
    chunkNames: `${runtimeSharedChunkDirectory}/${pass}/chunk-[hash]`, metafile: true,
  });
  const rawMeta = result.metafile;
  const sharedRoot = resolve(base, runtimeSharedChunkDirectory, pass);
  const byPath = new Map<string, readonly [string, Metafile['outputs'][string]]>();
  for (const [name, output] of Object.entries(rawMeta.outputs)) {
    const path = resolve(workingDirectory, name);
    const program = path.endsWith('.map') ? path.slice(0, -'.map'.length) : path;
    const shared = inside(sharedRoot, program);
    if (byPath.has(path) || !program.endsWith('.mjs') || !inside(base, path) || (!shared && !outputs.has(program))) {
      throw new Error('RUNTIME_ENTRY_GROUP_OUTPUT_UNEXPECTED');
    }
    byPath.set(path, [name, output]);
  }
  // esbuild seeds `chunk-[hash]` with input file paths, so identical chunks
  // built into different state roots receive different filenames. Re-key every
  // shared chunk by a digest of its own normalized bytes so outputs are
  // reproducible across any state root depth.
  const meta = bundle === build
    ? await canonicalizeSharedChunkNames(rawMeta, byPath, sharedRoot, workingDirectory)
    : rawMeta;
  const members: RuntimeEntryGroupMember[] = [];
  for (const entry of entries) {
    const selected = byPath.get(entry.output);
    const canonicalInput = await realpath(entry.input);
    if (!selected?.[1].entryPoint || ![entry.input, canonicalInput].includes(resolve(workingDirectory, selected[1].entryPoint))) {
      throw new Error('RUNTIME_ENTRY_GROUP_ENTRY_UNRESOLVED');
    }
    // The chunks this program can load: its static imports and every lazy
    // import, transitively. Another program's output is never one of them.
    const closure = new Set<string>([entry.output]), pending = [entry.output];
    while (pending.length) {
      const path = pending.pop();
      const output = path === undefined ? undefined : byPath.get(path)?.[1];
      if (!output) throw new Error('RUNTIME_ENTRY_GROUP_OUTPUT_UNEXPECTED');
      for (const edge of output.imports) {
        if (edge.external) continue;
        const target = resolve(workingDirectory, edge.path);
        if (outputs.has(target)) throw new Error('RUNTIME_ENTRY_GROUP_ENTRY_SHARED');
        if (!closure.has(target)) { closure.add(target); pending.push(target); }
      }
    }
    const scopedOutputs: Metafile['outputs'] = Object.create(null);
    const consumed: string[] = [];
    for (const path of [...closure].sort()) {
      for (const member of [path, `${path}.map`]) {
        const row = byPath.get(member);
        if (row) scopedOutputs[row[0]] = row[1];
      }
      consumed.push(...Object.keys(byPath.get(path)?.[1].inputs ?? {}));
    }
    // The input closure of the entry's generated module, including modules
    // tree-shaken away, plus every input that landed in its chunk closure.
    const root = Object.keys(meta.inputs).find(path => [entry.input, canonicalInput].includes(resolve(workingDirectory, path)));
    if (!root) throw new Error('RUNTIME_ENTRY_GROUP_INPUT_UNRESOLVED');
    const scopedInputs: Metafile['inputs'] = Object.create(null);
    const waiting = [...consumed.reverse(), root];
    while (waiting.length) {
      const path = waiting.pop();
      if (path === undefined || Object.hasOwn(scopedInputs, path)) continue;
      const input = meta.inputs[path];
      if (!input) throw new Error('RUNTIME_ENTRY_GROUP_INPUT_UNRESOLVED');
      scopedInputs[path] = input;
      for (let index = input.imports.length - 1; index >= 0; index--) {
        const imported = input.imports[index];
        if (imported && !imported.external) waiting.push(imported.path);
      }
    }
    members.push(Object.freeze({ input: entry.input, output: entry.output,
      metafile: { inputs: scopedInputs, outputs: scopedOutputs },
      modules: Object.freeze([...closure].filter(path => path !== entry.output).sort()) }));
  }
  await pruneStaleSharedChunks(sharedRoot, byPath);
  return Object.freeze({ metafile: meta, members: Object.freeze(members) });
}

const chunkFilePattern = /chunk-([A-Z0-9]+)\.mjs/gu;

async function canonicalizeSharedChunkNames(
  meta: Metafile,
  byPath: Map<string, readonly [string, Metafile['outputs'][string]]>,
  sharedRoot: string,
  workingDirectory: string,
): Promise<Metafile> {
  const chunkPaths: string[] = [];
  for (const path of byPath.keys()) {
    if (path.endsWith('.mjs') && inside(sharedRoot, path)) chunkPaths.push(path);
  }
  if (chunkPaths.length === 0) return meta;
  if (chunkPaths.some(path => !existsSync(path))) return meta;
  const chunkContents = new Map<string, string>();
  const oldNameByPath = new Map<string, string>();
  const pathByOldName = new Map<string, string>();
  for (const path of chunkPaths.sort()) {
    const name = basename(path);
    oldNameByPath.set(path, name);
    pathByOldName.set(name, path);
    chunkContents.set(path, await readFile(path, 'utf8'));
  }
  // Compute root-independent canonical IDs by iterating over normalized chunk
  // contents (replacing sibling chunk filenames with their current hash).
  let currentIds = new Map<string, string>();
  for (const [path, text] of chunkContents) {
    const masked = text.replace(chunkFilePattern, (match) => (pathByOldName.has(match) ? 'chunk-000000000000.mjs' : match));
    const id = createHash('sha256').update(masked).digest('hex').slice(0, 12).toUpperCase();
    currentIds.set(path, id);
  }
  for (let round = 0; round < 3; round++) {
    const nextIds = new Map<string, string>();
    for (const [path, text] of chunkContents) {
      const normalized = text.replace(chunkFilePattern, (match) => {
        const target = pathByOldName.get(match);
        return target ? `chunk-${currentIds.get(target)}.mjs` : match;
      });
      nextIds.set(path, createHash('sha256').update(normalized).digest('hex').slice(0, 12).toUpperCase());
    }
    const unchanged = [...nextIds].every(([path, id]) => currentIds.get(path) === id);
    currentIds = nextIds;
    if (unchanged) break;
  }
  const usedIds = new Set<string>();
  const nameMap = new Map<string, string>();
  for (const path of [...chunkContents.keys()].sort((left, right) => {
    const leftId = currentIds.get(left) ?? '';
    const rightId = currentIds.get(right) ?? '';
    return leftId.localeCompare(rightId) || left.localeCompare(right);
  })) {
    const oldName = oldNameByPath.get(path) ?? '';
    let id = currentIds.get(path) ?? '000000000000';
    let suffix = 1;
    while (usedIds.has(id)) {
      suffix += 1;
      id = createHash('sha256').update(`${currentIds.get(path)}:${suffix}`).digest('hex').slice(0, 12).toUpperCase();
    }
    usedIds.add(id);
    nameMap.set(oldName, `chunk-${id}.mjs`);
  }
  const changedEntries = [...nameMap].filter(([oldName, newName]) => oldName !== newName);
  if (changedEntries.length === 0) return meta;
  const rewriteText = (text: string) => text.replace(chunkFilePattern, (match) => nameMap.get(match) ?? match);
  const rewritePath = (filePath: string) => {
    const baseName = basename(filePath);
    if (nameMap.has(baseName)) return `${filePath.slice(0, filePath.length - baseName.length)}${nameMap.get(baseName)}`;
    if (baseName.endsWith('.map')) {
      const mjsName = baseName.slice(0, -'.map'.length);
      if (nameMap.has(mjsName)) return `${filePath.slice(0, filePath.length - baseName.length)}${nameMap.get(mjsName)}.map`;
    }
    return filePath;
  };
  // Rewrite all emitted .mjs and .mjs.map contents before renaming chunk files.
  for (const path of byPath.keys()) {
    if (!existsSync(path)) continue;
    const original = await readFile(path, 'utf8');
    const updated = rewriteText(original);
    if (updated !== original) await writeFile(path, updated, 'utf8');
  }
  // Two-phase rename prevents collisions when new names overlap old names.
  const tempMoves: Array<readonly [string, string]> = [];
  for (const [oldName, newName] of changedEntries) {
    const oldPath = pathByOldName.get(oldName);
    if (!oldPath) continue;
    for (const ext of ['', '.map']) {
      const source = `${oldPath}${ext}`;
      if (!existsSync(source)) continue;
      const temp = `${oldPath}.renaming${ext}`;
      const target = `${sharedRoot}${sep}${newName}${ext}`;
      await rename(source, temp);
      tempMoves.push([temp, target]);
    }
  }
  for (const [temp, target] of tempMoves) await rename(temp, target);
  // Update both metafile and lookup map in place so downstream closure logic sees canonical names.
  const updatedOutputs: Metafile['outputs'] = Object.create(null);
  const nextByPath = new Map<string, readonly [string, Metafile['outputs'][string]]>();
  for (const [key, output] of Object.entries(meta.outputs)) {
    const newKey = rewritePath(key);
    const updatedOutput: Metafile['outputs'][string] = {
      ...output,
      imports: output.imports.map(edge => (edge.external ? edge : { ...edge, path: rewritePath(edge.path) })),
    };
    updatedOutputs[newKey] = updatedOutput;
    nextByPath.set(resolve(workingDirectory, newKey), [newKey, updatedOutput]);
  }
  byPath.clear();
  for (const [path, row] of nextByPath) byPath.set(path, row);
  return { ...meta, outputs: updatedOutputs };
}
