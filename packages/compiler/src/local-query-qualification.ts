/** @experimental Version-matched compiler handoffs for the Local issuer.
 * Watched edits and explicit query qualification require the current
 * serving claim, compiler ownership, cancellation and joined close.
 */
export { commitApiLocalQueryQualificationCandidate, createApiLocalQueryCompilerLifetime, prepareApiLocalQueryQualificationCandidate, reproveApiLocalQueryQualificationCandidate, closeApiLocalQueryQualificationCandidate, withApiLocalRuntimePreparedDiscovery } from './pipeline/local-application-runtime.js';
export { localDevWarmRequestProof, withLocalDevWarmRequest } from './pipeline/local-dev-warm-request.js';
export type { LocalDevQueryBuildRunner, LocalRuntimeArtifactRefreshObservation } from './pipeline/local-application-runtime.js';
export type { LocalDevQueryArtifactSetCheckpoint } from './pipeline/local-dev-query-output-set.js';
