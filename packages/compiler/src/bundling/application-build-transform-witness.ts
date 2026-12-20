import { dirname } from 'node:path';
import { isProxy } from 'node:util/types';
import type { OnLoadArgs, OnLoadResult, Plugin, PluginBuild } from 'esbuild';
import { hasEmptyApplicationBuildImportAttributes } from './application-build-import-attributes.js';
import { encodeApplicationBuildInputObservation, isProtectedApplicationBuildInputPath } from './application-build-input-observation.js';
import type { ArtifactWitnessSession } from './artifact-build-witnesses.js';

interface TransformedFile {
  readonly bytes: number;
  readonly label: string;
  readonly revision: number;
}
export interface ApplicationBuildTransformedFiles {
  readonly size: number;
  get(path: string): TransformedFile | undefined;
}

const maximumFiles = 16384;
const maximumBytes = 256 * 1024 * 1024;
const maximumMetadataBytes = 4 * 1024 * 1024;
const plain = (value: unknown): value is object => value !== null && typeof value === 'object'
  && !isProxy(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));

/** Observe the maintained handler plugin's actual parser result. The witness
 * records transformed bytes separately from the raw source reads. The paired
 * byte loader must still match those observations to the build's metafile. */
export function witnessApplicationBuildFileTransforms(plugin: Plugin, witness: ArtifactWitnessSession): {
  readonly plugin: Plugin;
  readonly transformedFiles: ApplicationBuildTransformedFiles;
} {
  const files = new Map<string, TransformedFile>();
  let starts = 0, running = false, bytes = 0, metadataBytes = 0;
  const incomplete = () => witness.ineligible('plugin-unclosed');
  const selectPath = (args: OnLoadArgs): string | undefined => {
    if (!plain(args)) return;
    const request = Object.getOwnPropertyDescriptors(args);
    if (Reflect.ownKeys(request).length !== 5 || !['path', 'namespace', 'suffix', 'pluginData', 'with'].every(key =>
      Object.hasOwn(Object.getOwnPropertyDescriptor(args, key) ?? {}, 'value'))) return;
    const path: unknown = request.path?.value;
    if (typeof path !== 'string' || request.namespace?.value !== 'file' || request.suffix?.value !== ''
      || request.pluginData?.value !== undefined || !hasEmptyApplicationBuildImportAttributes(request.with?.value)
      || isProtectedApplicationBuildInputPath(path)) return;
    return path;
  };
  const capture = (path: string | undefined, result: OnLoadResult) => {
    if (!running || path === undefined || files.has(path) || !plain(result)) { incomplete(); return; }
    const fields = Object.getOwnPropertyDescriptors(result);
    if (Reflect.ownKeys(fields).length !== 3 || !['contents', 'loader', 'resolveDir'].every(key =>
      Object.hasOwn(Object.getOwnPropertyDescriptor(result, key) ?? {}, 'value'))) { incomplete(); return; }
    const contents: unknown = fields.contents?.value;
    const loader: unknown = fields.loader?.value;
    if (typeof contents !== 'string'
      || (loader !== 'js' && loader !== 'jsx' && loader !== 'ts' && loader !== 'tsx')
      || fields.resolveDir?.value !== dirname(path)) { incomplete(); return; }
    const size = Buffer.byteLength(contents);
    const encoded = encodeApplicationBuildInputObservation({ path, loader, bytes: size });
    if (!encoded) { incomplete(); return; }
    const label = 'transformed-file:' + encoded;
    bytes += size;
    metadataBytes += Buffer.byteLength(label);
    if (files.size === maximumFiles || bytes > maximumBytes || metadataBytes > maximumMetadataBytes) {
      witness.ineligible('witness-bound');
      return;
    }
    const before = witness.virtualObservationRevision(label);
    witness.transformed(label, contents);
    const revision = witness.virtualObservationRevision(label);
    if (revision <= before) { incomplete(); return; }
    files.set(path, Object.freeze({ bytes: size, label, revision }));
  };
  const observed: Plugin = {
    name: plugin.name,
    setup(owner) {
      owner.onStart(() => { running = ++starts === 1; if (!running) incomplete(); });
      owner.onEnd(() => { running = false; });
      const wrapped: PluginBuild = {
        ...owner,
        onLoad(options, callback) {
          owner.onLoad(options, async args => {
            const path = selectPath(args);
            let result: Awaited<ReturnType<typeof callback>>;
            try { result = await callback(args); }
            catch (cause) { incomplete(); throw cause; }
            if (result !== null && result !== undefined) {
              try { capture(path, result); } catch { incomplete(); }
            }
            return result;
          });
        },
      };
      return Reflect.apply(plugin.setup, undefined, [wrapped]);
    },
  };
  const transformedFiles = Object.freeze({
    get size() { return files.size; },
    get: (path: string) => files.get(path),
  });
  return { plugin: observed, transformedFiles };
}
