import { type ApplicationAwsPlatformOutputs, readApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import { type ApplicationAwsPlatformSpec, compileApplicationAwsPlatformPlan } from '../../src/aws-platform-plan.js';

/** A neutral two-environment platform on a reserved test domain. */
export function neutralPlatformSpec(overrides: Partial<ApplicationAwsPlatformSpec> = {}): ApplicationAwsPlatformSpec {
  return {
    name: 'example-platform',
    accountId: '123456789012',
    region: 'us-east-1',
    availabilityZones: ['us-east-1a', 'us-east-1b', 'us-east-1c'],
    parentDomain: 'example.test',
    environments: [
      { name: 'prod', dns: 'public' },
      { name: 'staging', dns: 'split-horizon' },
    ],
    network: {
      cidrBlock: '10.16.0.0/16',
      anchorCidrBlock: '10.255.0.0/16',
      nat: { instanceType: 't4g.nano', imageId: 'ami-0123456789abcdef0' },
    },
    cluster: {
      version: '1.37',
      stableNodeGroup: {
        instanceTypes: ['m7g.large'],
        amiType: 'AL2023_ARM_64_STANDARD',
        minSize: 3,
        maxSize: 4,
        desiredSize: 3,
        taint: { key: 'archimancy.com/capacity-class', value: 'stable' },
      },
    },
    buckets: [
      { id: 'backups', purpose: 'backups' },
      { id: 'objects-alpha', purpose: 'objects' },
    ],
    repositories: ['alpha/web'],
    ...overrides,
  };
}

/** A shared inbox at `mail.example.test` with two addresses. */
export const neutralInbox = {
  subdomain: 'mail',
  addresses: [
    { localPart: 'platform', purpose: 'certificate authority contact' },
    { localPart: 'agent', purpose: 'reserved for an application' },
  ],
} as const satisfies NonNullable<ApplicationAwsPlatformSpec['inbox']>;

/** The neutral platform with its in-cluster controllers. */
export function neutralInClusterPlatformSpec(overrides: Partial<ApplicationAwsPlatformSpec> = {}): ApplicationAwsPlatformSpec {
  return neutralPlatformSpec({
    retainedSecrets: [{ id: 'workflow-encryption-keyset', owner: 'workflow-engine' }],
    inCluster: {
      flux: { version: 'v2.10.0' },
      certManager: { chartVersion: 'v1.21.3', acmeEmail: 'certificates@example.test', acmeServer: 'https://acme.example.test/directory' },
      externalDns: { chartVersion: '1.23.0' },
    },
    ...overrides,
  });
}

/** Stands in for apply-time outputs: each `output://id/name` becomes a neutral fixture value. */
export function resolveFixtureOutputs(value: unknown): unknown {
  if (typeof value === 'string') {
    const match = /^output:\/\/(.+)\/([^/]+)$/u.exec(value);
    if (!match) return value;
    const [, id, output] = match;
    if (output === 'nameServers') return ['ns-1.example.net', 'ns-2.example.net'];
    if (output === 'endpoint') return 'https://cluster.example.invalid';
    if (output === 'clusterArn') return 'arn:aws:eks:us-east-1:123456789012:cluster/example-platform-cluster';
    if (output === 'clusterName') return 'example-platform-cluster';
    if (output === 'serviceIpv4Cidr') return '172.20.0.0/16';
    if (output === 'certificateAuthorityData') return 'Y2EtZml4dHVyZQ==';
    if (output === 'certificate') return '-----BEGIN CERTIFICATE-----\nY2EtZml4dHVyZQ==\n-----END CERTIFICATE-----\n';
    if (output === 'hostedZoneId') return `Z${id?.length ?? 0}FIXTURE`;
    if (output === 'roleArn') return `arn:aws:iam::123456789012:role/${id}`;
    return `${id}:${output}`;
  }
  if (Array.isArray(value)) return value.map(resolveFixtureOutputs);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, resolveFixtureOutputs(entry)]));
  return value;
}

/** The neutral platform's published outputs document, as a product profile reads it. */
export function neutralPlatformOutputs(overrides?: Partial<ApplicationAwsPlatformSpec>): ApplicationAwsPlatformOutputs {
  const plan = compileApplicationAwsPlatformPlan(neutralInClusterPlatformSpec(overrides));
  const document = plan.resources.find(({ id }) => id === 'platform.outputs-document')?.configuration.document;
  return readApplicationAwsPlatformOutputs(JSON.stringify(resolveFixtureOutputs(document)));
}
