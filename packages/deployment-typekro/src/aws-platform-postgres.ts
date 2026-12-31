// typecast-file-boundary: TypeKro's CNPG and Kubernetes factories type their
// inputs with upstream shapes; the plan's JSON spec is validated by the
// ArkType schemas below before it reaches them.
import { sha256Hex } from '@archimancy/deployment-contract';
import { type } from 'arktype';
import { createResource } from 'typekro';
import { cluster, cnpgHelmRelease, cnpgHelmRepository, pooler, scheduledBackup } from 'typekro/cnpg';
import { helmReleaseConditionSummary } from 'typekro/helm';
import { configMap, cronJob, customResource, job, namespace, role, roleBinding, serviceAccount } from 'typekro/kubernetes';
import type { ApplicationTypeKroPlatformComposition } from './aws-platform-compositions.js';
import { renderPlatformComposition } from './aws-platform-render.js';
import { observedResourceReadinessEvaluator } from './readiness.js';

const toleration = type({ key: 'string', operator: "'Equal' | 'Exists'", 'value?': 'string', effect: "'NoSchedule' | 'PreferNoSchedule' | 'NoExecute'" });
const placement = { tolerations: toleration.array(), nodeSelector: 'Record<string, string>' } as const;

const CnpgPostgresSpec = type({
  ...placement,
  operatorNamespace: 'string',
  chartVersion: 'string',
  namespace: 'string',
  cluster: 'string',
  imageName: 'string',
  instances: 'number.integer > 0',
  storage: { size: 'string', 'storageClass?': 'string' },
  /** Each instance's container requests and limits; absent leaves the instances best-effort. */
  'resources?': {
    requests: { cpu: 'string', memory: 'string' },
    limits: { 'cpu?': 'string', memory: 'string' },
  },
  /** The server's max_connections; absent keeps the PostgreSQL default. */
  'maxConnections?': 'number.integer >= 10',
  /** Declaratively enables `pg_stat_statements` in `shared_preload_libraries`; defaults to true. */
  'pgStatStatements?': 'boolean',
  /** Optional PostgreSQL parameter overrides merged over the computed defaults. */
  'parameters?': 'Record<string, string>',
  /** Optional availability zone pin for single-instance staging clusters (requires instances === 1). */
  'availabilityZone?': 'string',
  /** The platform's SecretStore in this namespace, which projects each login role's retained credential. */
  'storeName?': 'string',
  'ssmStoreName?': 'string',
  /**
   * A PgBouncer pooler in transaction mode for application traffic. `maxDbConnections` caps the server connections
   * each pooler instance opens per database, so the pooler as a whole stays inside the server's `max_connections`.
   */
  'pooler?': {
    name: 'string',
    instances: 'number.integer > 0',
    maxClientConnections: 'number.integer > 0',
    defaultPoolSize: 'number.integer > 0',
    maxDbConnections: 'number.integer > 0',
    'serverIdleTimeout?': 'number.integer >= 0',
    'reservePoolSize?': 'number.integer >= 0',
    'reservePoolTimeout?': 'number.integer > 0',
  },
  /**
   * Optional read PgBouncer pooler (`spec.type`: `'ro'` default, standbys only; `'r'`, primary + standbys).
   * CNPG 1.30+ supports `rw`, `ro`, and `r` Pooler types. Using `type: 'ro'` requires `instances >= 3`
   * (2+ standbys) so a standby restart does not drop the Pooler to zero endpoints.
   */
  'readPooler?': {
    name: 'string',
    'type?': "'ro' | 'r'",
    instances: 'number.integer > 0',
    maxClientConnections: 'number.integer > 0',
    defaultPoolSize: 'number.integer > 0',
    maxDbConnections: 'number.integer > 0',
    'serverIdleTimeout?': 'number.integer >= 0',
    'reservePoolSize?': 'number.integer >= 0',
    'reservePoolTimeout?': 'number.integer > 0',
  },
  'roles?': type({
    name: /^[a-z_][a-z0-9_]{0,62}$/,
    login: 'boolean',
    inherit: 'boolean',
    'createrole?': 'boolean',
    'inRoles?': 'string[]',
    'connectionLimit?': 'number.integer >= -1',
    'passwordSecret?': 'string',
  }).array(),
  'roleSecrets?': type({ name: 'string', remoteKey: 'string', 'store?': "'secrets-manager' | 'ssm-parameter-store'" }).array(),
  'databases?': type({ name: /^[a-z_][a-z0-9_]{0,62}$/, owner: /^[a-z_][a-z0-9_]{0,62}$/, 'generation?': 'number.integer >= 0', 'dropGeneration?': 'number.integer >= 0' }).array(),
  'backup?': {
    destinationPath: /^s3:\/\/[a-z0-9.-]+\/[a-z0-9/-]+$/,
    endpointURL: 'string',
    serverName: 'string',
    schedule: 'string',
    retention: 'string',
    /** Base backups as CSI volume snapshots of the cluster's volumes; WAL archiving stays on the object store. */
    'volumeSnapshots?': { className: 'string', schedule: 'string', keep: 'number.integer >= 2' },
    'restoreFromServerName?': 'string',
    'restoreFromBackupId?': /^\d{8}T\d{6}$/u,
    /** Compression algorithm for Barman base backups (defaults to `'gzip'`). */
    'dataCompression?': "'gzip' | 'zstd'",
    /** Compression algorithm for Barman WAL archives (defaults to `'gzip'`). */
    'walCompression?': "'gzip' | 'zstd'",
  },
});

const PostgresTenantDatabasesSpec = type({
  ...placement,
  namespace: 'string',
  serviceAccount: 'string',
  superuserSecret: 'string',
  host: 'string',
  port: 'number.integer > 0',
  region: 'string',
  images: { postgres: 'string', awsCli: 'string' },
  databases: type({
    product: 'string',
    environment: 'string',
    id: 'string',
    application: 'string',
    database: /^[a-z_][a-z0-9_]{0,62}$/,
    /** An installation's connection Secret, which its Job reads or creates. */
    'secretName?': /^\/[a-z0-9-]+\/[a-z0-9-]+\/postgres\/(?:installations\/)?[a-z0-9-]+$/,
    /** The installation's login role; the Job sets its password from the connection secret. */
    'runtimeRole?': /^[a-z_][a-z0-9_]{0,62}$/,
    /** The database's generation; it is part of the Job's digest, so a reset runs setup again on the fresh database. */
    'generation?': 'number.integer >= 0',
    /** True while the database's earlier generation is being dropped: there is no database for the setup Job yet. */
    'dropping?': 'boolean',
    /** Optional aggregate PostgreSQL `CONNECTION LIMIT` (`-1` resets a database to unlimited; positive integer caps it). */
    'connectionLimit?': type.unit(-1).or('number.integer > 0'),
    /** Optional secret backend for this installation's connection credential (defaults to `'secrets-manager'`). */
    'secretStore?': "'secrets-manager' | 'ssm-parameter-store'",
    /** Optional KMS key ARN used to encrypt Standard-tier SSM `SecureString` parameters. */
    'encryptionKeyArn?': 'string',
    /** The database's psql script; an installation's reads the password from /work/password. */
    script: 'string',
  }).array().atLeastLength(1),
});

const ResourceSpec = type({ '[string]': 'unknown' });

function parse<T>(schema: (value: unknown) => T | type.errors, value: unknown, id: string): T {
  const parsed = schema(value);
  if (parsed instanceof type.errors) throw new Error(`Platform composition ${id} spec is invalid: ${parsed.summary}`);
  return parsed;
}

/**
 * Sizes PostgreSQL `max_wal_size` to ~4% of the data volume (clamped to 1..8 GB):
 * large enough to absorb a 30-minute checkpoint cycle without forced FPI storms
 * (for example `4GB` on a `100Gi` volume) while keeping crash recovery bounded.
 */
function defaultMaxWalSizeGb(storageSize: string): number {
  const match = /^(\d+)(Gi|Ti)$/u.exec(storageSize);
  if (!match) return 1;
  const amount = Number(match[1]);
  const storageGiB = match[2] === 'Ti' ? amount * 1024 : amount;
  return Math.min(8, Math.max(1, Math.floor(storageGiB / 25)));
}

function defaultMinWalSize(maxWalSizeGb: number): string {
  const mb = Math.max(80, Math.min(1024, maxWalSizeGb * 256));
  return mb === 1024 ? '1GB' : `${mb}MB`;
}

function formatPostgresMegabytes(mb: number): string {
  return mb >= 1024 && mb % 1024 === 0 ? `${mb / 1024}GB` : `${mb}MB`;
}

const smallPostgresMemoryThresholdMiB = 4096;

/**
 * Derives PostgreSQL buffer and memory parameters from the container's memory limit:
 * - For `< 4Gi` pods (e.g. `2Gi`), keeps `shared_buffers` at `12.5%` (`256MB` at `2Gi`),
 *   `effective_cache_size` at `50%` (`1024MB` at `2Gi`), and `work_mem` at `4MB` so
 *   per-backend caches and sort/hash spikes stay safely inside the cgroup memory limit.
 * - For `>= 4Gi` pods, uses `25%` `shared_buffers`, `75%` `effective_cache_size`, and
 *   bounded `work_mem` (`clamp(limitMiB / 256, 4..32)MB`).
 * Returns an empty record when the container has no explicit memory limit.
 */
function defaultPostgresMemoryParameters(memoryLimit: string | undefined): Record<string, string> {
  if (!memoryLimit) return {};
  const match = /^(\d+)(Mi|Gi|Ti|M|G)$/u.exec(memoryLimit.trim());
  if (!match) return {};
  const amount = Number(match[1]);
  const unit = match[2];
  const limitMiB = unit === 'Ti' ? amount * 1024 * 1024 : unit === 'Gi' || unit === 'G' ? amount * 1024 : amount;
  if (!Number.isFinite(limitMiB) || limitMiB < 512) return {};
  if (limitMiB < smallPostgresMemoryThresholdMiB) {
    const sharedBuffersMb = Math.max(128, Math.floor(limitMiB * 0.125));
    const effectiveCacheSizeMb = Math.max(256, Math.floor(limitMiB * 0.5));
    return {
      shared_buffers: `${sharedBuffersMb}MB`,
      effective_cache_size: `${effectiveCacheSizeMb}MB`,
      work_mem: '4MB',
      maintenance_work_mem: '64MB',
      autovacuum_work_mem: '64MB',
    };
  }
  const sharedBuffersMb = Math.max(128, Math.floor(limitMiB * 0.25));
  const effectiveCacheSizeMb = Math.max(256, Math.floor(limitMiB * 0.75));
  const workMemMb = Math.min(32, Math.max(4, Math.floor(limitMiB / 256)));
  const maintenanceWorkMemMb = Math.min(256, Math.max(64, Math.floor(limitMiB / 32)));
  return {
    shared_buffers: formatPostgresMegabytes(sharedBuffersMb),
    effective_cache_size: formatPostgresMegabytes(effectiveCacheSizeMb),
    work_mem: `${workMemMb}MB`,
    maintenance_work_mem: formatPostgresMegabytes(maintenanceWorkMemMb),
    autovacuum_work_mem: '64MB',
  };
}

/**
 * The CloudNativePG operator from its chart and the shared cluster, all on the
 * stable nodes, instances spread over zones. Superuser access is enabled so
 * the platform's setup Job, in the same namespace, can create product
 * databases; no product reads that secret. With `backup`, the cluster archives
 * WAL continuously and takes scheduled base backups to its object-store prefix;
 * with a recovery source, bootstraps from the selected base backup and WAL.
 */
export const cnpgPostgresComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(CnpgPostgresSpec, input.spec, input.resourceId);
    const nodePlacement = { tolerations: spec.tolerations, nodeSelector: spec.nodeSelector };
    if (spec.readPooler && (spec.readPooler.type ?? 'ro') === 'ro' && spec.instances < 3) {
      throw new Error(`PLATFORM_POSTGRES_READ_POOLER_REQUIRES_THREE_INSTANCES: Postgres readPooler with type 'ro' requires instances >= 3 (2+ standbys) because a standby-only Pooler drops to zero endpoints during a standby restart when instances < 3 (received instances=${spec.instances}).`);
    }
    const backup = spec.backup;
    if (backup && backup.restoreFromServerName === backup.serverName) {
      throw new Error(`Platform composition ${input.resourceId} would archive over the backups it restores from (${backup.serverName}).`);
    }
    // Barman reads the Pod Identity credentials EKS injects into the instance
    // pods; no key or secret is named here. The bucket's default SSE-KMS
    // encryption applies to every object.
    // TODO(typekro#302): in-tree `barmanObjectStore` (deprecated in CNPG 1.30,
    // removed in 1.31). Move backups, restore and the final backup to the
    // Barman Cloud plugin once TypeKro releases #302.
    const objectStore = (serverName: string) => backup && {
      destinationPath: backup.destinationPath,
      endpointURL: backup.endpointURL,
      serverName,
      s3Credentials: { inheritFromIAMRole: true },
      wal: { compression: backup.walCompression ?? 'gzip', maxParallel: 4 },
    };
    const restoreSource = backup?.restoreFromServerName;
    return renderPlatformComposition(input, 'archimancy-platform-postgres', 'PlatformPostgres', spec.namespace, () => {
      const operatorNamespace = namespace({ id: 'cnpgOperatorNamespace', metadata: { name: spec.operatorNamespace } });
      // With role secrets, the platform's store composition owns the namespace (it holds the store they read).
      const databaseNamespace = spec.roleSecrets && spec.roleSecrets.length > 0 ? undefined : namespace({ id: 'postgresNamespace', metadata: { name: spec.namespace } });
      const repository = cnpgHelmRepository({ id: 'cnpgHelmRepository', name: 'cnpg-repo' });
      const release = cnpgHelmRelease({
        id: 'cnpgHelmRelease',
        name: 'cnpg',
        namespace: spec.operatorNamespace,
        version: spec.chartVersion,
        repositoryName: 'cnpg-repo',
        values: { crds: { create: true }, ...nodePlacement } as never,
      });
      release.dependsOn(operatorNamespace);
      release.dependsOn(repository);
      const enablePgStatStatements = spec.pgStatStatements !== false;
      const maxWalSizeGb = defaultMaxWalSizeGb(spec.storage.size);
      const pgParameters: Record<string, string> = {
        wal_compression: 'zstd',
        checkpoint_timeout: '30min',
        checkpoint_completion_target: '0.9',
        max_wal_size: `${maxWalSizeGb}GB`,
        min_wal_size: defaultMinWalSize(maxWalSizeGb),
        random_page_cost: '1.1',
        ...defaultPostgresMemoryParameters(spec.resources?.limits?.memory),
        autovacuum_naptime: '15s',
        autovacuum_vacuum_scale_factor: '0.05',
        autovacuum_analyze_scale_factor: '0.05',
        // Bound orphaned transactions, runaway active statements, and dead-node
        // TCP peers (both idle sockets and active mid-send ClientRead sockets)
        // so locks held by vanished or timed-out pods release automatically.
        idle_in_transaction_session_timeout: '60s',
        statement_timeout: '180s',
        tcp_keepalives_idle: '30',
        tcp_keepalives_interval: '10',
        tcp_keepalives_count: '3',
        tcp_user_timeout: '30000',
        // Keep standby reads resilient against VACUUM cleanup and WAL replay bursts.
        hot_standby_feedback: 'on',
        max_standby_streaming_delay: '120s',
        ...(spec.maxConnections !== undefined ? { max_connections: String(spec.maxConnections) } : {}),
        ...(enablePgStatStatements ? { 'pg_stat_statements.max': '5000', 'pg_stat_statements.track': 'top' } : {}),
        ...(spec.parameters ?? {}),
      };
      const postgresql = enablePgStatStatements || Object.keys(pgParameters).length > 0
        ? {
            ...(enablePgStatStatements ? { shared_preload_libraries: ['pg_stat_statements'] } : {}),
            ...(Object.keys(pgParameters).length > 0 ? { parameters: pgParameters } : {}),
          }
        : undefined;
      const clusterNodeSelector = spec.availabilityZone
        ? { ...spec.nodeSelector, 'topology.kubernetes.io/zone': spec.availabilityZone }
        : spec.nodeSelector;
      const shared = cluster({
        id: 'postgresCluster',
        name: spec.cluster,
        namespace: spec.namespace,
        spec: {
          instances: spec.instances,
          imageName: spec.imageName,
          storage: spec.storage,
          ...(spec.resources ? { resources: spec.resources } : {}),
          ...(postgresql ? { postgresql } : {}),
          enableSuperuserAccess: true,
          affinity: {
            tolerations: spec.tolerations,
            nodeSelector: clusterNodeSelector,
            enablePodAntiAffinity: !spec.availabilityZone,
            topologyKey: 'topology.kubernetes.io/zone',
            podAntiAffinityType: 'preferred',
          },
          bootstrap: restoreSource
            ? { recovery: {
              source: restoreSource,
              database: 'platform',
              owner: 'platform',
              ...(backup?.restoreFromBackupId ? { recoveryTarget: { backupID: backup.restoreFromBackupId } } : {}),
            } }
            : { initdb: { database: 'platform', owner: 'platform' } },
          // Declarative role management: CloudNativePG creates, alters and keeps each role as declared. None is a
          // superuser, creates databases, replicates or bypasses row-level security.
          ...(spec.roles && spec.roles.length > 0 ? {
            managed: {
              roles: spec.roles.map((role) => ({
                name: role.name,
                ensure: 'present',
                login: role.login,
                inherit: role.inherit,
                createrole: role.createrole ?? false,
                superuser: false,
                createdb: false,
                replication: false,
                bypassrls: false,
                connectionLimit: role.connectionLimit ?? -1,
                ...(role.inRoles ? { inRoles: role.inRoles } : {}),
                ...(role.passwordSecret ? { passwordSecret: { name: role.passwordSecret } } : {}),
              })),
            },
          } : {}),
          ...(backup ? { backup: {
            retentionPolicy: backup.retention,
            // Immediate checkpoint keeps nightly Barman backups from waiting on the 30min spread checkpoint
            // and hitting the cluster's 180s statement_timeout inside pg_backup_start.
            barmanObjectStore: { ...objectStore(backup.serverName), data: { compression: backup.dataCompression ?? 'gzip', immediateCheckpoint: true } },
            ...(backup.volumeSnapshots ? {
              // Online snapshots of the standby's volumes; the snapshot objects are owned by their Backup.
              volumeSnapshot: { className: backup.volumeSnapshots.className, snapshotOwnerReference: 'backup', online: true, onlineConfiguration: { immediateCheckpoint: true, waitForArchive: true } },
            } : {}),
          } } : {}),
          ...(restoreSource ? { externalClusters: [{ name: restoreSource, barmanObjectStore: objectStore(restoreSource) }] } : {}),
        },
      } as never);
      shared.dependsOn(release);
      if (databaseNamespace) shared.dependsOn(databaseNamespace);
      // Each login role's password, from its retained credential, as the basic-auth Secret CloudNativePG reads.
      for (const [index, secret] of (spec.roleSecrets ?? []).entries()) {
        const useSsm = secret.store === 'ssm-parameter-store';
        const storeRef = useSsm ? spec.ssmStoreName : spec.storeName;
        if (!storeRef) throw new Error(`Platform composition ${input.resourceId} projects role secrets but names no ${useSsm ? 'SSM ' : ''}store.`);
        const projection = customResource({ apiVersion: 'external-secrets.io/v1', kind: 'ExternalSecret', spec: ResourceSpec }, {
          id: `postgresRoleSecret${index}`,
          metadata: { name: secret.name, namespace: spec.namespace },
          spec: {
            refreshInterval: '1h',
            secretStoreRef: { kind: 'SecretStore', name: storeRef },
            // CloudNativePG re-reads a managed role's password only when the Cluster changes or a Secret it
            // references carries this label, so a credential that arrives or rotates after the Cluster reconciles.
            target: { name: secret.name, creationPolicy: 'Owner', template: { type: 'kubernetes.io/basic-auth', metadata: { labels: { 'cnpg.io/reload': 'true' } } } },
            data: ['username', 'password'].map((key) => ({ secretKey: key, remoteRef: { key: secret.remoteKey, property: key } })),
          },
        });
        shared.dependsOn(projection);
      }
      // TODO(typekro): CloudNativePG's Database resource has no TypeKro factory yet; declared here until one ships.
      // CloudNativePG refuses a second Database object for a database one object already manages, so each database
      // has exactly one object at a time. Generation 0 keeps the original object name; generation N is `<name>-gN`.
      // A reset runs in two applies. While `dropGeneration` is set, only that generation's object is declared, as
      // `ensure: absent`, which drops the database. Once the platform declares the new generation as applied, only
      // its object is declared, `ensure: present`, which creates the database fresh; the earlier object is no longer
      // declared and the deploy removes it (it is absent and retains nothing more to drop).
      const databaseObject = (database: { name: string }, generation: number) =>
        generation === 0 ? database.name.replaceAll('_', '-') : `${database.name.replaceAll('_', '-')}-g${generation}`;
      for (const [index, database] of (spec.databases ?? []).entries()) {
        const dropping = database.dropGeneration !== undefined;
        const generation = database.dropGeneration ?? database.generation ?? 0;
        customResource({ apiVersion: 'postgresql.cnpg.io/v1', kind: 'Database', spec: ResourceSpec }, {
          id: generation === 0 ? `postgresDatabase${index}` : `postgresDatabase${index}g${generation}`,
          metadata: { name: databaseObject(database, generation), namespace: spec.namespace },
          spec: { name: database.name, owner: database.owner, cluster: { name: spec.cluster }, ensure: dropping ? 'absent' : 'present', databaseReclaimPolicy: 'retain' },
        }).dependsOn(shared);
      }
      if (spec.pooler) {
        // Application traffic goes through PgBouncer in transaction mode, so pods' client pools no longer map one to
        // one onto server connections. Direct access (migrations, session features) keeps the cluster's `-rw` service.
        const pool = pooler({
          id: 'postgresPooler',
          name: spec.pooler.name,
          namespace: spec.namespace,
          spec: {
            cluster: { name: spec.cluster },
            type: 'rw',
            instances: spec.pooler.instances,
            pgbouncer: {
              poolMode: 'transaction',
              parameters: {
                max_client_conn: String(spec.pooler.maxClientConnections),
                default_pool_size: String(spec.pooler.defaultPoolSize),
                max_db_connections: String(spec.pooler.maxDbConnections),
                reserve_pool_size: String(spec.pooler.reservePoolSize ?? 0),
                ...(spec.pooler.reservePoolTimeout !== undefined
                  ? { reserve_pool_timeout: String(spec.pooler.reservePoolTimeout) }
                  : {}),
                server_idle_timeout: String(spec.pooler.serverIdleTimeout ?? 60),
              },
            },
            template: { spec: { tolerations: spec.tolerations, nodeSelector: spec.nodeSelector, containers: [] } },
          },
        } as never);
        pool.dependsOn(shared);
      }
      if (spec.readPooler) {
        // CNPG 1.30+ Pooler supports `rw`, `ro` (standbys only), and `r` (primary + standbys).
        // `ro` requires `instances >= 3` (2+ standbys) so standby restarts keep healthy endpoints;
        // `r` distributes across primary and standbys and falls back seamlessly to primary.
        const readPoolType = spec.readPooler.type ?? 'ro';
        const readPool = pooler({
          id: 'postgresReadPooler',
          name: spec.readPooler.name,
          namespace: spec.namespace,
          spec: {
            cluster: { name: spec.cluster },
            type: readPoolType,
            instances: spec.readPooler.instances,
            pgbouncer: {
              poolMode: 'transaction',
              parameters: {
                max_client_conn: String(spec.readPooler.maxClientConnections),
                default_pool_size: String(spec.readPooler.defaultPoolSize),
                max_db_connections: String(spec.readPooler.maxDbConnections),
                reserve_pool_size: String(spec.readPooler.reservePoolSize ?? 0),
                ...(spec.readPooler.reservePoolTimeout !== undefined
                  ? { reserve_pool_timeout: String(spec.readPooler.reservePoolTimeout) }
                  : {}),
                server_idle_timeout: String(spec.readPooler.serverIdleTimeout ?? 60),
              },
            },
            template: { spec: { tolerations: spec.tolerations, nodeSelector: spec.nodeSelector, containers: [] } },
          },
        } as never);
        readPool.dependsOn(shared);
      }
      if (backup) {
        // `immediate` takes the generation's first base backup as soon as the
        // cluster is up, so a restore never depends on waiting for the schedule.
        const scheduled = scheduledBackup({
          id: 'postgresScheduledBackup',
          name: `${spec.cluster}-base`,
          namespace: spec.namespace,
          spec: { cluster: { name: spec.cluster }, schedule: backup.schedule, method: 'barmanObjectStore', immediate: true, backupOwnerReference: 'self' },
        } as never);
        scheduled.dependsOn(shared);
        if (backup.volumeSnapshots) {
          // The class belongs to the storage layer (the EBS CSI driver). Delete: removing a snapshot's object, which retention does,
          // removes the EBS snapshot too; Retain would leak it.
          // Cluster-scoped and spec-less (driver and policy sit at the top level), so TypeKro has no factory for it.
          const snapshotClass = createResource({
            apiVersion: 'snapshot.storage.k8s.io/v1',
            kind: 'VolumeSnapshotClass',
            id: 'postgresSnapshotClass',
            metadata: { name: backup.volumeSnapshots.className },
            driver: 'ebs.csi.aws.com',
            deletionPolicy: 'Delete',
          } as never, { scope: 'cluster' }).withReadinessEvaluator(observedResourceReadinessEvaluator());
          // A second schedule, at another time: the cluster runs one backup at a time.
          const snapshots = scheduledBackup({
            id: 'postgresScheduledSnapshot',
            name: `${spec.cluster}-snapshot`,
            namespace: spec.namespace,
            spec: { cluster: { name: spec.cluster }, schedule: backup.volumeSnapshots.schedule, method: 'volumeSnapshot', backupOwnerReference: 'self' },
          } as never);
          snapshots.dependsOn(shared);
          snapshots.dependsOn(snapshotClass);
          // CloudNativePG applies `retentionPolicy` to the object store only. The Backup object owns its VolumeSnapshots
          // and, with the Delete class, the EBS snapshots, so deleting the oldest completed snapshot Backups beyond `keep`
          // is the retention. The CronJob may only list and delete Backups in this namespace.
          const pruneName = `${spec.cluster}-snapshot-prune`;
          const pruneAccount = serviceAccount({ id: 'postgresSnapshotPruneAccount', metadata: { name: pruneName, namespace: spec.namespace } });
          const pruneRole = role({ id: 'postgresSnapshotPruneRole', metadata: { name: pruneName, namespace: spec.namespace },
            rules: [{ apiGroups: ['postgresql.cnpg.io'], resources: ['backups'], verbs: ['get', 'list', 'delete'] }] } as never);
          const pruneBinding = roleBinding({ id: 'postgresSnapshotPruneBinding', metadata: { name: pruneName, namespace: spec.namespace },
            subjects: [{ kind: 'ServiceAccount', name: pruneName, namespace: spec.namespace }],
            roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: pruneName } } as never);
          // STOPGAP: see snapshotPruneScript above (real fix: a framework-hosted typed maintenance step).
          const prune = cronJob({
            id: 'postgresSnapshotPrune',
            metadata: { name: pruneName, namespace: spec.namespace },
            spec: {
              schedule: '17 */6 * * *',
              concurrencyPolicy: 'Forbid',
              successfulJobsHistoryLimit: 1,
              failedJobsHistoryLimit: 3,
              jobTemplate: { spec: { backoffLimit: 2, activeDeadlineSeconds: 300, template: { spec: {
                serviceAccountName: pruneName,
                restartPolicy: 'Never',
                tolerations: spec.tolerations,
                nodeSelector: spec.nodeSelector,
                securityContext: { runAsNonRoot: true, runAsUser: 65534, seccompProfile: { type: 'RuntimeDefault' } },
                volumes: [{ name: 'kubectl', image: { reference: snapshotPruneKubectlImage, pullPolicy: 'IfNotPresent' } }, { name: 'tmp', emptyDir: { sizeLimit: '16Mi' } }],
                containers: [{
                  name: 'prune',
                  image: snapshotPruneShellImage,
                  command: ['/bin/sh', '-ec', snapshotPruneScript],
                  env: [{ name: 'HOME', value: '/tmp' }, { name: 'NAMESPACE', value: spec.namespace }, { name: 'CLUSTER', value: spec.cluster }, { name: 'KEEP', value: String(backup.volumeSnapshots.keep) }],
                  securityContext: restricted,
                  volumeMounts: [{ name: 'kubectl', mountPath: '/kubectl', readOnly: true }, { name: 'tmp', mountPath: '/tmp' }],
                }],
              } } } },
            },
          } as never);
          for (const dependency of [shared, pruneAccount, pruneRole, pruneBinding]) prune.dependsOn(dependency);
        }
      }
      return helmReleaseConditionSummary(release as never);
    });
  },
};

// STOPGAP (rule 5): CloudNativePG has no retention for snapshot backups, so this CronJob deletes the oldest completed
// snapshot Backups beyond `keep` with a short shell script. The real fix is option A: a typed maintenance step hosted by
// the framework (an Archimancy application image with a typed command), once a platform-side typed-command host exists.
// Owner: Archimancy owner; tracked in the owner note. The images are official upstream, pinned by digest (multi-arch indexes,
// the stable nodes are Graviton): kubectl comes from its own image mounted as an image volume (that image has no shell
// or cp, so it cannot be copied), the script runs in busybox.
const snapshotPruneKubectlImage = 'registry.k8s.io/kubectl:v1.37.3@sha256:82f06779a0dcd86225ffdb96c005418b9716093a39907a5ecf686d7a22e6b788';
const snapshotPruneShellImage = 'docker.io/library/busybox:1.37.0@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec';
// Completed snapshot Backups of the cluster, oldest first. Running and failed Backups are never listed, so never touched.
// Guard: fewer than KEEP completed snapshots means nothing is deleted (a broken schedule must not empty the set).
const snapshotPruneScript = [
  `names=$(/kubectl/bin/kubectl get backups.postgresql.cnpg.io -n "$NAMESPACE" -l "cnpg.io/cluster=$CLUSTER" --sort-by=.metadata.creationTimestamp -o go-template='{{range .items}}{{if and (eq .spec.method "volumeSnapshot") (eq .status.phase "completed")}}{{.metadata.name}}{{"\\n"}}{{end}}{{end}}')`,
  'count=$(printf "%s" "$names" | grep -c . || true)',
  'if [ "$count" -le "$KEEP" ]; then echo "keeping all $count completed snapshot backups (keep $KEEP)"; exit 0; fi',
  'printf "%s\\n" "$names" | head -n "$((count - KEEP))" | xargs /kubectl/bin/kubectl delete backups.postgresql.cnpg.io -n "$NAMESPACE"',
].join('\n');

// Runs as the PostgreSQL image's user, so both containers share /work files.
const setupUser = 26;
const restricted = {
  runAsNonRoot: true,
  allowPrivilegeEscalation: false,
  readOnlyRootFilesystem: true,
  capabilities: { drop: ['ALL'] },
};

// Reads the connection secret, or creates it with a generated password, then
// leaves only the password in /work/password. Secret values stay in shell
// variables and files, never in arguments.
const secretScript = [
  'set -eu',
  'umask 077',
  'if aws secretsmanager get-secret-value --secret-id "$SECRET_NAME" --query SecretString --output text > /work/secret.json 2> /work/error; then',
  '  :',
  'elif grep -q ResourceNotFoundException /work/error; then',
  '  password=$(aws secretsmanager get-random-password --exclude-punctuation --password-length 48 --query RandomPassword --output text)',
  `  printf '{"uri":"postgresql://%s:%s@%s:%s/%s?sslmode=require","username":"%s","password":"%s","host":"%s","port":"%s","database":"%s"}' "$ROLE" "$password" "$HOST" "$PORT" "$DATABASE" "$ROLE" "$password" "$HOST" "$PORT" "$DATABASE" > /work/secret.json`,
  '  aws secretsmanager create-secret --name "$SECRET_NAME" --secret-string file:///work/secret.json --tags Key=archimancy.com/managed-by,Value=platform-postgres > /dev/null',
  'else',
  '  cat /work/error >&2',
  '  exit 1',
  'fi',
  `sed -n 's/.*"password":"\\([A-Za-z0-9]*\\)".*/\\1/p' /work/secret.json > /work/password`,
  'rm -f /work/secret.json /work/error',
  'test -s /work/password',
].join('\n');

const ssmSecretScript = [
  'set -eu',
  'umask 077',
  'if aws ssm get-parameter --name "$SECRET_NAME" --with-decryption --query Parameter.Value --output text > /work/secret.json 2> /work/error; then',
  '  :',
  'elif grep -q ParameterNotFound /work/error; then',
  '  password=$(aws secretsmanager get-random-password --exclude-punctuation --password-length 48 --query RandomPassword --output text)',
  `  printf '{"uri":"postgresql://%s:%s@%s:%s/%s?sslmode=require","username":"%s","password":"%s","host":"%s","port":"%s","database":"%s"}' "$ROLE" "$password" "$HOST" "$PORT" "$DATABASE" "$ROLE" "$password" "$HOST" "$PORT" "$DATABASE" > /work/secret.json`,
  '  if [ -n "${KMS_KEY:-}" ]; then',
  '    aws ssm put-parameter --name "$SECRET_NAME" --type SecureString --tier Standard --key-id "$KMS_KEY" --value file:///work/secret.json --no-overwrite --tags Key=archimancy.com/managed-by,Value=platform-postgres > /dev/null',
  '  else',
  '    aws ssm put-parameter --name "$SECRET_NAME" --type SecureString --tier Standard --value file:///work/secret.json --no-overwrite --tags Key=archimancy.com/managed-by,Value=platform-postgres > /dev/null',
  '  fi',
  'else',
  '  cat /work/error >&2',
  '  exit 1',
  'fi',
  `sed -n 's/.*"password":"\\([A-Za-z0-9]*\\)".*/\\1/p' /work/secret.json > /work/password`,
  'rm -f /work/secret.json /work/error',
  'test -s /work/password',
].join('\n');

/**
 * One Job per product database on the shared cluster. An init container reads
 * the database's connection secret from Secrets Manager (or Standard-tier SSM
 * Parameter Store `SecureString`), or creates it with a generated password;
 * then `psql`, as the cluster superuser, runs the tenant database script: the
 * runtime login role, the database it owns and the framework's privileged
 * objects. A Job's name carries a digest of its inputs, so a changed script
 * runs as a new Job.
 */
export const postgresTenantDatabasesComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(PostgresTenantDatabasesSpec, input.spec, input.resourceId);
    return renderPlatformComposition(input, 'archimancy-platform-postgres-tenants', 'PlatformPostgresTenants', spec.namespace, () => {
      const account = serviceAccount({ id: 'tenantSetupServiceAccount', metadata: { name: spec.serviceAccount, namespace: spec.namespace } });
      for (const [index, tenant] of spec.databases.entries()) {
        // The database is being dropped; the setup Job runs once its next generation exists.
        if (tenant.dropping) continue;
        const useSsm = tenant.secretStore === 'ssm-parameter-store';
        const activeSecretScript = useSsm ? ssmSecretScript : secretScript;
        const label = tenant.database.replaceAll('_', '-').slice(0, 40).replace(/-+$/u, '');
        const digest = sha256Hex(JSON.stringify([tenant, spec.images, spec.host, spec.port, spec.superuserSecret, activeSecretScript])).slice(0, 8);
        const script = configMap({
          id: `tenantSetupScript${index}`,
          metadata: { name: `tenant-setup-${label}-${digest}`, namespace: spec.namespace },
          data: { 'setup.sql': tenant.script },
        });
        const work = { name: 'work', mountPath: '/work' };
        const setup = job({
          id: `tenantSetupJob${index}`,
          metadata: { name: `tenant-setup-${label}-${digest}`, namespace: spec.namespace, labels: { 'archimancy.com/product': tenant.product, 'archimancy.com/environment': tenant.environment } },
          spec: {
            backoffLimit: 4,
            activeDeadlineSeconds: 900,
            template: {
              spec: {
                serviceAccountName: spec.serviceAccount,
                restartPolicy: 'Never',
                tolerations: spec.tolerations,
                nodeSelector: spec.nodeSelector,
                securityContext: { runAsUser: setupUser, runAsGroup: setupUser, fsGroup: setupUser, seccompProfile: { type: 'RuntimeDefault' } },
                volumes: [
                  { name: 'work', emptyDir: { medium: 'Memory', sizeLimit: '1Mi' } },
                  { name: 'tmp', emptyDir: { sizeLimit: '64Mi' } },
                  { name: 'script', configMap: { name: `tenant-setup-${label}-${digest}` } },
                ],
                initContainers: tenant.secretName === undefined ? [] : [{
                  name: 'connection-secret',
                  image: spec.images.awsCli,
                  command: ['/bin/sh', '-c', activeSecretScript],
                  env: [
                    { name: 'HOME', value: '/tmp' },
                    { name: 'AWS_REGION', value: spec.region },
                    { name: 'SECRET_NAME', value: tenant.secretName },
                    { name: 'ROLE', value: tenant.runtimeRole },
                    { name: 'HOST', value: spec.host },
                    { name: 'PORT', value: String(spec.port) },
                    { name: 'DATABASE', value: tenant.database },
                    ...(useSsm && tenant.encryptionKeyArn ? [{ name: 'KMS_KEY', value: input.output(tenant.encryptionKeyArn) }] : []),
                  ],
                  securityContext: restricted,
                  volumeMounts: [work, { name: 'tmp', mountPath: '/tmp' }],
                }],
                containers: [{
                  name: 'database',
                  image: spec.images.postgres,
                  command: ['psql', '-X', '-v', 'ON_ERROR_STOP=1', '-f', '/setup/setup.sql'],
                  env: [
                    { name: 'PGHOST', value: spec.host },
                    { name: 'PGPORT', value: String(spec.port) },
                    { name: 'PGDATABASE', value: 'postgres' },
                    { name: 'PGSSLMODE', value: 'require' },
                    { name: 'PGUSER', valueFrom: { secretKeyRef: { name: spec.superuserSecret, key: 'username' } } },
                    { name: 'PGPASSWORD', valueFrom: { secretKeyRef: { name: spec.superuserSecret, key: 'password' } } },
                  ],
                  securityContext: restricted,
                  volumeMounts: [work, { name: 'script', mountPath: '/setup', readOnly: true }],
                }],
              },
            },
          },
        } as never);
        setup.dependsOn(account);
        setup.dependsOn(script);
      }
      // Each Job's own completion readiness gates the apply.
      return { ready: true, failed: false, phase: 'Ready' };
    });
  },
};
