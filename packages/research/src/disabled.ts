import { ApplicationRequestError } from '@archimancy/core';
import type { ApplicationResearchEvidenceProvider } from './contracts.js';
import { bindResearchEvidenceRuntime } from './runtime-contract.js';

/** @internal The declared refusal shared by the disabled provider and its managed runtime. */
export function researchEvidenceUnavailable(): ApplicationRequestError {
  return new ApplicationRequestError(409, 'research_evidence_unavailable');
}

async function unavailable(): Promise<never> {
  throw researchEvidenceUnavailable();
}

/**
 * A deployment that keeps no research evidence can serve its other features.
 * Every commit, list and link is refused with 409
 * `research_evidence_unavailable`; it owns no store, schema or credential.
 * Its mode is the production one because it never stands in for real evidence.
 */
export const disabledResearchEvidence: ApplicationResearchEvidenceProvider = Object.freeze(
  bindResearchEvidenceRuntime<ApplicationResearchEvidenceProvider>({
    provider: 'disabled',
    kind: 'disabled',
    mode: 'durable',
    storeIdentity: 'disabled',
    commit: unavailable,
    list: unavailable,
    linkArtifact: unavailable,
  }, { env: { ARCHIMANCY_RESEARCH_EVIDENCE_KIND: 'disabled' } }),
);
