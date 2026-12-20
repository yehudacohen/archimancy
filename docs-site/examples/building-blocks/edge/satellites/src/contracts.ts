// Events shared by the hub and its satellites. This module holds only event(...) and type(...), so both import it.
import { event, type } from '@archimancy/archimancy';

/** Logged at a front desk, offline or not, then relayed to the hub. */
export const WalkInLogged = event('support.walk-in-logged.v1', {
  payload: type({ walkInId: 'string', customerEmail: 'string', summary: 'string' }),
});

/** Issued on the hub; desks of the ticket's team pull it. */
export const TicketAssigned = event('support.ticket-assigned.v1', {
  payload: type({ ticketId: 'string', teamId: 'string', assignee: 'string' }),
});
