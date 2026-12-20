// The entrypoint: the program from application.ts and triage.ts plus the runtimes it can run on.
import { defineEnvironments } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './application.js';
import './triage.js';

export const environments = defineEnvironments(application, {
  databases: ['support'],
  local: defineLocalRuntime(),
});

export const composition = application.composition;
