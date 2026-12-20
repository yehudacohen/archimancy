// The shared EKS platform the support inbox runs on. A platform team usually owns this file, in its own package
// whose package.json sets `"archimancy": { "platform": "./src/platform.ts" }`.
import { defineApplicationAwsPlatform } from '@archimancy/deployment-compiler';
import { defineAwsEksPlatform } from '@archimancy/runtimes/aws-eks';

export const platform = defineAwsEksPlatform({
  release: '2026.12',
  name: 'shared',
  accountId: '123456789012',
  region: 'us-east-1',
  parentDomain: 'example.com',
  awsProfile: 'platform-admin',
  approvedFirstApply: false,
  natImageId: 'ami-0123456789abcdef0',
  acmeEmail: 'platform@example.com',
  // One entry per product. Each fans out into databases, engine tenants, buckets and image repositories.
  tenants: [{
    product: 'support-inbox',
    environments: ['staging', 'prod'],
    databases: ['support'],
    identity: true,
    rivet: true,
    objects: true,
  }],
  // Shallow overrides: each section is merged one level deep over the release train's defaults.
  postgres: { instances: 3, storageSize: '50Gi' },
});

export default defineApplicationAwsPlatform({
  apiVersion: 'archimancy.awsPlatformDefinition/v1alpha1',
  profiles: { 'aws-platform': platform.spec },
});
