import { event, satellite, type } from '@archimancy/archimancy';
import { applicationOperationReceiptColumns, field as column, model } from '@archimancy/archimancy/drizzle';
import { ReadingTaken } from '../../src/contracts.js';
import * as hub from '../../src/members.js';
import { FieldOperator } from '../../src/roles.js';

/** A field satellite: records readings offline, relays them, and pulls visits. */
export const field = satellite(hub, 'field', { role: FieldOperator, scope: { workspace: 'workspaceId' } });

export const FieldSite = field.model(model('field_sites', {
  id: column.text('id').primaryKey(),
  generation: column.integer('generation').notNull().default(0),
  lastValue: column.integer('last_value'),
}, { name: 'FieldSite' }));
export const FieldReading = field.model(model('field_readings', {
  id: column.text('id').primaryKey(),
  request: column.jsonb('request').notNull(),
  ...applicationOperationReceiptColumns({ payload: false, generation: true }),
}, { name: 'FieldReading' }));

/** Stays on the machine: no hub handler reads it. */
export const ReadingNoted = event('field.reading-noted.v1', { payload: type({ siteId: 'string', value: 'number' }) });

/** Records a reading; the relayed contract and the local event commit with the receipt. */
export const TakeReading = FieldSite.operation('take-reading', {
  input: type({ request: { siteId: 'string > 0', value: 'number.integer' }, '+': 'reject' }),
  record: FieldReading,
  events: [ReadingTaken, ReadingNoted],
}, async ({ request }, context) => {
  const site = await context.target(request.siteId);
  site.update({ lastValue: request.value });
  context.emit(ReadingTaken, { siteId: request.siteId, value: request.value });
  context.emit(ReadingNoted, { siteId: request.siteId, value: request.value });
  return { outcome: 'taken' };
});

/** What the local processor saw, and what the hub answered. */
export const tallies: { siteId: string; hub: string }[] = [];

/** A local processor that asks the hub about the site; offline it records why it couldn't. */
export const TallyReadings = field.events.of(ReadingNoted).onEvent(async function tallyReading(event, context) {
  try {
    await context.hub.SiteSummary({ siteId: event.detail.siteId });
    tallies.push({ siteId: event.detail.siteId, hub: 'answered' });
  } catch (error) {
    tallies.push({ siteId: event.detail.siteId, hub: error instanceof Error ? error.name : 'failed' });
  }
});

/** A pulled subscription: the hub's visits for this install's workspace, except closed sites. The hub runs the predicate. */
export const acceptedVisits: string[] = [];
field.hub.Visits.where(function openSites(event, { me }) {
  return event.detail.siteId !== 'site-closed' && me.workspace !== undefined;
}).onEvent(async function acceptVisit(event) {
  acceptedVisits.push(event.detail.visitId);
});
