import {
  app,
  Database,
  ManagedModelStore,
  OperatorRuntime,
  Scheduler,
  TransactionalDatabase,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  const supportDb = Database.postgres.local();
  const scheduler = Scheduler.postgres({ database: supportDb });
  profile.provide(TransactionalDatabase.named('support'), supportDb);
  profile.provide(Scheduler, scheduler);
  profile.provide(OperatorRuntime, OperatorRuntime.distributed({ database: supportDb, scheduler }));
});
const provider = application.inject(TransactionalDatabase.named('support'));

// Desired state: each team names the routing queue its tickets go to.
const teams = pgTable('teams', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  queue: text('queue').notNull(),
});
const database = application.database.bind('support', { provider, schema: { teams }, migrations: { path: './migrations' } });

// Observed state is a status the framework owns, kept apart from the row.
export const Team = application.model(teams, { name: 'Team', database }).managed({
  status: type({
    observedGeneration: 'number.integer >= 0',
    phase: "'Pending' | 'Ready'",
    'queueUrl?': 'string',
  }),
  initialStatus: { observedGeneration: 0, phase: 'Pending' },
  resync: { interval: '10m' },
});

// The status store for Team uses the injected database capability.
application.provide(Team.store, ManagedModelStore.postgres({ database: provider }));

// A workflow step does the external effect, retried on its own and keyed by the team.
const ensureQueue = application.workflow(
  'teams.ensure-queue.v1',
  { input: type({ teamId: 'string', queue: 'string' }), output: type({ queueUrl: 'string' }) },
  { retries: 3, idempotencyKey: input => `${input.teamId}:${input.queue}` },
  async ({ queue }) => ({ queueUrl: `https://queues.example.com/${queue}` }),
);

// Runs when a team changes, after a failure, and on every resync. Safe to run any number of times.
export const reconcileTeam: Parameters<typeof Team.on.reconcile>[0] = async (team, context) => {
  const { queueUrl } = await ensureQueue({ teamId: team.id, queue: team.value.queue });
  await team.status.update({ observedGeneration: team.metadata.generation, phase: 'Ready', queueUrl });
  await team.conditions.set({
    type: 'QueueReady',
    status: 'True',
    reason: 'Provisioned',
    message: `Tickets for ${team.value.name} route to ${team.value.queue}.`,
  });
  return context.requeueAfter('1h');
};
Team.on.reconcile(reconcileTeam);

// Runs when a team is deleted. The row stays until this handler succeeds.
Team.on.finalize(async team => {
  await team.conditions.set({
    type: 'Retired',
    status: 'True',
    reason: 'TeamDeleted',
    message: `${team.value.name} no longer receives tickets.`,
  });
}, { finalizer: 'support.example.com/team-queue' });

export const composition = application.composition;
