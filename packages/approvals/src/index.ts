import { module } from '@archimancy/archimancy';
import {
  applicationApprovalReviews,
  applicationApprovalSchema,
  applicationOutcomeObservations,
} from './schema.js';

export * from './schema.js';
export type {
  ApplicationApprovalCreatedReview,
  ApplicationApprovalCreateReviewRequest,
  ApplicationApprovalResponseValidationResult,
} from './gate.js';
export {
  ApplicationApprovalReplayConflictError,
  ApplicationApprovalResponseInvalidError,
  computeApplicationApprovalResponseDigest,
  validateApplicationApprovalResponsePayload,
  validateApplicationApprovalResponseSchema,
} from './gate.js';

/**
 * Adds product-facing review and outcome-observation models. Canonical grant
 * request, grant issuance, consumption, and revocation remain owned by
 * @archimancy/operations.
 */
function installApprovals() {
  return {
    ApprovalReview: applicationApprovalReviews,
    OutcomeObservation: applicationOutcomeObservations,
  };
}

export const approvals = module(
  'approvals',
  { schema: applicationApprovalSchema },
  installApprovals,
);
