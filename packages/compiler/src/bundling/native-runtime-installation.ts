import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Metafile } from 'esbuild';
import ts from 'typescript';
import {
  ownedDependencyPatches,
  ownedDependencyPatchSupportedVersions,
  unsupportedOwnedDependencyPatchVersionError,
} from './owned-dependency-patches.js';
import { declaresPlatformRestriction, inspectInstalledRuntimePackages, installedNativeServerRuntimeExternals, type InstalledRuntimePackage, packageImportName } from './native-runtime-package.js';

interface LockedPackage {
  readonly name: string;
  readonly resolution: string;
  readonly registry: string | undefined;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly integrity: string;
}

interface InstallationLock {
  readonly directory: string;
  readonly packages: ReadonlyMap<string, LockedPackage>;
  readonly trusted: ReadonlySet<string>;
  readonly explicitTrust: boolean;
  readonly patched: Readonly<Record<string, unknown>>;
}

export interface NativeRuntimeInstallPackage {
  readonly alias: string;
  readonly root: string;
  readonly lock: InstallationLock;
  readonly needsBuildTools: boolean;
}

export interface NativeRuntimeInstallation {
  readonly manifest: string;
  readonly lockfile: string;
  readonly files: readonly { readonly file: string; readonly bytes: Buffer }[];
  readonly needsBuildTools: boolean;
}

type OutputImport = Metafile['outputs'][string]['imports'][number];
const nativeImports = new WeakMap<OutputImport, NativeRuntimeInstallPackage>();
const compilerDirectory = dirname(fileURLToPath(import.meta.url));
const exactVersion = /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/u;
const integrityPattern = /^(sha(?:512|384|256|1))-([A-Za-z0-9+/]+={0,2})$/u;

function fields(value: unknown): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value));
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function lockedPackage(row: unknown): LockedPackage | undefined {
  if (!Array.isArray(row) || typeof row[0] !== 'string') return undefined;
  const match = /^((?:@[^/@]+\/)?[^/@]+)@(.+)$/u.exec(row[0]);
  if (!match?.[1] || !match[2] || packageImportName(match[1]) !== match[1]) return undefined;
  const registry = typeof row[1] === 'string' ? row[1] : undefined;
  const integrity: unknown = row[registry === undefined ? 2 : 3];
  if (typeof integrity !== 'string' || !integrityPattern.test(integrity)) return undefined;
  return { name: match[1], resolution: match[2], registry, meta: fields(row[registry === undefined ? 1 : 2]), integrity };
}

function readLock(directory: string): InstallationLock | undefined {
  const path = join(directory, 'bun.lock');
  if (!existsSync(path)) return undefined;
  const parsed = ts.parseConfigFileTextToJson('bun.lock', readFileSync(path, 'utf8'));
  const lock = fields(parsed.config);
  if (parsed.error || lock.lockfileVersion !== 1) throw new Error('NATIVE_RUNTIME_LOCK_UNSUPPORTED');
  const packages = new Map<string, LockedPackage>();
  for (const [key, row] of Object.entries(fields(lock.packages))) {
    const parsed = lockedPackage(row);
    if (parsed) packages.set(key, parsed);
  }
  const manifest = join(directory, 'package.json');
  const authored = existsSync(manifest) ? fields(JSON.parse(readFileSync(manifest, 'utf8'))) : {};
  return { directory, packages, trusted: new Set(strings(authored.trustedDependencies ?? lock.trustedDependencies)),
    explicitTrust: Array.isArray(authored.trustedDependencies ?? lock.trustedDependencies),
    patched: fields(authored.patchedDependencies ?? lock.patchedDependencies) };
}

function packageCoordinates(key: string): string[] {
  const parts = key.split('/');
  const names: string[] = [];
  while (parts.length) {
    const first = parts.shift();
    if (!first) break;
    names.push(first.startsWith('@') ? first + '/' + parts.shift() : first);
  }
  return names;
}

function dependencyKey(lock: InstallationLock, owner: string, name: string): string | undefined {
  const parts = packageCoordinates(owner);
  for (let count = parts.length; count >= 0; count--) {
    const key = [...parts.slice(0, count), name].join('/');
    if (lock.packages.has(key)) return key;
  }
  return undefined;
}

function dependencies(row: LockedPackage): ReadonlyMap<string, boolean> {
  const result = new Map<string, boolean>();
  const peers = fields(row.meta.peerDependencies);
  const optionalPeers = new Set(strings(row.meta.optionalPeers));
  for (const [name, value] of Object.entries(peers)) {
    if (typeof value === 'string') result.set(name, optionalPeers.has(name) || fields(fields(row.meta.peerDependenciesMeta)[name]).optional === true);
  }
  for (const name of Object.keys(fields(row.meta.dependencies))) result.set(name, false);
  for (const name of Object.keys(fields(row.meta.optionalDependencies))) result.set(name, true);
  return result;
}

function physicalLockKey(lock: InstallationLock, pkg: InstalledRuntimePackage): string | undefined {
  const parts = relative(lock.directory, pkg.root).split(sep);
  if (parts[0] === '..' || parts.includes('.bun')) return undefined;
  if (!parts.includes('node_modules')) return undefined;
  return parts.slice(parts.indexOf('node_modules')).filter(part => part !== 'node_modules').join('/');
}

function matchesInstalled(row: LockedPackage, pkg: InstalledRuntimePackage): boolean {
  return row.name === pkg.name && (row.resolution === pkg.version || row.registry === undefined && row.resolution.endsWith('.tgz'));
}

/** Resolve installer input from the same physical package picked by the bundler.
 * A workspace link or missing lock row has no registry artifact to install. */
export function nativeRuntimeInstallSelector(applicationEntrypoint?: string) {
  const inspector = inspectInstalledRuntimePackages();
  const locks = new Map<string, InstallationLock | undefined>();
  const roots = new Map<string, { readonly lock: InstallationLock; readonly root: string } | undefined>();
  const selections = new Map<string, NativeRuntimeInstallPackage | undefined>();

  const nearestLock = (start: string) => {
    let directory = start;
    while (true) {
      if (!locks.has(directory)) locks.set(directory, readLock(directory));
      const lock = locks.get(directory);
      if (lock) return lock;
      const parent = dirname(directory);
      if (parent === directory) return undefined;
      directory = parent;
    }
  };
  function* candidates(pkg: InstalledRuntimePackage): IterableIterator<InstallationLock> {
    const directories = [pkg.root, ...(applicationEntrypoint ? [dirname(resolve(applicationEntrypoint))] : []), compilerDirectory];
    const seen = new Set<InstallationLock>();
    for (const directory of directories) {
      const lock = nearestLock(directory);
      if (!lock || seen.has(lock)) continue;
      seen.add(lock);
      yield lock;
    }
  }
  const locate = (pkg: InstalledRuntimePackage) => {
    if (roots.has(pkg.root)) return roots.get(pkg.root);
    for (const lock of candidates(pkg)) {
      const physical = physicalLockKey(lock, pkg);
      const row = physical ? lock.packages.get(physical) : undefined;
      const keys = row && matchesInstalled(row, pkg) && physical ? [physical]
        : [...lock.packages].flatMap(([key, row]) => matchesInstalled(row, pkg) ? [key] : []);
      const [root, ...ambiguous] = keys.filter(key => [...pkg.dependencies.keys()].every(name => {
        const installed = inspector.installed(pkg, name);
        const referenced = dependencyKey(lock, key, name);
        const child = referenced && lock.packages.get(referenced);
        return !installed || Boolean(child && matchesInstalled(child, installed));
      }));
      if (!root || ambiguous.length > 0) continue;
      const located = { root, lock };
      roots.set(pkg.root, located);
      return located;
    }
    roots.set(pkg.root, undefined);
    return undefined;
  };
  return {
    select(pkg: InstalledRuntimePackage): NativeRuntimeInstallPackage | undefined {
      if (selections.has(pkg.root)) return selections.get(pkg.root);
      const located = locate(pkg);
      if (!located) return undefined;
      const identity = lockedClosureIdentity(located.lock, located.root);
      const needsBuildTools = [...inspector.closure([pkg])].some(pkg => pkg.gypfile === true
        || pkg.gypfile !== false && existsSync(join(pkg.root, 'binding.gyp')));
      const selection = { ...located, alias: '@archimancy-native/pkg-' + identity, needsBuildTools };
      selections.set(pkg.root, selection);
      return selection;
    },
    hasPlatformOptionalDependency(pkg: InstalledRuntimePackage): boolean {
      const selected = locate(pkg);
      if (!selected) return false;
      for (const name of pkg.optionalDependencies) {
        const key = dependencyKey(selected.lock, selected.root, name);
        const row = key && selected.lock.packages.get(key);
        if (row && declaresPlatformRestriction(row.meta)) return true;
      }
      return false;
    },
  };
}

export function nativeServerRuntimeExternals(applicationEntrypoint: string): readonly string[] {
  const selection = nativeRuntimeInstallSelector(applicationEntrypoint);
  return installedNativeServerRuntimeExternals(applicationEntrypoint, selection.hasPlatformOptionalDependency);
}

function lockedClosureIdentity(lock: InstallationLock, root: string): string {
  const visited = new Set<string>();
  const pending = [root];
  for (const key of pending) {
    if (visited.has(key)) continue;
    visited.add(key);
    const row = lock.packages.get(key);
    if (!row) continue;
    for (const name of dependencies(row).keys()) {
      const child = dependencyKey(lock, key, name);
      if (child && !visited.has(child)) pending.push(child);
    }
  }
  return createHash('sha256').update(JSON.stringify([root, lock.explicitTrust, [...visited].sort().map(key => {
    const row = lock.packages.get(key);
    return [key, row, row ? packagePatch(lock, row)?.file : undefined, row ? lock.trusted.has(row.name) : false];
  })]))
    .digest('hex').slice(0, 32);
}

/** Attribute retained imports to their original build result. Scoped
 * metafiles keep these import objects when they select an entry or chunk. */
export function rememberNativeRuntimeImports(metafile: Metafile, recognized: ReadonlyMap<string, NativeRuntimeInstallPackage>): void {
  for (const output of Object.values(metafile.outputs)) for (const edge of output.imports) {
    const selected = edge.external && recognized.get(edge.path);
    if (selected) nativeImports.set(edge, selected);
  }
}

export function nativeRuntimeImports(metafile: Metafile): readonly NativeRuntimeInstallPackage[] {
  const result = new Map<string, NativeRuntimeInstallPackage>();
  for (const output of Object.values(metafile.outputs)) for (const edge of output.imports) {
    const selection = nativeImports.get(edge);
    if (selection) result.set(selection.alias, selection);
    else if (edge.external && edge.path.startsWith('@archimancy-native/pkg-')) throw new Error('NATIVE_RUNTIME_LOCK_SELECTION_MISSING');
  }
  return [...result.values()];
}

function portableLockInputFile(lock: InstallationLock, row: LockedPackage,
  member: string, directory: 'archives' | 'patches', extension: '.tgz' | '.patch'): { readonly file: string; readonly bytes: Buffer } {
  if (!member.endsWith(extension) || isAbsolute(member)) throw new Error('NATIVE_RUNTIME_LOCK_SOURCE_UNSUPPORTED: package=' + row.name);
  const relativeMember = relative(lock.directory, resolve(lock.directory, member));
  if (relativeMember === '..' || relativeMember.startsWith('..' + sep) || relativeMember.split(sep).some(part => /^\.env(?:\.|$)/iu.test(part))) {
    throw new Error('NATIVE_RUNTIME_LOCK_SOURCE_UNSUPPORTED: package=' + row.name);
  }
  const path = realpathSync(join(lock.directory, relativeMember));
  const physical = relative(realpathSync(lock.directory), path);
  if (isAbsolute(physical) || physical === '..' || physical.startsWith('..' + sep)
    || physical.split(sep).some(part => /^\.env(?:\.|$)/iu.test(part))) {
    throw new Error('NATIVE_RUNTIME_LOCK_SOURCE_UNSUPPORTED: package=' + row.name);
  }
  const bytes = readFileSync(path);
  return { file: directory + '/' + createHash('sha256').update(bytes).digest('hex') + extension, bytes };
}

function packageArchive(lock: InstallationLock, row: LockedPackage): { readonly file: string; readonly bytes: Buffer } {
  const archive = portableLockInputFile(lock, row, row.resolution.replace(/^file:/u, ''), 'archives', '.tgz');
  const match = integrityPattern.exec(row.integrity);
  if (!match?.[1] || createHash(match[1]).update(archive.bytes).digest('base64') !== match[2]) {
    throw new Error('NATIVE_RUNTIME_LOCK_INTEGRITY_CHANGED: package=' + row.name);
  }
  return archive;
}

function packagePatch(lock: InstallationLock, row: LockedPackage): { readonly file: string; readonly bytes: Buffer } | undefined {
  const key = row.name + '@' + row.resolution;
  const value = lock.patched[key];
  if (value === undefined) {
    const owned = ownedDependencyPatches.get(key);
    if (owned) {
      return { file: 'patches/' + createHash('sha256').update(owned).digest('hex') + '.patch', bytes: owned };
    }
    const supported = ownedDependencyPatchSupportedVersions(row.name);
    if (supported) {
      throw unsupportedOwnedDependencyPatchVersionError(row.name, row.resolution, supported);
    }
    return undefined;
  }
  if (typeof value !== 'string') throw new Error('NATIVE_RUNTIME_LOCK_SOURCE_UNSUPPORTED: package=' + row.name);
  return portableLockInputFile(lock, row, value, 'patches', '.patch');
}

/** Preserve Bun's pinned package rows and relative resolution choices. Scope
 * nested copies under each root alias when they cannot share a resolution. */
export function nativeRuntimeInstallation(selections: readonly NativeRuntimeInstallPackage[]): NativeRuntimeInstallation | undefined {
  if (!selections.length) return undefined;
  const manifestDeps = new Map<string, string>();
  const packageRows = new Map<string, readonly unknown[]>();
  const positions = new Map<string, { readonly lock: InstallationLock; readonly key: string }>();
  const files = new Map<string, { readonly file: string; readonly bytes: Buffer }>();
  const patches = new Map<string, string>();
  const trusted = new Map<string, boolean>();
  const explicitTrust = selections.some(selected => selected.lock.explicitTrust);
  const pending: { readonly target: string; readonly lock: InstallationLock; readonly key: string }[] = [];

  const place = (target: string, lock: InstallationLock, key: string) => {
    const existing = positions.get(target);
    if (existing) {
      if (existing.lock !== lock || existing.key !== key) throw new Error('NATIVE_RUNTIME_LOCK_DEPENDENCY_CONFLICT');
      return packageRows.get(target)?.[0];
    }
    const row = lock.packages.get(key);
    if (!row) throw new Error('NATIVE_RUNTIME_LOCK_SELECTION_MISSING');
    const patch = packagePatch(lock, row);
    if (patch) {
      const key = row.name + '@' + row.resolution;
      const previous = patches.get(key);
      if (previous && previous !== patch.file) throw new Error('NATIVE_RUNTIME_LOCK_DEPENDENCY_CONFLICT: package=' + row.name);
      patches.set(key, patch.file);
      files.set(patch.file, patch);
    }
    let resolution = row.resolution;
    if (row.registry === undefined) {
      const archive = packageArchive(lock, row);
      files.set(archive.file, archive);
      resolution = './' + archive.file;
      packageRows.set(target, [row.name + '@' + resolution, portableLockMetadata(row), row.integrity]);
    } else {
      if (!exactVersion.test(row.resolution) || row.registry && !safeRegistryUrl(row.registry)) {
        throw new Error('NATIVE_RUNTIME_LOCK_SOURCE_UNSUPPORTED: package=' + row.name);
      }
      packageRows.set(target, [row.name + '@' + resolution, row.registry, portableLockMetadata(row), row.integrity]);
    }
    if (lock.explicitTrust) trusted.set(row.name, (trusted.get(row.name) ?? true) && lock.trusted.has(row.name));
    positions.set(target, { lock, key });
    pending.push({ target, lock, key });
    return row.registry === undefined ? 'file:' + resolution : row.name === target ? resolution : 'npm:' + row.name + '@' + resolution;
  };

  for (const selected of [...selections].sort((a, b) => a.alias.localeCompare(b.alias))) {
    if (manifestDeps.has(selected.alias)) continue;
    const value = place(selected.alias, selected.lock, selected.root);
    if (typeof value !== 'string') throw new Error('NATIVE_RUNTIME_LOCK_SELECTION_MISSING');
    manifestDeps.set(selected.alias, value);
  }
  for (const { target, lock, key } of pending) {
    const row = lock.packages.get(key);
    if (!row) throw new Error('NATIVE_RUNTIME_LOCK_SELECTION_MISSING');
    if (row.registry === undefined && dependencies(row).size) {
      // The registered archive can rely on ordinary registry dependencies.
      // Its own file-relative references are outside a portable lock.
      const localEdges = Object.values({ ...fields(row.meta.dependencies), ...fields(row.meta.optionalDependencies) });
      if (localEdges.some(value => typeof value === 'string' && /^(?:file:|link:|\.\.?\/)/u.test(value))) {
        throw new Error('NATIVE_RUNTIME_LOCK_SOURCE_UNSUPPORTED: package=' + row.name);
      }
    }
    const ancestors = packageCoordinates(target);
    for (const [name, optional] of dependencies(row)) {
      const selected = dependencyKey(lock, key, name);
      if (!selected) {
        if (optional) continue;
        throw new Error('NATIVE_RUNTIME_LOCK_DEPENDENCY_MISSING: package=' + row.name + ' dependency=' + name);
      }
      let present: { readonly lock: InstallationLock; readonly key: string } | undefined;
      for (let length = ancestors.length; length >= 0 && !present; length--) {
        present = positions.get([...ancestors.slice(0, length), name].join('/'));
      }
      if (present?.lock === lock && present.key === selected) continue;
      const atRoot = positions.get(name);
      // Reuse a hoisted row unless a different selected copy already owns its name.
      place(!present && !atRoot ? name : target + '/' + name, lock, selected);
    }
  }

  const dependencyManifest = Object.fromEntries([...manifestDeps].sort());
  const name = 'archimancy-native-runtime';
  const trustedDependencies = [...trusted].flatMap(([name, allowed]) => allowed ? [name] : []).sort();
  const patchConfiguration = patches.size ? { patchedDependencies: Object.fromEntries([...patches].sort()) } : {};
  return {
    manifest: JSON.stringify({ name, private: true, dependencies: dependencyManifest, ...patchConfiguration, ...(explicitTrust ? { trustedDependencies } : {}) }),
    lockfile: JSON.stringify({ lockfileVersion: 1, configVersion: 1,
      workspaces: { '': { name, dependencies: dependencyManifest } },
      ...(explicitTrust ? { trustedDependencies } : {}),
      ...patchConfiguration,
      packages: Object.fromEntries([...packageRows].sort()) }, null, 2),
    files: [...files.values()].sort((a, b) => a.file.localeCompare(b.file)),
    needsBuildTools: selections.some(selection => selection.needsBuildTools),
  };
}

function portableLockMetadata(row: LockedPackage): Readonly<Record<string, unknown>> {
  const metadata = new Map<string, unknown>();
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    const dependencies = Object.entries(fields(row.meta[field]));
    for (const [name, value] of dependencies) {
      const version = typeof value === 'string' ? /^(?:npm:((?:@[^/@]+\/)?[^/@]+)@)?([A-Za-z0-9.*~^<>=|+_-][A-Za-z0-9.*~^<>=|+_, \t-]*)$/u.exec(value) : null;
      if (packageImportName(name) !== name || !version || version[1] && packageImportName(version[1]) !== version[1]) {
        throw new Error('NATIVE_RUNTIME_LOCK_SOURCE_UNSUPPORTED: package=' + row.name);
      }
    }
    if (dependencies.length) metadata.set(field, Object.fromEntries(dependencies));
  }
  for (const field of ['optionalPeers', 'os', 'cpu', 'libc']) {
    const value = row.meta[field];
    if (value === undefined) continue;
    const items = typeof value === 'string' ? [value] : strings(value);
    if (items.some(item => field === 'optionalPeers' ? packageImportName(item) !== item : !/^!?[a-zA-Z0-9_*-]+$/u.test(item))) {
      throw new Error('NATIVE_RUNTIME_LOCK_SOURCE_UNSUPPORTED: package=' + row.name);
    }
    metadata.set(field, typeof value === 'string' ? value : items);
  }
  for (const field of ['bin', 'binDir']) {
    const value = row.meta[field];
    if (value === undefined) continue;
    const entries = Object.entries(fields(value));
    const paths = typeof value === 'string' ? [value] : entries.map(([, path]) => path);
    if (paths.some(path => typeof path !== 'string' || !/^(?:\.\/)?[a-zA-Z0-9_.\/-]+$/u.test(path)
      || isAbsolute(path) || path.split('/').includes('..'))) {
      throw new Error('NATIVE_RUNTIME_LOCK_SOURCE_UNSUPPORTED: package=' + row.name);
    }
    metadata.set(field, typeof value === 'string' ? value : Object.fromEntries(entries));
  }
  return Object.fromEntries(metadata);
}

function safeRegistryUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}
