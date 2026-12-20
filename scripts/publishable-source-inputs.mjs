// Maintainer build inputs, not application/runtime authority. Git supplies
// membership only: ordinary tracked working edits remain valid build inputs.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

export const publishableSourceInputsManifest = 'publish-source-inputs.json';
const maximumFileBytes = 64 * 1024 * 1024;
const issued = new WeakMap();
const issuedFailures = new WeakMap();
const fail = (check, operand) => {
  const failure = new Error('PUBLISHABLE_SOURCE_INPUT_INVALID check=' + check);
  issuedFailures.set(failure, Object.freeze({ check, ...operand }));
  throw failure;
};
// Maintainer diagnostic only. Never inspect foreign Error fields, message,
// stack or cause, or reconstruct an issuance from matching text/shape.
export function publishableSourceInputFailure(error) {
  return error && (typeof error === 'object' || typeof error === 'function')
    ? issuedFailures.get(error) : undefined;
}
const sourceOperandRole = name => /^packages\/[^/]+\/src(?:\/|$)/u.test(name) ? 'workspace-source'
  : /^packages\/[^/]+\/dist(?:\/|$)/u.test(name) ? 'workspace-package-output' : 'workspace-other';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const inside = (root, path) => { const part = relative(root, path); return part === '' || !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep); };
const same = (a, b) => ['dev', 'ino', 'mode', 'uid', 'gid', 'nlink', 'size', 'mtimeMs', 'ctimeMs'].every(key => a[key] === b[key]);
function member(value) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the pattern deliberately refuses control characters.
  if (typeof value !== 'string' || !value || value.length > 4096 || /[\\\x00-\x1f]/u.test(value)
    || isAbsolute(value) || value.split('/').some(part => !part || part === '.' || part === '..')) fail('member');
  const templates = ['packages/start-agentic/src/templates/lean/.env.example', 'packages/start-agentic/src/templates/product/.env.example', 'packages/start-agentic/src/templates/research/.env.example'];
  if (value.split('/').some(part => /^\.env(?:\.|$)/iu.test(part)) && !templates.includes(value)) fail('private');
  return value;
}
function catalogue(root) {
  const text = execFileSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-C', root,
    'ls-files', '--cached', '--stage', '-z'], { encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024 });
  const result = new Map();
  for (const record of text.split('\0').filter(Boolean)) {
    const match = /^(\d{6}) ([a-f0-9]{40,64}) (\d)\t([^\0]+)$/u.exec(record);
    if (!match || match[3] !== '0' || result.has(match[4])) fail('index');
    // Do not read/inspect unrelated tracked files here, including private
    // names. Unsupported modes/names refuse if selected as an input below.
    result.set(match[4], match[1]);
    if (result.size > 100000) fail('capacity');
  }
  return result;
}
const catalogueIdentity = entries => JSON.stringify([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));

export function createPublishableSourceInputs(root) {
  root = resolve(root);
  const physicalRoot = realpathSync(root), tracked = catalogue(root), indexIdentity = catalogueIdentity(tracked);
  const dependencyRoot = realpathSync(join(root, 'node_modules'));
  const libraryRoot = realpathSync(dirname(ts.getDefaultLibFilePath({})));
  const compilerPackageRoot = dirname(libraryRoot);
  const generated = new Map(), observed = new Map();
  // Bun's workspace dependencies are reached through package-local namespace
  // directories even when their real bodies live in the root dependency store.
  // These directories grant traversal only; file bodies still pass locate's
  // original physical dependency/TypeScript-root or declared-Source checks.
  const dependencyNamespaces = new Map();
  for (const name of tracked.keys()) {
    if (!/^packages\/[^/]+\/package\.json$/u.test(name)) continue;
    const path = join(root, dirname(name), 'node_modules');
    let stamp;
    try { stamp = lstatSync(path); } catch (cause) {
      if (cause?.code === 'ENOENT' || cause?.code === 'ENOTDIR') continue;
      throw cause;
    }
    if (!stamp.isDirectory() || stamp.isSymbolicLink()) fail('dependency-namespace');
    const actual = realpathSync(path);
    if (!inside(physicalRoot, actual)) fail('dependency-namespace');
    dependencyNamespaces.set(path, { actual, stamp });
    if (dependencyNamespaces.size > 1024) fail('capacity');
  }
  const dependencyPath = path => inside(join(root, 'node_modules'), path)
    || [...dependencyNamespaces.keys()].some(directory => inside(directory, path));

  function locate(path, operation = 'read') {
    path = resolve(path);
    const local = inside(root, path) ? relative(root, path) : inside(physicalRoot, path) ? relative(physicalRoot, path) : undefined;
    const declared = local !== undefined && (tracked.has(local.split(sep).join('/')) || generated.has(local.split(sep).join('/')));
    let named;
    try { named = lstatSync(path); } catch (cause) {
      if (cause?.code === 'ENOENT' || cause?.code === 'ENOTDIR') { if (declared) fail('missing'); return; }
      throw cause;
    }
    if (named.isDirectory()) { if (declared) fail('file'); return; }
    if (!named.isFile() || named.isSymbolicLink() || !Number.isSafeInteger(named.size)
      || named.size < 0 || named.size > maximumFileBytes) fail('file');
    const actual = realpathSync(path);
    if (inside(physicalRoot, actual) && !inside(dependencyRoot, actual)) {
      if (named.nlink !== 1) fail('file');
      const name = member(relative(physicalRoot, actual).split(sep).join('/'));
      if (!tracked.has(name) && !generated.has(name)) fail('unknown', { operation, operandRole: sourceOperandRole(name) });
      if (tracked.has(name) && !['100644', '100755'].includes(tracked.get(name))) fail('index-mode');
      // A node_modules workspace link may resolve to an actual declared file;
      // a source-path symlink to a different file is never admitted as that name.
      if (inside(root, path) && !dependencyPath(path) && path !== join(root, name)) fail('path');
      return { path, actual, name, named };
    }
    if (inside(dependencyRoot, actual) || inside(compilerPackageRoot, actual)
      || inside(join(root, 'node_modules', 'typescript'), path) && inside(compilerPackageRoot, actual)) {
      return { path, actual, named };
    }
    fail('outside', { operation, operandRole: 'outside-workspace',
      memberKind: /(?:^|[\\/])package\.json$/u.test(path) ? 'package-metadata'
        : /\.d\.[cm]?ts$/u.test(path) ? 'type-declaration' : 'other' });
  }
  function bytes(path, maximumBytes = maximumFileBytes) {
    const found = locate(path);
    if (!found) return;
    const { named } = found;
    if (named.size > maximumBytes) fail('capacity');
    const declared = found.name && generated.get(found.name);
    if (declared && declared.bytes !== named.size) fail('generated-metadata');
    const fd = openSync(found.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let body;
    try {
      if (!same(named, fstatSync(fd))) fail('changed');
      body = Buffer.alloc(named.size);
      let offset = 0;
      while (offset < body.length) {
        const count = readSync(fd, body, offset, body.length - offset, offset);
        if (!count) fail('changed'); offset += count;
      }
      if (!same(named, fstatSync(fd)) || !same(named, lstatSync(found.path)) || realpathSync(found.path) !== found.actual) fail('changed');
    } finally { closeSync(fd); }
    if (found.name) {
      const digest = hash(body), declaration = generated.get(found.name), previous = observed.get(found.name);
      if (declaration && (declaration.bytes !== body.length || declaration.sha256 !== digest)) fail('generated-content');
      if (previous && (!same(previous.stamp, named) || previous.sha256 !== digest)) fail('changed');
      observed.set(found.name, { stamp: named, sha256: digest });
    }
    return body;
  }

  if (!tracked.has(publishableSourceInputsManifest)) fail('declaration-untracked');
  const manifestBytes = bytes(join(root, publishableSourceInputsManifest), 1024 * 1024);
  if (!manifestBytes || manifestBytes.length > 1024 * 1024) fail('declaration');
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (!manifest || Object.keys(manifest).sort().join(',') !== 'generated,schema'
    || manifest.schema !== 'archimancy.publishSourceInputs/v1' || !Array.isArray(manifest.generated)
    || manifest.generated.length > 4096) fail('declaration');
  for (const row of manifest.generated) {
    if (!row || Object.keys(row).sort().join(',') !== 'bytes,path,producer,sha256'
      || !/^packages\/[^/]+\/src\/.+/u.test(member(row.path)) || generated.has(row.path)
      || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || row.bytes > maximumFileBytes
      || !/^[a-f0-9]{64}$/u.test(row.sha256)
      || !row.producer || Object.keys(row.producer).sort().join(',') !== 'path,sha256'
      || !tracked.has(member(row.producer.path)) || !/^[a-f0-9]{64}$/u.test(row.producer.sha256)
      || row.path === row.producer.path) fail('declaration');
    generated.set(row.path, Object.freeze({ ...row, producer: Object.freeze({ ...row.producer }) }));
  }
  for (const row of generated.values()) {
    if (generated.has(row.producer.path)) fail('generated-producer');
    const producer = bytes(join(root, row.producer.path));
    if (!producer || hash(producer) !== row.producer.sha256) fail('generated-producer');
  }

  const entries = new Map();
  const add = (directory, key, name) => {
    let row = entries.get(directory); if (!row) { row = { files: new Set(), directories: new Set() }; entries.set(directory, row); }
    row[key].add(name);
  };
  for (const name of new Set([...tracked.keys(), ...generated.keys()])) {
    const parts = name.split('/');
    let directory = root;
    for (const part of parts.slice(0, -1)) { add(directory, 'directories', part); directory = join(directory, part); }
    add(directory, 'files', parts.at(-1));
  }
  const directoryRole = directory => {
    directory = resolve(directory);
    let actual;
    try { actual = realpathSync(directory); if (!lstatSync(actual).isDirectory()) return; } catch (cause) {
      if (cause?.code === 'ENOENT' || cause?.code === 'ENOTDIR') return;
      throw cause;
    }
    // A dependency alias to workspace Source is ALWAYS catalogue-backed,
    // never a reason to enumerate the physical Source directory.
    const source = inside(physicalRoot, actual) ? join(root, relative(physicalRoot, actual)) : undefined;
    if (source && !inside(dependencyRoot, actual) && entries.has(source)) return { source };
    if (inside(dependencyRoot, actual) || inside(libraryRoot, actual)) return { vendor: true };
    for (const [path, namespace] of dependencyNamespaces) {
      if (inside(path, directory) && inside(namespace.actual, actual)) return { namespace: true };
    }
  };
  const virtualEntries = directory => {
    const role = directoryRole(directory), row = role?.source && entries.get(role.source);
    return { files: [...(row?.files ?? [])].sort(), directories: [...(row?.directories ?? [])].sort() };
  };
  const input = Object.freeze({
    root,
    bytes,
    readFile(path) { return bytes(path)?.toString('utf8'); },
    fileExists(path) { return Boolean(locate(path, 'file-exists')); },
    directoryExists(path) { return Boolean(directoryRole(path)); },
    getDirectories(path) {
      const role = directoryRole(path);
      if (role?.source) return virtualEntries(path).directories.map(name => join(path, name));
      if (!role) return [];
      return ts.sys.getDirectories(path);
    },
    readDirectory(path, extensions, excludes, includes, depth) {
      const role = directoryRole(path);
      if (role?.source) {
        // The compiler's own matcher consumes catalogue-only source entries,
        // including aliases reached through declared dependency namespaces.
        return ts.matchFiles(path, extensions, excludes, includes, ts.sys.useCaseSensitiveFileNames, root, depth,
          virtualEntries, path => path);
      }
      if (!role) return [];
      return ts.sys.readDirectory(path, extensions, excludes, includes, depth);
    },
    filesUnder(directory) {
      return [...new Set([...tracked.keys(), ...generated.keys()])]
        .map(name => join(root, name)).filter(path => path !== directory && inside(directory, path)).sort();
    },
    assertCurrent() {
      if (realpathSync(root) !== physicalRoot || catalogueIdentity(catalogue(root)) !== indexIdentity) fail('catalogue-changed');
      for (const [path, namespace] of dependencyNamespaces) {
        const stamp = lstatSync(path);
        if (!stamp.isDirectory() || stamp.isSymbolicLink() || !same(stamp, namespace.stamp)
          || realpathSync(path) !== namespace.actual) fail('dependency-namespace-changed');
      }
      for (const name of [...observed.keys()]) bytes(join(root, name));
    },
  });
  issued.set(input, root);
  return input;
}

export function assertPublishableSourceInputsRoot(input, root) {
  if (issued.get(input) !== resolve(root)) fail('contract');
  return input;
}
