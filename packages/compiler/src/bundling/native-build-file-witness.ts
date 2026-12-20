import type { Stats } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Plugin, PluginBuild } from 'esbuild';
import type { ApplicationBuildTransformedFiles } from './application-build-transform-witness.js';
import type { ArtifactWitnessSession } from './artifact-build-witnesses.js';
import { hasEmptyApplicationBuildImportAttributes } from './application-build-import-attributes.js';
import { isProtectedApplicationBuildInputPath } from './application-build-input-observation.js';

const maximumFileBytes = 16 * 1024 * 1024, maximumBuildBytes = 256 * 1024 * 1024, maximumFiles = 16384;
const same = (a: Stats, b: Stats) => a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino
  && a.size === b.size && a.mode === b.mode && a.uid === b.uid && a.gid === b.gid && a.nlink === b.nlink
  && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const supported = (path: string) => isAbsolute(path) && resolve(path) === path && /\.(?:[cm]?[jt]sx?|json)$/u.test(path)
  && !/(?:^|\/)\.env(?:\.|\/|$)/u.test(path);

// Bun's direct package link and its physical store keep the exact same
// package-relative file name. Recognize only that same-install route.
function nativeHttpBunPackageAlias(path: string, physical: string): boolean {
  const marker = `${sep}node_modules${sep}`;
  const first = path.indexOf(marker);
  if (first < 0 || path.indexOf(marker, first + marker.length) !== -1) return false;
  const root = path.slice(0, first + marker.length);
  const member = path.slice(root.length);
  if (member.startsWith('.') || !physical.startsWith(`${root}.bun${sep}`)) return false;
  const fromStore = relative(`${root}.bun`, physical).split(sep);
  return fromStore.length >= 4 && Boolean(fromStore[0])
    && fromStore[1] === 'node_modules' && fromStore.slice(2).join(sep) === member;
}

interface NativeHttpInputInventory {
  readonly workingDirectory: string;
  readonly target: string;
  readonly transformed: ApplicationBuildTransformedFiles;
  readonly includesPath?: (path: string) => boolean;
}

/** @internal LAST file-load observer for witnessed compiler builds.
 * Returns undefined so the original native loader, loader options and result
 * remain selected. Bounded before-load bytes and an after-build metadata fence
 * cover the native read interval under the existing cooperative filesystem
 * model. This is not a plugin-load/configuration/external closure or an
 * execution grant, and it does not install/replace a loader or evaluate bytes. */
export function nativeCompilerBuildFilePlugin(
  witness: ArtifactWitnessSession,
  family: 'discovery' | 'http',
  inventory?: NativeHttpInputInventory,
) {
  const http = family === 'http';
  const name = http ? 'archimancy-native-http-file-witness' : 'archimancy-native-discovery-file-witness';
  return { name,
    setup(build: Pick<PluginBuild, 'onStart' | 'onLoad' | 'onEnd'>) {
      let generation = 0, pending = 0, bytes = 0, files = 0;
      const captured = new Map<string, { readonly stat: Stats; readonly physical: string }>();
      build.onStart(() => {
        if (pending) { witness.ineligible('plugin-unclosed'); return; }
        generation++; bytes = 0; files = 0; captured.clear();
      });
      build.onLoad({ filter: /.*/, namespace: 'file' }, async args => {
        if (!supported(args.path) || http && (inventory?.includesPath?.(args.path) === false
          || isProtectedApplicationBuildInputPath(args.path)
          || args.suffix !== '' || args.pluginData !== undefined || !hasEmptyApplicationBuildImportAttributes(args.with))) {
          witness.ineligible('plugin-unclosed');
          return undefined;
        }
        const epoch = generation; pending++;
        try {
          const before = await lstat(args.path);
          const physical = await realpath(args.path);
          if (inventory?.includesPath?.(physical) === false || !before.isFile() || before.isSymbolicLink()
            || (physical !== args.path && (!http || !nativeHttpBunPackageAlias(args.path, physical)
              || isProtectedApplicationBuildInputPath(physical)))
            || !Number.isSafeInteger(before.size) || before.size < 0) throw Error('NATIVE_SOURCE_UNOBSERVABLE');
          // Reserve before allocation/await; concurrent callbacks share a bound.
          if (files + 1 > maximumFiles) { witness.bound('native-file-count', files, 1, maximumFiles); return undefined; }
          files++;
          if (before.size > maximumFileBytes) { witness.bound('native-file-bytes', 0, before.size, maximumFileBytes); return undefined; }
          if (bytes + before.size > maximumBuildBytes) { witness.bound('native-build-bytes', bytes, before.size, maximumBuildBytes); return undefined; }
          bytes += before.size;
          // The witness owns one bounded streaming SHA read. Keep both the
          // original pre-load identity and final native-interval fence; no raw
          // Source allocation or second witness.file reread is needed.
          if (!await witness.observeFile(physical, before.size)) return undefined;
          if (!same(before, await lstat(args.path)) || await realpath(args.path) !== physical) throw Error('NATIVE_SOURCE_CHANGED');
          if (epoch !== generation) { witness.ineligible('plugin-unclosed'); return undefined; }
          const previous = captured.get(args.path);
          if (previous && (!same(previous.stat, before) || previous.physical !== physical)) witness.ineligible('input-changed');
          if (physical !== args.path) witness.link(args.path, physical);
          captured.set(args.path, { stat: before, physical });
        } catch { witness.ineligible('read-indeterminate'); }
        finally { pending--; }
        return undefined;
      });
      build.onEnd(async result => {
        if (pending) { witness.ineligible('plugin-unclosed'); return; }
        let current = true;
        for (const [path, before] of captured) {
          try {
            if (!same(before.stat, await lstat(path)) || await realpath(path) !== before.physical) {
              current = false;
              witness.ineligible('input-changed');
            }
          } catch {
            current = false;
            witness.ineligible('read-indeterminate');
          }
        }
        if (!current || !inventory || witness.capacityExceeded()) return;
        if (generation !== 1 || !result.metafile || result.errors.length || process.cwd() !== inventory.workingDirectory) {
          witness.ineligible('plugin-unclosed');
          return;
        }
        const inputs = result.metafile.inputs;
        const snapshot = witness.snapshot();
        const files = new Map(snapshot.files.map(row => [row.path, row]));
        const virtual = new Set(snapshot.virtual.map(row => row.label));
        const links = new Map(snapshot.links.map(row => [row.path, row.realPath]));
        const joined = new Set<string>();
        for (const member in inputs) {
          if (!Object.hasOwn(inputs, member)) continue;
          const path = resolve(inventory.workingDirectory, member);
          const raw = captured.get(path), transform = inventory.transformed.get(path);
          const size = inputs[member]?.bytes;
          if (joined.has(path) || !supported(path) || isProtectedApplicationBuildInputPath(path)
            || (raw === undefined) === (transform === undefined)
            || (raw ? raw.stat.size !== size || files.get(raw.physical)?.bytes !== size
                || (raw.physical !== path && links.get(path) !== raw.physical)
              : !transform || transform.bytes !== size || !virtual.has(transform.label)
                || witness.virtualObservationRevision(transform.label) !== transform.revision)) {
            witness.ineligible('plugin-unclosed');
            return;
          }
          joined.add(path);
          if (joined.size > maximumFiles) {
            witness.ineligible('witness-bound');
            return;
          }
        }
        if (joined.size === 0 || joined.size !== captured.size + inventory.transformed.size) {
          witness.ineligible('plugin-unclosed');
          return;
        }
        // This marker describes correspondence for this build only. Implicit
        // configuration, plugin replay policy and runtime externals are separate.
        witness.transformed(JSON.stringify(['compiler-http-parser-input-count/v1', inventory.target]), String(joined.size));
      });
    },
  } satisfies Plugin;
}
