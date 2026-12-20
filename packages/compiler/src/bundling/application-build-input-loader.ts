/** @internal Guarded parser-byte producer. Selected only by an explicit
 * existing witness scope; not a complete witness, cache or runtime grant. */
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { Loader, OnLoadResult, Plugin, PluginBuild } from 'esbuild';
import type { ArtifactWitnessSession, ArtifactWitnessSnapshot } from './artifact-build-witnesses.js';
import { readArtifactCacheWire } from './artifact-cache-wire.js';
import { hasEmptyApplicationBuildImportAttributes } from './application-build-import-attributes.js';
import { applicationBuildPluginInputName, decodeApplicationBuildPluginInputObservation, encodeApplicationBuildInputObservation, isProtectedApplicationBuildInputPath } from './application-build-input-observation.js';
import type { ApplicationBuildTransformedFiles } from './application-build-transform-witness.js';

interface InputReadBounds { readonly maximumReads: number; readonly maximumReadBytes: number; }
const defaults: InputReadBounds = Object.freeze({ maximumReads: 16384, maximumReadBytes: 256 * 1024 * 1024 });
const loaders = Object.freeze({ '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx', '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.json': 'json' } satisfies Record<string, Loader>);
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid
  && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const safeFile = (s: Stats) => s.isFile() && !s.isSymbolicLink() && s.uid === process.geteuid?.() && s.nlink === 1 && (s.mode & 0o022) === 0;
/** Own the bytes of default file loads instead of hashing a native read after
 * the fact. Install LAST, with a new session per single build. Earlier custom
 * loads, unknown namespaces, import attributes, pluginData and unsupported
 * loaders remain unclosed. Normal build behavior falls through on a miss;
 * this module NEVER issues a CompleteArtifactBuildWitness or cache hit.
 *
 * This is not a filesystem permission. Existing Source/privacy/read guards
 * remain prerequisites. Explicit protected names are not read here. Actual
 * fresh virtual-input/resolver/plugin/configuration replay, output verification and fresh authority
 * are separate mandatory work for the eventual concrete persistent adapter. */
export function applicationBuildInputLoader(session: ArtifactWitnessSession, supplied = defaults,
  pluginInputs: ArtifactWitnessSnapshot['virtual'] = [], transformedFiles?: ApplicationBuildTransformedFiles): Plugin {
  const bounds = Object.freeze({ ...supplied });
  if (!Number.isSafeInteger(bounds.maximumReads) || bounds.maximumReads < 0 || bounds.maximumReads > defaults.maximumReads
    || !Number.isSafeInteger(bounds.maximumReadBytes) || bounds.maximumReadBytes < 0 || bounds.maximumReadBytes > defaults.maximumReadBytes) {
    throw new Error('APPLICATION_BUILD_INPUT_WITNESS_POLICY_INVALID');
  }
  // Capture declared intent BEFORE any SDK callback. These rows are DATA,
  // never a caller-list grant or permission to read another namespace.
  const expected = new Map<string, Readonly<{ label: string; digest: string; bytes: number }>>();
  let metadataBytes = 0;
  if (pluginInputs.length > bounds.maximumReads) session.ineligible('witness-bound');
  else for (const row of pluginInputs) {
    const frame = decodeApplicationBuildPluginInputObservation(row.label);
    metadataBytes += typeof row.label === 'string' ? Buffer.byteLength(row.label) + 128 : 128;
    if (metadataBytes > 4 * 1024 * 1024) { session.ineligible('witness-bound'); break; }
    if (!frame || !/^[a-f0-9]{64}$/u.test(row.digest) || expected.has(applicationBuildPluginInputName(frame))) {
      session.ineligible('plugin-unclosed'); continue;
    }
    expected.set(applicationBuildPluginInputName(frame), Object.freeze({ label: row.label, digest: row.digest, bytes: frame.bytes }));
  }
  let setup = false;
  const plugin: Plugin = { name: 'archimancy-outer-build-input-bytes', setup(owner: PluginBuild) {
    // Do not intercept a file ahead of another plugin's existing load policy.
    // Identity, not a matching name, binds this exact last registration.
    if (owner.initialOptions.plugins?.at(-1) !== plugin) { session.ineligible('plugin-unclosed'); return; }
    if (setup) { session.ineligible('plugin-unclosed'); return; } setup = true;
    const configured: Readonly<Record<string, Loader>> = Object.freeze({ ...loaders, ...owner.initialOptions.loader });
    const extensions = Object.keys(configured).sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
    const workingDirectory = owner.initialOptions.absWorkingDir;
    let starts = 0, reads = 0, reserved = 0;
    const witnessed = new Map<string, number>();
    const originalRevisions = new Map([...expected.values()].map(row => [row.label, session.virtualObservationRevision(row.label)]));
    owner.onStart(() => { if (++starts !== 1) session.ineligible('plugin-unclosed'); });
    owner.onLoad({ filter: /.*/ }, async args => {
      const extension = extensions.find(value => args.path.endsWith(value)), loader = extension === undefined ? undefined : configured[extension];
      if (args.namespace !== 'file' || args.pluginData !== undefined || !hasEmptyApplicationBuildImportAttributes(args.with)
        || (loader !== 'js' && loader !== 'jsx' && loader !== 'ts' && loader !== 'tsx' && loader !== 'json') || !isAbsolute(args.path) || resolve(args.path) !== args.path
        || isProtectedApplicationBuildInputPath(args.path)) {
        session.ineligible('plugin-unclosed'); return undefined;
      }
      let fd: Awaited<ReturnType<typeof open>> | undefined, admitted: Stats | undefined, result: OnLoadResult | undefined, closeIncomplete = false;
      try {
        const before = await lstat(args.path);
        if (!safeFile(before) || await realpath(args.path) !== args.path) { session.ineligible('read-indeterminate'); return undefined; }
        // One guarded descriptor stream and its growth probe. Registering the
        // plugin-produced bytes below must NEVER trigger a pathname reread.
        const cost = before.size + 1;
        if (!Number.isSafeInteger(cost) || reads + expected.size >= bounds.maximumReads || cost > bounds.maximumReadBytes - reserved) {
          session.ineligible('witness-bound'); return undefined;
        }
        reads++; reserved += cost;
        fd = await open(args.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const opened = await fd.stat();
        if (!safeFile(opened) || !same(before, opened)) throw new Error('INPUT_CHANGED');
        admitted = opened;
        const contents = await readArtifactCacheWire(opened.size, cost - 1,
          async (buffer, length) => { if (!fd) throw new Error('INPUT_CLOSED'); return (await fd.read(buffer, 0, length, null)).bytesRead; });
        if (!same(opened, await fd.stat()) || !same(opened, await lstat(args.path)) || await realpath(args.path) !== args.path) throw new Error('INPUT_CHANGED');
        result = { contents, loader, resolveDir: dirname(args.path) };
      } catch { session.ineligible('read-indeterminate'); }
      finally { if (fd) { try { await fd.close(); } catch { session.ineligible('read-indeterminate'); closeIncomplete = true; } } }
      if (closeIncomplete) throw new Error('APPLICATION_BUILD_INPUT_WITNESS_CLOSE_INCOMPLETE');
      if (result) {
        // Metadata only after close. A detected replacement is fatal, so native
        // fallback cannot follow a name we now KNOW changed after admission.
        try {
          if (!admitted || !same(admitted, await lstat(args.path)) || await realpath(args.path) !== args.path) throw new Error('INPUT_CHANGED');
        } catch { session.ineligible('input-changed'); throw new Error('APPLICATION_BUILD_INPUT_WITNESS_CHANGED'); }
        if (result.contents === undefined) throw new Error('APPLICATION_BUILD_INPUT_WITNESS_CHANGED');
        // Existing virtual/plugin-byte contract: digest THESE parser bytes,
        // with no additional body read or descriptor. This is NOT a file
        // witness. Every cache lookup owes actual fresh guarded replay of all
        // these virtual inputs before publication/commit AND lookup; file-only
        // revalidation cannot substitute it.
        const bytes = Buffer.byteLength(result.contents);
        const label = encodeApplicationBuildInputObservation({ path: args.path, loader, bytes });
        if (label === undefined) session.ineligible('plugin-unclosed');
        else {
          if (witnessed.has(args.path)) session.ineligible('plugin-unclosed');
          session.transformed(label, result.contents);
          witnessed.set(args.path, bytes);
        }
      }
      return result;
    });
    owner.onEnd(result => {
      if (starts !== 1 || !workingDirectory || !isAbsolute(workingDirectory) || resolve(workingDirectory) !== workingDirectory
        || !result.metafile || result.errors.length) { session.ineligible('plugin-unclosed'); return; }
      // An earlier plugin can short-circuit our onLoad. A metafile member that
      // did not pass THIS byte producer cannot become a closed input by omission.
      // Require one exact metafile member per guarded parser input.
      let members = 0;
      const matchedFiles = new Set<string>();
      const observed = new Map(session.snapshot().virtual.map(row => [row.label, row.digest]));
      for (const input in result.metafile.inputs) {
        if (!Object.hasOwn(result.metafile.inputs, input)) continue;
        if (++members > bounds.maximumReads) { session.ineligible('witness-bound'); break; }
        const declared = expected.get(input), file = resolve(workingDirectory, input);
        if (declared) {
          // An old identical observation in a cumulative session is insufficient.
          // Only this actual build's producer callback can advance the revision.
          if (witnessed.has(file) || transformedFiles?.get(file) || observed.get(declared.label) !== declared.digest
            || session.virtualObservationRevision(declared.label) <= (originalRevisions.get(declared.label) ?? 0)
            || result.metafile.inputs[input]?.bytes !== declared.bytes) session.ineligible('plugin-unclosed');
        } else {
          const raw = witnessed.get(file), transformed = transformedFiles?.get(file);
          const bytes = raw ?? transformed?.bytes;
          if (bytes === undefined || result.metafile.inputs[input]?.bytes !== bytes || matchedFiles.has(file)
            || (transformed && (raw !== undefined || !observed.has(transformed.label)
              || session.virtualObservationRevision(transformed.label) !== transformed.revision))) {
            session.ineligible('plugin-unclosed');
          } else {
            matchedFiles.add(file);
          }
        }
      }
      if (matchedFiles.size !== witnessed.size + (transformedFiles?.size ?? 0)) session.ineligible('plugin-unclosed');
    });
  } };
  return Object.freeze(plugin);
}
