// The hub members module: the only hub file a satellite imports.
import { application } from './application.js';
import { TicketAssigned } from './contracts.js';

/** Assignments, pullable by desks. The hub filters them to the install's workspace. */
export const Assignments = application.events.of(TicketAssigned).forSatellites({ scope: 'workspace' });
