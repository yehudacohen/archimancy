// Neutral fixture: a model reaction that delivers into a feed through a helper; the reaction's worker has no feed client.
import { application, deliverRecord, Entries, Record } from './refused-base.js';

export const DeliverCreated = Record.on.create(async function deliverCreated(created) { await deliverRecord(created.value.id); });
export { Entries };
export const composition = application.composition;
