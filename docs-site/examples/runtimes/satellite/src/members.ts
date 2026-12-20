// The hub members module: what satellites may import from the hub.
import { application } from './app.js';
import { TicketAssigned } from './contracts.js';

/** Assignments, pullable by desks of the same team. */
export const Assignments = application.events.of(TicketAssigned).forSatellites({ scope: 'workspace' });
