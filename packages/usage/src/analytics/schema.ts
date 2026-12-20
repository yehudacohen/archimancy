import { field, index, model } from '@archimancy/archimancy/drizzle';

export type AnalyticsPropertyValue = string | number | boolean;
export type AnalyticsPropertyValues = Readonly<Record<string, AnalyticsPropertyValue>>;

export const analyticsEvents = model('archimancy_analytics_event', {
  id: field.text('id').primaryKey(),
  application: field.text('application').notNull(),
  event: field.text('event').notNull(),
  source: field.text('source', { enum: ['browser', 'server'] }).notNull(),
  properties: field.jsonb('properties').$type<AnalyticsPropertyValues>().notNull(),
  visit: field.text('visit'),
  consent: field.text('consent'),
  route: field.text('route'),
  referrer: field.text('referrer'),
  device: field.text('device'),
  country: field.text('country'),
  ipPrefix: field.text('ip_prefix'),
  occurredAt: field.timestamp('occurred_at', { withTimezone: true, mode: 'string' }).notNull(),
  expiresAt: field.timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
}, table => [
  index('archimancy_analytics_event_time').on(table.application, table.occurredAt),
  index('archimancy_analytics_event_expiry').on(table.application, table.expiresAt),
  index('archimancy_analytics_event_consent').on(table.consent),
], { name: 'AnalyticsEvent', access: 'global', revision: false });

export const analyticsConsent = model('archimancy_analytics_consent', {
  id: field.text('id').primaryKey(),
  application: field.text('application').notNull(),
  version: field.text('version').notNull(),
  revoked: field.boolean('revoked').notNull(),
  expiresAt: field.timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
}, table => [
  index('archimancy_analytics_consent_expiry').on(table.application, table.expiresAt),
], { name: 'AnalyticsConsent', access: 'global', revision: false });

export const applicationAnalyticsSchema = { analyticsEvents, analyticsConsent };
