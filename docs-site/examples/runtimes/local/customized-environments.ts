// The Local runtime with each kind of customization: settings, an added provider, fragments and a variant.
import { ObjectStorage, profileFragment, Scheduler } from '@archimancy/archimancy';
import { defineEnvironments } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application } from './app.js';
import { identitySchema } from './identity-schema.js';

// Fragments: named, reusable provider choices. The Local runtime provides no Scheduler, so an app with
// schedules adds one.
const scheduling = profileFragment('support-inbox.scheduling', (profile) => {
  profile.provide(Scheduler, Scheduler.local());
});
const hatchetScheduling = profileFragment('support-inbox.scheduling-hatchet', (profile) => {
  profile.provide(Scheduler, Scheduler.hatchet());
});

export const environments = defineEnvironments(application, {
  databases: ['support'],
  identity: { schema: identitySchema },
  local: defineLocalRuntime({
    // Settings: each section is merged one level deep over the defaults.
    postgres: { maxConnections: 200 },
    ports: { postgres: 25432 },

    // An added provider: ticket attachments on a local S3 service that `archimancy dev` runs.
    providers: (profile) => {
      profile.provide(ObjectStorage, ObjectStorage.s3({
        name: 'support-inbox-attachments',
        bucket: 'support-inbox-attachments',
        region: 'us-east-1',
        forcePathStyle: true,
        ownership: 'direct-provisioned',
        credentialsSecret: {
          apiVersion: 'v1',
          kind: 'Secret',
          name: 'support-inbox-attachments-credentials',
          namespace: 'support-inbox',
        },
        provisioning: { kind: 'local-s3', enabled: true, name: 'support-inbox-attachments' },
      }));
    },

    fragments: [scheduling],

    // A variant: a second profile, `local-hatchet`, with workflows on Hatchet and events on NATS JetStream.
    // Sections it sets are merged over the base; its `fragments` replace the base list.
    variants: {
      hatchet: {
        engine: 'hatchet-jetstream',
        ports: { postgres: 25433 },
        fragments: [hatchetScheduling],
      },
    },
  }),
});
