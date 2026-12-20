/** @experimental Version-matched first-party native issuer interoperability.
 * Not an application-authoring API or authority boundary. The owning issuer
 * must retain its selection/claim/cancellation/close fences around both calls.
 * These point observations grant no launch custody, Ready, drain or DEV access.
 */
export { compileApiLocalWorkflowQualificationCandidate, reproveApiLocalWorkflowQualificationCandidate } from './pipeline/local-application-runtime.js';
