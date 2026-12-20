import { defineEnvironments } from '@archimancy/runtimes';
import { defineAwsEksRuntime } from '@archimancy/runtimes/aws-eks';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app';

/** The Quickstart environments, plus a Local variant with a different event log and workflow engine. */
export const environments = defineEnvironments(application, {
  databases: ['main'],
  local: defineLocalRuntime({
    // A second profile, `local-jetstream`: events on NATS JetStream and workflows on Hatchet.
    variants: { jetstream: { engine: 'hatchet-jetstream' } },
  }),
  production: defineAwsEksRuntime({ environment: 'production' }),
});
