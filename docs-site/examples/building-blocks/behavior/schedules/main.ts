// The entrypoint: the program from application.ts plus the runtimes it can run on.
// Schedules are found through the entrypoint's exports, so export each one here.
import { Scheduler } from '@archimancy/archimancy';
import { defineEnvironments } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './application.js';

export { CloseFrontline, FollowUp, OpenFrontline } from './application.js';

export const environments = defineEnvironments(application, {
  databases: ['support'],
  local: defineLocalRuntime({
    providers: profile => profile.provide(Scheduler, Scheduler.local()),
  }),
});

export const composition = application.composition;
