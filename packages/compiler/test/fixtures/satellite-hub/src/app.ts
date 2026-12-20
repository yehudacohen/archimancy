import { app, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { ReadingTaken, VisitIssued } from './contracts.js';

const receiptColumns = () => ({
  request: field.jsonb('request').notNull(),
  requestDigest: field.text('request_digest').notNull().default(''),
  generation: field.integer('generation').notNull().default(0),
  outcome: field.text('outcome').notNull().default('rejected'),
  rejectionCode: field.text('rejection_code').notNull().default(''),
  operatedByPrincipalId: field.text('operated_by_principal_id').notNull().default(''),
  operatedAt: field.timestamp('operated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
});

const sites = model('neutral_sites', {
  id: field.text('id').primaryKey(),
  generation: field.integer('generation').notNull().default(0),
  name: field.text('name').notNull().default(''),
  lastValue: field.integer('last_value'),
}, { name: 'Site' });
const siteChanges = model('neutral_site_changes', { id: field.text('id').primaryKey(), ...receiptColumns() }, { name: 'SiteChange' });
const siteRetirements = model('neutral_site_retirements', { id: field.text('id').primaryKey(), ...receiptColumns() }, { name: 'SiteRetirement' });
const visitIssues = model('neutral_visit_issues', { id: field.text('id').primaryKey(), ...receiptColumns() }, { name: 'VisitIssue' });

export const application = app('neutral-survey-hub');
const database = application.database.postgres('survey', { schema: { sites, siteChanges, siteRetirements, visitIssues } });
export const Site = application.model(sites, { name: 'Site', database });
export const SiteChange = application.model(siteChanges, { name: 'SiteChange', database });
export const SiteRetirement = application.model(siteRetirements, { name: 'SiteRetirement', database });
export const VisitIssue = application.model(visitIssues, { name: 'VisitIssue', database });

/** A hub query the satellite calls. */
export const SiteSummary = Site.view({
  input: type({ siteId: 'string' }),
  output: type({ id: 'string', name: 'string' }).array(),
  database,
  reads: [Site],
  authorize: ({ principal }) => principal.id.length > 0,
}, async function siteSummary() {
  return [];
});

/** A hub operation the satellite calls. */
export const RenameSite = Site.operation('rename', {
  input: type({ request: { siteId: 'string > 0', name: 'string > 0' }, '+': 'reject' }),
  record: SiteChange,
}, async ({ request }, context) => {
  const site = await context.target(request.siteId);
  site.update({ name: request.name });
  return { outcome: 'renamed' };
});

/** A hub operation outside the operator role: a satellite that calls it is refused. */
export const RetireSite = Site.operation('retire', {
  input: type({ request: { siteId: 'string > 0' }, '+': 'reject' }),
  record: SiteRetirement,
}, async ({ request }, context) => {
  const site = await context.target(request.siteId);
  site.update({ name: '' });
  return { outcome: 'retired' };
});

/** Issues a visit that satellites of the site's workspace pull. */
export const IssueVisit = Site.operation('issue-visit', {
  input: type({ request: { siteId: 'string > 0', visitId: 'string > 0' }, '+': 'reject' }),
  record: VisitIssue,
  events: [VisitIssued],
}, async ({ request }, context) => {
  await context.target(request.siteId);
  context.emit(VisitIssued, { visitId: request.visitId, siteId: request.siteId });
  return { outcome: 'issued' };
});

/** The hub's handler for readings its satellites relay. */
export const Readings = application.events.of(ReadingTaken);
/** What the hub's handler saw: the satellite's payload, with the hub's provenance and the install's context. */
export const appliedReadings: { readonly payload: object; readonly source: unknown; readonly workspaceId?: unknown }[] = [];
export const ApplyReading = Readings.onEvent(async function applyReading(event, context) {
  appliedReadings.push({ payload: event.detail, source: event.source, workspaceId: context.trustedContext.workspaceId });
});
