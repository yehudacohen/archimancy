import { event, type } from '@archimancy/archimancy';

// Contracts module: event(...) and type(...) only, so the hub and its satellite both import it without a cycle.

/** Relayed by the field satellite; the hub handles it. */
export const ReadingTaken = event('neutral.reading-taken.v1', { payload: type({ siteId: 'string', value: 'number' }) });

/** Issued on the hub; satellites pull it. */
export const VisitIssued = event('neutral.visit-issued.v1', { payload: type({ visitId: 'string', siteId: 'string' }) });
