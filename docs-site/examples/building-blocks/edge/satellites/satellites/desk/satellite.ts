// A front-desk satellite: logs walk-ins on the desk's machine, offline or not, and relays them to the hub.
import { satellite, type } from '@archimancy/archimancy';
import { applicationOperationReceiptColumns, field as column, model } from '@archimancy/archimancy/drizzle';
import { FrontDesk } from '../../src/application.js';
import { WalkInLogged } from '../../src/contracts.js';
import * as hub from '../../src/members.js';

// The hub's `teamId` trusted-context key scopes each install to one team.
export const desk = satellite(hub, 'desk', { role: FrontDesk, scope: { workspace: 'teamId' } });

// Models live in the desk's embedded store. Migrations live in satellites/desk/migrations.
export const WalkIn = desk.model(model('walk_ins', {
  id: column.text('id').primaryKey(),
  generation: column.integer('generation').notNull().default(0),
  customerEmail: column.text('customer_email').notNull().default(''),
  summary: column.text('summary').notNull().default(''),
}, { name: 'WalkIn' }));
export const WalkInEntry = desk.model(model('walk_in_entries', {
  id: column.text('id').primaryKey(),
  request: column.jsonb('request').notNull(),
  ...applicationOperationReceiptColumns({ payload: false, generation: true }),
}, { name: 'WalkInEntry' }));

/** Records a walk-in. The event commits with it and waits in the outbox until the hub is reachable. */
export const LogWalkIn = WalkIn.operation('log', {
  input: type({ request: { walkInId: 'string > 0', customerEmail: 'string.email', summary: 'string > 0' }, '+': 'reject' }),
  record: WalkInEntry,
  events: [WalkInLogged],
}, async ({ request }, context) => {
  const walkIn = await context.target(request.walkInId);
  walkIn.update({ customerEmail: request.customerEmail, summary: request.summary });
  context.emit(WalkInLogged, { walkInId: request.walkInId, customerEmail: request.customerEmail, summary: request.summary });
  return { outcome: 'logged' };
});

/** Pulls the team's assignments whenever the hub is reachable. `context.me` says which install this is. */
export const assignments: string[] = [];
export const ShowAssignment = desk.hub.Assignments.onEvent(async function showAssignment(event, context) {
  assignments.push(`${context.me.install.labels.location ?? 'desk'}: ${event.detail.ticketId} -> ${event.detail.assignee}`);
});
