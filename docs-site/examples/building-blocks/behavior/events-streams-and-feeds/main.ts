// The entrypoint: the program plus the runtimes it can run on. A feed must be exported from the entrypoint.
import { defineEnvironments } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './application.js';
import './projection.js';

export { InboundEmails } from './feed.js';

export const environments = defineEnvironments(application, {
  databases: ['support'],
  local: defineLocalRuntime(),
});

export const composition = application.composition;
