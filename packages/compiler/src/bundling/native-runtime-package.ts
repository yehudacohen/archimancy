import { existsSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { declaresArchimancyAuthoringApi } from '../archimancy-authoring-package.js';
import { applicationNodeModulePaths } from '../node-module-resolution.js';
import { artifactExistsSync, artifactReadFileSync, artifactRealpathSync } from './artifact-build-witnesses.js';

export const packageImportPattern = /^(?:@[a-zA-Z0-9_.~-]+\/)?[a-zA-Z0-9_~][^:@#\\]*$/;
const packageNamePattern = /^(?:@[a-zA-Z0-9_.~-]+\/)?[a-zA-Z0-9_~][a-zA-Z0-9_.~-]*$/u;

export function packageImportName(specifier: string): string | undefined {
  if (!packageImportPattern.test(specifier)) return undefined;
  const parts = specifier.split('/');
  if (parts.some(part => part === '..' || part === '.' || part === '')) return undefined;
  const name = parts.slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
  return packageNamePattern.test(name) ? name : undefined;
}

export interface InstalledRuntimePackage {
  readonly name: string;
  readonly version: string | undefined;
  readonly root: string;
  readonly dependencies: ReadonlyMap<string, string>;
  readonly optionalDependencies: ReadonlySet<string>;
  readonly peerDependencies: ReadonlySet<string>;
  readonly type: unknown;
  readonly platformRestricted: boolean;
  readonly gypfile: unknown;
  readonly declaresPrebuild: boolean;
}

function object(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.assign(Object.create(null), value) : {};
}

function dependencies(value: unknown): Map<string, string> {
  const entries = new Map<string, string>();
  for (const [name, range] of Object.entries(object(value))) {
    if (typeof range === 'string' && packageImportName(name) === name) entries.set(name, range);
  }
  return entries;
}

export function declaresPlatformRestriction(metadata: Readonly<Record<string, unknown>>): boolean {
  return [metadata.os, metadata.cpu, metadata.libc].some(value => {
    const values = Array.isArray(value) ? value : [value];
    return values.some(item => typeof item === 'string' && item.length > 0 && item !== '*' && item !== 'any');
  });
}

/** Read only installed package metadata and directory entries. One inspector
 * belongs to one build or one host capture. It never loads package code. */
export function inspectInstalledRuntimePackages() {
  const manifests = new Map<string, InstalledRuntimePackage | undefined>();
  const native = new Map<string, boolean>();
  const lookup = new Map<string, InstalledRuntimePackage | undefined>();

  function manifest(root: string): InstalledRuntimePackage | undefined {
    if (manifests.has(root)) return manifests.get(root);
    const path = join(root, 'package.json');
    if (!artifactExistsSync(path)) { manifests.set(root, undefined); return undefined; }
    const json = object(JSON.parse(artifactReadFileSync(path, 'utf8')));
    if (typeof json.name !== 'string') { manifests.set(root, undefined); return undefined; }
    const required = dependencies(json.dependencies);
    const optional = dependencies(json.optionalDependencies);
    const peers = dependencies(json.peerDependencies);
    // An optional declaration takes precedence over the same required name.
    const declared = new Map([...peers, ...required, ...optional]);
    const binary = object(json.binary);
    const result = { name: json.name, version: typeof json.version === 'string' ? json.version : undefined,
      root, dependencies: declared, optionalDependencies: new Set(optional.keys()),
      peerDependencies: new Set([...peers.keys()].filter(name => !required.has(name))),
      type: json.type, platformRestricted: declaresPlatformRestriction(json),
      gypfile: json.gypfile, declaresPrebuild: typeof binary.module_name === 'string' && typeof binary.module_path === 'string' };
    manifests.set(root, result);
    return result;
  }

  function containing(file: string, requestedName?: string): InstalledRuntimePackage | undefined {
    const components = file.split(sep);
    const modules = components.lastIndexOf('node_modules');
    if (modules >= 0) {
      const length = components[modules + 1]?.startsWith('@') ? 2 : 1;
      const boundary = components.slice(0, modules + 1 + length).join(sep);
      return manifest(boundary);
    }
    // A workspace package can resolve to its real path outside node_modules.
    let root = dirname(file);
    while (true) {
      const pkg = manifest(root);
      if (pkg && (!requestedName || pkg.name === requestedName)) return pkg;
      const parent = dirname(root);
      if (parent === root) return undefined;
      root = parent;
    }
  }

  function lookupInstalled(name: string, directories: readonly string[]): InstalledRuntimePackage | undefined {
    for (const modules of directories) {
      const candidate = join(modules, name);
      if (!lookup.has(candidate)) {
        const selected = existsSync(join(candidate, 'package.json')) ? manifest(artifactRealpathSync(candidate)) : undefined;
        lookup.set(candidate, selected);
      }
      const selected = lookup.get(candidate);
      if (selected) return selected;
    }
    return undefined;
  }
  function installed(owner: InstalledRuntimePackage, name: string): InstalledRuntimePackage | undefined {
    return lookupInstalled(name, applicationNodeModulePaths(owner.root));
  }

  function isDirectNative(pkg: InstalledRuntimePackage,
    lockedPlatformDependency?: (pkg: InstalledRuntimePackage) => boolean): boolean {
    let result = native.get(pkg.root);
    if (result === undefined) {
      result = pkg.platformRestricted || pkg.declaresPrebuild || pkg.gypfile === true
        || (pkg.gypfile !== false && artifactExistsSync(join(pkg.root, 'binding.gyp')))
        || [...pkg.optionalDependencies].some(name => installed(pkg, name)?.platformRestricted)
        || hasAddon(pkg.root);
      native.set(pkg.root, result);
    }
    return result || (pkg.optionalDependencies.size > 0 && lockedPlatformDependency?.(pkg) === true);
  }

  function isNative(pkg: InstalledRuntimePackage,
    lockedPlatformDependency?: (pkg: InstalledRuntimePackage) => boolean): boolean {
    if (isDirectNative(pkg, lockedPlatformDependency)) return true;
    // Keep installed third-party facade packages external when they require a
    // native addon directly (including obfuscated dynamic imports that bundlers
    // cannot trace statically), while still bundling workspace/framework code.
    if (!pkg.root.split(sep).includes('node_modules')
      || pkg.name.startsWith('@archimancy/')
      || declaresArchimancyAuthoringApi(dependency => pkg.dependencies.has(dependency))) {
      return false;
    }
    for (const name of pkg.dependencies.keys()) {
      if (pkg.optionalDependencies.has(name) || pkg.peerDependencies.has(name)) continue;
      const dependency = installed(pkg, name);
      if (dependency && isDirectNative(dependency, lockedPlatformDependency)) return true;
    }
    return false;
  }

  function* closure(roots: readonly (InstalledRuntimePackage | undefined)[]): IterableIterator<InstalledRuntimePackage> {
    const queue = roots.filter((pkg): pkg is InstalledRuntimePackage => pkg !== undefined);
    const seen = new Set<string>();
    for (const pkg of queue) {
      if (seen.has(pkg.root)) continue;
      seen.add(pkg.root);
      yield pkg;
      for (const name of pkg.dependencies.keys()) {
        const child = installed(pkg, name);
        if (child && !seen.has(child.root)) queue.push(child);
      }
    }
  }

  return { containing, installed, lookupInstalled, isNative, closure };
}

function hasAddon(root: string): boolean {
  const directories = [root];
  while (directories.length) {
    const directory = directories.pop();
    if (!directory) break;
    for (const item of readdirSync(directory, { withFileTypes: true })) {
      if (item.name === 'node_modules' || item.name === '.git') continue;
      if (item.isDirectory()) directories.push(join(directory, item.name));
      else if ((item.isFile() || item.isSymbolicLink()) && item.name.endsWith('.node')) return true;
    }
  }
  return false;
}

/** Use Vite's bare server externals for the native loaders and the installed
 * packages whose own resolution must select them. */
export function installedNativeServerRuntimeExternals(applicationEntrypoint: string,
  lockedPlatformDependency: (pkg: InstalledRuntimePackage) => boolean): readonly string[] {
  const packages = inspectInstalledRuntimePackages();
  const application = packages.containing(applicationEntrypoint);
  const compiler = packages.containing(fileURLToPath(import.meta.url));
  const searchPaths = applicationNodeModulePaths(dirname(applicationEntrypoint));
  const consumers = new Map<string, { readonly owner: InstalledRuntimePackage; readonly name: string }[]>();
  const required = new Set<string>();

  for (const owner of packages.closure([application, compiler])) {
    for (const name of owner.dependencies.keys()) {
      const child = packages.installed(owner, name);
      if (!child) continue;
      const edges = consumers.get(child.root) ?? [];
      edges.push({ owner, name });
      consumers.set(child.root, edges);
      if (packages.isNative(child, lockedPlatformDependency)) {
        required.add(child.root);
        // Preserve a CommonJS facade's require and its package exports
        // conditions when it delegates to an installed loader.
        if (owner.type !== 'module') required.add(owner.root);
      }
    }
  }

  const external = new Set<string>();
  for (const root of required) {
    for (const { owner, name } of consumers.get(root) ?? []) {
      if (packages.lookupInstalled(name, searchPaths)?.root === root) external.add(name);
      else required.add(owner.root);
    }
  }
  return [...external].sort();
}

export function packageContains(pkg: InstalledRuntimePackage, path: string): boolean {
  const member = relative(pkg.root, path);
  return member !== '' && member !== '..' && !member.startsWith('..' + sep) && !isAbsolute(member)
    && !member.split(sep).includes('node_modules');
}

/** The generated module table may refer outside itself only to a native
 * loader in the application or compiler's declared installed closure. */
export function isOwnedNativeRuntimeFile(applicationEntrypoint: string, file: string): boolean {
  const packages = inspectInstalledRuntimePackages();
  const roots = [packages.containing(applicationEntrypoint), packages.containing(fileURLToPath(import.meta.url))];
  for (const pkg of packages.closure(roots)) {
    if (packageContains(pkg, file) && packages.isNative(pkg)) return true;
  }
  return false;
}
