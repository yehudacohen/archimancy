import { index, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

/** Canonical authority audit log written by the operation-authority service. */
export const applicationAuthorityAudit = pgTable(
  'archimancy_authority_audit',
  {
    application: text('application').notNull(),
    id: text('id').notNull(),
    document: jsonb('document').notNull(),
    occurredAt: timestamp('occurred_at', {
      withTimezone: true,
      mode: 'string',
    }).notNull(),
  },
  (table) => [
    primaryKey({
      name: 'archimancy_authority_audit_application_id_pk',
      columns: [table.application, table.id],
    }),
    index('archimancy_authority_audit_occurred_at_idx').on(
      table.application,
      table.occurredAt,
    ),
    index('archimancy_authority_audit_occurred_at_keyset_idx').on(
      table.occurredAt,
      table.application,
      table.id,
    ),
  ],
);
