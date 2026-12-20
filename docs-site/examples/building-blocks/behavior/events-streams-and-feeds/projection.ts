import { type } from '@archimancy/archimancy/dsl';
import { RoutedTickets } from './application.js';

// Each team's queue of routed tickets, newest first. The callback is pure: it returns writes, it does not
// perform them. Archimancy applies them and keeps the projection's checkpoint.
export const TeamQueue = RoutedTickets.project(
  type({ ticketId: 'string', subject: 'string', routedAt: 'string' }),
  function teamQueue(routed, output) {
    return output.upsert({
      partition: routed.team,
      key: routed.ticketId,
      score: Date.parse(routed.routedAt),
      value: { ticketId: routed.ticketId, subject: routed.subject, routedAt: routed.routedAt },
    });
  },
)
  .rebuildFromReplay()
  .retain({ maxItemsPerPartition: 500, maxAge: '30d' });
