import { ArtifactResolutionFrameStore } from '../bundling/artifact-resolution-frame-codec.js';
import type { PluginBuild } from 'esbuild';
import type { ArtifactWitnessSession } from '../bundling/artifact-build-witnesses.js';

import { discoveryResolutionMarkers as markers, discoveryResolutionPluginData as pluginData,
  discoveryResolutionQuery, nativeDiscoveryResolutionMarker } from './entrypoint-resolution-witness-query.js';
export { nativeDiscoveryResolutionMarker } from './entrypoint-resolution-witness-query.js';
const maximumText = 32768;
const maximumTupleBytes = 16 * 1024;
const text = (value: unknown): value is string => typeof value === 'string' && value.length <= maximumText;

/** @internal LAST resolver for the canonical witnessed discovery build. A
 * recursive build.resolve preserves the actual fixed plugins/native resolver
 * and its result/error identity; a private marker skips only this observer.
 * Records final native fallthrough tuples, including suffix/sideEffects and
 * import attributes. This does NOT observe native file loads/config reads or
 * external execution and never declares a complete build/cache closure. */
export function nativeCompilerDiscoveryResolutionPlugin(witness: ArtifactWitnessSession) {
  return { name: 'archimancy-native-discovery-resolution-witness',
    setup(build: Pick<PluginBuild, 'onResolve' | 'resolve'>) {
      const observed = new ArtifactResolutionFrameStore('native');
      build.onResolve({ filter: /.*/, namespace: 'file' }, async args => {
        const captured = discoveryResolutionQuery(args,witness);
        if (!captured) return undefined;
        const { data,withAttributes,query } = captured;
        if (data[nativeDiscoveryResolutionMarker]) return undefined;
        let result: Awaited<ReturnType<PluginBuild['resolve']>>;
        try {
          result = await build.resolve(args.path, {
            importer: args.importer, namespace: args.namespace, resolveDir: args.resolveDir, kind: args.kind,
            with: Object.assign(Object.create(null), withAttributes),
            pluginData: Object.assign(Object.create(null), data, { [nativeDiscoveryResolutionMarker]: true }),
          });
        } catch (cause) { witness.ineligible('read-indeterminate'); throw cause; }
        const returnedData = pluginData(result.pluginData);
        if (!returnedData || ![result.path, result.namespace, result.suffix].every(text)
          || typeof result.external !== 'boolean' || typeof result.sideEffects !== 'boolean'
          || !Array.isArray(result.errors) || !Array.isArray(result.warnings)) witness.ineligible('resolution-unclosed');
        else {
          // Message bodies/plugin-private values are not serialized. Failed or
          // warning-bearing resolutions cannot establish a reusable closure.
          if (result.errors.length || result.warnings.length) witness.ineligible('resolution-unclosed');
          const outcome = JSON.stringify({
            path: result.path, namespace: result.namespace, suffix: result.suffix,
            external: result.external, sideEffects: result.sideEffects,
            pluginData: markers.filter(key => Object.hasOwn(returnedData, key)).map(key => [key, returnedData[key]]),
            errors: result.errors.length, warnings: result.warnings.length,
          });
          if (Buffer.byteLength(outcome) > maximumTupleBytes) witness.bound('native-resolution-outcome-bytes', 0, Buffer.byteLength(outcome), maximumTupleBytes);
          else if (!witness.capacityExceeded()) {
            const recorded = observed.record(query,JSON.stringify([4,'native',0]),outcome);
            if (recorded.kind === 'bound') witness.bound(recorded.bound.limit,recorded.bound.observed,recorded.bound.incoming,recorded.bound.maximum);
            else if (recorded.kind === 'changed') witness.ineligible('resolution-changed');
            else if (recorded.kind === 'invalid') witness.ineligible('resolution-unclosed');
            else witness.resolutionPart(query, JSON.stringify([4,'native',0]), outcome);
          }
        }
        return result;
      });
    },
  };
}
