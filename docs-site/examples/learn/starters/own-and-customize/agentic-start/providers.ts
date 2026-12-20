import { profileFragment, Scheduler } from '@archimancy/archimancy';
import { agenticProfilesWith } from '@archimancy/start-agentic';
import { application } from './app';

// A capability the Start profiles do not bind: a scheduler for the product's own schedules.
const productScheduling = profileFragment('support-inbox.scheduling.v1', (profile) => {
  profile.provide(Scheduler.named('product'), Scheduler.local().identified('support-inbox.scheduler.v1'));
});

// The Start profiles select every typed provider binding. Options change maintained behavior;
// fragments add capabilities to the profiles you name.
export const providers = application.include(agenticProfilesWith({
  migrations: { path: '../drizzle' },
  managedDatabaseMaxConnections: 200,
  processor: { deployment: { replicas: 2 } },
  assemblyProfileFragments: {
    starter: [productScheduling],
    developer: [productScheduling],
  },
}));

export const { database } = providers;
