/** @internal Resolution observations for one compiler-owned build.
 * No reusable resolver callback, complete closure, or cache selection. */
import { isAbsolute, resolve } from 'node:path';
import { isProxy } from 'node:util/types';
import type { OnResolveArgs, OnResolveResult, Plugin, PluginBuild } from 'esbuild';
import type { ArtifactWitnessSession } from './artifact-build-witnesses.js';
import { applicationBuildInputLoader } from './application-build-input-loader.js';
import { applicationBuildResolutionQueryKey, applicationBuildResolutionWire } from './application-build-resolution-wire.js';
import { observeApplicationBuildMetafileResolutions } from './application-build-resolution-coverage.js';
import { hasEmptyApplicationBuildImportAttributes } from './application-build-import-attributes.js';
const invalid = () => new Error('APPLICATION_BUILD_CONSUMED_RESOLUTION_UNOBSERVED');
function data(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object' || isProxy(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw invalid();
  const field = Object.getOwnPropertyDescriptor(value, key);
  if (field && !Object.hasOwn(field, 'value')) throw invalid();
  return field?.value;
}
const text = (value: unknown, maximum = 32768): value is string => typeof value === 'string' && value.length <= maximum && !/[\0\r\n]/u.test(value);
function empty(value: unknown): boolean {
  return value === undefined || !isProxy(value) && Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype && Object.getOwnPropertyDescriptor(value, 'length')?.value === 0 && Reflect.ownKeys(value).length === 1;
}
function captureQuery(args: OnResolveArgs) {
  data(args, 'path');
  if (Reflect.ownKeys(args).some(key => typeof key !== 'string' || !['path', 'importer', 'resolveDir', 'kind', 'namespace', 'pluginData', 'with'].includes(key))) throw invalid();
  const specifier = data(args, 'path'), importer = data(args, 'importer'), resolveDir = data(args, 'resolveDir'), kind = data(args, 'kind'), attributes = data(args, 'with');
  if (!text(specifier) || !specifier || !text(importer) || !text(resolveDir) || !isAbsolute(resolveDir) || resolve(resolveDir) !== resolveDir
    || importer !== '' && (!isAbsolute(importer) || resolve(importer) !== importer)
    || data(args, 'namespace') !== 'file' || data(args, 'pluginData') !== undefined
    || !hasEmptyApplicationBuildImportAttributes(attributes)
    || (kind !== 'entry-point' && kind !== 'import-statement' && kind !== 'require-call' && kind !== 'dynamic-import' && kind !== 'require-resolve')
    || (/^[a-z][a-z0-9+.-]*:/iu.test(specifier) && !specifier.startsWith('node:'))) throw invalid();
  return Object.freeze({ specifier, importer, resolveDir, kind });
}
/** Observe the actual build's original file resolver requests. This installs
 * no resolver behavior and never returns a substitute result. Metafile
 * path correspondence does not yet prove side effects, supplier, or reads
 * of package/configuration files. The original proof remains outstanding. */
export function observeApplicationBuildResolutionRequests() {
  const requests = new Set<string>();
  let registered = false, running = false, finished = false, incomplete = false, bytes = 0;
  const plugin: Plugin = {
    name: 'archimancy-build-resolution-requests',
    setup(owner) {
      if (registered || owner.initialOptions.plugins?.[0] !== plugin) { incomplete = true; return; }
      registered = true;
      owner.onStart(() => {
        if (running || finished) incomplete = true;
        running = true;
      });
      owner.onResolve({ filter: /.*/, namespace: 'file' }, args => {
        if (!running || incomplete) return undefined;
        try {
          const key = applicationBuildResolutionQueryKey(captureQuery(args));
          if (!requests.has(key)) {
            bytes += Buffer.byteLength(key) + 32;
            if (requests.size >= 16384 || bytes > 16 * 1024 * 1024) incomplete = true;
            else requests.add(key);
          }
        } catch { incomplete = true; }
        return undefined;
      });
      owner.onEnd(() => {
        if (!running) incomplete = true;
        running = false;
        finished = true;
      });
    },
  };
  return Object.freeze({
    plugin,
    match(input: Parameters<typeof observeApplicationBuildMetafileResolutions>[0]) {
      if (!finished || running || incomplete) return;
      const observed = observeApplicationBuildMetafileResolutions(input);
      if (!observed || observed.paths.length !== requests.size
        || observed.paths.some(row => !requests.has(applicationBuildResolutionQueryKey(row.query)))) return;
      // In particular a real request for an aliased external cannot be
      // covered by treating an opaque runtime marker as a resolver outcome.
      return observed;
    },
  });
}

function capture(query: ReturnType<typeof captureQuery>, result: OnResolveResult | null | undefined) {
  const path = data(result, 'path'), namespace = data(result, 'namespace'), suffix = data(result, 'suffix'), external = data(result, 'external'), sideEffects = data(result, 'sideEffects');
  if (!result || Reflect.ownKeys(result).some(key => typeof key !== 'string' || !['path', 'namespace', 'suffix', 'external', 'sideEffects', 'pluginData', 'errors', 'warnings'].includes(key))) throw invalid();
  // Missing values are NOT inferred from native defaults. A successful callback
  // may still be unsuitable as a complete consumed-resolution witness.
  if (!text(path) || !path || !text(namespace, 256) || !text(suffix, 4096) || typeof external !== 'boolean' || typeof sideEffects !== 'boolean'
    || data(result, 'pluginData') !== undefined || !empty(data(result, 'errors')) || !empty(data(result, 'warnings'))) throw invalid();
  return applicationBuildResolutionWire(query, { path, namespace, suffix, external, sideEffects });
}

function resolutionRecorder(witness: ArtifactWitnessSession) {
  let calls = 0, bytes = 0;
  return {
    query(args: OnResolveArgs) {
      try {
        if (++calls > 16384) throw invalid();
        return captureQuery(args);
      } catch {
        witness.ineligible('resolution-unclosed');
        return undefined;
      }
    },
    resolved(query: ReturnType<typeof captureQuery> | undefined, result: OnResolveResult | null | undefined) {
      try {
        if (!query) throw invalid();
        const row = capture(query, result);
        bytes += Buffer.byteLength(row.query) + Buffer.byteLength(row.outcome);
        if (bytes > 16 * 1024 * 1024) throw invalid();
        witness.resolution(row.query, row.outcome);
      } catch {
        witness.ineligible('resolution-unclosed');
      }
    },
  };
}

/** Wrap the owning current plugin in its ORIGINAL position. Observe its actual
 * returned onResolve values, without calling resolve again or substituting a
 * result, argument, namespace, pluginData or policy. Callbacks that throw keep
 * their original failure. Unknown/fallthrough/partial results mark cold-only.
 *
 * This observes ONLY these callbacks. The future adapter still owes complete
 * metafile/import coverage, actual Native fallthrough capture, independent fresh
 * replay and equality before publication/commit AND lookup, options/toolchain
 * identity and output checks. No complete-witness flag or cache hit is issued. */
export function captureApplicationBuildPluginResolutions(plugin: Plugin, witness: ArtifactWitnessSession): Plugin {
  const recorder = resolutionRecorder(witness);
  return { name: plugin.name, setup(owner) {
    const wrapped: PluginBuild = { ...owner, onResolve(options, callback) {
      owner.onResolve(options, async args => {
        const query = recorder.query(args);
        let result: OnResolveResult | null | undefined;
        try { result = await callback(args); }
        catch (cause) { witness.ineligible('resolution-unclosed'); throw cause; }
        recorder.resolved(query, result);
        return result;
      });
    } };
    return Reflect.apply(plugin.setup, undefined, [wrapped]);
  } };
}

/** Capture esbuild's normalized choice from the maintained resolver chain.
 * The nested call visits the original source callbacks once in their original
 * order. Only the observer recurses. Its marker is removed before calling
 * those callbacks and expires as soon as the nested resolution settles.
 * Shadow mode keeps normal selection. Use it only with maintained,
 * replayable resolution callbacks because they also run for the real import.
 * The shadow does not attest what native configuration was consumed. */
export function captureApplicationBuildResolutionChain(
  witness: ArtifactWitnessSession,
  sourcePlugins: readonly Plugin[],
  inputLoader: Plugin,
  mode: 'consume' | 'shadow' = 'consume',
): readonly Plugin[] {
  const recorder = resolutionRecorder(witness);
  const nested = new WeakMap<object, { failure?: { cause: unknown } }>();
  const operationFor = (args: OnResolveArgs) => {
    if (!args || typeof args !== 'object' || isProxy(args)) return;
    const marker: unknown = Object.getOwnPropertyDescriptor(args, 'pluginData')?.value;
    return marker !== null && typeof marker === 'object' ? nested.get(marker) : undefined;
  };
  const original = sourcePlugins.map(plugin => ({
    name: plugin.name,
    setup(owner: PluginBuild) {
      const wrapped: PluginBuild = { ...owner, onResolve(options, callback) {
        owner.onResolve(options, async args => {
          const operation = operationFor(args);
          if (!operation) return callback(args);
          try { return await callback({ ...args, pluginData: undefined }); }
          catch (cause) { operation.failure ??= { cause }; throw cause; }
        });
      } };
      return Reflect.apply(plugin.setup, undefined, [wrapped]);
    },
  } satisfies Plugin));
  let registered = false;
  const resolver: Plugin = Object.freeze({ name: sourcePlugins.length
    ? 'archimancy-build-resolution-observer' : 'archimancy-standalone-native-resolution', setup(owner: PluginBuild) {
    const selected = owner.initialOptions.plugins;
    if (registered || selected?.length !== plugins.length || plugins.some((plugin, index) => selected[index] !== plugin)) {
      witness.ineligible('resolution-unclosed');
      return;
    }
    registered = true;
    let started = false, running = false;
    owner.onStart(() => {
      running = !started;
      if (started) witness.ineligible('resolution-unclosed');
      started = true;
    });
    owner.onEnd(() => { running = false; });
    owner.onResolve({ filter: /.*/, namespace: 'file' }, async args => {
      if (operationFor(args)) return undefined;
      if (!running) {
        witness.ineligible('resolution-unclosed');
        return undefined;
      }
      const query = recorder.query(args);
      if (!query) return undefined;
      const marker = Object.freeze({});
      const operation: { failure?: { cause: unknown } } = {};
      nested.set(marker, operation);
      try {
        const result = await owner.resolve(query.specifier, {
          importer: query.importer, resolveDir: query.resolveDir, kind: query.kind,
          namespace: 'file', with: {}, pluginData: marker,
        });
        // The SDK normally reports a thrown callback in its returned errors
        // with the original plugin/source/detail. Preserve that report.
        if (operation.failure && !result.errors.length) throw operation.failure.cause;
        // An unresolved specifier is the bundler's own decision (a require in a
        // try block is a warning, an import an error). Observing it must not
        // turn it into a plugin error; the consumed inputs are not closed.
        if (result.errors.length && !operation.failure) {
          witness.ineligible('resolution-unclosed');
          return undefined;
        }
        if (result.pluginData === marker) {
          witness.ineligible('resolution-unclosed');
          return mode === 'shadow' ? undefined : { ...result, pluginData: undefined };
        }
        if (running) recorder.resolved(query, result);
        else witness.ineligible('resolution-unclosed');
        return mode === 'shadow' ? undefined : result;
      } catch (cause) {
        witness.ineligible('resolution-unclosed');
        if (mode === 'shadow') return undefined;
        throw operation.failure ? operation.failure.cause : cause;
      } finally { nested.delete(marker); }
    });
  } });
  const plugins = Object.freeze([resolver, ...original, inputLoader]);
  return plugins;
}

/** Private standalone qualification. Only the guarded byte loader accompanies
 * the observer, so the nested call reaches esbuild's native resolver. */
export function captureStandaloneApplicationBuildInputs(witness: ArtifactWitnessSession): readonly Plugin[] {
  return captureApplicationBuildResolutionChain(witness, [], applicationBuildInputLoader(witness));
}
