import { applicationAuthorityAudit } from '@archimancy/operations/audit-schema';
import {
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

/**
 * Normalized operational observations retain their authority classification
 * and source evidence. This is intentionally not a generic health bit:
 * canonical, delivery, provider, and inferred observations remain distinct.
 */
export const applicationOperationalObservations = pgTable(
  'archimancy_operational_observations',
  {
    application: text('application').notNull(),
    id: text('id').notNull(),
    domain: text('domain', {
      enum: [
        'installation',
        'provider',
        'workflow',
        'eventConsumer',
        'projection',
        'ai',
        'mcp',
        'authority',
        'identity',
        'objectStore',
        'database',
        'gateway',
      ],
    }).notNull(),
    subject: text('subject').notNull(),
    authority: text('authority', {
      enum: ['canonical', 'delivery', 'provider', 'inferred'],
    }).notNull(),
    state: text('state', {
      enum: [
        'pending',
        'running',
        'waiting',
        'ready',
        'succeeded',
        'failed',
        'cancelled',
        'degraded',
        'unknown',
      ],
    }).notNull(),
    reason: text('reason'),
    source: text('source').notNull(),
    causalId: text('causal_id'),
    evidence: jsonb('evidence').notNull(),
    observedAt: timestamp('observed_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
    expiresAt: timestamp('expires_at', {
      withTimezone: true,
      mode: 'string',
    }),
  },
  (table) => [
    primaryKey({
      name: 'archimancy_operational_observations_application_id_pk',
      columns: [table.application, table.id],
    }),
    index('archimancy_operational_observations_domain_state_idx').on(
      table.application,
      table.domain,
      table.state,
      table.observedAt,
    ),
    index('archimancy_operational_observations_subject_idx').on(
      table.application,
      table.subject,
      table.observedAt,
    ),
  ],
);

export { applicationAuthorityAudit } from '@archimancy/operations/audit-schema';

export const applicationOperationsSchema = Object.freeze({
  applicationOperationalObservations,
  applicationAuthorityAudit,
});
