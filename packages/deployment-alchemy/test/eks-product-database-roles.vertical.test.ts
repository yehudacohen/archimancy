// typecast-file-boundary: the offline test reads Alchemy's compiled stack records, TypeKro's encoded execution records and emitted runtime artifacts.
// Per-workload database roles on the EKS product profile. The neutral production-layout fixture (four worker groups,
// stream processors on two bindings, a command processor and a public gateway split into a signed-in gateway and an
// anonymous `public-reads` partition) is compiled as the Local layout tests compile it; its workload access is lowered
// onto the product plan, and the rendered setup Jobs must carry exactly the Local grant model.
import {
  type ApplicationRuntimeArtifact,
  applicationLocalConnectionRoleWorkload,
  applicationPostgresRoleNames,
  applicationPostgresWorkloadRoleName,
} from '@archimancy/deployment-contract';
import { applicationLocalWorkloadDatabaseConnections } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import {
  applicationPostgresWorkloadGrantScript,
  applicationPostgresWorkloadRolePsqlScript,
  type PostgresWorkloadRoleAccess,
} from '@archimancy/operations/postgres-privileged-setup';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { emitGeneratedApplicationReactive } from '../../compiler/src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../../compiler/src/pipeline/index.js';
import { compileApplicationEksProductPlan, type ApplicationEksProductPlan, type ApplicationEksProductWorkloadDatabaseAccess } from '../../deployment-compiler/src/eks-product-plan.js';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { neutralProductSpec } from '../../deployment-compiler/test/fixtures/eks-product-spec.js';
import { compileStack, type DeclaredResource, removeStackRoots, rendered } from './fixtures/offline-typekro-stack.js';

vi.mock('alchemy/AlchemyContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists this factory before ordinary imports; load Layer here to avoid an uninitialized namespace.
  const layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: layer.succeed(actual.AlchemyContext, { dotAlchemy: 'inert-product-plan', dev: false, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({
  loadConfigProvider: () => { throw new Error('Ambient configuration must not be loaded'); },
}));

const entrypoint = new URL('../../compiler/test/fixtures/production-layout/app.ts', import.meta.url).pathname;
const application = 'neutral-production-layout';
const environment = 'staging';
/** Application tables only the signed-in side may touch, and framework tables that hold rows, commands or outboxes. */
const privateTables = ['layout_holdings', 'layout_marks', 'layout_audits', 'layout_notes', 'archimancy_command_admissions', 'archimancy_command_inbox',
  'archimancy_command_outbox', 'archimancy_command_results', 'archimancy_event_outbox', 'archimancy_model_history'];

let root = '';
let connections: readonly ApplicationEksProductWorkloadDatabaseAccess[] = [];
let profile: ApplicationEksProductPlan;
let declared: readonly DeclaredResource[] = [];

/** The access each workload role gets, computed exactly as the Local environment's `workloadRoles` does. */
function localModel(): readonly (PostgresWorkloadRoleAccess & { readonly workload: string })[] {
  const roles = new Map<string, PostgresWorkloadRoleAccess & { readonly workload: string }>();
  for (const connection of connections) {
    if (connection.deferredStores.length) continue;
    const workload = applicationLocalConnectionRoleWorkload(connection);
    const role = applicationPostgresWorkloadRoleName(application, environment, workload, connection.implementationId);
    if (!roles.has(role)) roles.set(role, { role, workload, tables: connection.tables, functions: connection.functions });
  }
  return [...roles.values()].sort((left, right) => left.role.localeCompare(right.role));
}

const objects = () => declared.filter(({ Type }) => Type === 'TypeKro.KroResource').map(rendered);
const named = (kind: string, prefix: string) => objects().filter((object) => object.kind === kind && String(object.metadata.name).startsWith(prefix));

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'archimancy-eks-database-roles-'));
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local-production' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph, selectedImplementationPlan: plan } = discovered.value;
  if (!plan) throw new Error('The layout profile selected no implementation plan.');
  const reactive = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: join(root, 'reactive'), executionTarget: 'local' });
  // The emitted workloads of graph nodes (the generated schedule-control host has no graph node of its own).
  const nodes = new Set(graph.nodes.map(({ id }) => id));
  const artifacts = reactive.filter((artifact) => nodes.has(artifact.nodeId)).map((artifact) => ({
    name: artifact.nodeId, nodeId: artifact.nodeId, role: 'reactive', source: 'runtime.mjs', digest: `sha256:${'0'.repeat(64)}`,
    executionNodeIds: 'executionNodeIds' in artifact && artifact.executionNodeIds ? [...artifact.executionNodeIds] : [artifact.nodeId],
    databaseConsumerNodeIds: [...artifact.databaseConsumerNodeIds ?? []],
    ...('processGroupMembers' in artifact && artifact.processGroupMembers ? { processGroupMembers: artifact.processGroupMembers } : {}),
  }) as ApplicationRuntimeArtifact);
  connections = applicationLocalWorkloadDatabaseConnections({ graph, plan, artifacts });
  // The neutral platform with its shared server, as a platform that runs Postgres publishes it.
  const outputs = neutralPlatformOutputs();
  const platform = { ...outputs, services: { ...outputs.services, postgres: { ...outputs.services.postgres, cluster: 'platform', clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie' } } };
  profile = compileApplicationEksProductPlan(platform, neutralProductSpec({ application, databases: [{ id: 'main', workloads: connections }], secrets: [] }));
  declared = await compileStack(profile.plan, {});
}, 600_000);
afterEach(removeStackRoots);
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

describe('per-workload database roles on the EKS product profile', () => {
  test('each workload gets its own login role, credential and connection Secret; the runtime role stays for migrations', () => {
    const model = localModel();
    // Both gateways get their own role; workloads whose stores still create schemas keep the runtime role, as on Local.
    expect(model.map(({ workload }) => workload)).toEqual(expect.arrayContaining(['runtime:reactive:gateway.public', 'runtime:reactive:gateway.public-reads']));
    const deferred = connections.filter(({ deferredStores }) => deferredStores.length > 0).map(({ workloadIdentity }) => workloadIdentity);
    for (const workload of deferred) expect(model.some((role) => role.workload === workload)).toBe(false);
    const [database] = profile.bindings.databases;
    expect(database?.connectionSecret).toEqual({ name: 'guestbook-db-main', key: 'uri' });
    expect(database?.workloads.map(({ workload, role }) => ({ workload, role }))).toEqual(model.map(({ workload, role }) => ({ workload, role })));
    for (const { role, connectionSecret } of database?.workloads ?? []) {
      expect(connectionSecret).toEqual({ name: `guestbook-db-main-${role.replace('archimancy_w_', 'w-')}`, key: 'uri' });
      // Generated once by Secrets Manager under the product's own prefix, which only its store reads.
      const credential = profile.plan.resources.find(({ id }) => id === `product.database.main.${role}`);
      expect(credential).toMatchObject({ service: 'secrets-manager', resourceType: 'database-credentials', physicalName: `/guestbook/staging/postgres/roles/workloads/${role}`,
        configuration: { username: role, passwordLength: 48, urlSafe: true } });
      const [external] = named('ExternalSecret', connectionSecret.name);
      expect(external?.spec.data.map(({ secretKey, remoteRef }: { secretKey: string; remoteRef: { key: string; property: string } }) => `${secretKey}<-${remoteRef.key}#${remoteRef.property}`))
        .toEqual(['username', 'password'].map((key) => `${key}<-/guestbook/staging/postgres/roles/workloads/${role}#${key}`));
      expect(external?.spec.target.template.data).toEqual({
        uri: 'postgresql://{{ .username }}:{{ .password }}@platform-rw.platform-postgres.svc.cluster.local:5432/guestbook_staging_main?sslmode=require',
      });
    }
  });

  test('the rendered role sync and grants are exactly the Local grant model, run as the provisioner and never a superuser', () => {
    const model = localModel();
    const { ownerRole } = applicationPostgresRoleNames(application, environment);
    const access = model.map(({ role, tables, functions }) => ({ role, tables, functions: functions ?? [] }));
    const script = (phase: string) => named('ConfigMap', `db-${phase}-main-`)[0]?.data['setup.sql'];
    expect(script('grants')).toBe(applicationPostgresWorkloadGrantScript({ application, ownerRole, roles: access }).script);
    expect(script('roles')).toBe(applicationPostgresWorkloadRolePsqlScript({ application, ownerRole,
      roles: access.map((role, index) => ({ ...role, passwordEnvironment: `ARCHIMANCY_WORKLOAD_PASSWORD_${index}` })) }));
    const workloads = profile.bindings.databases[0]?.workloads ?? [];
    for (const phase of ['roles', 'grants']) {
      const [setup] = named('Job', `db-${phase}-main-`);
      const container = setup?.spec.template.spec.containers[0];
      expect(container.image).toBe('ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie');
      const env = Object.fromEntries(container.env.map(({ name, value, valueFrom }: { name: string; value?: string; valueFrom?: { secretKeyRef: { name: string; key: string } } }) =>
        [name, value ?? `${valueFrom?.secretKeyRef.name}#${valueFrom?.secretKeyRef.key}`]));
      expect(env).toEqual({
        PGHOST: 'platform-rw.platform-postgres.svc.cluster.local', PGPORT: '5432', PGDATABASE: 'guestbook_staging_main', PGSSLMODE: 'require',
        PGUSER: 'guestbook-db-provisioner#username', PGPASSWORD: 'guestbook-db-provisioner#password',
        // Only the role sync sets passwords, each from its own workload's Secret.
        ...(phase === 'roles' ? Object.fromEntries(workloads.map(({ connectionSecret }, index) => [`ARCHIMANCY_WORKLOAD_PASSWORD_${index}`, `${connectionSecret.name}#password`])) : {}),
      });
      expect(setup?.spec.template.spec.securityContext).toMatchObject({ runAsUser: 26, seccompProfile: { type: 'RuntimeDefault' } });
      expect(container.securityContext).toEqual({ runAsNonRoot: true, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } });
    }
    // The provisioner's credential is projected only for these Jobs; nothing in the product names the superuser.
    expect(named('ExternalSecret', 'guestbook-db-provisioner')[0]?.spec.data.map(({ remoteRef }: { remoteRef: { key: string } }) => remoteRef.key))
      .toEqual(['/guestbook/staging/postgres/roles/provisioner', '/guestbook/staging/postgres/roles/provisioner']);
    expect(JSON.stringify(objects())).not.toMatch(/superuser/u);
  });

  test('no workload role can bypass row-level security', () => {
    const roles = named('ConfigMap', 'db-roles-main-')[0]?.data['setup.sql'] as string;
    const created = roles.match(/CREATE ROLE [^']*'/gu) ?? [];
    expect(created.length).toBe(localModel().length);
    for (const statement of created) expect(statement).toContain('NOBYPASSRLS');
    expect(roles.replaceAll('NOBYPASSRLS', '')).not.toMatch(/BYPASSRLS/u);
    for (const statement of created) expect(statement).toMatch(/NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT/u);
  });

  test('the public-reads workload holds no grant on a private table', () => {
    const grants = named('ConfigMap', 'db-grants-main-')[0]?.data['setup.sql'] as string;
    const model = localModel();
    const reads = model.find(({ workload }) => workload.includes('public-reads'));
    if (!reads) throw new Error(`No public-reads workload among ${model.map(({ workload }) => workload).join(', ')}`);
    // The rendered grants for that role: its desired table list as the script carries it.
    const desired = (role: string) => {
      const block = grants.split('DO $archimancy_workload_grants$').find((candidate) => candidate.includes(`'${role}'::regrole`)) ?? '';
      const json = /desired jsonb := '(.*?)'::jsonb;/su.exec(block)?.[1] ?? '[]';
      return JSON.parse(json.replaceAll("''", "'")) as readonly { readonly table: string; readonly privileges: readonly string[]; readonly columns: readonly string[] }[];
    };
    const tables = desired(reads.role).map(({ table }) => table);
    expect(tables).toContain('layout_catalog_items');
    for (const table of privateTables) expect(tables).not.toContain(table);
    expect(desired(reads.role).find(({ table }) => table === 'layout_catalog_items')?.privileges).toEqual(['SELECT']);
    // The signed-in gateway keeps its private table; the split is real.
    const signedIn = model.find(({ workload }) => /gateway\.public$/u.test(workload));
    expect(signedIn && desired(signedIn.role).map(({ table }) => table)).toContain('layout_holdings');
  });

  test('workloadSecretStore ssm-parameter-store stores workload roles in Standard-tier SSM SecureString and wires a ParameterStore SecretStore', async () => {
    const outputs = neutralPlatformOutputs();
    const platform = { ...outputs, services: { ...outputs.services, postgres: { ...outputs.services.postgres, cluster: 'platform', clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie' } } };
    const ssmProfile = compileApplicationEksProductPlan(
      platform,
      neutralProductSpec({
        application,
        workloadSecretStore: 'ssm-parameter-store',
        databases: [{ id: 'main', workloads: connections }],
        secrets: [],
      }),
    );
    const ssmDeclared = await compileStack(ssmProfile.plan, {});
    const ssmObjects = () => ssmDeclared.flatMap(({ Props }) => {
      const resource = Props.resource as { kind?: string; metadata?: { name?: string }; spec?: any } | undefined;
      return resource ? [resource] : [];
    });
    const ssmNamed = (kind: string, prefix: string) =>
      ssmObjects().filter((resource) => resource.kind === kind && (resource.metadata?.name === prefix || resource.metadata?.name?.startsWith(prefix)));

    // Namespace-scoped ParameterStore SecretStore exists, and zero ClusterSecretStores are emitted.
    expect(ssmObjects().filter((resource) => resource.kind === 'ClusterSecretStore')).toEqual([]);
    const [ssmStore] = ssmNamed('SecretStore', 'guestbook-ssm');
    expect(ssmStore?.spec.provider.aws).toMatchObject({ service: 'ParameterStore', region: platform.platform.region });

    // Reader IAM role allows least-privilege SSM + KMS-via-SSM strictly on /guestbook/staging/*.
    const readerRole = ssmProfile.plan.resources.find(({ id }) => id === 'product.secrets-reader');
    const statements = readerRole?.configuration.statements as readonly Record<string, unknown>[];
    expect(statements).toContainEqual({
      effect: 'Allow',
      actions: ['ssm:GetParameter', 'ssm:GetParameters'],
      resources: [`arn:aws:ssm:${platform.platform.region}:${platform.platform.accountId}:parameter/guestbook/staging/*`],
    });
    expect(statements).toContainEqual({
      effect: 'Allow',
      actions: ['kms:Decrypt'],
      resources: [platform.retained.encryptionKeyArn],
      conditions: { StringEquals: { 'kms:ViaService': `ssm.${platform.platform.region}.amazonaws.com` } },
    });

    // Workload credentials move to SSM Parameter Store while ExternalSecrets point at guestbook-ssm.
    const [database] = ssmProfile.bindings.databases;
    expect(database?.workloads.length).toBeGreaterThan(0);
    for (const { role, connectionSecret } of database?.workloads ?? []) {
      const credential = ssmProfile.plan.resources.find(({ id }) => id === `product.database.main.${role}`);
      expect(credential).toMatchObject({
        service: 'ssm',
        resourceType: 'database-credentials',
        physicalName: `/guestbook/staging/postgres/roles/workloads/${role}`,
        configuration: {
          username: role,
          passwordLength: 48,
          urlSafe: true,
          encryptionKeyArn: platform.retained.encryptionKeyArn,
        },
      });
      const [external] = ssmNamed('ExternalSecret', connectionSecret.name);
      expect(external?.spec.secretStoreRef).toEqual({ kind: 'SecretStore', name: 'guestbook-ssm' });
      expect(external?.spec.data.map(({ secretKey, remoteRef }: { secretKey: string; remoteRef: { key: string; property: string } }) => `${secretKey}<-${remoteRef.key}#${remoteRef.property}`))
        .toEqual(['username', 'password'].map((key) => `${key}<-/guestbook/staging/postgres/roles/workloads/${role}#${key}`));
    }

    // Platform provisioner secret stays on the Secrets Manager SecretStore when platform Postgres defaults to secrets-manager.
    const [provisioner] = ssmNamed('ExternalSecret', 'guestbook-db-provisioner');
    expect(provisioner?.spec.secretStoreRef).toEqual({ kind: 'SecretStore', name: 'guestbook' });

    // Full SSM mode (product workloadSecretStore + platform postgres.secretStore): zero Secrets Manager secret resources
    // and zero secretsmanager:GetSecretValue IAM grants for identity keys, machine clients, app secrets, or Postgres roles.
    const fullSsmPlatform = {
      ...platform,
      services: {
        ...platform.services,
        postgres: {
          ...platform.services.postgres,
          secretStore: 'ssm-parameter-store' as const,
          installations: [
            { product: 'guestbook', environment: 'staging', id: 'kratos', credentialsPath: '/guestbook/staging/postgres/installations/kratos' },
            { product: 'guestbook', environment: 'staging', id: 'hydra', credentialsPath: '/guestbook/staging/postgres/installations/hydra' },
          ],
        },
      },
    };
    const fullSsm = compileApplicationEksProductPlan(
      fullSsmPlatform,
      neutralProductSpec({
        application,
        workloadSecretStore: 'ssm-parameter-store',
        identity: { identitySchema: JSON.stringify({ $id: 'user', type: 'object', properties: {} }) },
        machineIdentity: { grants: [] },
        databases: [{ id: 'main', workloads: connections }],
        secrets: [
          { id: 'webhook-key', keys: ['token'], generate: { characters: 32 } },
          { id: 'ext-api-key', keys: ['apiKey'] },
          { id: 'large-cert', keys: ['pem'], store: 'secrets-manager' },
        ],
      }),
    );
    const fullSsmDeclared = await compileStack(fullSsm.plan, {});
    const fullSsmObjects = fullSsmDeclared.flatMap(({ Props }) => {
      const resource = Props.resource as { kind?: string; metadata?: { name?: string }; spec?: any } | undefined;
      return resource ? [resource] : [];
    });
    const fullSsmExternal = (name: string) =>
      fullSsmObjects.find((resource) => resource.kind === 'ExternalSecret' && resource.metadata?.name === name);

    // Every generated secret except explicit store: 'secrets-manager' lives in SSM.
    expect(fullSsm.plan.resources.filter((resource) => resource.service === 'secrets-manager')).toEqual([]);
    for (const id of ['product.identity.kratos-cookie', 'product.identity.kratos-cipher', 'product.identity.hydra-system', 'product.identity.hydra-cookie', 'product.secret.webhook-key']) {
      expect(fullSsm.plan.resources.find((resource) => resource.id === id)).toMatchObject({
        service: 'ssm',
        resourceType: 'retained-generated-secret',
      });
    }
    for (const secretName of ['identity-kratos-cookie', 'identity-kratos-cipher', 'identity-hydra-system', 'identity-hydra-cookie', 'identity-db-kratos', 'identity-db-hydra', 'guestbook-db-main', 'guestbook-db-provisioner', 'guestbook-webhook-key', 'guestbook-ext-api-key']) {
      expect(fullSsmExternal(secretName)?.spec.secretStoreRef).toEqual({ kind: 'SecretStore', name: 'guestbook-ssm' });
    }
    // Explicit per-secret Secrets Manager opt-in keeps using the Secrets Manager SecretStore (for >4 KB certs etc.).
    expect(fullSsmExternal('guestbook-large-cert')?.spec.secretStoreRef).toEqual({ kind: 'SecretStore', name: 'guestbook' });

    // Without the explicit Secrets Manager secret, zero Secrets Manager IAM permissions exist.
    const pureSsm = compileApplicationEksProductPlan(
      fullSsmPlatform,
      neutralProductSpec({
        application,
        workloadSecretStore: 'ssm-parameter-store',
        identity: { identitySchema: JSON.stringify({ $id: 'user', type: 'object', properties: {} }) },
        databases: [{ id: 'main', workloads: connections }],
        secrets: [
          { id: 'webhook-key', keys: ['token'], generate: { characters: 32 } },
          { id: 'ext-api-key', keys: ['apiKey'] },
        ],
      }),
    );
    const pureStatements = pureSsm.plan.resources.find(({ id }) => id === 'product.secrets-reader')?.configuration.statements as readonly { actions: string[]; resources: string[] }[];
    expect(pureStatements.some((stmt) => stmt.actions.some((action) => action.startsWith('secretsmanager:')))).toBe(false);
    expect(pureStatements.some((stmt) => stmt.actions.includes('ssm:GetParameter') && stmt.resources.includes(`arn:aws:ssm:${platform.platform.region}:${platform.platform.accountId}:parameter/guestbook/staging/*`))).toBe(true);
    expect(pureStatements.some((stmt) => stmt.actions.includes('ssm:GetParameter') && stmt.resources.includes(`arn:aws:ssm:${platform.platform.region}:${platform.platform.accountId}:parameter/guestbook/staging/postgres/roles/runtime`))).toBe(true);
    expect(pureStatements.some((stmt) => stmt.actions.includes('ssm:GetParameter') && stmt.resources.includes(`arn:aws:ssm:${platform.platform.region}:${platform.platform.accountId}:parameter/guestbook/staging/postgres/installations/kratos`))).toBe(true);

    // Invalid secret store value fails closed.
    expect(() =>
      compileApplicationEksProductPlan(
        platform,
        neutralProductSpec({
          application,
          workloadSecretStore: 'invalid-store' as 'ssm-parameter-store',
          databases: [{ id: 'main', workloads: connections }],
          secrets: [],
        }),
      ),
    ).toThrow(/PRODUCT_WORKLOAD_SECRET_STORE_INVALID/u);
    expect(() =>
      compileApplicationEksProductPlan(
        platform,
        neutralProductSpec({
          application,
          databases: [{ id: 'main', workloads: connections }],
          secrets: [{ id: 'bad', keys: ['k'], store: 'invalid' as 'ssm-parameter-store' }],
        }),
      ),
    ).toThrow(/PRODUCT_SECRET_STORE_INVALID/u);
  });
});
