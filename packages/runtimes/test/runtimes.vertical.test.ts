import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, profileFragment, secret } from '@archimancy/archimancy';
import {
  compileApplicationEksProductPlan,
  validateKubernetesManifestLinks,
} from '@archimancy/deployment-compiler';
import {
  readApplicationAwsPlatformOutputs,
  validateApplicationAwsDeploymentPlan,
} from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import {
  AWS_EKS_RELEASE_TRAINS,
  defineAwsEksPlatform,
  defineAwsEksRuntime,
} from '../src/aws-eks.js';
import {
  assertRuntimeSecretInput,
  awsSecretRef,
  defineEnvironments,
  envSecretRef,
  executeLocalDatabaseBranchPlan,
  generatedSecretRef,
  secretRef,
  shallowMergeSection,
} from '../src/index.js';
import {
  defineLocalRuntime,
  deterministicLocalPorts,
  LOCAL_POSTGRES_17_IMAGE,
  LOCAL_POSTGRES_DEFAULT_MAX_CONNECTIONS,
} from '../src/local.js';

const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

function resolveFixtureOutputs(value: unknown): unknown {
  if (typeof value === 'string') {
    const match = /^output:\/\/(.+)\/([^/]+)$/u.exec(value);
    if (!match) return value;
    const [, id, output] = match;
    if (output === 'nameServers') return ['ns-1.example.net', 'ns-2.example.net'];
    if (output === 'endpoint') return 'https://cluster.example.invalid';
    if (output === 'clusterArn') return 'arn:aws:eks:us-east-1:123456789012:cluster/shared-platform-cluster';
    if (output === 'clusterName') return 'shared-platform-cluster';
    if (output === 'serviceIpv4Cidr') return '172.20.0.0/16';
    if (output === 'certificateAuthorityData') return 'Y2EtZml4dHVyZQ==';
    if (output === 'certificate') return '-----BEGIN CERTIFICATE-----\nY2EtZml4dHVyZQ==\n-----END CERTIFICATE-----\n';
    if (output === 'hostedZoneId') return `Z${id?.length ?? 0}FIXTURE`;
    if (output === 'roleArn') return `arn:aws:iam::123456789012:role/${id}`;
    if (output === 'bucketName') return `shared-platform-${id?.replaceAll('.', '-') ?? 'objects'}`;
    return `${id}:${output}`;
  }
  if (Array.isArray(value)) return value.map(resolveFixtureOutputs);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, resolveFixtureOutputs(entry)]),
    );
  }
  return value;
}

describe('@archimancy/runtimes package isolation & DX contracts', () => {
  it('(a) keeps @archimancy/runtimes/local and root entrypoint 100% free of @archimancy/runtime-aws and AWS compiler imports', async () => {
    for (const file of ['index.ts', 'local.ts', 'environments.ts', 'branching.ts', 'secrets.ts', 'overrides.ts']) {
      const source = await readFile(join(srcDir, file), 'utf8');
      expect(source).not.toContain('@archimancy/runtime-aws');
      expect(source).not.toContain('@archimancy/deployment-compiler');
      expect(source).not.toContain('./aws-eks');
    }
  });

  it('(b) applies shallow 1-level section overrides with strict array replacement (never deep-merge or concat)', () => {
    const defaults = {
      context: 'orbstack',
      maxConnections: 500,
      pools: ['actors', 'events'],
    };
    const merged = shallowMergeSection(defaults, {
      maxConnections: 750,
      pools: ['custom-pool'],
      context: undefined,
    });
    expect(merged.resolved).toEqual({
      context: 'orbstack',
      maxConnections: 750,
      pools: ['custom-pool'],
    });
    expect(merged.overriddenKeys).toEqual(['maxConnections', 'pools']);
    expect(defaults.pools).toEqual(['actors', 'events']);
  });

  it('(c) enforces explicit required cloud inputs and loudly refuses raw secret string literals', () => {
    expect(() => assertRuntimeSecretInput('sk_live_raw_secret', 'secrets.apiKey'))
      .toThrow(/RUNTIME_SECRET_LITERAL_REFUSED/u);
    expect(() => assertRuntimeSecretInput({ id: 'unbranded', key: 'value' }, 'secrets.apiKey'))
      .toThrow(/RUNTIME_SECRET_LITERAL_REFUSED/u);

    expect(assertRuntimeSecretInput(secretRef('api-key', 'token'), 'secrets.apiKey')).toBeDefined();
    expect(assertRuntimeSecretInput(awsSecretRef('api-key', 'token'), 'secrets.apiKey')).toBeDefined();
    expect(assertRuntimeSecretInput(envSecretRef('API_TOKEN'), 'secrets.apiKey')).toBeDefined();
    expect(assertRuntimeSecretInput(generatedSecretRef('cursor', 'key', { characters: 64 }), 'secrets.cursor')).toBeDefined();
    expect(assertRuntimeSecretInput(secret.env('APP_CURSOR'), 'secrets.cursor')).toBeDefined();

    expect(() => defineAwsEksPlatform({
      release: '2026.12',
      name: 'shared-platform',
      accountId: 'not-12-digits',
      region: 'us-east-1',
      parentDomain: 'example.test',
      awsProfile: 'platform-admin',
      approvedFirstApply: false,
      natImageId: 'ami-0123456789abcdef0',
      acmeEmail: 'ops@example.test',
      tenants: [],
    })).toThrow(/AWS_EKS_ACCOUNT_ID_INVALID/u);

    expect(() => defineAwsEksPlatform({
      release: '2026.12',
      name: 'shared-platform',
      accountId: '123456789012',
      region: 'us-east-1',
      parentDomain: 'example.test',
      awsProfile: '',
      approvedFirstApply: false,
      natImageId: 'ami-0123456789abcdef0',
      acmeEmail: 'ops@example.test',
      tenants: [],
    })).toThrow(/AWS_EKS_REQUIRED_INPUT_MISSING[\s\S]*awsProfile/u);

    expect(() => defineAwsEksPlatform({
      release: '2026.12',
      name: 'shared-platform',
      accountId: '123456789012',
      region: 'us-east-1',
      parentDomain: 'example.test',
      awsProfile: 'platform-admin',
      approvedFirstApply: false,
      natImageId: 'ami-0123456789abcdef0',
      acmeEmail: 'ops@example.test',
      tenants: [],
      versions: { karpenterAmiAlias: 'al2023@latest' },
    })).toThrow(/RUNTIME_UNPINNED_VERSION/u);
  });

  it('(e) fans out a single tenants declaration into CNPG DBs, Ory DBs, Rivet pools, Hatchet/NATS tenants, S3 buckets, and ECR and compiles cleanly', () => {
    const platform = defineAwsEksPlatform({
      release: '2026.12',
      name: 'shared-platform',
      accountId: '123456789012',
      region: 'us-east-1',
      parentDomain: 'example.test',
      awsProfile: 'platform-admin',
      approvedFirstApply: false,
      natImageId: 'ami-0123456789abcdef0',
      acmeEmail: 'ops@example.test',
      postgres: { maxConnections: 600, storageSize: '40Gi' },
      karpenterPools: [{
        name: 'memory-pool',
        instanceFamilies: ['r7g'],
        instanceSizes: ['xlarge'],
        cpuLimit: '16',
      }],
      tenants: [
        {
          product: 'catalog',
          environments: ['staging', 'prod'],
          databases: ['main', 'archive'],
          identity: true,
          rivet: true,
          hatchet: true,
          nats: true,
          objects: true,
        },
      ],
    });

    expect(platform.release).toBe('2026.12');
    expect(platform.versions).toEqual(AWS_EKS_RELEASE_TRAINS['2026.12']);
    // 2 envs * (2 app DBs + 2 Ory DBs) = 8 CNPG databases.
    expect(platform.fanOut.cnpgDatabases).toHaveLength(8);
    expect(platform.fanOut.cnpgDatabases.filter((db) => db.installation === true)).toHaveLength(4);
    expect(platform.fanOut.rivetTenants).toHaveLength(2);
    expect(platform.fanOut.rivetTenants[0]?.pools).toEqual(['actors', 'events', 'workflows']);
    expect(platform.fanOut.hatchetTenants).toHaveLength(2);
    expect(platform.fanOut.natsAccounts).toHaveLength(1);
    expect(platform.fanOut.buckets.map((bucket) => bucket.id)).toEqual(['backups', 'objects-catalog']);
    expect(platform.fanOut.repositories).toEqual(['catalog/web']);
    expect(platform.spec.inCluster?.postgres?.maxConnections).toBe(600);
    expect(platform.spec.inCluster?.karpenterPools?.map((pool) => pool.name)).toEqual(['memory-pool']);

    const explanation = platform.explain();
    expect(explanation.fanOut.cnpgDatabaseCount).toBe(8);
    expect(explanation.overrides.postgres).toEqual(['maxConnections', 'storageSize']);
    expect(explanation.overrides.karpenterPools).toEqual(['memory-pool']);

    const plan = platform.compile();
    const errors = validateApplicationAwsDeploymentPlan(plan).filter(
      (diagnostic) => diagnostic.severity === 'error',
    );
    expect(errors).toEqual([]);
  });

  it('(d) enforces Local <-> EKS parity, supports variants, explain(), COW database.branch(), and passes manifest-linker checks', async () => {
    const identitySchema = JSON.stringify({
      $id: 'https://schemas.catalog.example.test/user.json',
      type: 'object',
      properties: { traits: { type: 'object', properties: { email: { type: 'string' } } } },
    });

    const platform = defineAwsEksPlatform({
      release: '2026.12',
      name: 'shared-platform',
      accountId: '123456789012',
      region: 'us-east-1',
      parentDomain: 'example.test',
      awsProfile: 'platform-admin',
      approvedFirstApply: false,
      natImageId: 'ami-0123456789abcdef0',
      acmeEmail: 'ops@example.test',
      tenants: [
        {
          product: 'catalog',
          environments: ['staging'],
          databases: ['main'],
          identity: true,
          rivet: true,
          objects: true,
        },
      ],
    });
    const compiledPlatform = platform.compile();
    const document = compiledPlatform.resources.find(
      (resource) => resource.id === 'platform.outputs-document',
    )?.configuration.document;
    const platformOutputs = readApplicationAwsPlatformOutputs(
      JSON.stringify(resolveFixtureOutputs(document)),
    );
    const productPlan = compileApplicationEksProductPlan(platformOutputs, {
      product: 'catalog',
      environment: 'staging',
      databases: [{ id: 'main' }],
      uses: { actorRuntime: 'rivet', eventLog: 'rivet', workflowEngine: 'rivet' },
      identity: { identitySchema },
      objects: { bucket: 'objects-catalog' },
      repository: 'catalog/web',
    });

    const catalogApp = app('catalog', { namespace: 'catalog-system' });
    const extraFragment = profileFragment('catalog.custom-tag', () => undefined);

    const runtime = defineEnvironments(catalogApp, {
      databases: ['main'],
      identity: { schema: identitySchema, provider: 'deterministic' },
      objects: { enabled: true, bucket: 'objects-catalog' },
      secrets: {
        cursorSecret: generatedSecretRef('catalog-cursor', 'key', { characters: 64 }),
        webhookToken: awsSecretRef('webhook-token', 'token'),
      },
      local: defineLocalRuntime({
        engine: 'rivet',
        fragments: [extraFragment],
        variants: {
          hatchet: {
            engine: 'hatchet-jetstream',
            postgres: { maxConnections: 300 },
          },
        },
      }),
      staging: defineAwsEksRuntime({
        environment: 'staging',
        bindings: JSON.stringify(resolveFixtureOutputs(productPlan.bindings)),
        uses: { actorRuntime: 'rivet', eventLog: 'rivet', workflowEngine: 'rivet' },
        objects: { bucket: 'objects-catalog' },
        repository: 'catalog/web',
      }),
    });

    expect(runtime.providers.databases).toEqual(['main']);
    expect(runtime.providers.environmentNames).toEqual(['local', 'local-hatchet', 'staging']);

    // Deterministic ports are stable across repeated calls.
    expect(deterministicLocalPorts('catalog', 'local')).toEqual(
      deterministicLocalPorts('catalog', 'local'),
    );

    const localExplain = runtime.explain('local');
    expect(localExplain.pins.postgres17).toBe(LOCAL_POSTGRES_17_IMAGE);
    expect(localExplain.defaults.postgres).toMatchObject({
      maxConnections: LOCAL_POSTGRES_DEFAULT_MAX_CONNECTIONS,
    });
    expect(localExplain.fragments).toContain('catalog.custom-tag');
    expect(localExplain.formatText()).toContain('Runtime Environment: catalog (local)');

    const hatchetExplain = runtime.explain('local-hatchet');
    expect(hatchetExplain.overrides.engine).toEqual(['engine']);
    expect(hatchetExplain.overrides.postgres).toEqual(['maxConnections']);

    const stagingExplain = runtime.explain('staging');
    expect(stagingExplain.releaseTrain).toBe('2026.12');
    expect(stagingExplain.pins.eksVersion).toBe('1.37');
    expect(stagingExplain.branching.backend).toBe('cnpg-snapshot');

    // `archimancy deploy` passes the platform's bindings in ARCHIMANCY_PLATFORM_BINDINGS. A runtime that names no
    // bindings of its own reads them there, so its profile binds each declared database to the platform's.
    const deployedEnvironments = (application: string) => defineEnvironments(app(application, { namespace: 'catalog-system' }), {
      databases: ['main'],
      staging: defineAwsEksRuntime({ environment: 'staging', product: 'catalog' }),
      production: defineAwsEksRuntime({ environment: 'prod', product: 'catalog' }),
    });
    const databaseExplanation = (application: string, environment = 'staging') => deployedEnvironments(application)
      .explain(environment).providers.find(entry => entry.token === 'TransactionalDatabase')?.detail;
    const previousBindings = process.env.ARCHIMANCY_PLATFORM_BINDINGS;
    try {
      delete process.env.ARCHIMANCY_PLATFORM_BINDINGS;
      expect(databaseExplanation('catalog-undeployed')).toContain('pending EKS bindings');
      process.env.ARCHIMANCY_PLATFORM_BINDINGS = JSON.stringify(resolveFixtureOutputs(productPlan.bindings));
      expect(databaseExplanation('catalog-deployed')).toBe('namespace=catalog-staging, databases=[main]');
      // Staging's bindings never bind another environment.
      expect(databaseExplanation('catalog-deployed-prod', 'production')).toContain('pending EKS bindings');
    } finally {
      if (previousBindings === undefined) delete process.env.ARCHIMANCY_PLATFORM_BINDINGS;
      else process.env.ARCHIMANCY_PLATFORM_BINDINGS = previousBindings;
    }

    // Local COW database.branch(...) produces safe template SQL + PII redaction and executes cleanly.
    const localBranch = runtime.database.branch('preview_pr_42', {
      from: 'local',
      redactPolicy: { mode: 'mask-pii', tables: { accounts: ['email'] } },
      ttl: '24h',
    });
    expect(localBranch.backend).toBe('postgres-template');
    expect(localBranch.createdBranchDatabaseName).toBe('catalog_main__branch_preview_pr_42');
    expect(localBranch.localTemplate?.sqlStatements.some((sql) => sql.includes('WITH TEMPLATE'))).toBe(true);
    expect(localBranch.localTemplate?.sqlStatements.some((sql) => sql.includes('UPDATE "accounts" SET'))).toBe(true);
    const executedSql: string[] = [];
    await executeLocalDatabaseBranchPlan(localBranch, {
      async query(sql) {
        executedSql.push(sql);
      },
    });
    expect(executedSql).toEqual(localBranch.localTemplate?.sqlStatements);

    // EKS CNPG snapshot database.branch(...) produces a recovery cluster plan.
    const stagingBranch = runtime.database.branch('replay_smoke', { from: 'staging' });
    expect(stagingBranch.backend).toBe('cnpg-snapshot');
    expect(stagingBranch.cnpgRecovery?.targetNamespace).toBe('catalog-staging');
    expect(stagingBranch.cnpgRecovery?.snapshotMethod).toBe('volumeSnapshot');

    // Parity checks refuse mismatched database lists or identity schemas.
    const mismatchDbApp = app('catalog-db-mismatch', { namespace: 'catalog-system' });
    expect(() => defineEnvironments(mismatchDbApp, {
      databases: ['main'],
      local: defineLocalRuntime({ databases: ['main', 'extra'] }),
    })).toThrow(/RUNTIME_PARITY_DATABASE_MISMATCH/u);

    const mismatchIdentityApp = app('catalog-id-mismatch', { namespace: 'catalog-system' });
    expect(() => defineEnvironments(mismatchIdentityApp, {
      databases: ['main'],
      identity: { schema: identitySchema },
      staging: defineAwsEksRuntime({ environment: 'staging', identitySchema: '{"different":true}' }),
    })).toThrow(/RUNTIME_PARITY_IDENTITY_MISMATCH/u);

    // Manifest linker verifies zero cross-workload mismatches on aligned EKS workloads.
    const linkerDiagnostics = validateKubernetesManifestLinks([
      {
        apiVersion: 'v1',
        kind: 'Service',
        metadata: { name: 'catalog-app', namespace: productPlan.bindings.namespace },
        spec: { ports: [{ port: 3000 }] },
      },
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: 'catalog-app', namespace: productPlan.bindings.namespace },
        spec: {
          template: {
            spec: {
              containers: [{
                name: 'app',
                env: [
                  {
                    name: 'ARCHIMANCY_CURSOR_SECRET',
                    valueFrom: { secretKeyRef: { name: 'catalog-cursor', key: 'key' } },
                  },
                ],
              }],
            },
          },
        },
      },
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: 'catalog-worker', namespace: productPlan.bindings.namespace },
        spec: {
          template: {
            spec: {
              containers: [{
                name: 'worker',
                env: [
                  {
                    name: 'ARCHIMANCY_CURSOR_SECRET',
                    valueFrom: { secretKeyRef: { name: 'catalog-cursor', key: 'key' } },
                  },
                  {
                    name: 'ARCHIMANCY_RUNTIME_ENDPOINT_APP',
                    value: `http://catalog-app.${productPlan.bindings.namespace}.svc:3000`,
                  },
                ],
              }],
            },
          },
        },
      },
    ]);
    expect(linkerDiagnostics).toEqual([]);
  });
});
