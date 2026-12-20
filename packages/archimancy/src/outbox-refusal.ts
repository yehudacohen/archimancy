import type { ApplicationEventLogRefusal } from './event-log-refusal.js';
import type { ApplicationPostgresSql } from './postgres-runtime-contract.js';

/**
 * Settles an admitted command's outbox row with the event log's permanent
 * refusal. The relay takes it no more, and a call waiting for the command's
 * result reads the refusal instead of waiting for a delivery that cannot
 * happen. A row already settled is left as it is.
 */
export async function refuseCommandOutboxRow(
  sql: Pick<ApplicationPostgresSql, 'unsafe'>,
  id: string,
  refusal: ApplicationEventLogRefusal,
): Promise<void> {
  await sql.unsafe(
    'UPDATE archimancy_command_outbox SET published_at = now(), refusal = $2::text::jsonb WHERE id = $1 AND published_at IS NULL',
    [id, JSON.stringify(refusal)],
  );
}

/**
 * Records the event log's permanent refusal on an event's outbox row. No call
 * waits for an event, so the row stays unpublished: the relay passes over it
 * to the events behind it, retention keeps it, and operators see it until they
 * replay or dismiss it. A row already delivered is left as it is.
 */
export async function refuseEventOutboxRow(
  sql: Pick<ApplicationPostgresSql, 'unsafe'>,
  id: string,
  refusal: ApplicationEventLogRefusal,
): Promise<void> {
  await sql.unsafe(
    'UPDATE archimancy_event_outbox SET refusal = $2::text::jsonb WHERE id = $1 AND published_at IS NULL',
    [id, JSON.stringify(refusal)],
  );
}
