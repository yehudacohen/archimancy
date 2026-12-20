// The hub: the support inbox, deployed on Local, Kubernetes or AWS EKS like any application.
import { app, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { WalkInLogged } from './contracts.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });
// The hub's database. Relayed events are recorded here before the hub's handler runs.
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
application.database.bind('support', { provider, schema: {} });

/** The hub role every front-desk operator holds. It is the most a desk may do on the hub. */
export const FrontDesk = application.role('front-desk');

/** The hub's handler for walk-ins that desks relay. The install's scope arrives as trusted context. */
export const WalkIns = application.events.of(WalkInLogged);
export const OpenTicketForWalkIn = WalkIns.onEvent(async function openTicketForWalkIn(event, context) {
  console.log(`walk-in ${event.detail.walkInId} from team ${String(context.trustedContext.teamId)}`);
});

/** The hub's handle on the desk satellite, by name. The hub never imports a satellite. */
export const Desk = application.satellite('desk');
