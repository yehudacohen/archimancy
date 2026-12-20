import { bigint, boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type { ApplicationFeedAutomaticResyncRecord } from './application-feed.js';

/** Framework-migrated feed management state. A missing row is revision zero, running. */
export const applicationFeedControls = pgTable('archimancy_feed_controls', {
  feed: text('feed').primaryKey(),
  paused: boolean('paused').notNull().default(false),
  controlRevision: integer('revision').notNull().default(0),
  lastFailure: text('last_failure'),
  lastFailureAt: timestamp('last_failure_at', { withTimezone: true, mode: 'string' }),
});

/** Feed checkpoint storage. Operator reads should project status without returning cursors. */
export const applicationFeedCursors = pgTable('archimancy_feed_cursors', {
  feed: text('feed').primaryKey(),
  generation: bigint('generation', { mode: 'number' }).notNull(),
  cursor: text('cursor'),
  phase: text('phase').notNull().$type<'polling' | 'resyncing'>(),
  resyncCursor: text('resync_cursor'),
  /** The `since` a running resync's snapshot named: while set, `cursor` follows the live deltas. */
  resyncSince: text('resync_since'),
  /** The source reset the deltas the running resync followed: it finishes from its snapshot alone. */
  resyncDeltasDropped: boolean('resync_deltas_dropped').notNull().default(false),
  /** Set when the source could not continue from `cursor`: polling holds until an operator resync. */
  resetReason: text('reset_reason'),
  /** The completed generation whose older generations are being retired, and the next retire step's position. */
  retireGeneration: bigint('retire_generation', { mode: 'number' }),
  retireCursor: text('retire_cursor'),
  /** A feed with `resync.automatic`: its running recovery (attempt, retry time, error), then its budget window's count. */
  automaticResync: jsonb('automatic_resync').$type<ApplicationFeedAutomaticResyncRecord>(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
});
