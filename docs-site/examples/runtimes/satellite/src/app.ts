// The hub: the support inbox that runs on Local, Kubernetes or AWS EKS.
import { app } from '@archimancy/archimancy';
import { WalkInLogged } from './contracts.js';

export const application = app('support-inbox', { namespace: 'support-inbox' });

/** The hub's handler for walk-ins its desks relay. */
export const WalkIns = application.events.of(WalkInLogged);
export const OpenTicketForWalkIn = WalkIns.onEvent(async function openTicketForWalkIn(event, context) {
  console.log(`walk-in ${event.detail.walkInId} from team ${String(context.trustedContext.teamId)}`);
});
