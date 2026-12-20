// typecast-file-boundary: workerData is narrowed to a closed, non-secret configuration envelope before trusted discovery.
import { realpathSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { withApplicationDiscoveryInputWitness, witnessApplicationDiscoveryInputs } from './application-discovery-inputs.js';

const request: unknown = workerData;
if (!parentPort || typeof request !== 'object' || request === null
  || !('requestId' in request) || typeof request.requestId !== 'string' || !/^[a-f0-9]{64}$/u.test(request.requestId)
  || !('directory' in request) || typeof request.directory !== 'string'
  || !('entrypoint' in request) || typeof request.entrypoint !== 'string'
  || !('compositionName' in request) || (request.compositionName !== undefined && typeof request.compositionName !== 'string')
  || !('hosted' in request) || (request.hosted !== undefined && typeof request.hosted !== 'boolean')) {
  throw new Error('Invalid isolated application discovery request.');
}
const { requestId, directory, entrypoint, compositionName, hosted } = request;
// Witness every module file from here on, compiler included: the parent may
// reuse this reply only while each of these files keeps its exact bytes.
const physicalDirectory = (() => { try { return realpathSync(directory); } catch { return directory; } })();
const inputs = witnessApplicationDiscoveryInputs([directory, physicalDirectory]);
// static-import-exception: compiler modules load after the input witness so their own bytes are recorded too.
const { applicationDiscoveryWorkerProgress, applicationDiscoveryWorkerReply } = await import('./application-discovery-reply.js');
// static-import-exception: loaded after the input witness (see above).
const { applicationDiscoveryWorkerSteps } = await import('./compiler-discovery-failure.js');
// static-import-exception: loaded after the input witness (see above).
const { createCompilationObservation } = await import('./compilation-observation.js');
// static-import-exception: loaded after the input witness (see above).
const { snapshotApplicationDiscoveryConfiguration } = await import('./application-discovery-configuration.js');
// static-import-exception: loaded after the input witness (see above).
const { withDiscoveryTemporaryRoot } = await import('./entrypoint-discovery-cleanup.js');
// static-import-exception: loaded after the input witness (see above).
const { discoverApplicationGraphWithExports } = await import('./index.js');
// static-import-exception: loaded after the input witness (see above).
const { adaptApplicationGraphCanonicalJsonV1 } = await import('@archimancy/core');
// static-import-exception: stage resolution loads with the witnessed compiler modules.
const { snapshotDeclaredLocalWebArtifactRoot } = await import('../application-host/index.js');
type ApplicationDiscoveryWorkerStep = import('./compiler-discovery-failure.js').ApplicationDiscoveryWorkerStep;
const profile = 'profile' in request && typeof request.profile === 'string' ? request.profile : undefined;
const installationSpec = 'installationSpec' in request
  && typeof request.installationSpec === 'object'
  && request.installationSpec !== null
  && !Array.isArray(request.installationSpec)
  ? request.installationSpec as Readonly<Record<string, unknown>>
  : undefined;
const configuration = snapshotApplicationDiscoveryConfiguration('configuration' in request ? request.configuration : undefined);
const configurationResolution = 'configurationResolution' in request && (request.configurationResolution === 'shape'
  || request.configurationResolution === 'role-bootstrap-shape') ? request.configurationResolution : 'values';
const ignorePrebuiltWebArtifacts = 'ignorePrebuiltWebArtifacts' in request && request.ignorePrebuiltWebArtifacts === true;
const declaredWebArtifactRoot = 'declaredWebArtifactRoot' in request ? snapshotDeclaredLocalWebArtifactRoot(request.declaredWebArtifactRoot) : undefined;
if ('profile' in request && request.profile !== undefined && typeof request.profile !== 'string') {
  throw new Error('Invalid isolated application discovery profile.');
}
if ('installationSpec' in request && request.installationSpec !== undefined
  && (typeof request.installationSpec !== 'object' || request.installationSpec === null || Array.isArray(request.installationSpec))) {
  throw new Error('Invalid isolated application discovery installation spec.');
}
const port = parentPort;
let lastStep = 0;
const progress = (step: ApplicationDiscoveryWorkerStep) => {
  const index = applicationDiscoveryWorkerSteps.indexOf(step);
  if (index <= lastStep) return;
  lastStep = index;
  try { port.postMessage(applicationDiscoveryWorkerProgress(requestId, step)); }
  catch { /* Passive progress cannot replace the discovery result. */ }
};
const observation = createCompilationObservation({
  onSnapshot(snapshot) {
    const evaluation = snapshot.phases.find(row => row.phase === 'discovery-evaluation');
    if (evaluation) progress(evaluation.active ? 'evaluating' : 'after-evaluation');
    else if (snapshot.phases.some(row => row.phase === 'bundling')) progress('bundling');
  },
});
progress('discovering');
const result = await observation.run(() => withDiscoveryTemporaryRoot(directory, () =>
  withApplicationDiscoveryInputWitness(inputs, () => discoverApplicationGraphWithExports(entrypoint, compositionName, {
    ...(hosted === undefined ? {} : { hosted }),
    ...(profile === undefined ? {} : { profile }),
    ...(installationSpec === undefined ? {} : { installationSpec }),
    ...(configuration === undefined ? {} : { configuration }),
    ...(configurationResolution !== 'values' ? { configurationResolution } : {}),
    ...(ignorePrebuiltWebArtifacts ? { ignorePrebuiltWebArtifacts: true } : {}),
    ...(declaredWebArtifactRoot ? { declaredWebArtifactRoot } : {}),
  }))));
progress('reply');
const portableResult = result.ok
  ? {
      ...result,
      value: {
        ...result.value,
        // Convert any TypeKro KubernetesRef/CelExpression proxy objects into
        // canonical portable marker strings before structuredClone over worker IPC.
        graph: adaptApplicationGraphCanonicalJsonV1(result.value.graph) as typeof result.value.graph,
        ...(result.value.selectedSourceGraph
          ? {
              selectedSourceGraph: adaptApplicationGraphCanonicalJsonV1(
                result.value.selectedSourceGraph,
              ) as typeof result.value.selectedSourceGraph,
            }
          : {}),
      },
    }
  : result;
port.postMessage(applicationDiscoveryWorkerReply(portableResult, requestId, result.ok ? inputs.snapshot() : undefined));
