import type { Plugin, PluginBuild } from 'esbuild';
import { discoveryResolutionQuery } from './entrypoint-resolution-witness-query.js';
import type { ArtifactWitnessSession } from '../bundling/artifact-build-witnesses.js';

/** @internal Scope ONLY the maintained discovery plugins' actual callbacks.
 * Retained esbuild callbacks need an explicit bound session; creation-time ALS
 * cannot be assumed to survive a later rebuild. Files/probes come from the
 * maintained read wrappers; canonical builds separately observe native source
 * files. Native configuration reads and external execution remain unobserved,
 * so this wrapper never asserts a complete resolver/plugin closure. */
export function witnessCompilerDiscoveryPlugin(plugin: Plugin, witness: ArtifactWitnessSession, pluginOrder = 0): Plugin {
  let registrations = 0;
  return { name: plugin.name, setup(build) {
    const wrapped: PluginBuild = { ...build,
      onStart(callback) { build.onStart(() => witness.run(callback)); },
      onEnd(callback) { build.onEnd(result => witness.run(() => callback(result))); },
      onLoad(options, callback) { build.onLoad(options, args => witness.run(async () => {
        const result = await callback(args);
        if (result && result.contents !== undefined) witness.transformed(JSON.stringify([plugin.name,args.namespace,args.path,result.loader,result.resolveDir]),result.contents);
        return result;
      })); },
      onResolve(options, callback) {
        const participant = JSON.stringify([pluginOrder,plugin.name,registrations++]);
        build.onResolve(options, args => witness.run(async () => {
          const query = discoveryResolutionQuery(args,witness);
          const result = await callback(args);
          if (query) witness.resolutionPart(query.query,participant,
            JSON.stringify(result ? { path:result.path,namespace:result.namespace,external:result.external,errors:result.errors?.length ?? 0 } : { fallthrough:true }));
          return result;
        }));
      },
    };
    return witness.run(() => plugin.setup(wrapped));
  } };
}


/** Required closure reproof ONLY. Once a witness is exhausted, more callback
 * work cannot rescue this proof. Reject at the next callback boundary rather
 * than finishing a graph whose bytes cannot be accepted. The ordinary cold
 * discovery path has no explicit witness and does not install this wrapper.
 * Original callbacks/results/errors and all accepted work still join normally;
 * onEnd always runs its original interval fencing before reporting capacity. */
export function requireCompilerDiscoveryWitnessCapacity(plugin: Plugin, witness: ArtifactWitnessSession): Plugin {
  const assertCapacity = () => { if (witness.capacityExceeded()) throw new Error('COMPILER_DISCOVERY_WITNESS_CAPACITY_REQUIRED'); };
  return { name: plugin.name, setup(build) {
    const wrapped: PluginBuild = { ...build,
      onStart(callback) { build.onStart(async () => { assertCapacity(); const result = await callback(); assertCapacity(); return result; }); },
      onEnd(callback) { build.onEnd(async result => { const observed = await callback(result); assertCapacity(); return observed; }); },
      onLoad(options, callback) { build.onLoad(options, async args => { assertCapacity(); const result = await callback(args); assertCapacity(); return result; }); },
      onResolve(options, callback) { build.onResolve(options, async args => { assertCapacity(); const result = await callback(args); assertCapacity(); return result; }); },
    };
    return plugin.setup(wrapped);
  } };
}
