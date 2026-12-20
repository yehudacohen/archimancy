import type { BigIntStats } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { types } from 'node:util';
import type { BuildOptions, Plugin, PluginBuild } from 'esbuild';
import ts from 'typescript';
import { readApplicationDiscoveryInputBytes } from '../pipeline/application-discovery-inputs.js';
import type { ApplicationBuildMetafileResolutionObservation } from './application-build-resolution-coverage.js';
import { ArtifactWitnessSession, revalidateArtifactFileWitnesses, type ArtifactWitnessSnapshot } from './artifact-build-witnesses.js';
import { isProtectedApplicationBuildInputPath } from './application-build-input-observation.js';

const maximumBytes = 64 * 1024, maximumMembers = 256, maximumDepth = 12;
const discoveryOptions = new Set(['absWorkingDir', 'entryPoints', 'bundle', 'platform', 'format', 'target', 'nodePaths', 'tsconfigRaw', 'outfile', 'banner', 'external', 'write', 'metafile']);
const httpOptions = new Set(['absWorkingDir', 'entryPoints', 'outfile', 'bundle', 'format', 'platform', 'mainFields', 'define', 'target',
  'legalComments', 'minify', 'keepNames', 'lineLimit', 'sourcemap', 'sourcesContent', 'write', 'metafile', 'nodePaths', 'banner']);
const discoveryOverrides = new Set(['write', 'metafile']);
const httpOverrides = new Set<string>();
const plain = (value: object) => { const prototype = Object.getPrototypeOf(value); return prototype === Object.prototype || prototype === null; };
const property = (value: object, key: PropertyKey): unknown => {
  const row = Object.getOwnPropertyDescriptor(value, key);
  if (!row || !Object.hasOwn(row, 'value') || !row.enumerable) throw Error('CONFIGURATION_UNOBSERVABLE');
  return row.value;
};
// Encode only fresh bounded DATA. Never invoke toJSON/accessors or serialize
// functions, plugin objects, graph bodies, environment or private option values.
function encoded(value: unknown): string {
  let members = 0, bytes = 0;
  const visit = (input: unknown, depth: number): string => {
    if (++members > maximumMembers || depth > maximumDepth) throw Error('CONFIGURATION_BOUND');
    if (input === undefined) return '["undefined"]';
    if (input === null) return 'null';
    if (typeof input === 'boolean') return input ? 'true' : 'false';
    if (typeof input === 'string') {
      bytes += Buffer.byteLength(input); if (bytes > maximumBytes) throw Error('CONFIGURATION_BOUND');
      return JSON.stringify(input);
    }
    if (typeof input === 'number' && Number.isFinite(input)) return '["number",' + JSON.stringify(Object.is(input, -0) ? '-0' : String(input)) + ']';
    if (typeof input !== 'object' || input === null || types.isProxy(input)) throw Error('CONFIGURATION_UNOBSERVABLE');
    if (Array.isArray(input)) {
      if (input.length > maximumMembers || Reflect.ownKeys(input).length !== input.length + 1) throw Error('CONFIGURATION_UNOBSERVABLE');
      const output = [];
      for (let index = 0; index < input.length; index++) output.push(visit(property(input, String(index)), depth + 1));
      return '["array",[' + output.join(',') + ']]';
    }
    if (!plain(input)) throw Error('CONFIGURATION_UNOBSERVABLE');
    const keys = Reflect.ownKeys(input);
    if (keys.length > maximumMembers || keys.some(key => typeof key !== 'string')) throw Error('CONFIGURATION_UNOBSERVABLE');
    const output = [];
    for (const key of keys.sort()) {
      if (typeof key !== 'string') throw Error('CONFIGURATION_UNOBSERVABLE');
      bytes += Buffer.byteLength(key); if (bytes > maximumBytes) throw Error('CONFIGURATION_BOUND');
      output.push('[' + JSON.stringify(key) + ',' + visit(property(input, key), depth + 1) + ']');
    }
    return '["record",[' + output.join(',') + ']]';
  };
  const result = visit(value, 0);
  if (Buffer.byteLength(result) > maximumBytes) throw Error('CONFIGURATION_BOUND');
  return result;
}
// Compare against the already captured Source schema before traversing actual
// values. Unknown nested keys are rejected without reading their descriptors.
function matchesExpected(description: string, value: unknown): boolean {
  const compare = (shape: unknown, actual: unknown): boolean => {
    if (shape === null || typeof shape === 'string' || typeof shape === 'boolean') return Object.is(shape, actual);
    if (!Array.isArray(shape)) return false;
    if (shape[0] === 'undefined') return actual === undefined;
    if (shape[0] === 'number') return typeof actual === 'number' && Number.isFinite(actual)
      && (Object.is(actual, -0) ? '-0' : String(actual)) === shape[1];
    if (!actual || typeof actual !== 'object' || types.isProxy(actual)) return false;
    const children: unknown = shape[1];
    if (!Array.isArray(children)) return false;
    if (shape[0] === 'array') {
      if (!Array.isArray(actual) || actual.length !== children.length
        || Reflect.ownKeys(actual).length !== actual.length + 1) return false;
      return children.every((child, index) => compare(child, property(actual, String(index))));
    }
    if (shape[0] !== 'record' || Array.isArray(actual) || !plain(actual)) return false;
    const names = new Set<string>();
    for (const row of children) {
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string') return false;
      names.add(row[0]);
    }
    const keys = Reflect.ownKeys(actual);
    if (keys.length !== names.size || keys.some(key => typeof key !== 'string' || !names.has(key))) return false;
    return children.every(row => Array.isArray(row) && compare(row[1], property(actual, row[0])));
  };
  return compare(JSON.parse(description), value);
}
interface ExpectedPlugin { readonly plugin: object; readonly name: string; readonly setup: unknown; }
function pluginRows(value: unknown): readonly ExpectedPlugin[] {
  if (!Array.isArray(value) || types.isProxy(value) || value.length > 16
    || Reflect.ownKeys(value).length !== value.length + 1) throw Error('CONFIGURATION_UNOBSERVABLE');
  const rows = [];
  for (let index = 0; index < value.length; index++) {
    const plugin = property(value, String(index));
    if (!plugin || typeof plugin !== 'object' || types.isProxy(plugin) || !plain(plugin)) throw Error('CONFIGURATION_UNOBSERVABLE');
    const name = property(plugin, 'name'), setup = property(plugin, 'setup');
    if (typeof name !== 'string' || name.length > 256 || typeof setup !== 'function') throw Error('CONFIGURATION_UNOBSERVABLE');
    rows.push({ plugin, name, setup });
  }
  return rows;
}
function optionRows(value: unknown, optionNames: ReadonlySet<string>): Map<string, string> {
  if (!value || typeof value !== 'object' || types.isProxy(value) || !plain(value)) throw Error('CONFIGURATION_UNOBSERVABLE');
  const keys = Reflect.ownKeys(value);
  if (keys.length > 64 || keys.some(key => typeof key !== 'string')) throw Error('CONFIGURATION_UNOBSERVABLE');
  const rows = new Map<string, string>(); let bytes = 0;
  for (const key of keys) {
    if (typeof key !== 'string') throw Error('CONFIGURATION_UNOBSERVABLE');
    if (key === 'plugins') continue;
    if (!optionNames.has(key)) throw Error('CONFIGURATION_UNOBSERVABLE');
    const text = encoded(property(value, key)); bytes += Buffer.byteLength(key) + Buffer.byteLength(text);
    if (bytes > maximumBytes) throw Error('CONFIGURATION_BOUND');
    rows.set(key, text);
  }
  return rows;
}

/** @internal Source-owned canonical options only. Observe the actual final
 * builder initialOptions, including write/metafile caller overrides, without
 * reading unknown option values or inspecting plugin function bodies. Setup/start/end changes
 * disable witness eligibility; the original build/result is untouched.
 * This does not prove implicit SDK defaults, package metadata or external
 * configuration, and NEVER sets a complete configuration/cache flag. */
export function compilerBuildConfigurationPlugin(witness: ArtifactWitnessSession, canonical: BuildOptions, family: 'discovery' | 'http') {
  const http = family === 'http', overrides = http ? httpOverrides : discoveryOverrides;
  let expected: Map<string, string> | undefined, plugins: readonly ExpectedPlugin[] | undefined;
  try { expected = optionRows(canonical, http ? httpOptions : discoveryOptions); plugins = pluginRows(Object.hasOwn(canonical, 'plugins') ? property(canonical, 'plugins') : []); }
  catch { /* An unobservable constructor can still take its ordinary build path. */ }
  const observerName = http ? 'archimancy-http-configuration-witness' : 'archimancy-discovery-configuration-witness';
  const label = http ? 'compiler-http-configuration/v1' : 'compiler-discovery-configuration/v1';
  let originalSetup: Plugin['setup'] | undefined;
  const observer = { name: observerName,
    setup(build: Pick<PluginBuild, 'initialOptions' | 'onStart' | 'onEnd'>) {
      let started = false, before: string | undefined;
      const snapshot = (): string => {
        if (!expected || !plugins) throw Error('CONFIGURATION_UNOBSERVABLE');
        const options: unknown = build.initialOptions;
        if (!options || typeof options !== 'object' || types.isProxy(options) || !plain(options)) throw Error('CONFIGURATION_UNOBSERVABLE');
        // Reject unknown option keys BEFORE their values can be inspected.
        for (const key of Reflect.ownKeys(options)) if (typeof key !== 'string'
          || key !== 'plugins' && !expected.has(key) && !overrides.has(key)) throw Error('CONFIGURATION_UNOBSERVABLE');
        const actual = new Map<string, string>();
        for (const [key, value] of expected) if (!overrides.has(key)) {
          if (!matchesExpected(value, property(options, key))) throw Error('CONFIGURATION_CHANGED');
          actual.set(key, value);
        }
        for (const key of overrides) if (Object.hasOwn(options, key)) {
          const value = property(options, key);
          if (value !== undefined && typeof value !== 'boolean') throw Error('CONFIGURATION_UNOBSERVABLE');
          actual.set(key, encoded(value));
        }
        const actualPlugins = pluginRows(property(options, 'plugins'));
        const position = plugins.length;
        if (actualPlugins.length !== plugins.length + 1) throw Error('CONFIGURATION_CHANGED');
        for (let index = 0; index < plugins.length; index++) {
          const original = plugins[index], current = actualPlugins[index];
          if (!original || !current || current.plugin !== original.plugin || current.name !== original.name || current.setup !== original.setup) throw Error('CONFIGURATION_CHANGED');
        }
        const self = actualPlugins[position];
        if (self?.plugin !== observer || self.name !== observerName || self.setup !== originalSetup) throw Error('CONFIGURATION_CHANGED');
        const current = Object.create(null);
        for (const [key, value] of [...actual].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) current[key] = value;
        const description = encoded(Object.assign(Object.create(null), { version: 1, options: current,
          plugins: actualPlugins.map(row => row.name), observedWorkingDirectory: process.cwd() }));
        if (Buffer.byteLength(description) > maximumBytes) throw Error('CONFIGURATION_BOUND');
        return description;
      };
      // Both producers install this after their maintained plugin list.
      let setupDescription: string | undefined;
      try { setupDescription = snapshot(); }
      catch { witness.ineligible('configuration-unclosed'); }
      build.onStart(() => {
        if (started) { witness.ineligible('configuration-unclosed'); return; }
        started = true;
        try {
          if (setupDescription === undefined || snapshot() !== setupDescription) throw Error('CONFIGURATION_CHANGED');
          before = setupDescription; witness.transformed(label, before);
        } catch { before = undefined; witness.ineligible('configuration-unclosed'); }
      });
      build.onEnd(() => {
        try { if (!started || before === undefined || snapshot() !== before) witness.ineligible('configuration-unclosed'); }
        catch { witness.ineligible('configuration-unclosed'); }
        finally { started = false; before = undefined; }
      });
    },
  } satisfies Plugin;
  originalSetup = observer.setup;
  return observer;
}


/** Record absent default TypeScript configuration candidates on the native
 * file paths an HTTP build reported. A present, broken-symlink, inaccessible
 * or excessive candidate set stays unsupported without opening any config.
 * This late inventory does not establish what the completed SDK parsed. The
 * driver must fence the same set before and after a future eligible build. */
export async function observeAbsentImplicitCompilerConfiguration(
  witness: ArtifactWitnessSession,
  observed: ApplicationBuildMetafileResolutionObservation,
): Promise<void> {
  if (witness.capacityExceeded()) return;
  const directories = new Set<string>();
  for (const row of observed.paths) {
    if (row.external) continue;
    let directory = dirname(row.path);
    while (!directories.has(directory)) {
      if (directory.length > 4096 || directories.size === 256) return;
      directories.add(directory);
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  if (directories.size === 0) return;
  const absent: string[] = [];
  for (const directory of directories) {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const path = join(directory, name);
      try {
        await lstat(path);
        return;
      } catch (cause) {
        const code = cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
        if (code !== 'ENOENT') return;
        absent.push(path);
      }
    }
  }
  for (const path of absent) witness.probe(path, false);
}

const defaultNames = ['package.json', 'tsconfig.json', 'jsconfig.json'] as const;
const maximumDirectories = 256;
const maximumManifestBytes = 2 * 1024 * 1024;
const maximumMetadataReadBytes = 16 * 1024 * 1024;

function sameMetadataStamp(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.uid === b.uid
    && a.gid === b.gid && a.nlink === b.nlink && a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs;
}

function canonicalAbsolute(path: string): boolean {
  return path.length <= 4096 && isAbsolute(path) && resolve(path) === path && !/[\0\r\n]/u.test(path);
}

function within(root: string, path: string): boolean {
  const member = relative(root, path);
  return member === '' || !isAbsolute(member) && member !== '..' && !member.startsWith('..' + sep);
}

/**
 * Observe regular package metadata and self-contained TypeScript
 * configuration for a closed, caller-owned directory inventory. An actual
 * early-build or replay caller supplies physical roots and expected import
 * directories. The root is a read restriction and never grants authority.
 * Directory coverage alone cannot certify which files a native build consumed.
 */
export async function captureCompilerMetadataFence(
  suppliedDirectories: readonly string[],
  suppliedRoots: readonly string[],
  standaloneConfigurationRoot?: string,
): Promise<Readonly<{ directories: readonly string[]; snapshot: ArtifactWitnessSnapshot; assertCurrent(): Promise<boolean> }> | undefined> {
  if (suppliedDirectories.length > maximumDirectories
    || suppliedRoots.length === 0 || suppliedRoots.length > maximumDirectories) return;
  const roots = [...new Set(suppliedRoots)], inputs = [...new Set(suppliedDirectories)];
  if (roots.some(root => !canonicalAbsolute(root) || dirname(root) === root)) return;
  const directories = new Map<string, BigIntStats>();
  try {
    for (const root of roots) {
      if (!(await lstat(root)).isDirectory() || await realpath(root) !== root) return;
    }
    for (const supplied of inputs) {
      if (!canonicalAbsolute(supplied) || !roots.some(root => within(root, supplied))) return;
      let directory = supplied;
      while (!directories.has(directory)) {
        if (directories.size === maximumDirectories || isProtectedApplicationBuildInputPath(directory)) return;
        const stamp = await lstat(directory, { bigint: true });
        if (!stamp.isDirectory() || await realpath(directory) !== directory) return;
        directories.set(directory, stamp);
        const parent = dirname(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    if (!directories.size) return;
    const witness = new ArtifactWitnessSession({
      maximumWitnesses: maximumDirectories * defaultNames.length,
      maximumReadBytes: maximumMetadataReadBytes,
    });
    const manifests = new Map<string, BigIntStats>();
    for (const directory of [...directories.keys()].sort()) {
      for (const name of defaultNames) {
        const path = join(directory, name);
        let info: BigIntStats;
        try { info = await lstat(path, { bigint: true }); }
        catch (cause) {
          const code = cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
          if (code !== 'ENOENT') return;
          witness.probe(path, false);
          continue;
        }
        if (!info.isFile() || info.size > BigInt(maximumManifestBytes)
          || !roots.some(root => within(root, directory))) return;
        if (name === 'package.json') {
          if (!await witness.observeFile(path, Number(info.size))) return;
        } else {
          // A standalone JSONC config is part of the consumed parser inputs.
          // An extends chain can select other files or packages.
          if (!standaloneConfigurationRoot || !within(standaloneConfigurationRoot, directory)) return;
          const bytes = await readApplicationDiscoveryInputBytes(path, maximumManifestBytes);
          if (!bytes || BigInt(bytes.length) !== info.size) return;
          const parsed = ts.parseConfigFileTextToJson(path, bytes.toString('utf8'));
          const config: unknown = parsed.config;
          if (parsed.error || !config || typeof config !== 'object' || Array.isArray(config)
            || Object.hasOwn(config, 'extends') || Object.hasOwn(config, 'references')) return;
          witness.file(path, bytes);
        }
        if (!sameMetadataStamp(info, await lstat(path, { bigint: true }))) return;
        manifests.set(path, info);
      }
    }
    if (witness.observation().incomplete) return;
    const snapshot = witness.snapshot();
    const stampsCurrent = async () => {
      for (const [path, stamp] of [...directories, ...manifests]) {
        if (!sameMetadataStamp(stamp, await lstat(path, { bigint: true })) || await realpath(path) !== path) return false;
      }
      return true;
    };
    const assertCurrent = async () => {
      try {
        return await stampsCurrent() && await revalidateArtifactFileWitnesses(snapshot) === undefined
          && await stampsCurrent();
      } catch { return false; }
    };
    if (!await stampsCurrent()) return;
    return Object.freeze({ directories: Object.freeze([...directories.keys()].sort()), snapshot, assertCurrent });
  } catch { return undefined; }
}
