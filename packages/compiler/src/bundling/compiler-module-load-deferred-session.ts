import type { ArtifactWitnessSession, ArtifactWitnessMiss, ArtifactWitnessSnapshot } from './artifact-build-witnesses.js';
import type { CompilerModuleLoadWitnessSession } from './compiler-module-load-witness-core.js';

/** Node-only startup bridge. Copy actual load bytes BEFORE Node executes them;
 * importing ArtifactWitnessSession itself must happen under the installed hook.
 * Binding reuses its descriptor/digest checks, not a snapshot of later disk bytes.
 * Queued data is never an execution receipt and cannot be exported over IPC. */
export function createDeferredCompilerModuleLoadSession() {
  const maximumWitnesses = 16384, maximumReadBytes = 256 * 1024 * 1024;
  const operations: (() => void)[] = [], reasons = new Set<ArtifactWitnessMiss>();
  const files = new Set<string>(), resolutions = new Set<string>(); let observedBytes = 0;
  let target: ArtifactWitnessSession | undefined, bound = false;
  const ineligible = (reason: ArtifactWitnessMiss) => { reasons.add(reason); target?.ineligible(reason); };
  const room = () => {
    if (operations.length >= maximumWitnesses || reasons.has('witness-bound')) { ineligible('witness-bound'); return false; }
    return true;
  };
  const session: CompilerModuleLoadWitnessSession = Object.freeze({
    file(path: string, bytes: string | Uint8Array) {
      if (target) { target.file(path,bytes); return; }
      const size = typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.byteLength;
      if (!room() || size > maximumReadBytes - observedBytes) { ineligible('witness-bound'); return; }
      observedBytes += size; files.add(path);
      const copied = typeof bytes === 'string' ? bytes : new Uint8Array(bytes);
      operations.push(() => target?.file(path,copied));
    },
    resolution(query: string, outcome: string) {
      if (target) { target.resolution(query,outcome); return; }
      if (!room()) return; resolutions.add(query); operations.push(() => target?.resolution(query,outcome));
    },
    ineligible,
    observation() { return target?.observation() ?? Object.freeze({ files:files.size,probes:0,links:0,virtual:0,resolutions:resolutions.size,
      observedBytes,maximumReadBytes,maximumWitnesses,incomplete:reasons.size>0 }); },
    snapshot(): ArtifactWitnessSnapshot {
      return target?.snapshot() ?? Object.freeze({ files:[],probes:[],links:[],virtual:[],resolutions:[],ineligible:['resolution-unclosed' as const] });
    },
  });
  return Object.freeze({ session, bind(value: ArtifactWitnessSession) {
    if (bound) throw new Error('COMPILER_MODULE_LOAD_WITNESS_UNAVAILABLE check=install-incomplete');
    bound = true; target = value;
    for (const reason of reasons) value.ineligible(reason);
    for (const operation of operations.splice(0)) operation();
  } });
}
