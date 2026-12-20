import {
  field,
  index,
  model,
  pgEnum,
  relations,
  uniqueIndex,
} from '@archimancy/archimancy/drizzle';
import { sql } from 'drizzle-orm';
import { check } from 'drizzle-orm/pg-core';

export const applicationApprovalState = pgEnum('archimancy_approval_state', [
  'pending',
  'approved',
  'denied',
  'cancelled',
  'expired',
]);

export const applicationOutcomeObservationState = pgEnum(
  'archimancy_outcome_observation_state',
  ['pending', 'satisfied', 'failed', 'unprovable'],
);

export const applicationApprovalReviews = model(
  'archimancy_approval_reviews',
  {
    id: field.text('id').primaryKey(),
    /** The grant request under review; absent for the approval of one call. */
    grantRequestId: field.text('grant_request_id'),
    principalScope: field.text('principal_scope').notNull(),
    requestedByIdentityId: field.text('requested_by_identity_id').notNull(),
    operationId: field.text('operation_id').notNull(),
    target: field.jsonb('target').notNull(),
    requestedScope: field.jsonb('requested_scope').notNull(),
    evidence: field.jsonb('evidence').notNull(),
    intendedOutcomeId: field.text('intended_outcome_id'),
    status: applicationApprovalState('status').notNull().default('pending'),
    reviewerIdentityId: field.text('reviewer_identity_id'),
    decisionReason: field.text('decision_reason'),
    authorityRevision: field.text('authority_revision').notNull(),
    createdAt: field.timestamp('created_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
    decidedAt: field.timestamp('decided_at', {
      withTimezone: true,
      mode: 'string',
    }),
    expiresAt: field.timestamp('expires_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    /** For the approval of one call: the digest of the exact input approved. */
    inputDigest: field.text('input_digest'),
    /** Set once, when the approved call runs; an approval is used at most once. */
    consumedAt: field.timestamp('consumed_at', {
      withTimezone: true,
      mode: 'string',
    }),
    consumedByInvocationId: field.text('consumed_by_invocation_id'),
  },
  (table) => [
    uniqueIndex('archimancy_approval_reviews_request_uidx').on(
      table.grantRequestId,
    ),
    index('archimancy_approval_reviews_queue_idx').on(
      table.principalScope,
      table.status,
      table.createdAt,
    ),
  ],
  { name: 'ApprovalReview', access: 'required', revision: false },
);

export const applicationOutcomeObservations = model(
  'archimancy_outcome_observations',
  {
    id: field.text('id').primaryKey(),
    reviewId: field.text('review_id')
      .notNull()
      .references(() => applicationApprovalReviews.id, {
        onDelete: 'cascade',
      }),
    grantId: field.text('grant_id').notNull(),
    outcomeId: field.text('outcome_id').notNull(),
    status: applicationOutcomeObservationState('status')
      .notNull()
      .default('pending'),
    evidence: field.jsonb('evidence').notNull(),
    observedBy: field.text('observed_by').notNull(),
    observedAt: field.timestamp('observed_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('archimancy_outcome_observations_grant_uidx').on(
      table.grantId,
      table.outcomeId,
    ),
  ],
  { name: 'OutcomeObservation', revision: false },
);

export const applicationStandingApprovalPolicies = model(
  'archimancy_standing_approval_policies',
  {
    id: field.text('id').primaryKey(),
    principalId: field.text('principal_id').notNull(),
    identityId: field.text('identity_id').notNull(),
    clientId: field.text('client_id').notNull(),
    operationId: field.text('operation_id').notNull(),
    scope: field.text('scope').notNull(),
    dailyCap: field.integer('daily_cap').notNull(),
    usageDay: field.text('usage_day'),
    usedToday: field.integer('used_today').notNull().default(0),
    grantedAt: field.timestamp('granted_at', { withTimezone: true, mode: 'string' }).notNull(),
    reviewAt: field.timestamp('review_at', { withTimezone: true, mode: 'string' }).notNull(),
    revokedAt: field.timestamp('revoked_at', { withTimezone: true, mode: 'string' }),
  },
  table => [
    uniqueIndex('archimancy_standing_approval_scope_uidx').on(table.identityId, table.clientId, table.operationId, table.scope),
    check('archimancy_standing_approval_cap', sql`${table.dailyCap} BETWEEN 1 AND 1000 AND ${table.usedToday} BETWEEN 0 AND ${table.dailyCap}`),
    check('archimancy_standing_approval_review', sql`${table.reviewAt} > ${table.grantedAt}`),
  ],
  { name: 'StandingApprovalPolicy', access: 'required', revision: false },
);

/** Immutable use evidence recorded before dispatch, including attempts whose effect subsequently fails. */
export const applicationStandingApprovalUses = model(
  'archimancy_standing_approval_uses',
  {
    invocationId: field.text('invocation_id').primaryKey(),
    policyId: field.text('policy_id').notNull(),
    correlationId: field.text('correlation_id').notNull(),
    inputDigest: field.text('input_digest').notNull(),
    consumedAt: field.timestamp('consumed_at', { withTimezone: true, mode: 'string' }).notNull(),
  },
  table => [index('archimancy_standing_approval_uses_policy_idx').on(table.policyId, table.consumedAt)],
  { name: 'StandingApprovalUse', access: 'required', revision: false },
);

export const applicationApprovalReviewRelations = relations(
  applicationApprovalReviews,
  ({ many }) => ({
    outcomes: many(applicationOutcomeObservations),
  }),
);

export const applicationOutcomeObservationRelations = relations(
  applicationOutcomeObservations,
  ({ one }) => ({
    review: one(applicationApprovalReviews, {
      fields: [applicationOutcomeObservations.reviewId],
      references: [applicationApprovalReviews.id],
    }),
  }),
);

export const applicationApprovalSchema = Object.freeze({
  applicationApprovalReviews,
  applicationOutcomeObservations,
  applicationApprovalReviewRelations,
  applicationOutcomeObservationRelations,
});
