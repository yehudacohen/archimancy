import { ObjectStorage } from '@archimancy/archimancy';
import { defineEnvironments } from '@archimancy/runtimes';
import { defineLocalRuntime } from '@archimancy/runtimes/local';
import { application, AttachmentStorage } from './app.js';

export const environments = defineEnvironments(application, {
  databases: ['support'],
  local: defineLocalRuntime({
    // Local runs an S3-compatible service (SeaweedFS) for this provider.
    providers: (profile) => {
      profile.provide(AttachmentStorage, ObjectStorage.s3({
        name: 'support-inbox-objects',
        bucket: 'support-inbox-objects',
        region: 'us-east-1',
        forcePathStyle: true,
        ownership: 'direct-provisioned',
        credentialsSecret: {
          apiVersion: 'v1',
          kind: 'Secret',
          name: 'support-inbox-objects-credentials',
          namespace: 'support-inbox',
        },
        provisioning: { kind: 'local-s3', enabled: true, name: 'support-inbox-objects' },
      }));
    },
  }),
});
