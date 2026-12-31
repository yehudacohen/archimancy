// typecast-file-boundary: TypeKro's Kubernetes, External Secrets and Hatchet
// factories type their inputs with upstream shapes; the plan's JSON spec is
// validated by the ArkType schemas below before it reaches them.

import { sha256Hex } from '@archimancy/deployment-contract';
import { type } from 'arktype';
import { kubernetesComposition } from 'typekro';
import { hatchetInstallation } from 'typekro/hatchet';
import { configMap, customResource, job, serviceAccount } from 'typekro/kubernetes';
import type { ApplicationTypeKroPlatformComposition } from './aws-platform-compositions.js';
import { renderPlatformComposition } from './aws-platform-render.js';
import { externalSecretSyncedReadinessEvaluator } from './readiness.js';

const toleration = type({ key: 'string', operator: "'Equal' | 'Exists'", 'value?': 'string', effect: "'NoSchedule' | 'PreferNoSchedule' | 'NoExecute'" });
const placement = { tolerations: toleration.array(), nodeSelector: 'Record<string, string>' } as const;

function cleanNodeSelector(
  nodeSelector: Readonly<Record<string, string | null | undefined>>,
): Record<string, string> | undefined {
  const entries = Object.entries(nodeSelector).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0,
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
const resources = type({ requests: 'Record<string, string>', 'limits?': 'Record<string, string>' });
const secretName = /^\/[a-z0-9-]+(?:\/[a-z0-9-]+)+$/;

const WorkflowEngineSetupSpec = type({
  ...placement,
  namespace: 'string',
  serviceAccount: 'string',
  region: 'string',
  /** The retained KMS key every generated secret is encrypted with. */
  encryptionKeyArn: 'string',
  /** The namespace's SecretStore, which reads the generated secrets and the database connection. */
  storeName: 'string',
  adminEmail: 'string',
  images: { awsCli: 'string', keysets: 'string' },
  secrets: { keysets: secretName, admin: secretName, database: secretName },
  /** Kubernetes Secrets the installation reads: its database connection and its server keys. */
  targets: { database: 'string', server: 'string' },
});

const WorkflowEngineSpec = type({
  ...placement,
  namespace: 'string',
  chartVersion: 'string',
  serverVersion: 'string',
  targets: { database: 'string', server: 'string' },
  apiResources: resources,
  engineResources: resources,
  'sharedEnv?': 'Record<string, string>',
  'preferredAvailabilityZone?': 'string',
  'avoidPostgresPrimary?': 'boolean',
});

function parse<T>(schema: (value: unknown) => T | type.errors, value: unknown, id: string): T {
  const parsed = schema(value);
  if (parsed instanceof type.errors) throw new Error(`Platform composition ${id} spec is invalid: ${parsed.summary}`);
  return parsed;
}

const ExternalSecretsResourceSpec = type({ '[string]': 'unknown' });
const setupUser = 1000;
const restricted = {
  runAsNonRoot: true,
  allowPrivilegeEscalation: false,
  readOnlyRootFilesystem: true,
  capabilities: { drop: ['ALL'] },
};

// Records which generated secrets already exist. Values never leave Secrets
// Manager here: only the presence markers are written.
const readScript = [
  'set -eu',
  'check() {',
  '  if aws secretsmanager describe-secret --secret-id "$2" > /dev/null 2> /work/error; then',
  '    touch "/work/has-$1"',
  '  elif ! grep -q ResourceNotFoundException /work/error; then',
  '    cat /work/error >&2',
  '    exit 1',
  '  fi',
  '  rm -f /work/error',
  '}',
  'check keysets "$SECRET_KEYSETS"',
  'check admin "$SECRET_ADMIN"',
].join('\n');

// Generates the master keyset and the JWT keyset pair it encrypts, together,
// only when no keysets secret exists. Each file holds a base64 JSON keyset.
const keysetScript = [
  'set -eu',
  'if [ ! -e /work/has-keysets ]; then',
  '  mkdir -p /work/keys',
  '  /hatchet-admin keyset create-local-keys --key-dir /work/keys > /dev/null',
  'fi',
].join('\n');

// Creates each missing secret once, encrypted with the retained key. A secret
// another run created first is kept as it is; nothing here ever writes over
// an existing value.
const storeScript = [
  'set -eu',
  'umask 077',
  'create() {',
  '  if aws secretsmanager create-secret --name "$1" --kms-key-id "$KMS_KEY" --secret-string "file://$2" --tags Key=archimancy.com/managed-by,Value=platform-workflow-engine > /dev/null 2> /work/error; then',
  '    :',
  '  elif ! grep -q ResourceExistsException /work/error; then',
  '    cat /work/error >&2',
  '    exit 1',
  '  fi',
  '  rm -f "$2" /work/error',
  '}',
  'if [ ! -e /work/has-keysets ]; then',
  `  printf '{"masterKeyset":"%s","jwtPrivateKeyset":"%s","jwtPublicKeyset":"%s"}' "$(cat /work/keys/master.key)" "$(cat /work/keys/private_ec256.key)" "$(cat /work/keys/public_ec256.key)" > /work/keysets.json`,
  '  rm -rf /work/keys',
  '  create "$SECRET_KEYSETS" /work/keysets.json',
  'fi',
  'if [ ! -e /work/has-admin ]; then',
  '  random() { aws secretsmanager get-random-password --exclude-punctuation --password-length "$1" --query RandomPassword --output text; }',
  `  printf '{"email":"%s","password":"%s","cookieSecrets":"%s %s"}' "$ADMIN_EMAIL" "$(random 32)" "$(random 32)" "$(random 32)" > /work/admin.json`,
  '  create "$SECRET_ADMIN" /work/admin.json',
  'fi',
].join('\n');

/**
 * The workflow engine's keys and secrets. A Job generates, once, the master
 * keyset with the JWT keyset pair it encrypts (with the engine's own
 * `hatchet-admin`), and the seeded administrator's credentials with the
 * cookie secrets, into retained Secrets Manager secrets: it creates only the
 * ones that do not exist, so a recreate keeps every key and the restored
 * engine database stays readable. Two ExternalSecrets then project the
 * database connection and the server keys as the environment the engine
 * reads.
 */
export const workflowEngineSetupComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(WorkflowEngineSetupSpec, input.spec, input.resourceId);
    const setupNodeSelector = cleanNodeSelector(spec.nodeSelector);
    return renderPlatformComposition(input, 'archimancy-platform-workflow-engine-setup', 'PlatformWorkflowEngineSetup', spec.namespace, () => {
      const account = serviceAccount({ id: 'workflowEngineSetupServiceAccount', metadata: { name: spec.serviceAccount, namespace: spec.namespace } });
      const work = { name: 'work', mountPath: '/work' };
      const tmp = { name: 'tmp', mountPath: '/tmp' };
      const environment = [
        { name: 'HOME', value: '/tmp' },
        { name: 'AWS_REGION', value: spec.region },
        { name: 'SECRET_KEYSETS', value: spec.secrets.keysets },
        { name: 'SECRET_ADMIN', value: spec.secrets.admin },
      ];
      const setup = job({
        id: 'workflowEngineSetupJob',
        metadata: { name: 'workflow-engine-setup', namespace: spec.namespace },
        spec: {
          backoffLimit: 4,
          activeDeadlineSeconds: 900,
          template: {
            spec: {
              serviceAccountName: spec.serviceAccount,
              restartPolicy: 'Never',
              tolerations: spec.tolerations,
              ...(setupNodeSelector ? { nodeSelector: setupNodeSelector } : {}),
              securityContext: { runAsUser: setupUser, runAsGroup: setupUser, fsGroup: setupUser, seccompProfile: { type: 'RuntimeDefault' } },
              volumes: [
                { name: 'work', emptyDir: { medium: 'Memory', sizeLimit: '1Mi' } },
                { name: 'tmp', emptyDir: { sizeLimit: '64Mi' } },
              ],
              initContainers: [
                { name: 'read', image: spec.images.awsCli, command: ['/bin/sh', '-c', readScript], env: environment, securityContext: restricted, volumeMounts: [work, tmp] },
                { name: 'keysets', image: spec.images.keysets, command: ['/bin/sh', '-c', keysetScript], env: [{ name: 'HOME', value: '/tmp' }], securityContext: restricted, volumeMounts: [work, tmp] },
              ],
              containers: [{
                name: 'store',
                image: spec.images.awsCli,
                command: ['/bin/sh', '-c', storeScript],
                env: [...environment, { name: 'KMS_KEY', value: input.output(spec.encryptionKeyArn) }, { name: 'ADMIN_EMAIL', value: spec.adminEmail }],
                securityContext: restricted,
                volumeMounts: [work, tmp],
              }],
            },
          },
        },
      } as never);
      setup.dependsOn(account);
      const projected = (id: string, target: string, data: Readonly<Record<string, string>>, remoteKeys: readonly string[]) => {
        const projection = customResource({ apiVersion: 'external-secrets.io/v1', kind: 'ExternalSecret', spec: ExternalSecretsResourceSpec }, {
          id,
          metadata: { name: target, namespace: spec.namespace },
          spec: {
            refreshInterval: '1h',
            secretStoreRef: { kind: 'SecretStore', name: spec.storeName },
            target: { name: target, creationPolicy: 'Owner', template: { type: 'Opaque', data } },
            dataFrom: remoteKeys.map((key) => ({ extract: { key } })),
          },
        }).withReadinessEvaluator(externalSecretSyncedReadinessEvaluator());
        projection.dependsOn(setup);
      };
      projected('workflowEngineDatabase', spec.targets.database, {
        DATABASE_URL: '{{ .uri }}',
        DATABASE_POSTGRES_HOST: '{{ .host }}',
        DATABASE_POSTGRES_PORT: '{{ .port }}',
        DATABASE_POSTGRES_USERNAME: '{{ .username }}',
        DATABASE_POSTGRES_PASSWORD: '{{ .password }}',
        DATABASE_POSTGRES_DB_NAME: '{{ .database }}',
        DATABASE_POSTGRES_SSL_MODE: 'require',
      }, [spec.secrets.database]);
      projected('workflowEngineServer', spec.targets.server, {
        SERVER_ENCRYPTION_MASTER_KEYSET: '{{ .masterKeyset }}',
        SERVER_ENCRYPTION_JWT_PRIVATE_KEYSET: '{{ .jwtPrivateKeyset }}',
        SERVER_ENCRYPTION_JWT_PUBLIC_KEYSET: '{{ .jwtPublicKeyset }}',
        SERVER_AUTH_COOKIE_SECRETS: '{{ .cookieSecrets }}',
        ADMIN_EMAIL: '{{ .email }}',
        ADMIN_PASSWORD: '{{ .password }}',
      }, [spec.secrets.keysets, spec.secrets.admin]);
      return { ready: true, phase: 'Ready', failed: false };
    });
  },
};

/**
 * The shared workflow engine: TypeKro's Hatchet installation (the official
 * chart, Postgres message queue, no bundled Postgres or RabbitMQ) against its
 * database on the shared server, reading its connection and keys from the
 * Secrets the setup projects. The API and engine run on the stable nodes; no
 * dashboard and no default-tenant worker token: each project gets its own
 * tenant.
 */
export const workflowEngineComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(WorkflowEngineSpec, input.spec, input.resourceId);
    const cleanedNodeSelector = cleanNodeSelector(spec.nodeSelector);
    const preferredZoneAffinity = spec.preferredAvailabilityZone && !cleanedNodeSelector?.['topology.kubernetes.io/zone']
      ? {
          nodeAffinity: {
            preferredDuringSchedulingIgnoredDuringExecution: [
              {
                weight: 100,
                preference: {
                  matchExpressions: [
                    {
                      key: 'topology.kubernetes.io/zone',
                      operator: 'In',
                      values: [spec.preferredAvailabilityZone],
                    },
                  ],
                },
              },
            ],
          },
        }
      : {};
    const postgresPrimaryAntiAffinity = spec.avoidPostgresPrimary
      ? {
          podAntiAffinity: {
            preferredDuringSchedulingIgnoredDuringExecution: [
              {
                weight: 100,
                podAffinityTerm: {
                  topologyKey: 'kubernetes.io/hostname',
                  namespaceSelector: {},
                  labelSelector: {
                    matchExpressions: [
                      { key: 'cnpg.io/instanceRole', operator: 'In', values: ['primary'] },
                    ],
                  },
                },
              },
            ],
          },
        }
      : {};
    const affinityBlock = Object.keys(preferredZoneAffinity).length > 0 || Object.keys(postgresPrimaryAntiAffinity).length > 0
      ? { affinity: { ...preferredZoneAffinity, ...postgresPrimaryAntiAffinity } }
      : {};
    // Unstructured HelmRelease.spec.values (`x-kubernetes-preserve-unknown-fields`) intentionally
    // retains RFC 7396 `null` tombstones for dropped managed keys (Helm's coalesceTables drops nil
    // on install), whereas typed batch/v1 Job manifests above strip null/"" via cleanNodeSelector.
    const prunedNodeSelector: Record<string, string | null> = {
      ...cleanedNodeSelector,
      ...(cleanedNodeSelector?.['archimancy.com/capacity-class'] === undefined ? { 'archimancy.com/capacity-class': null } : {}),
      ...(cleanedNodeSelector?.['karpenter.sh/nodepool'] === undefined ? { 'karpenter.sh/nodepool': null } : {}),
      ...(cleanedNodeSelector?.['topology.kubernetes.io/zone'] === undefined ? { 'topology.kubernetes.io/zone': null } : {}),
    };
    const nodePlacement = {
      tolerations: spec.tolerations,
      nodeSelector: prunedNodeSelector,
      ...affinityBlock,
    };
    const sharedEnvEntries = spec.sharedEnv
      ? Object.entries(spec.sharedEnv).sort(([left], [right]) => left.localeCompare(right))
      : [];
    // hatchet-stack updates its shared-config Secret without annotating the
    // engine/api PodTemplates, so stamp a deterministic SHA-256 of sharedEnv to
    // trigger a declarative rollout whenever shared configuration changes.
    const sharedConfigAnnotations = sharedEnvEntries.length > 0
      ? {
          podAnnotations: {
            'archimancy.com/shared-config-sha256': sha256Hex(JSON.stringify(sharedEnvEntries)),
          },
        }
      : {};
    return kubernetesComposition({
      name: 'archimancy-platform-workflow-engine',
      apiVersion: 'platform.archimancy.com/v1alpha1',
      kind: 'PlatformWorkflowEngine',
      spec: type({ name: 'string' }),
      status: type({ ready: 'boolean' }),
    }, () => {
      const engine = hatchetInstallation({
        name: 'hatchet',
        namespace: spec.namespace,
        // The platform secret stores create the namespace, with its SecretStore.
        namespaceOwnership: 'external',
        chartVersion: spec.chartVersion,
        serverVersion: spec.serverVersion,
        database: { connectionSecret: { name: spec.targets.database } },
        adminCredentialsSecret: { name: spec.targets.server },
        replicas: { api: 1, engine: 1 },
        dashboard: false,
        workerTokenJob: false,
        values: {
          ...(sharedEnvEntries.length > 0 ? { sharedConfig: { env: spec.sharedEnv } } : {}),
          api: { ...nodePlacement, ...sharedConfigAnnotations, resources: spec.apiResources },
          engine: { ...nodePlacement, ...sharedConfigAnnotations, resources: spec.engineResources },
        },
      });
      return { ready: engine.status.ready };
    })
      .factory('direct', { namespace: spec.namespace, plan: input.plan })
      .toAlchemyResources({ name: input.resourceId.replace(/[^a-z0-9-]+/gu, '-') });
  },
};

const WorkflowEngineTenantsSpec = type({
  ...placement,
  namespace: 'string',
  serviceAccount: 'string',
  region: 'string',
  encryptionKeyArn: 'string',
  awsCliImage: 'string',
  apiUrl: /^http:\/\/[a-z0-9.-]+:[0-9]+$/,
  adminSecret: 'string',
  tenants: type({ slug: /^[a-z][a-z0-9-]{0,39}$/, credentialsPath: secretName }).array().atLeastLength(1),
});

const tenantTokenProgram = `
import { access, writeFile } from 'node:fs/promises';
const { HATCHET_API, TENANT, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
const retained = await access('/work/retained').then(() => true, () => false);
try {
  const request = (path, headers, body) => fetch(HATCHET_API + '/api/v1/' + path, {
    headers: { 'content-type': 'application/json', ...headers },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  const read = async (response, step) => {
    if (!response.ok) throw new Error(step + ' HTTP ' + response.status);
    return response.json();
  };
  const login = await request('users/login', {}, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  if (!login.ok) throw new Error('login HTTP ' + login.status);
  const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).find(value => value.startsWith('hatchet='));
  if (!cookie) throw new Error('missing Hatchet session');
  const headers = { cookie };
  const members = await read(await request('users/memberships', headers), 'memberships');
  const held = (members.rows ?? []).filter(row => row.tenant?.slug === TENANT);
  if (held.length > 1) throw new Error('duplicate tenant');
  if (retained && held.length !== 1) throw new Error('retained credential has no tenant in the restored engine');
  const tenant = held[0]?.tenant ?? await read(await request('tenants', headers, { name: TENANT, slug: TENANT, engineVersion: 'V1' }), 'create tenant');
  const tenantId = tenant.metadata?.id;
  if (typeof tenantId !== 'string' || !/^[a-f0-9-]{36}$/i.test(tenantId)) throw new Error('invalid tenant identity');
  const tokensPath = 'tenants/' + tenantId + '/api-tokens';
  if (retained) {
    const tokens = await read(await request(tokensPath, headers), 'worker tokens');
    if (!(tokens.rows ?? []).some(row => row.name === 'archimancy-product' && (!row.expiresAt || Date.parse(row.expiresAt) > Date.now()))) {
      throw new Error('retained tenant credential needs rotation');
    }
    process.exit(0);
  }
  const { token } = await read(await request(tokensPath, headers, { name: 'archimancy-product' }), 'create worker token');
  if (typeof token !== 'string' || !token) throw new Error('empty worker token');
  await writeFile('/work/credential.json', JSON.stringify({ token }), { mode: 0o600 });
} catch {
  console.error('HATCHET_PRODUCT_TENANT_SETUP_FAILED');
  process.exitCode = 1;
}
`;

/** Uses the shared Hatchet API after readiness; only the setup pod reads its admin Secret. */
export const workflowEngineTenantsComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(WorkflowEngineTenantsSpec, input.spec, input.resourceId);
    const tenantNodeSelector = cleanNodeSelector(spec.nodeSelector);
    return renderPlatformComposition(input, 'archimancy-workflow-engine-tenants', 'PlatformWorkflowEngineTenants', spec.namespace, () => {
      const name = `workflow-tenant-setup-${sha256Hex(tenantTokenProgram).slice(0, 8)}`;
      const script = configMap({
        id: 'workflowTenantSetupScript', metadata: { name, namespace: spec.namespace },
        data: { 'issue.mjs': tenantTokenProgram },
      });
      for (const [index, tenant] of spec.tenants.entries()) {
        const aws = [
          { name: 'HOME', value: '/tmp' }, { name: 'AWS_REGION', value: spec.region },
          { name: 'CREDENTIAL', value: tenant.credentialsPath },
        ];
        const work = { name: 'work', mountPath: '/work' };
        const tmp = { name: 'tmp', mountPath: '/tmp' };
        const admin = (name: 'ADMIN_EMAIL' | 'ADMIN_PASSWORD') => ({
          name, valueFrom: { secretKeyRef: { name: spec.adminSecret, key: name } },
        });
        job({
          id: `workflowTenant${index}`,
          metadata: { name: `tenant-${tenant.slug}-${sha256Hex(JSON.stringify([name, tenant])).slice(0, 8)}`, namespace: spec.namespace },
          spec: {
            backoffLimit: 4,
            activeDeadlineSeconds: 600,
            template: { spec: {
              serviceAccountName: spec.serviceAccount,
              restartPolicy: 'Never',
              tolerations: spec.tolerations,
              ...(tenantNodeSelector ? { nodeSelector: tenantNodeSelector } : {}),
              securityContext: { runAsUser: setupUser, runAsGroup: setupUser, fsGroup: setupUser, seccompProfile: { type: 'RuntimeDefault' } },
              volumes: [{ name: 'work', emptyDir: { medium: 'Memory', sizeLimit: '1Mi' } },
                { name: 'tmp', emptyDir: { sizeLimit: '64Mi' } }, { name: 'setup', configMap: { name } }],
              initContainers: [
                { name: 'check-retained', image: spec.awsCliImage, command: ['/bin/sh', '-ec',
                  'if aws secretsmanager describe-secret --secret-id "$CREDENTIAL" >/dev/null 2>/work/error; then touch /work/retained; elif ! grep -q ResourceNotFoundException /work/error; then exit 1; fi; rm -f /work/error'],
                env: aws, securityContext: restricted, volumeMounts: [work, tmp] },
                { name: 'issue', image: 'node:22.22.1-bookworm-slim', command: ['node', '/setup/issue.mjs'],
                  env: [{ name: 'HATCHET_API', value: spec.apiUrl }, { name: 'TENANT', value: tenant.slug }, admin('ADMIN_EMAIL'), admin('ADMIN_PASSWORD')],
                  securityContext: restricted, volumeMounts: [work, { name: 'setup', mountPath: '/setup', readOnly: true }] },
              ],
              containers: [{ name: 'retain', image: spec.awsCliImage, command: ['/bin/sh', '-ec',
                'test ! -e /work/retained || exit 0; if ! aws secretsmanager create-secret --name "$CREDENTIAL" --kms-key-id "$KMS_KEY" --secret-string file:///work/credential.json >/dev/null 2>/work/error; then grep -q ResourceExistsException /work/error; fi; rm -f /work/credential.json /work/error'],
              env: [...aws, { name: 'KMS_KEY', value: input.output(spec.encryptionKeyArn) }], securityContext: restricted, volumeMounts: [work, tmp] }],
            } },
          },
        } as never).dependsOn(script);
      }
      return { ready: true, phase: 'Ready', failed: false };
    });
  },
};
