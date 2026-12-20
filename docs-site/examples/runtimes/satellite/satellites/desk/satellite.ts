// A front-desk satellite: logs walk-in requests on the desk's machine, offline or not, and relays them to the hub.
import { satellite, type } from '@archimancy/archimancy';
import { applicationOperationReceiptColumns, field as column, model } from '@archimancy/archimancy/drizzle';
import { WalkInLogged } from '../../src/contracts.js';
import * as hub from '../../src/members.js';
import { FrontDesk } from '../../src/roles.js';

// The hub's `teamId` trusted-context key scopes this install to one team.
export const desk = satellite(hub, 'desk', { role: FrontDesk, scope: { workspace: 'teamId' } });

// Kept in the desk's embedded store. Migrations live in satellites/desk/migrations.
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

/** Records a walk-in. The event commits in the same transaction and waits in the outbox until the hub is reachable. */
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

/** Pulls the team's assignments from the hub when it is reachable. */
export const assignments: string[] = [];
desk.hub.Assignments.onEvent(async function showAssignment(event) {
  assignments.push(`${event.detail.ticketId} -> ${event.detail.assignee}`);
});
