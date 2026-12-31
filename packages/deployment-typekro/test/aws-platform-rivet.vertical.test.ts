// typecast-file-boundary: the test inspects rendered Kubernetes manifests from TypeKro declarations.
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { renderPlatformComposition } from '../src/aws-platform-render.js';
import { rivetControlPlaneComposition } from '../src/aws-platform-rivet.js';
import { eksProductTenantComposition } from '../src/eks-product-compositions.js';
import {
  createRivetControlPlaneResources,
  makeOwnedRivetEngine,
  RIVET_API_PORT,
  RIVET_DEFAULT_ENGINE_IMAGE,
  RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES,
  RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES,
  RIVET_DEFAULT_PRIORITY_CLASS_NAME,
  RIVET_DEFAULT_PRIORITY_CLASS_VALUE,
  RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS,
  RIVET_PEER_PORT,
  RIVET_S3_COLD_STORE_DEFAULTS,
  RIVET_STARTUP_ORPHAN_GUARD_SCRIPT,
  RIVET_STORAGE_RETENTION_DEFAULTS,
  rivetControlPlane,
  rivetControlPlaneS3,
  rivetS3ColdStoreDiskCacheBytes,
  rivetStorageDiskBudgets,
} from '../src/rivet-control-plane-graph.js';

const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

function manifestOf(declaration: { readonly props?: { readonly resource?: unknown } }): Record<string, unknown> {
  return (declaration.props?.resource ?? {}) as Record<string, unknown>;
}

describe('TypeKro Rivet control plane composition', () => {
  test('isolates rivet-control-plane-graph.ts with zero Archimancy coupling for upstream TypeKro portability', async () => {
    const source = await readFile(join(srcDir, 'rivet-control-plane-graph.ts'), 'utf8');
    expect(source).not.toMatch(/@archimancy\//u);
    expect(source).not.toMatch(/from\s+['"]\.\/aws-platform/u);
    const yaml = rivetControlPlane.toYaml();
    expect(yaml).toContain('kind: ResourceGraphDefinition');
    expect(yaml).toContain('name: rivet-control-plane');
    expect(yaml).toContain(`port: ${RIVET_API_PORT}`);
    expect(yaml).toContain(`port: ${RIVET_PEER_PORT}`);
    expect(yaml).toContain('publishNotReadyAddresses: true');
    expect(yaml).toContain(`terminationGracePeriodSeconds: ${RIVET_DEFAULT_TERMINATION_GRACE_PERIOD_SECONDS}`);
    expect(yaml).toContain('RIVET__STORAGE__AUTO_PROVISION_PARTITIONS');
    expect(yaml).toContain('RIVET__STORAGE__BALANCING__ENABLED');
    expect(yaml).toContain(`value: '${RIVET_DEFAULT_LOG_SHARD_MAX_DISK_BYTES}'`);
    expect(yaml).toContain('RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES');
    expect(yaml).toContain("value: '0'");
    expect(yaml).toContain('RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_FLUSH');
    expect(yaml).toContain('RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION');
    expect(yaml).toContain('kind: ServiceAccount');
    expect(yaml).toContain('serviceAccountName: ${schema.spec.name}');
  });

  test('renders ExternalSecret, API Service 6420, headless peer Service 6421, StatefulSet, and multi-namespace/pool Job', async () => {
    const baseSpec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 1,
      terminationGracePeriodSeconds: 660,
      storage: { size: '5Gi', storageClass: 'gp3' },
      storeName: 'retained',
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [
        { namespace: 'default', pools: ['actors', 'events'] },
        { namespace: 'guestbook-staging', pools: ['actors', 'events'] },
      ],
      tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/stable': 'true' },
      resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
    };

    const rendered = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: baseSpec,
      output: (value) => value,
      plan: { strict: true },
    });

    const manifests = rendered.map(manifestOf);
    const externalSecret = manifests.find((m) => m.kind === 'ExternalSecret');
    const apiService = manifests.find((m) => m.kind === 'Service' && (m.metadata as { name?: string })?.name === 'rivet');
    const peerService = manifests.find((m) => m.kind === 'Service' && (m.metadata as { name?: string })?.name === 'rivet-peers');
    const engine = manifests.find((m) => m.kind === 'StatefulSet');
    const configureJob = manifests.find((m) => m.kind === 'Job');

    expect(externalSecret).toMatchObject({
      apiVersion: 'external-secrets.io/v1',
      kind: 'ExternalSecret',
      metadata: { name: 'rivet-token', namespace: 'platform-rivet' },
      spec: {
        secretStoreRef: { kind: 'SecretStore', name: 'retained' },
        target: { name: 'rivet-token', creationPolicy: 'Owner' },
        data: [{ secretKey: 'token', remoteRef: { key: '/example-platform/retained/rivet/admin', property: 'token' } }],
      },
    });
    expect(apiService).toMatchObject({
      spec: { type: 'ClusterIP', ports: [{ name: 'api', port: 6420, targetPort: 6420 }] },
    });
    expect(peerService).toMatchObject({
      spec: { clusterIP: 'None', publishNotReadyAddresses: true, ports: [{ name: 'peer', port: 6421, targetPort: 6421 }] },
    });
    const sa = manifests.find((m) => m.kind === 'ServiceAccount');
    expect(sa).toMatchObject({
      apiVersion: 'v1',
      kind: 'ServiceAccount',
      metadata: { name: 'rivet', namespace: 'platform-rivet' },
    });
    expect(engine).toMatchObject({
      metadata: { name: 'rivet', namespace: 'platform-rivet' },
      spec: {
        serviceName: 'rivet-peers',
        replicas: 1,
        podManagementPolicy: 'Parallel',
        template: {
          metadata: {
            annotations: { 'karpenter.sh/do-not-disrupt': 'true' },
          },
          spec: {
            serviceAccountName: 'rivet',
            terminationGracePeriodSeconds: 660,
            nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/stable': 'true' },
            containers: [{
              name: 'engine',
              image: RIVET_DEFAULT_ENGINE_IMAGE,
              resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
              startupProbe: { httpGet: { path: '/health', port: 6420 } },
              readinessProbe: { httpGet: { path: '/ready', port: 6420 } },
              livenessProbe: { httpGet: { path: '/health', port: 6420 } },
            }],
          },
        },
        volumeClaimTemplates: [{
          metadata: { name: 'log' },
          spec: { storageClassName: 'gp3', resources: { requests: { storage: '5Gi' } } },
        }],
      },
    });
    const engineContainer = ((engine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<Record<string, unknown>> }> } } })
      ?.template?.spec?.containers?.[0]);
    expect(engineContainer?.env).toEqual(expect.arrayContaining([
      { name: 'RIVET__AUTH__ADMIN_TOKEN', valueFrom: { secretKeyRef: { name: 'rivet-token', key: 'token' } } },
      { name: 'RIVET__STORAGE__LOG_DIRECTORY', value: '/var/lib/rivet/fs' },
      { name: 'RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH', value: '/var/lib/rivet/objects' },
      { name: 'RIVET__STORAGE__AUTO_PROVISION_PARTITIONS', value: '1' },
      { name: 'RIVET__STORAGE__BALANCING__ENABLED', value: 'false' },
      { name: 'RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES', value: String(512 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__LOG_SHARD__MAX_RETAINED_PAYLOAD_BYTES', value: String(128 * 1024 * 1024) },
      ...RIVET_STORAGE_RETENTION_DEFAULTS.map((entry) =>
        entry.name === 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES'
          ? { name: entry.name, value: String(128 * 1024 * 1024) }
          : entry.name === 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES'
            ? { name: entry.name, value: String(16 * 1024 * 1024) }
            : entry.name === 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES'
              ? { name: entry.name, value: String(128 * 1024 * 1024) }
              : entry),
      // A restarted engine sheds reconnecting nodes before storage, with a hint they spread out over.
      { name: 'RIVET__PEGBOARD__NODE_CONNECT_ADMISSIONS_PER_SECOND', value: '20' },
      { name: 'RIVET__PEGBOARD__NODE_CONNECT_ADMISSION_BURST', value: '40' },
      { name: 'RIVET__PEGBOARD__NODE_CONNECT_RETRY_AFTER_MS', value: '2000' },
      { name: 'RIVET__STORAGE__LOG_SHARD__OVERLOAD_RETRY_AFTER_MS', value: '3000' },
      { name: 'RIVET__API_PEER__ADVERTISE_ADDRESS', value: '$(POD_IP):6421' },
    ]));
    // Rivet requires disk_cache_bytes=0 explicitly to disable SlateDB CachedObjectStore;
    // omitting it enables auto-sizing from free disk space. File-system mode also gets
    // the v3.1.3-verified coalescing/compaction defaults (and omits v3.1.4-only keys).
    expect(engineContainer?.env).toEqual(expect.arrayContaining([
      { name: 'RIVET__STORAGE__WRITE_TO_COLD_AFTER_MS', value: '300000' },
      { name: 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS', value: '30000' },
      { name: 'RIVET__STORAGE__COLD_STORE__L0_MAX_SSTS', value: '48' },
      { name: 'RIVET__STORAGE__COLD_STORE__MAX_CONCURRENT_COMPACTIONS', value: '4' },
      { name: 'RIVET__STORAGE__COLD_STORE__COMPACTED_SST_BYTES', value: '67108864' },
      { name: 'RIVET__STORAGE__COLD_STORE__UNFLUSHED_BUDGET_BYTES', value: '134217728' },
      { name: 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES', value: String(128 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES', value: String(16 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES', value: '0' },
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_FLUSH', value: 'false' },
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION', value: 'false' },
      { name: 'RIVET__STORAGE__ALARMS__MAX_OPERATIONS', value: '64' },
      { name: 'RIVET__STORAGE__KV_COMMANDS__SHORT_IDLE_CLOSE_MS', value: '60000' },
      { name: 'RIVET__STORAGE__KV_COMMANDS__VOLUME_IDLE_CLOSE_MS', value: '300000' },
      { name: 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES', value: String(128 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__VOLUME_CLIENT__CLOSE_AFTER_IDLE_MS', value: '300000' },
      { name: 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS', value: '16' },
    ]));
    for (const v314OnlyKey of [
      'RIVET__STORAGE__MAINTAINER_COLD_BATCH_DELAY_MS',
      'RIVET__STORAGE__COLD_STORE__MIN_COMPACTION_SOURCES',
      'RIVET__STORAGE__COLD_STORE__COMPACTOR_POLL_INTERVAL_MS',
      'RIVET__STORAGE__COLD_STORE__MANIFEST_POLL_INTERVAL_MS',
    ]) {
      expect(engineContainer?.env?.some((entry) => entry.name === v314OnlyKey)).toBe(false);
    }

    const jobNameBefore = String((configureJob?.metadata as { name?: string })?.name);
    expect(jobNameBefore).toMatch(/^rivet-configure-[0-9a-f]{8}$/u);
    const jobContainer = ((configureJob?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<Record<string, unknown>>; command?: string[] }> } } })
      ?.template?.spec?.containers?.[0]);
    expect(jobContainer?.command?.[2]).toContain('"$RIVET_ENDPOINT/namespaces"');
    expect(jobContainer?.env).toEqual(expect.arrayContaining([
      { name: 'RIVET_ENDPOINT', value: 'http://rivet.platform-rivet.svc.cluster.local:6420' },
      { name: 'RIVET_NAMESPACES', value: 'guestbook-staging' },
      {
        name: 'RIVET_NAMESPACE_POOLS',
        value: 'default:actors default:events guestbook-staging:actors guestbook-staging:events',
      },
      { name: 'RIVET_TOKEN', valueFrom: { secretKeyRef: { name: 'rivet-token', key: 'token' } } },
    ]));

    // Adding a second tenant rotates the Job name deterministically so Kubernetes Job immutability is respected.
    const expanded = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: {
        ...baseSpec,
        namespacePools: [
          ...baseSpec.namespacePools,
          { namespace: 'catalog-staging', pools: ['actors', 'events'] },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const jobNameAfter = String((expanded.map(manifestOf).find((m) => m.kind === 'Job')?.metadata as { name?: string })?.name);
    expect(jobNameAfter).toMatch(/^rivet-configure-[0-9a-f]{8}$/u);
    expect(jobNameAfter).not.toBe(jobNameBefore);

    // Namespaces and pools live in the engine's storage: a new object store is a new cluster to configure.
    const moved = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: { ...baseSpec, objectStorage: { kind: 's3', bucket: 'example-rivet', region: 'us-east-1', serviceAccountName: 'rivet' } },
      output: (value) => value,
      plan: { strict: true },
    });
    const jobNameMoved = String((moved.map(manifestOf).find((m) => m.kind === 'Job')?.metadata as { name?: string })?.name);
    expect(jobNameMoved).toMatch(/^rivet-configure-[0-9a-f]{8}$/u);
    expect(jobNameMoved).not.toBe(jobNameBefore);

    // Changing the configure Job's immutable pod template (e.g. curlImage) rotates its deterministic name.
    const defaultJob = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
    }).configure as { metadata: { name: string } };
    const customCurlJob = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      curlImage: 'curlimages/curl:8.12.0@sha256:0000000000000000000000000000000000000000000000000000000000000000',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
    }).configure as { metadata: { name: string } };
    expect(customCurlJob.metadata.name).toMatch(/^rivet-configure-[0-9a-f]{8}$/u);
    expect(customCurlJob.metadata.name).not.toBe(defaultJob.metadata.name);
  });

  test('scales disk budgets for file-system object storage and balances partitions above one replica', async () => {
    expect(rivetStorageDiskBudgets('5Gi')).toEqual({
      logShardMaxDiskBytes: 512 * 1024 * 1024,
      coldStoreDiskCacheBytes: 256 * 1024 * 1024,
      logShardMaxRetainedPayloadBytes: RIVET_DEFAULT_LOG_SHARD_MAX_RETAINED_PAYLOAD_BYTES,
    });
    expect(rivetStorageDiskBudgets('10Gi')).toEqual({
      logShardMaxDiskBytes: 1024 * 1024 * 1024,
      coldStoreDiskCacheBytes: 512 * 1024 * 1024,
      logShardMaxRetainedPayloadBytes: 256 * 1024 * 1024,
    });
    expect(rivetStorageDiskBudgets('50Gi')).toEqual({
      logShardMaxDiskBytes: 4 * 1024 * 1024 * 1024,
      coldStoreDiskCacheBytes: 2 * 1024 * 1024 * 1024,
      logShardMaxRetainedPayloadBytes: 512 * 1024 * 1024,
    });

    const renderWith = async (replicas: number, size: string) => {
      const rendered = await rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: {
          namespace: 'platform-rivet',
          service: 'rivet',
          image: RIVET_DEFAULT_ENGINE_IMAGE,
          replicas,
          terminationGracePeriodSeconds: 660,
          storage: { size, storageClass: 'gp3' },
          ...(replicas > 1
            ? { objectStorage: { kind: 's3', bucket: 'example-rivet', region: 'us-east-1', serviceAccountName: 'rivet' } }
            : {}),
          storeName: 'retained',
          tokenSecretName: 'rivet-token',
          credentialsPath: '/example-platform/retained/rivet/admin',
          namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
          tolerations: [],
          nodeSelector: { 'kubernetes.io/os': 'linux' },
          resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
        },
        output: (value) => value,
        plan: { strict: true },
      });
      const engine = rendered.map(manifestOf).find((m) => m.kind === 'StatefulSet');
      return ((engine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
        ?.template?.spec?.containers?.[0]?.env ?? []);
    };

    const singleEnv = await renderWith(1, '10Gi');
    expect(singleEnv).toEqual(expect.arrayContaining([
      { name: 'RIVET__STORAGE__AUTO_PROVISION_PARTITIONS', value: '1' },
      { name: 'RIVET__STORAGE__BALANCING__ENABLED', value: 'false' },
      { name: 'RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES', value: String(1024 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES', value: '0' },
      { name: 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES', value: String(128 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES', value: String(16 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_FLUSH', value: 'false' },
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION', value: 'false' },
      { name: 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS', value: '16' },
    ]));

    const multiEnv = await renderWith(3, '20Gi');
    expect(multiEnv).toEqual(expect.arrayContaining([
      { name: 'RIVET__STORAGE__BALANCING__ENABLED', value: 'true' },
      { name: 'RIVET__STORAGE__BALANCING__MISSING_WORKER_MS', value: '600000' },
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES', value: String(4 * 1024 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES', value: String(128 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES', value: String(16 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_FLUSH', value: 'true' },
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION', value: 'true' },
      { name: 'RIVET__STORAGE__LOG_SHARD__MAX_RETAINED_PAYLOAD_BYTES', value: String(128 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__LOG_SHARD__RELEASE_IDLE_PAYLOADS_AFTER_MS', value: '300000' },
      { name: 'RIVET__STORAGE__EVENTS__RETAINED_ROWS', value: '50000' },
      { name: 'RIVET__STORAGE__HEARTBEAT_GC__RETENTION_MS', value: '3600000' },
      { name: 'RIVET__STORAGE__WRITE_TO_COLD_AFTER_MS', value: '300000' },
      { name: 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS', value: '30000' },
      { name: 'RIVET__STORAGE__COLD_STORE__L0_MAX_SSTS', value: '48' },
      { name: 'RIVET__STORAGE__COLD_STORE__MAX_CONCURRENT_COMPACTIONS', value: '4' },
      { name: 'RIVET__STORAGE__ALARMS__MAX_OPERATIONS', value: '64' },
      { name: 'RIVET__STORAGE__KV_COMMANDS__SHORT_IDLE_CLOSE_MS', value: '60000' },
      { name: 'RIVET__STORAGE__KV_COMMANDS__VOLUME_IDLE_CLOSE_MS', value: '300000' },
      { name: 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES', value: String(128 * 1024 * 1024) },
      { name: 'RIVET__STORAGE__VOLUME_CLIENT__CLOSE_AFTER_IDLE_MS', value: '300000' },
      { name: 'RIVET__STORAGE__MANIFEST_REFRESH_MS', value: '60000' },
    ]));
    const writeToColdAfterMs = Number(
      multiEnv.find((entry) => entry.name === 'RIVET__STORAGE__WRITE_TO_COLD_AFTER_MS')?.value,
    );
    const memtableFlushThrottleMs = Number(
      multiEnv.find((entry) => entry.name === 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS')?.value,
    );
    // rivet-engine validates that write_to_cold_after_ms + 10% jitter stays strictly below
    // storage.stop_timeout_ms (default 480000 ms), and multi-batch 1,024-record stop drains
    // require memtable_flush_throttle_ms to fit many batches comfortably inside 480000 ms.
    expect(writeToColdAfterMs * 1.1).toBeLessThan(480_000);
    expect(memtableFlushThrottleMs).toBeLessThanOrEqual(60_000);
    expect(memtableFlushThrottleMs * 8).toBeLessThan(480_000);
    expect(multiEnv.some((entry) => entry.name === 'RIVET__STORAGE__AUTO_PROVISION_PARTITIONS')).toBe(false);
    // S3 keeps primary objects off the disk, while sizing the local cold-store read cache from PVC capacity.
    expect(multiEnv.some((entry) => entry.name === 'RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES')).toBe(false);
    // Filesystem retention defaults (DISK_CACHE_ON_COMPACTION=false) must never overwrite S3 mode.
    expect(multiEnv.filter((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION')).toEqual([
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION', value: 'true' },
    ]);

    expect(rivetS3ColdStoreDiskCacheBytes('256Mi')).toBeUndefined();
    expect(rivetS3ColdStoreDiskCacheBytes('5Gi')).toBeUndefined();
    expect(rivetS3ColdStoreDiskCacheBytes('8Gi')).toBe(2 * 1024 * 1024 * 1024);
    expect(rivetS3ColdStoreDiskCacheBytes('10Gi')).toBe(4 * 1024 * 1024 * 1024);
    expect(rivetS3ColdStoreDiskCacheBytes('20Gi')).toBe(4 * 1024 * 1024 * 1024);
    expect(rivetS3ColdStoreDiskCacheBytes('50Gi')).toBe(4 * 1024 * 1024 * 1024);
    const smallS3Env = await renderWith(3, '5Gi');
    expect(smallS3Env.some((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES')).toBe(false);

    const customCache = createRivetControlPlaneResources({
      namespace: 'platform-rivet',
      name: 'rivet',
      replicas: 3,
      diskSize: '20Gi',
      coldStoreDiskCacheBytes: 1024 * 1024 * 1024,
      tokenSecretName: 'rivet-token',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      serviceAccountName: 'rivet',
      objectStorage: { kind: 's3', bucket: 'example-rivet', region: 'us-east-1' },
    });
    const customEnv = ((customCache.engines as unknown as { spec?: { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } } })
      ?.spec?.template?.spec?.containers?.[0]?.env ?? []);
    expect(customEnv).toEqual(expect.arrayContaining([
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES', value: String(1024 * 1024 * 1024) },
    ]));
  });

  test('renders NetworkPolicy egress to platform-rivet port 6420 in the product tenant composition', async () => {
    const rendered = await eksProductTenantComposition.render({
      resourceId: 'product.tenant',
      spec: {
        namespace: 'guestbook-staging',
        labels: { 'archimancy.com/product': 'guestbook', 'archimancy.com/environment': 'staging', 'archimancy.com/gateway': 'internal' },
        quota: { cpu: '4', memory: '8Gi', pods: 40 },
        gatewayNamespace: 'platform-gateway',
        allowPlatform: [
          { namespace: 'platform-nats', port: 4222 },
          { namespace: 'platform-rivet', port: 6420 },
        ],
        internetEgress: false,
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const allowPlatformPolicy = rendered
      .map(manifestOf)
      .find((m) => m.kind === 'NetworkPolicy' && (m.metadata as { name?: string })?.name === 'allow-platform-services');
    expect(allowPlatformPolicy).toMatchObject({
      spec: {
        policyTypes: ['Egress'],
        egress: [
          { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'platform-nats' } } }], ports: [{ protocol: 'TCP', port: 4222 }] },
          { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'platform-rivet' } } }], ports: [{ protocol: 'TCP', port: 6420 }] },
        ],
      },
    });
  });

  test('renders opt-in S3 object storage with workload identity on both rivetControlPlaneS3 RGD and platform composition, refusing static AWS credentials', async () => {
    // 1. Upstream-portable KRO ResourceGraphDefinition with S3 + ServiceAccount.
    const s3Yaml = rivetControlPlaneS3.toYaml();
    expect(s3Yaml).toContain('kind: ResourceGraphDefinition');
    expect(s3Yaml).toContain('name: rivet-control-plane-s3');
    expect(s3Yaml).toContain('kind: ServiceAccount');
    expect(s3Yaml).toContain(`serviceAccountName: \${schema.spec.serviceAccountName}`);
    expect(s3Yaml).toContain('RIVET__OBJECT_STORAGE__PRIMARY__S3__BUCKET');
    expect(s3Yaml).toContain('RIVET__OBJECT_STORAGE__PRIMARY__S3__REGION');
    expect(s3Yaml).toContain('RIVET__OBJECT_STORAGE__PRIMARY__S3__PREFIX');
    for (const entry of RIVET_S3_COLD_STORE_DEFAULTS) {
      expect(s3Yaml).toContain(entry.name);
    }
    expect(s3Yaml).not.toContain('name: RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH');
    expect(s3Yaml).not.toContain('ACCESS_KEY_ID');
    expect(s3Yaml).not.toContain('SECRET_ACCESS_KEY');

    // 2. Direct factory with IRSA annotation + S3 + optional custom endpoint.
    const direct = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      namespacePools: [{ namespace: 'default', pools: ['actors', 'workflows'] }],
      objectStorage: {
        kind: 's3',
        bucket: 'example-platform-backups-123456789012',
        region: 'us-east-1',
        prefix: 'rivet/control-plane',
        endpoint: 'https://s3.us-east-1.amazonaws.com',
      },
      serviceAccountAnnotations: {
        'eks.amazonaws.com/role-arn': 'arn:aws:iam::123456789012:role/example-rivet-object-storage',
      },
    });
    expect(direct.serviceAccount).toBeDefined();

    // 3. Platform composition with opt-in S3 objectStorage (EKS Pod Identity).
    const rendered = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: {
        namespace: 'platform-rivet',
        service: 'rivet',
        image: RIVET_DEFAULT_ENGINE_IMAGE,
        replicas: 1,
        terminationGracePeriodSeconds: 660,
        storage: { size: '10Gi', storageClass: 'gp3' },
        objectStorage: {
          kind: 's3',
          bucket: 'example-platform-backups-123456789012',
          region: 'us-east-1',
          prefix: 'rivet/control-plane',
          serviceAccountName: 'rivet',
        },
        storeName: 'retained',
        tokenSecretName: 'rivet-token',
        credentialsPath: '/example-platform/retained/rivet/admin',
        namespacePools: [{ namespace: 'default', pools: ['actors', 'events', 'workflows'] }],
        tolerations: [],
        nodeSelector: { 'kubernetes.io/os': 'linux' },
        resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const manifests = rendered.map(manifestOf);
    const sa = manifests.find((m) => m.kind === 'ServiceAccount');
    expect(sa).toMatchObject({
      apiVersion: 'v1',
      kind: 'ServiceAccount',
      metadata: { name: 'rivet', namespace: 'platform-rivet' },
    });
    const engine = manifests.find((m) => m.kind === 'StatefulSet');
    const engineSpec = engine && typeof engine.spec === 'object' && engine.spec !== null ? engine.spec : {};
    const template = 'template' in engineSpec && typeof engineSpec.template === 'object' && engineSpec.template !== null ? engineSpec.template : {};
    const podSpec = 'spec' in template && typeof template.spec === 'object' && template.spec !== null ? template.spec : {};
    expect('serviceAccountName' in podSpec ? podSpec.serviceAccountName : undefined).toBe('rivet');
    const containers = 'containers' in podSpec && Array.isArray(podSpec.containers) ? podSpec.containers : [];
    const firstContainer = containers[0] && typeof containers[0] === 'object' ? containers[0] : {};
    const env: Array<{ name: string; value?: string }> = 'env' in firstContainer && Array.isArray(firstContainer.env) ? firstContainer.env : [];
    expect(env).toEqual(expect.arrayContaining([
      { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__BUCKET', value: 'example-platform-backups-123456789012' },
      { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__REGION', value: 'us-east-1' },
      { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__PREFIX', value: 'rivet/control-plane' },
      ...RIVET_S3_COLD_STORE_DEFAULTS.map((entry) =>
        entry.name === 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES'
          ? { name: entry.name, value: String(128 * 1024 * 1024) }
          : entry.name === 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES'
            ? { name: entry.name, value: String(16 * 1024 * 1024) }
            : entry.name === 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES'
              ? { name: entry.name, value: String(128 * 1024 * 1024) }
              : entry),
    ]));
    expect(env.some((entry) => entry.name === 'RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH')).toBe(false);
    expect(env.some((entry) => /ACCESS_KEY|SECRET_KEY|SESSION_TOKEN/iu.test(entry.name))).toBe(false);

    // 4. Rejects static AWS credentials, invalid buckets, traversal prefixes, and credential-bearing endpoints.
    const s3Kind: 's3' = 's3';
    expect(() => createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      objectStorage: Object.assign(
        { kind: s3Kind, bucket: 'example-bucket', region: 'us-east-1' },
        { accessKeyId: 'AKIAIOSFODNN7EXAMPLE' },
      ),
    })).toThrow(/forbids static credential field/u);
    expect(() => createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      objectStorage: { kind: 's3', bucket: 'INVALID_BUCKET', region: 'us-east-1' },
    })).toThrow(/valid S3 bucket name/u);
    expect(() => createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      objectStorage: { kind: 's3', bucket: 'example-bucket', region: 'us-east-1', prefix: '../escape' },
    })).toThrow(/relative key prefix/u);
    expect(() => createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      objectStorage: { kind: 's3', bucket: 'example-bucket', region: 'us-east-1', endpoint: 'https://user:pass@s3.example.test' },
    })).toThrow(/without embedded credentials/u);
    await expect(rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: {
        namespace: 'platform-rivet',
        service: 'rivet',
        image: RIVET_DEFAULT_ENGINE_IMAGE,
        replicas: 1,
        terminationGracePeriodSeconds: 660,
        storage: { size: '10Gi', storageClass: 'gp3' },
        objectStorage: {
          kind: 's3',
          bucket: 'example-bucket',
          region: 'us-east-1',
          serviceAccountName: 'rivet',
          secretAccessKey: 'forbidden-static-secret',
        },
        storeName: 'retained',
        tokenSecretName: 'rivet-token',
        credentialsPath: '/example-platform/retained/rivet/admin',
        namespacePools: [{ namespace: 'default', pools: ['actors'] }],
        tolerations: [],
        nodeSelector: {},
        resources: { requests: { cpu: '100m', memory: '256Mi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/spec is invalid/u);
  });

  test('stateful workloads follow their volume zone without hard zone selectors and carry a stateful PriorityClass below system-cluster-critical', async () => {
    const rendered = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: {
        namespace: 'platform-rivet',
        service: 'rivet',
        image: RIVET_DEFAULT_ENGINE_IMAGE,
        replicas: 1,
        terminationGracePeriodSeconds: 660,
        storage: { size: '50Gi', storageClass: 'gp3' },
        storeName: 'retained',
        tokenSecretName: 'rivet-token',
        credentialsPath: '/example-platform/retained/rivet/admin',
        namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
        tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
        nodeSelector: { 'kubernetes.io/os': 'linux' },
        preferredAvailabilityZone: 'us-east-1a',
        avoidPostgresPrimary: true,
        resources: { requests: { cpu: '250m', memory: '512Mi' }, limits: { memory: '2Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    });

    const manifests = rendered.map(manifestOf);
    const pc = manifests.find((m) => m.kind === 'PriorityClass');
    expect(pc).toMatchObject({
      apiVersion: 'scheduling.k8s.io/v1',
      kind: 'PriorityClass',
      metadata: { name: RIVET_DEFAULT_PRIORITY_CLASS_NAME },
      value: RIVET_DEFAULT_PRIORITY_CLASS_VALUE,
      globalDefault: false,
      preemptionPolicy: 'PreemptLowerPriority',
    });
    expect(Number(pc?.value)).toBeGreaterThan(0);
    expect(Number(pc?.value)).toBeLessThan(2_000_000_000);

    const engine = manifests.find((m) => m.kind === 'StatefulSet');
    const podSpec = ((engine?.spec as { template?: { spec?: Record<string, unknown> } })?.template?.spec ?? {});
    expect(podSpec.priorityClassName).toBe(RIVET_DEFAULT_PRIORITY_CLASS_NAME);
    expect(podSpec.nodeSelector).toEqual({
      'kubernetes.io/os': 'linux',
    });
    expect(podSpec.tolerations).toEqual([
      { key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' },
    ]);
    expect(JSON.stringify(podSpec.affinity)).not.toContain('requiredDuringSchedulingIgnoredDuringExecution');
    expect(podSpec.affinity).toMatchObject({
      nodeAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [
          {
            weight: 100,
            preference: {
              matchExpressions: [
                { key: 'topology.kubernetes.io/zone', operator: 'In', values: ['us-east-1a'] },
              ],
            },
          },
        ],
      },
    });
  });
  const haSpec = {
    namespace: 'platform-rivet',
    service: 'rivet',
    image: RIVET_DEFAULT_ENGINE_IMAGE,
    replicas: 3,
    terminationGracePeriodSeconds: 660,
    storage: { size: '20Gi', storageClass: 'gp3' },
    objectStorage: { kind: 's3', bucket: 'example-rivet', region: 'us-east-1', prefix: 'rivet', serviceAccountName: 'rivet' },
    storeName: 'retained',
    tokenSecretName: 'rivet-token',
    credentialsPath: '/example-platform/retained/rivet/admin',
    namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
    tolerations: [{ key: 'example.com/pool', operator: 'Equal', value: 'rivet', effect: 'NoSchedule' }],
    nodeSelector: { 'kubernetes.io/os': 'linux', 'karpenter.sh/nodepool': 'rivet' },
    resources: { requests: { cpu: '1', memory: '3Gi' }, limits: { memory: '4Gi' } },
  } as const;

  test('three replicas follow the self-host guide: shared S3, per-instance log volumes, one per machine spread across zones, zone-aware storage', async () => {
    const rendered = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: haSpec,
      output: (value) => value,
      plan: { strict: true },
    });
    const manifests = rendered.map(manifestOf);
    const engine = manifests.find((m) => m.kind === 'StatefulSet');
    expect(engine).toMatchObject({
      spec: {
        replicas: 3,
        podManagementPolicy: 'Parallel',
        serviceName: 'rivet-peers',
        template: {
          metadata: {
            annotations: { 'karpenter.sh/do-not-disrupt': 'true' },
          },
          spec: {
            serviceAccountName: 'rivet',
            terminationGracePeriodSeconds: 660,
            nodeSelector: { 'kubernetes.io/os': 'linux', 'karpenter.sh/nodepool': 'rivet' },
            tolerations: [{ key: 'example.com/pool', operator: 'Equal', value: 'rivet', effect: 'NoSchedule' }],
            affinity: {
              podAntiAffinity: {
                requiredDuringSchedulingIgnoredDuringExecution: [{
                  topologyKey: 'kubernetes.io/hostname',
                  labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/part-of': 'rivet' } },
                }],
              },
            },
            topologySpreadConstraints: [{
              maxSkew: 1,
              topologyKey: 'topology.kubernetes.io/zone',
              whenUnsatisfiable: 'DoNotSchedule',
              labelSelector: { matchLabels: { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/part-of': 'rivet' } },
            }],
            containers: [{
              resources: { requests: { cpu: '1', memory: '3Gi' }, limits: { memory: '4Gi' } },
              volumeMounts: [{ name: 'log', mountPath: '/var/lib/rivet' }],
              startupProbe: { httpGet: { path: '/health', port: 6420 } },
              readinessProbe: { httpGet: { path: '/ready', port: 6420 } },
              livenessProbe: { httpGet: { path: '/health', port: 6420 } },
            }],
          },
        },
        volumeClaimTemplates: [{
          metadata: { name: 'log' },
          spec: { accessModes: ['ReadWriteOnce'], storageClassName: 'gp3', resources: { requests: { storage: '20Gi' } } },
        }],
      },
    });
    const env = ((engine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
      ?.template?.spec?.containers?.[0]?.env ?? []);
    expect(env).toEqual(expect.arrayContaining([
      { name: 'POD_IP', valueFrom: { fieldRef: { fieldPath: 'status.podIP' } } },
      { name: 'RIVET__API_PEER__ADVERTISE_ADDRESS', value: '$(POD_IP):6421' },
      { name: 'RIVET__STORAGE__LOG_DIRECTORY', value: '/var/lib/rivet' },
      { name: 'RIVET__STORAGE__ZONE', valueFrom: { fieldRef: { fieldPath: "metadata.labels['topology.kubernetes.io/zone']" } } },
      { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__BUCKET', value: 'example-rivet' },
      { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__REGION', value: 'us-east-1' },
      { name: 'RIVET__OBJECT_STORAGE__PRIMARY__S3__PREFIX', value: 'rivet' },
    ]));
    expect(env).toEqual(expect.arrayContaining([{ name: 'RIVET__STORAGE__BALANCING__ENABLED', value: 'true' }]));
    const names = env.map(({ name }) => name);
    expect(names).not.toContain('RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH');
    // Several workers: the balancer creates and places partitions; no single worker auto-provisions.
    expect(names).not.toContain('RIVET__STORAGE__AUTO_PROVISION_PARTITIONS');
    // With S3 the engine keeps primary objects in S3, sizes the local cold-store read cache from PVC capacity, and applies coalesced cold-store defaults.
    expect(names.filter((name) => name.startsWith('RIVET__STORAGE__')).sort()).toEqual([
      'RIVET__STORAGE__ALARMS__MAX_OPERATIONS',
      'RIVET__STORAGE__BALANCING__ENABLED',
      'RIVET__STORAGE__BALANCING__MISSING_WORKER_MS',
      'RIVET__STORAGE__BALANCING__PARTITIONS_PER_CORE',
      'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES',
      'RIVET__STORAGE__COLD_STORE__COMPACTED_SST_BYTES',
      'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES',
      'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_COMPACTION',
      'RIVET__STORAGE__COLD_STORE__DISK_CACHE_ON_FLUSH',
      'RIVET__STORAGE__COLD_STORE__L0_MAX_SSTS',
      'RIVET__STORAGE__COLD_STORE__MAX_CONCURRENT_COMPACTIONS',
      'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES',
      'RIVET__STORAGE__COLD_STORE__UNFLUSHED_BUDGET_BYTES',
      'RIVET__STORAGE__EVENTS__RETAINED_ROWS',
      'RIVET__STORAGE__FLUSH_PIGGYBACK_MIN_BYTES',
      'RIVET__STORAGE__HEARTBEAT_GC__RETENTION_MS',
      'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES',
      'RIVET__STORAGE__KV_COMMANDS__SHORT_IDLE_CLOSE_MS',
      'RIVET__STORAGE__KV_COMMANDS__VOLUME_IDLE_CLOSE_MS',
      'RIVET__STORAGE__LOG_DIRECTORY',
      'RIVET__STORAGE__LOG_SHARD__MAX_RETAINED_PAYLOAD_BYTES',
      'RIVET__STORAGE__LOG_SHARD__OVERLOAD_RETRY_AFTER_MS',
      'RIVET__STORAGE__LOG_SHARD__RELEASE_IDLE_PAYLOADS_AFTER_MS',
      'RIVET__STORAGE__MANIFEST_REFRESH_MS',
      'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS',
      'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS',
      'RIVET__STORAGE__STORE_MAX_FLUSH_STAGING',
      'RIVET__STORAGE__STORE_MAX_FLUSH_UPLOADS',
      'RIVET__STORAGE__VOLUME_CLIENT__CLOSE_AFTER_IDLE_MS',
      'RIVET__STORAGE__WRITE_TO_COLD_ABOVE_BYTES',
      'RIVET__STORAGE__WRITE_TO_COLD_AFTER_MS',
      'RIVET__STORAGE__ZONE',
    ]);
    expect(names.some((name) => /ACCESS_KEY|SECRET/u.test(name))).toBe(false);

    expect(manifests.find((m) => m.kind === 'PodDisruptionBudget')).toMatchObject({
      apiVersion: 'policy/v1',
      metadata: { name: 'rivet', namespace: 'platform-rivet' },
      spec: { maxUnavailable: 1, selector: { matchLabels: { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/part-of': 'rivet' } } },
    });
  });

  test('the unauthenticated peer port admits only engine pods while the API port stays open', async () => {
    for (const spec of [haSpec, { ...haSpec, replicas: 1, objectStorage: undefined }]) {
      const rendered = await rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: JSON.parse(JSON.stringify(spec)),
        output: (value) => value,
        plan: { strict: true },
      });
      const policy = rendered.map(manifestOf).find((m) => m.kind === 'NetworkPolicy');
      expect(policy).toMatchObject({
        apiVersion: 'networking.k8s.io/v1',
        metadata: { name: 'rivet-peer', namespace: 'platform-rivet' },
        spec: {
          podSelector: { matchLabels: { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/part-of': 'rivet' } },
          policyTypes: ['Ingress'],
          ingress: [
            {
              from: [{ podSelector: { matchLabels: { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/part-of': 'rivet' } } }],
              ports: [{ protocol: 'TCP', port: RIVET_PEER_PORT }],
            },
            { ports: [{ protocol: 'TCP', port: RIVET_API_PORT }] },
          ],
        },
      });
    }
  });

  test('the namespace/pool Job is not an engine: no engine selector matches it and it runs off the engine pool', async () => {
    for (const spec of [haSpec, { ...haSpec, replicas: 1, objectStorage: undefined }]) {
      const manifests = (await rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: JSON.parse(JSON.stringify(spec)),
        output: (value) => value,
        plan: { strict: true },
      })).map(manifestOf);
      const job = manifests.find((m) => m.kind === 'Job') as { spec: { template: { metadata: { labels: Record<string, string> }; spec: Record<string, unknown> } } };
      const podLabels = job.spec.template.metadata.labels;
      const matches = (selector: Record<string, string>) => Object.entries(selector).every(([key, value]) => podLabels[key] === value);
      // Service endpoints, the disruption budget, the peer policy and the engines' anti-affinity all select engine pods.
      const service = manifests.find((m) => m.kind === 'Service' && (m.metadata as { name: string }).name === 'rivet') as { spec: { selector: Record<string, string> } };
      expect(matches(service.spec.selector)).toBe(false);
      const policy = manifests.find((m) => m.kind === 'NetworkPolicy') as { spec: { podSelector: { matchLabels: Record<string, string> } } };
      expect(matches(policy.spec.podSelector.matchLabels)).toBe(false);
      const statefulSet = manifests.find((m) => m.kind === 'StatefulSet') as { spec: { selector: { matchLabels: Record<string, string> } } };
      expect(matches(statefulSet.spec.selector.matchLabels)).toBe(false);
      // A short client Job needs no engine capacity: it carries neither the pool's toleration nor its selector.
      expect(job.spec.template.spec.tolerations).toBeUndefined();
      expect(job.spec.template.spec.nodeSelector).toEqual({ 'kubernetes.io/os': 'linux' });
      expect(job.spec.template.spec.affinity).toBeUndefined();
    }
  });

  test('a single replica keeps no disruption budget or zone spread, and more than one replica refuses file-system object storage', async () => {
    const single = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: JSON.parse(JSON.stringify({ ...haSpec, replicas: 1, objectStorage: undefined })),
      output: (value) => value,
      plan: { strict: true },
    });
    const manifests = single.map(manifestOf);
    expect(manifests.some((m) => m.kind === 'PodDisruptionBudget')).toBe(false);
    const podSpec = ((manifests.find((m) => m.kind === 'StatefulSet')?.spec as { template?: { spec?: Record<string, unknown> } })?.template?.spec ?? {});
    expect(podSpec.topologySpreadConstraints).toBeUndefined();
    expect(podSpec.affinity).toBeUndefined();

    expect(() => createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 3,
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
    })).toThrow(/needs shared S3 object storage; file-system object storage is single-instance only/u);
    expect(() => createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 2,
      objectStorage: { kind: 'file-system' },
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
    })).toThrow(/single-instance only/u);
  });

  test('supports merging and overriding default podAnnotations on engine pods', async () => {
    const rendered = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: JSON.parse(JSON.stringify({
        ...haSpec,
        podAnnotations: {
          'example.com/owner': 'storage-team',
          'karpenter.sh/do-not-disrupt': 'false',
        },
      })),
      output: (value) => value,
      plan: { strict: true },
    });
    const manifests = rendered.map(manifestOf);
    const engine = manifests.find((m) => m.kind === 'StatefulSet');
    expect(engine).toMatchObject({
      spec: {
        template: {
          metadata: {
            annotations: {
              'karpenter.sh/do-not-disrupt': 'false',
              'example.com/owner': 'storage-team',
            },
          },
        },
      },
    });
  });

  test('pins the default Rivet engine image to 3.1.3 by multi-arch digest and probes /ready', () => {
    expect(RIVET_DEFAULT_ENGINE_IMAGE).toBe(
      'docker.io/rivetdev/engine:3.1.3@sha256:b8c5a9baa498978777835076bd22121b9242995ccebc8cdac0cc10d7802a56a0',
    );
    const engine = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
    }).engines as {
      spec: {
        template: {
          spec: {
            containers: Array<{
              image: string;
              readinessProbe?: { httpGet?: { path?: string; port?: number } };
            }>;
          };
        };
      };
    };
    const container = engine.spec.template.spec.containers[0];
    expect(container?.image).toBe(RIVET_DEFAULT_ENGINE_IMAGE);
    expect(container?.readinessProbe?.httpGet).toEqual({ path: '/ready', port: 6420 });
  });

  test('wires the non-destructive startup orphan guard on the engine StatefulSet without perturbing configure Job configHash', () => {
    const first = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 3,
      serviceAccountName: 'rivet',
      objectStorage: { kind: 's3', bucket: 'example-rivet', region: 'us-east-1' },
      namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
    });
    const second = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 3,
      serviceAccountName: 'rivet',
      objectStorage: { kind: 's3', bucket: 'example-rivet', region: 'us-east-1' },
      namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
    });

    const engineSpec = (first.engines as {
      spec: {
        template: {
          spec: {
            containers: Array<{ name: string; image: string; command?: readonly string[] }>;
          };
        };
      };
    }).spec.template.spec;
    const engineContainer = engineSpec.containers[0];
    expect(engineContainer?.name).toBe('engine');
    expect(engineContainer?.image).toBe(RIVET_DEFAULT_ENGINE_IMAGE);
    expect(engineContainer?.command).toEqual(['/bin/sh', '-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT]);
    expect(RIVET_STARTUP_ORPHAN_GUARD_SCRIPT).not.toContain('$$');
    expect(rivetControlPlane.toYaml()).toContain('rivet-startup-orphan-guard');
    expect(rivetControlPlaneS3.toYaml()).toContain('rivet-startup-orphan-guard');

    // Configure Job deterministic configHash name stays stable across identical renders.
    const jobNameFirst = (first.configure as { metadata: { name: string } }).metadata.name;
    const jobNameSecond = (second.configure as { metadata: { name: string } }).metadata.name;
    expect(jobNameFirst).toBe(jobNameSecond);
    expect(jobNameFirst).toMatch(/^rivet-configure-[0-9a-f]{8}$/u);
  });

  test('startup orphan guard prunes ONLY verified pointer:null, storedColdPosition:null, volume_seq:0 stubs and fails open on errors', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rivet-orphan-guard-'));
    try {
      const fakeEnginePath = join(dir, 'fake-rivet-engine.sh');
      const deleteLogPath = join(dir, 'deletes.log');
      const inspectLogPath = join(dir, 'inspects.log');
      const keyEmpty = Buffer.from('\x15\x10\x02example-ns\x00\x02actors\x00\x02empty-stub\x00', 'binary').toString('hex');
      const keyNamed = `${Buffer.from('\x15\x10\x02example-ns\x00\x02actors\x00\x02named-stub\x00', 'binary').toString('hex')}:${Buffer.from('meta', 'binary').toString('hex')}`;
      const keyHasPointer = Buffer.from('\x15\x10\x02example-ns\x00\x02actors\x00\x02has-pointer\x00', 'binary').toString('hex');
      const keyHasCold = Buffer.from('\x15\x10\x02example-ns\x00\x02actors\x00\x02has-cold\x00', 'binary').toString('hex');
      const keyHasSeq = Buffer.from('\x15\x10\x02example-ns\x00\x02actors\x00\x02has-seq\x00', 'binary').toString('hex');
      const keyInspectErr = Buffer.from('\x15\x10\x02example-ns\x00\x02actors\x00\x02inspect-err\x00', 'binary').toString('hex');
      const incEmpty = 'f8f2a4d6-7d65-4369-8230-57316c578e63';
      const incBytes = '[248, 242, 164, 214, 125, 101, 67, 105, 130, 48, 87, 49, 108, 87, 142, 99]';

      const fakeEngine = `#!/bin/sh
set -u
if [ "\${1:-}" = "storage" ] && [ "\${2:-}" = "volume" ] && [ "\${3:-}" = "inspect" ]; then
  key="\${4:-}"
  printf '%s\\n' "$key" >> "${inspectLogPath}"
  case "$key" in
    "${keyEmpty}"|"${keyNamed}")
      printf 'ts=2026-01-01T00:00:00Z level=info message="starting rivet"\\n'
      printf '{"deleteProgress":{},"incarnations":[{"id":"${incEmpty}","storedColdPosition":null,"replicas":[{"appendedPosition":{"volume_seq":0,"client_epoch":0},"coldPosition":{"volume_seq":0,"client_epoch":0}}]}],"pendingFork":false,"pendingOpen":false,"pointer":null}\\n'
      exit 0
      ;;
    "${keyHasPointer}")
      printf '{"deleteProgress":{},"incarnations":[{"id":"${incEmpty}","storedColdPosition":null,"replicas":[{"appendedPosition":{"volume_seq":0,"client_epoch":0}}]}],"pendingFork":false,"pendingOpen":false,"pointer":{"incarnation":"${incEmpty}"}}\\n'
      exit 0
      ;;
    "${keyHasCold}")
      printf '{"deleteProgress":{},"incarnations":[{"id":"${incEmpty}","storedColdPosition":{"volume_seq":0,"client_epoch":0},"replicas":[{"appendedPosition":{"volume_seq":0,"client_epoch":0}}]}],"pendingFork":false,"pendingOpen":false,"pointer":null}\\n'
      exit 0
      ;;
    "${keyHasSeq}")
      printf '{"deleteProgress":{},"incarnations":[{"id":"${incEmpty}","storedColdPosition":null,"replicas":[{"appendedPosition":{"volume_seq":3,"client_epoch":1}}]}],"pendingFork":false,"pendingOpen":false,"pointer":null}\\n'
      exit 0
      ;;
    "${keyInspectErr}")
      printf 'transient s3 error\\n' >&2
      exit 1
      ;;
  esac
  exit 1
fi
if [ "\${1:-}" = "storage" ] && [ "\${2:-}" = "volume" ] && [ "\${3:-}" = "delete" ]; then
  printf '%s %s\\n' "\${4:-}" "\${5:-}" >> "${deleteLogPath}"
  exit 0
fi

# Emit 7 startup log lines exercising every safety invariant:
# 1) Safe empty stub (should prune once)
printf 'ts=1 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02empty-stub\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 2) Duplicate of safe empty stub (should deduplicate and NOT delete a second time)
printf 'ts=2 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02empty-stub\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 3) Safe named empty stub (should encode partition_key:name hex and prune once)
printf 'ts=3 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02named-stub\\\\\\\\0\\\\", name: Some(b\\\\"meta\\\\") }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 4) Non-null pointer in inspect (MUST NOT delete)
printf 'ts=4 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02has-pointer\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 5) Non-null storedColdPosition in inspect (MUST NOT delete)
printf 'ts=5 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02has-cold\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 6) volume_seq > 0 in inspect (MUST NOT delete)
printf 'ts=6 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02has-seq\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 7) Transient inspect error (MUST fail open and NOT delete)
printf 'ts=7 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02inspect-err\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
# 8) Non-zero replica volume_seq directly in log line (MUST NOT even inspect or delete)
printf 'ts=8 level=warn message="volume is blocking storage startup readiness" volume="VolumeLogKey(VolumeLogKey { volume_key: VolumeKey { partition_key: b\\\\"\\\\\\\\x15\\\\\\\\x10\\\\\\\\x02example-ns\\\\\\\\0\\\\\\\\x02actors\\\\\\\\0\\\\\\\\x02log-nonzero\\\\\\\\0\\\\", name: None }, volume_incarnation: ${incBytes} })" hot_blocker=target_absent committed="VolumeLogPosition { volume_seq: 0, client_epoch: 0 }" replica_observations="[(WorkerId(a), InSync, VolumeLogPosition { volume_seq: 2, client_epoch: 0 }, VolumeLogPosition { volume_seq: 0, client_epoch: 0 }, false)]" stored_cold=None applied=None\\n'
exit 0
`;
      await writeFile(fakeEnginePath, fakeEngine, 'utf8');
      await chmod(fakeEnginePath, 0o755);

      const stdout = execFileSync('/bin/sh', ['-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RIVET_ENGINE_BIN: fakeEnginePath,
          RIVET_READY_URL: 'http://127.0.0.1:1/never-ready',
          RIVET_STARTUP_GUARD_DIR: dir,
        },
        timeout: 15_000,
      });

      const deletes = (await readFile(deleteLogPath, 'utf8')).trim().split('\n').filter(Boolean);
      const inspects = (await readFile(inspectLogPath, 'utf8')).trim().split('\n').filter(Boolean);

      expect(deletes).toEqual([
        `${keyEmpty} ${incEmpty}`,
        `${keyNamed} ${incEmpty}`,
      ]);
      expect(inspects).toEqual([
        keyEmpty,
        keyNamed,
        keyHasPointer,
        keyHasCold,
        keyHasSeq,
        keyInspectErr,
      ]);
      expect(stdout).toContain(`component=rivet-startup-orphan-guard message="pruning verified empty volume_seq=0 stub" volume_key=${keyEmpty} incarnation=${incEmpty}`);
      expect(stdout).toContain(`component=rivet-startup-orphan-guard message="pruning verified empty volume_seq=0 stub" volume_key=${keyNamed} incarnation=${incEmpty}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('startup wrapper creates missing log and file-system object storage subdirectories before exec on a fresh PVC', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rivet-storage-dirs-'));
    try {
      const logDir = join(dir, 'fs');
      const objectsDir = join(dir, 'objects');
      const customLogDir = join(dir, 'custom', 'wal');
      const markerPath = join(dir, 'dirs-present.log');
      const fakeEnginePath = join(dir, 'fake-rivet-engine.sh');
      const fakeEngine = `#!/bin/sh
set -u
if [ -d "$RIVET__STORAGE__LOG_DIRECTORY" ]; then
  printf 'log=ok\\n' >> "${markerPath}"
else
  printf 'log=missing\\n' >> "${markerPath}"
  exit 2
fi
if [ -n "\${RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH:-}" ]; then
  if [ -d "$RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH" ]; then
    printf 'objects=ok\\n' >> "${markerPath}"
  else
    printf 'objects=missing\\n' >> "${markerPath}"
    exit 3
  fi
fi
exit 0
`;
      await writeFile(fakeEnginePath, fakeEngine, 'utf8');
      await chmod(fakeEnginePath, 0o755);

      // Fresh PVC with file-system mode: creates both nested log and objects directories before starting rivet-engine.
      execFileSync('/bin/sh', ['-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT], {
        encoding: 'utf8',
        env: {
          ...process.env,
          RIVET_ENGINE_BIN: fakeEnginePath,
          RIVET_READY_URL: 'http://127.0.0.1:1/never-ready',
          RIVET_STARTUP_GUARD_DIR: dir,
          RIVET__STORAGE__LOG_DIRECTORY: logDir,
          RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH: objectsDir,
        },
        timeout: 15_000,
      });
      expect((await readFile(markerPath, 'utf8')).trim().split('\n')).toEqual(['log=ok', 'objects=ok']);

      // Custom log directory with S3 mode (file-system path unset): creates custom logDir only.
      await writeFile(markerPath, '', 'utf8');
      const s3Env: NodeJS.ProcessEnv = {
        ...process.env,
        RIVET_ENGINE_BIN: fakeEnginePath,
        RIVET_READY_URL: 'http://127.0.0.1:1/never-ready',
        RIVET_STARTUP_GUARD_DIR: dir,
        RIVET__STORAGE__LOG_DIRECTORY: customLogDir,
      };
      delete s3Env.RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH;
      execFileSync('/bin/sh', ['-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT], {
        encoding: 'utf8',
        env: s3Env,
        timeout: 15_000,
      });
      expect((await readFile(markerPath, 'utf8')).trim().split('\n')).toEqual(['log=ok']);

      // Fails fast when mkdir cannot create the target directory (e.g., regular file blocks path).
      const blockingFile = join(dir, 'not-a-dir');
      await writeFile(blockingFile, 'x', 'utf8');
      expect(() =>
        execFileSync('/bin/sh', ['-c', RIVET_STARTUP_ORPHAN_GUARD_SCRIPT], {
          encoding: 'utf8',
          env: {
            ...process.env,
            RIVET_ENGINE_BIN: fakeEnginePath,
            RIVET_STARTUP_GUARD_DIR: dir,
            RIVET__STORAGE__LOG_DIRECTORY: join(blockingFile, 'child'),
          },
          stdio: 'pipe',
          timeout: 15_000,
        }),
      ).toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('makeOwnedRivetEngine builds a single-node file-system engine without requiring node zone labels', () => {
    const graph = makeOwnedRivetEngine({
      name: 'rivet',
      namespace: 'sample-app-system',
      namespacePools: [{ namespace: 'sample-app-system', pools: ['actors', 'schedules', 'workflows'] }],
    });
    const yaml = graph.toYaml();
    expect(yaml).toContain('kind: ArchimancyRivetEngine');
    expect(yaml).toContain('RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH');
    expect(yaml).toContain('/var/lib/rivet/objects');
    expect(yaml).toContain('sample-app-system:actors sample-app-system:schedules sample-app-system:workflows');
    expect(yaml).not.toContain('RIVET__STORAGE__ZONE');
  });

  test('rivetControlPlaneComposition renders preferredNodeSelector as weight-100 nodeAffinity with toleration and hostname anti-affinity', async () => {
    const rendered = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: {
        namespace: 'platform-rivet',
        service: 'rivet',
        image: RIVET_DEFAULT_ENGINE_IMAGE,
        replicas: 3,
        terminationGracePeriodSeconds: 660,
        storage: { size: '10Gi', storageClass: 'gp3' },
        objectStorage: {
          kind: 's3',
          bucket: 'example-platform-backups-123456789012',
          region: 'us-east-1',
          prefix: 'rivet/control-plane',
          serviceAccountName: 'rivet',
        },
        storeName: 'retained',
        tokenSecretName: 'rivet-token',
        credentialsPath: '/example-platform/retained/rivet/admin',
        namespacePools: [{ namespace: 'default', pools: ['actors', 'events', 'workflows'] }],
        tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
        nodeSelector: { 'kubernetes.io/os': 'linux' },
        preferredNodeSelector: { 'archimancy.com/capacity-class': 'stable' },
        resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const sts = rendered.map(manifestOf).find((m) => m.kind === 'StatefulSet');
    const podSpec = (sts?.spec as { template?: { spec?: {
      nodeSelector?: Record<string, string>;
      tolerations?: unknown[];
      affinity?: {
        nodeAffinity?: { preferredDuringSchedulingIgnoredDuringExecution?: unknown[] };
        podAntiAffinity?: { requiredDuringSchedulingIgnoredDuringExecution?: unknown[] };
      };
    } } })?.template?.spec;

    expect(podSpec?.nodeSelector).toEqual({
      'kubernetes.io/os': 'linux',
    });
    expect(podSpec?.tolerations).toEqual([
      { key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' },
    ]);
    expect(podSpec?.affinity?.nodeAffinity?.preferredDuringSchedulingIgnoredDuringExecution).toEqual([
      {
        weight: 100,
        preference: {
          matchExpressions: [{ key: 'archimancy.com/capacity-class', operator: 'In', values: ['stable'] }],
        },
      },
    ]);
    expect(podSpec?.affinity?.podAntiAffinity?.requiredDuringSchedulingIgnoredDuringExecution).toEqual([
      expect.objectContaining({ topologyKey: 'kubernetes.io/hostname' }),
    ]);
  });

  test('rivetControlPlaneComposition combines preferredAvailabilityZone and preferredNodeSelector and omits hard-pinned keys', async () => {
    const renderWith = (nodeSelector: Record<string, string>) => rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: {
        namespace: 'platform-rivet',
        service: 'rivet',
        image: RIVET_DEFAULT_ENGINE_IMAGE,
        replicas: 1,
        terminationGracePeriodSeconds: 660,
        storage: { size: '10Gi', storageClass: 'gp3' },
        storeName: 'retained',
        tokenSecretName: 'rivet-token',
        credentialsPath: '/example-platform/retained/rivet/admin',
        namespacePools: [{ namespace: 'default', pools: ['actors'] }],
        tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
        nodeSelector,
        preferredAvailabilityZone: 'us-east-1a',
        preferredNodeSelector: {
          'archimancy.com/capacity-class': 'stable',
          'topology.kubernetes.io/zone': 'us-east-1b',
        },
        resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    });

    const preferredTerms = (rendered: Awaited<ReturnType<typeof renderWith>>) => {
      const sts = rendered.map(manifestOf).find((m) => m.kind === 'StatefulSet');
      const podSpec = (sts?.spec as { template?: { spec?: {
        affinity?: { nodeAffinity?: { preferredDuringSchedulingIgnoredDuringExecution?: unknown[] } };
      } } })?.template?.spec;
      return podSpec?.affinity?.nodeAffinity?.preferredDuringSchedulingIgnoredDuringExecution;
    };

    // Both preferredAvailabilityZone and non-pinned preferredNodeSelector entries emit weight-100 terms;
    // the hard-pinned zone label in nodeSelector excludes duplicate preferred zone expressions.
    expect(preferredTerms(await renderWith({ 'kubernetes.io/os': 'linux' }))).toEqual([
      {
        weight: 100,
        preference: {
          matchExpressions: [{ key: 'topology.kubernetes.io/zone', operator: 'In', values: ['us-east-1a'] }],
        },
      },
      {
        weight: 100,
        preference: {
          matchExpressions: [{ key: 'archimancy.com/capacity-class', operator: 'In', values: ['stable'] }],
        },
      },
    ]);

    // When both keys are already hard-pinned in nodeSelector, no preferred nodeAffinity is emitted.
    expect(preferredTerms(await renderWith({
      'kubernetes.io/os': 'linux',
      'archimancy.com/capacity-class': 'stable',
      'topology.kubernetes.io/zone': 'us-east-1c',
    }))).toBeUndefined();
  });

  test('prunes dropped managed placement nodeSelector keys with null when switching between stable and Karpenter NodePool', async () => {
    const baseSpec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 1,
      terminationGracePeriodSeconds: 660,
      storage: { size: '50Gi', storageClass: 'gp3' },
      storeName: 'retained',
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      tolerations: [],
      resources: { requests: { cpu: '250m', memory: '512Mi' }, limits: { memory: '2Gi' } },
    };
    const spotRendered = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: {
        ...baseSpec,
        nodeSelector: { 'kubernetes.io/os': 'linux', 'karpenter.sh/nodepool': 'spot-workloads' },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const spotEngine = spotRendered.map(manifestOf).find((m) => m.kind === 'StatefulSet');
    expect((spotEngine?.spec as { template?: { spec?: { nodeSelector?: unknown } } })?.template?.spec?.nodeSelector).toEqual({
      'kubernetes.io/os': 'linux',
      'karpenter.sh/nodepool': 'spot-workloads',
    });

    const stableRendered = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: {
        ...baseSpec,
        nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const stableEngine = stableRendered.map(manifestOf).find((m) => m.kind === 'StatefulSet');
    expect((stableEngine?.spec as { template?: { spec?: { nodeSelector?: unknown } } })?.template?.spec?.nodeSelector).toEqual({
      'kubernetes.io/os': 'linux',
      'archimancy.com/capacity-class': 'stable',
    });
  });

  test('defaults and overrides storeMaxFlushStaging and storeMaxFlushUploads and rejects invalid bounds', async () => {
    const baseSpec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 1,
      terminationGracePeriodSeconds: 660,
      storage: { size: '5Gi', storageClass: 'gp3' },
      storeName: 'retained',
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      tolerations: [],
      nodeSelector: { 'kubernetes.io/os': 'linux' },
      resources: { requests: { cpu: '250m', memory: '512Mi' }, limits: { memory: '2Gi' } },
    };
    const envOf = (rendered: readonly { readonly props?: { readonly resource?: unknown } }[]) => {
      const engine = rendered.map(manifestOf).find((m) => m.kind === 'StatefulSet');
      const containers = (engine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })?.template?.spec?.containers ?? [];
      return new Map((containers[0]?.env ?? []).map((entry) => [entry.name, entry.value]));
    };

    const defaults = envOf(await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: baseSpec,
      output: (value) => value,
      plan: { strict: true },
    }));
    expect(defaults.get('RIVET__STORAGE__STORE_MAX_FLUSH_STAGING')).toBe('4');
    expect(defaults.get('RIVET__STORAGE__STORE_MAX_FLUSH_UPLOADS')).toBe('4');

    const overridden = envOf(await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: { ...baseSpec, storeMaxFlushStaging: 6, storeMaxFlushUploads: 8 },
      output: (value) => value,
      plan: { strict: true },
    }));
    expect(overridden.get('RIVET__STORAGE__STORE_MAX_FLUSH_STAGING')).toBe('6');
    expect(overridden.get('RIVET__STORAGE__STORE_MAX_FLUSH_UPLOADS')).toBe('8');

    const raisedStagingOnly = envOf(await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: { ...baseSpec, storeMaxFlushStaging: 6 },
      output: (value) => value,
      plan: { strict: true },
    }));
    expect(raisedStagingOnly.get('RIVET__STORAGE__STORE_MAX_FLUSH_STAGING')).toBe('6');
    expect(raisedStagingOnly.get('RIVET__STORAGE__STORE_MAX_FLUSH_UPLOADS')).toBe('6');

    await expect(rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: { ...baseSpec, storeMaxFlushStaging: 5, storeMaxFlushUploads: 4 },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/storeMaxFlushUploads.*storeMaxFlushStaging/u);
  });

  test('supports logDirectory and autoProvisionPartitions overrides and rejects path traversal', async () => {
    const spec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 1,
      terminationGracePeriodSeconds: 660,
      storage: { size: '5Gi', storageClass: 'gp3' },
      storeName: 'retained',
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
      tolerations: [],
      nodeSelector: {},
      resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
    };
    const rendered = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: {
        ...spec,
        logDirectory: '/var/lib/rivet/logs',
        autoProvisionPartitions: 8,
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const engine = rendered.map(manifestOf).find((resource) => resource.kind === 'StatefulSet');
    const container = (engine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<Record<string, unknown>>; volumeMounts?: Array<Record<string, unknown>> }> } } })
      ?.template?.spec?.containers?.[0];
    expect(container?.volumeMounts).toEqual([{ name: 'log', mountPath: '/var/lib/rivet' }]);
    expect(container?.env).toEqual(expect.arrayContaining([
      { name: 'RIVET__STORAGE__LOG_DIRECTORY', value: '/var/lib/rivet/logs' },
      { name: 'RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH', value: '/var/lib/rivet/objects' },
      { name: 'RIVET__STORAGE__AUTO_PROVISION_PARTITIONS', value: '8' },
    ]));
    await expect(rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: { ...spec, logDirectory: '/tmp/rivet' },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/logDirectory/u);
    await expect(rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: { ...spec, logDirectory: '/var/lib/rivet/../etc' },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/logDirectory/u);

    // autoProvisionPartitions: false omits the env var even on replicas: 1, and balancingEnabled overrides the default.
    const disabledRendered = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: {
        ...spec,
        autoProvisionPartitions: false,
        balancingEnabled: true,
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const disabledEngine = disabledRendered.map(manifestOf).find((resource) => resource.kind === 'StatefulSet');
    const disabledEnv = (disabledEngine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
      ?.template?.spec?.containers?.[0]?.env ?? [];
    expect(disabledEnv.some(({ name }) => name === 'RIVET__STORAGE__AUTO_PROVISION_PARTITIONS')).toBe(false);
    expect(disabledEnv).toEqual(expect.arrayContaining([
      { name: 'RIVET__STORAGE__BALANCING__ENABLED', value: 'true' },
    ]));

    const highPartitionRendered = await rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: { ...spec, autoProvisionPartitions: 128 },
      output: (value) => value,
      plan: { strict: true },
    });
    const highPartitionEngine = highPartitionRendered.map(manifestOf).find((resource) => resource.kind === 'StatefulSet');
    const highPartitionEnv = (highPartitionEngine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
      ?.template?.spec?.containers?.[0]?.env ?? [];
    expect(highPartitionEnv).toEqual(expect.arrayContaining([
      { name: 'RIVET__STORAGE__AUTO_PROVISION_PARTITIONS', value: '128' },
    ]));
    for (const invalid of [0, -1, 1.5, Number.NaN]) {
      await expect(rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: { ...spec, autoProvisionPartitions: invalid },
        output: (value) => value,
        plan: { strict: true },
      })).rejects.toThrow(/autoProvisionPartitions|spec is invalid/u);
    }
  });

  test('supports diskCacheBytes and memtableFlushThrottleMs overrides on S3-backed Rivet clusters', async () => {
    const s3Spec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 2,
      terminationGracePeriodSeconds: 660,
      storage: { size: '50Gi', storageClass: 'gp3' },
      objectStorage: {
        kind: 's3' as const,
        bucket: 'example-platform-rivet-state',
        region: 'us-east-1',
        prefix: 'rivet',
        serviceAccountName: 'rivet',
      },
      storeName: 'retained',
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
      tolerations: [],
      nodeSelector: {},
      resources: { requests: { cpu: '1', memory: '3Gi' }, limits: { memory: '4Gi' } },
    };

    const renderEnv = async (overrides: Record<string, unknown>) => {
      const rendered = await rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: { ...s3Spec, ...overrides },
        output: (value) => value,
        plan: { strict: true },
      });
      const engine = rendered.map(manifestOf).find((resource) => resource.kind === 'StatefulSet');
      const container = (engine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
        ?.template?.spec?.containers?.[0];
      return container?.env ?? [];
    };

    // Explicitly disabling disk cache (0) and raising flush throttle emits each env var exactly once.
    const disabledEnv = await renderEnv({ diskCacheBytes: 0, memtableFlushThrottleMs: 120_000 });
    expect(disabledEnv.filter((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES')).toEqual([
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES', value: '0' },
    ]);
    expect(disabledEnv.filter((entry) => entry.name === 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS')).toEqual([
      { name: 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS', value: '120000' },
    ]);

    // Custom non-zero disk cache budget is emitted verbatim.
    const customEnv = await renderEnv({ diskCacheBytes: 512 * 1024 * 1024 });
    expect(customEnv.filter((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES')).toEqual([
      { name: 'RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES', value: String(512 * 1024 * 1024) },
    ]);
    expect(customEnv.filter((entry) => entry.name === 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS')).toEqual([
      { name: 'RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS', value: '30000' },
    ]);

    await expect(rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: { ...s3Spec, diskCacheBytes: -1 },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/diskCacheBytes/u);
    await expect(rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: { ...s3Spec, memtableFlushThrottleMs: 0 },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/memtableFlushThrottleMs/u);
  });

  test('supports maxBackgroundColdReads overrides in both S3 and file-system modes and rejects invalid values', async () => {
    const baseSpec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 1,
      terminationGracePeriodSeconds: 660,
      storage: { size: '50Gi', storageClass: 'gp3' },
      storeName: 'retained',
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
      tolerations: [],
      nodeSelector: {},
      resources: { requests: { cpu: '1', memory: '3Gi' }, limits: { memory: '4Gi' } },
    };
    const s3ObjectStorage = {
      kind: 's3' as const,
      bucket: 'example-platform-rivet-state',
      region: 'us-east-1',
      prefix: 'rivet',
      serviceAccountName: 'rivet',
    };

    const renderEnv = async (specOverrides: Record<string, unknown>) => {
      const rendered = await rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: { ...baseSpec, ...specOverrides },
        output: (value) => value,
        plan: { strict: true },
      });
      const engine = rendered.map(manifestOf).find((resource) => resource.kind === 'StatefulSet');
      const container = (engine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
        ?.template?.spec?.containers?.[0];
      return container?.env ?? [];
    };

    const s3Default = await renderEnv({ replicas: 2, objectStorage: s3ObjectStorage });
    expect(s3Default.filter((entry) => entry.name === 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS')).toEqual([
      { name: 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS', value: '16' },
    ]);

    const s3Custom = await renderEnv({ replicas: 2, objectStorage: s3ObjectStorage, maxBackgroundColdReads: 64 });
    expect(s3Custom.filter((entry) => entry.name === 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS')).toEqual([
      { name: 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS', value: '64' },
    ]);

    const fsCustom = await renderEnv({ maxBackgroundColdReads: 32 });
    expect(fsCustom.filter((entry) => entry.name === 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS')).toEqual([
      { name: 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS', value: '32' },
    ]);

    const extraEnvOverride = await renderEnv({
      replicas: 2,
      objectStorage: s3ObjectStorage,
      maxBackgroundColdReads: 32,
      extraEnv: [{ name: 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS', value: '48' }],
    });
    expect(extraEnvOverride.filter((entry) => entry.name === 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS')).toEqual([
      { name: 'RIVET__STORAGE__MAX_BACKGROUND_COLD_READS', value: '48' },
    ]);

    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e25]) {
      await expect(rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: { ...baseSpec, maxBackgroundColdReads: invalid },
        output: (value) => value,
        plan: { strict: true },
      })).rejects.toThrow(/maxBackgroundColdReads/u);
      expect(() =>
        createRivetControlPlaneResources({
          name: 'rivet',
          namespace: 'platform-rivet',
          namespacePools: [{ namespace: 'default', pools: ['actors'] }],
          maxBackgroundColdReads: invalid,
        }),
      ).toThrow(/maxBackgroundColdReads/u);
    }
  });

  test('supports maxColdReads, blockCacheBytes, and metaCacheBytes overrides in both S3 and file-system modes', async () => {
    const mib = 1024 * 1024;
    const gib = 1024 * mib;
    const baseSpec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 1,
      terminationGracePeriodSeconds: 660,
      storage: { size: '50Gi', storageClass: 'gp3' },
      storeName: 'retained',
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
      tolerations: [],
      nodeSelector: {},
      resources: { requests: { cpu: '1', memory: '3Gi' }, limits: { memory: '4Gi' } },
    };
    const s3ObjectStorage = {
      kind: 's3' as const,
      bucket: 'example-platform-rivet-state',
      region: 'us-east-1',
      prefix: 'rivet',
      serviceAccountName: 'rivet',
    };

    const renderEnv = async (specOverrides: Record<string, unknown>) => {
      const rendered = await rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: { ...baseSpec, ...specOverrides },
        output: (value) => value,
        plan: { strict: true },
      });
      const engine = rendered.map(manifestOf).find((resource) => resource.kind === 'StatefulSet');
      const container = (engine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
        ?.template?.spec?.containers?.[0];
      return container?.env ?? [];
    };

    // Unset leaves RIVET__STORAGE__MAX_COLD_READS omitted and preserves 4Gi auto-scaled cache ceilings.
    for (const modeOverrides of [{}, { replicas: 2, objectStorage: s3ObjectStorage }]) {
      const defaultEnv = await renderEnv(modeOverrides);
      expect(defaultEnv.filter((entry) => entry.name === 'RIVET__STORAGE__MAX_COLD_READS')).toEqual([]);
      expect(defaultEnv.filter((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES')).toEqual([
        { name: 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES', value: String(1536 * mib) },
      ]);
      expect(defaultEnv.filter((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES')).toEqual([
        { name: 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES', value: String(128 * mib) },
      ]);
    }

    // Explicit overrides above the auto-scaling caps apply cleanly in both S3 and file-system modes with zero duplicates.
    for (const modeOverrides of [{}, { replicas: 2, objectStorage: s3ObjectStorage }]) {
      const tunedEnv = await renderEnv({
        ...modeOverrides,
        maxColdReads: 256,
        blockCacheBytes: 3 * gib,
        metaCacheBytes: 512 * mib,
      });
      expect(tunedEnv.filter((entry) => entry.name === 'RIVET__STORAGE__MAX_COLD_READS')).toEqual([
        { name: 'RIVET__STORAGE__MAX_COLD_READS', value: '256' },
      ]);
      expect(tunedEnv.filter((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES')).toEqual([
        { name: 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES', value: String(3 * gib) },
      ]);
      expect(tunedEnv.filter((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES')).toEqual([
        { name: 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES', value: String(512 * mib) },
      ]);
    }

    // extraEnv retains last-write-wins precedence with zero duplicate env entries.
    const extraEnvOverride = await renderEnv({
      replicas: 2,
      objectStorage: s3ObjectStorage,
      maxColdReads: 128,
      blockCacheBytes: 2 * gib,
      metaCacheBytes: 256 * mib,
      extraEnv: [
        { name: 'RIVET__STORAGE__MAX_COLD_READS', value: '192' },
        { name: 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES', value: String(4 * gib) },
        { name: 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES', value: String(384 * mib) },
      ],
    });
    expect(extraEnvOverride.filter((entry) => entry.name === 'RIVET__STORAGE__MAX_COLD_READS')).toEqual([
      { name: 'RIVET__STORAGE__MAX_COLD_READS', value: '192' },
    ]);
    expect(extraEnvOverride.filter((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES')).toEqual([
      { name: 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES', value: String(4 * gib) },
    ]);
    expect(extraEnvOverride.filter((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES')).toEqual([
      { name: 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES', value: String(384 * mib) },
    ]);

    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e25, 4_294_967_296]) {
      await expect(rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: { ...baseSpec, maxColdReads: invalid },
        output: (value) => value,
        plan: { strict: true },
      })).rejects.toThrow(/maxColdReads/u);
      expect(() =>
        createRivetControlPlaneResources({
          name: 'rivet',
          namespace: 'platform-rivet',
          namespacePools: [{ namespace: 'default', pools: ['actors'] }],
          maxColdReads: invalid,
        }),
      ).toThrow(/maxColdReads/u);
    }

    for (const invalid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e25]) {
      for (const field of ['blockCacheBytes', 'metaCacheBytes'] as const) {
        await expect(rivetControlPlaneComposition.render({
          resourceId: 'incluster.rivet',
          spec: { ...baseSpec, [field]: invalid },
          output: (value) => value,
          plan: { strict: true },
        })).rejects.toThrow(new RegExp(field, 'u'));
        expect(() =>
          createRivetControlPlaneResources({
            name: 'rivet',
            namespace: 'platform-rivet',
            namespacePools: [{ namespace: 'default', pools: ['actors'] }],
            [field]: invalid,
          }),
        ).toThrow(new RegExp(field, 'u'));
      }
    }
  });

  test('scales cold-store block and meta cache budgets proportionally to pod memory limit', async () => {
    const baseSpec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 1,
      terminationGracePeriodSeconds: 660,
      storage: { size: '10Gi', storageClass: 'gp3' },
      storeName: 'retained',
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      tolerations: [],
      nodeSelector: { 'kubernetes.io/os': 'linux' },
    };
    const renderCaches = async (memoryLimit?: string) => {
      const rendered = await rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: {
          ...baseSpec,
          resources: memoryLimit === undefined
            ? { requests: { cpu: '100m', memory: '256Mi' } }
            : { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: memoryLimit } },
        },
        output: (value) => value,
        plan: { strict: true },
      });
      const engine = rendered.map(manifestOf).find((resource) => resource.kind === 'StatefulSet');
      const env = (engine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
        ?.template?.spec?.containers?.[0]?.env ?? [];
      return {
        block: env.find((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES')?.value,
        meta: env.find((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES')?.value,
      };
    };

    const mib = 1024 * 1024;
    const gib = 1024 * mib;
    const cases: Array<[string | undefined, number, number]> = [
      ['512Mi', 64 * mib, 8 * mib],
      ['1Gi', 128 * mib, 16 * mib],
      ['2Gi', 256 * mib, 32 * mib],
      ['3Gi', 256 * mib + Math.floor((gib * 5) / 8), 32 * mib + Math.floor((gib * 3) / 64)],
      ['3999Mi', 256 * mib + Math.floor(((3999 * mib - 2 * gib) * 5) / 8), 32 * mib + Math.floor(((3999 * mib - 2 * gib) * 3) / 64)],
      ['4G', 256 * mib + Math.floor(((4_000_000_000 - 2 * gib) * 5) / 8), 32 * mib + Math.floor(((4_000_000_000 - 2 * gib) * 3) / 64)],
      ['4Gi', 1536 * mib, 128 * mib],
      ['8Gi', 1536 * mib, 128 * mib],
      [undefined, 512 * mib, 64 * mib],
      ['0', 512 * mib, 64 * mib],
      ['not-a-qty', 512 * mib, 64 * mib],
      ['1G', Math.floor(1_000_000_000 / 8), Math.floor(1_000_000_000 / 64)],
      ['2000M', Math.floor(2_000_000_000 / 8), Math.floor(2_000_000_000 / 64)],
    ];
    for (const [limit, expectedBlock, expectedMeta] of cases) {
      expect(await renderCaches(limit)).toEqual({
        block: String(expectedBlock),
        meta: String(expectedMeta),
      });
    }
    const ramp = await Promise.all(['512Mi', '1Gi', '2Gi', '3Gi', '4G', '3999Mi', '4Gi', '8Gi'].map(renderCaches));
    for (let i = 1; i < ramp.length; i += 1) {
      expect(Number(ramp[i]?.block)).toBeGreaterThanOrEqual(Number(ramp[i - 1]?.block));
      expect(Number(ramp[i]?.meta)).toBeGreaterThanOrEqual(Number(ramp[i - 1]?.meta));
    }
  });

  test('emits the same dedicated ServiceAccount across s3 and file-system modes', async () => {
    const baseSpec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 1,
      terminationGracePeriodSeconds: 660,
      storage: { size: '10Gi', storageClass: 'gp3' },
      storeName: 'retained',
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      tolerations: [],
      nodeSelector: { 'kubernetes.io/os': 'linux' },
      resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
    };
    const renderAccount = async (objectStorage?: {
      kind: 's3';
      bucket: string;
      region: string;
      prefix: string;
      serviceAccountName: string;
    }) => {
      const rendered = await rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: { ...baseSpec, ...(objectStorage ? { objectStorage } : {}) },
        output: (value) => value,
        plan: { strict: true },
      });
      const manifests = rendered.map(manifestOf);
      const sa = manifests.find((resource) => resource.kind === 'ServiceAccount');
      const engine = manifests.find((resource) => resource.kind === 'StatefulSet');
      const podSpec = (engine?.spec as { template?: { spec?: { serviceAccountName?: string } } })?.template?.spec;
      return {
        serviceAccount: sa?.metadata,
        podServiceAccountName: podSpec?.serviceAccountName,
      };
    };

    const s3 = await renderAccount({
      kind: 's3',
      bucket: 'example-platform-rivet-state',
      region: 'us-east-1',
      prefix: 'rivet',
      serviceAccountName: 'rivet',
    });
    const fileSystem = await renderAccount(undefined);

    expect(s3.podServiceAccountName).toBe('rivet');
    expect(fileSystem.podServiceAccountName).toBe('rivet');
    expect(s3.serviceAccount).toMatchObject({ name: 'rivet', namespace: 'platform-rivet' });
    expect(fileSystem.serviceAccount).toMatchObject({ name: 'rivet', namespace: 'platform-rivet' });

    const externalSa = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 1,
      tokenSecretName: 'rivet-token',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      serviceAccountName: 'custom-rivet',
      createServiceAccount: false,
    });
    expect(externalSa.serviceAccount).toBeUndefined();
    expect((externalSa.engines as { spec?: { template?: { spec?: { serviceAccountName?: string } } } })
      ?.spec?.template?.spec?.serviceAccountName).toBe('custom-rivet');

    const defaultSa = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 1,
      tokenSecretName: 'rivet-token',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      serviceAccountName: 'default',
      createServiceAccount: false,
    });
    expect(defaultSa.serviceAccount).toBeUndefined();
    expect((defaultSa.engines as { spec?: { template?: { spec?: { serviceAccountName?: string } } } })
      ?.spec?.template?.spec?.serviceAccountName).toBe('default');

    const s3ExternalSa = createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 1,
      tokenSecretName: 'rivet-token',
      objectStorage: { kind: 's3', bucket: 'example-platform-rivet-state', region: 'us-east-1', prefix: 'rivet' },
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      serviceAccountName: 'precreated-rivet',
      createServiceAccount: false,
    });
    expect(s3ExternalSa.serviceAccount).toBeUndefined();
    expect((s3ExternalSa.engines as { spec?: { template?: { spec?: { serviceAccountName?: string } } } })
      ?.spec?.template?.spec?.serviceAccountName).toBe('precreated-rivet');

    expect(() => createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 1,
      tokenSecretName: 'rivet-token',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      createServiceAccount: false,
    })).toThrow(/createServiceAccount: false requires an explicit serviceAccountName/u);

    expect(() => createRivetControlPlaneResources({
      name: 'rivet',
      namespace: 'platform-rivet',
      replicas: 1,
      tokenSecretName: 'rivet-token',
      objectStorage: { kind: 's3', bucket: 'example-platform-rivet-state', region: 'us-east-1', prefix: 'rivet' },
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      createServiceAccount: false,
    })).toThrow(/createServiceAccount: false requires an explicit serviceAccountName/u);
  });

  test('scales compaction concurrency to CPU limits and lets extraEnv override storage defaults without duplicates', async () => {
    const baseSpec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 1,
      terminationGracePeriodSeconds: 660,
      storage: { size: '10Gi', storageClass: 'gp3' },
      storeName: 'retained',
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      tolerations: [],
      nodeSelector: { 'kubernetes.io/os': 'linux' },
    };
    const renderEnv = async (
      limits: Record<string, string> | undefined,
      extraEnv?: Array<{ name: string; value: string }>,
      objectStorage?: { kind: 's3'; bucket: string; region: string; serviceAccountName: string },
    ) => {
      const rendered = await rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: {
          ...baseSpec,
          ...(objectStorage ? { objectStorage } : {}),
          ...(extraEnv ? { extraEnv } : {}),
          resources: { requests: { cpu: '100m', memory: '256Mi' }, ...(limits ? { limits } : {}) },
        },
        output: (value) => value,
        plan: { strict: true },
      });
      const engine = rendered.map(manifestOf).find((resource) => resource.kind === 'StatefulSet');
      return (engine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
        ?.template?.spec?.containers?.[0]?.env ?? [];
    };

    for (const [cpuLimit, expected] of [
      ['500m', '2'],
      ['1', '2'],
      ['1500m', '2'],
      ['2000m', '4'],
      ['2', '4'],
      ['2.5', '4'],
      ['4', '4'],
      ['0', '4'],
      ['bogus', '4'],
      [undefined, '4'],
    ] as const) {
      const env = await renderEnv(cpuLimit === undefined ? { memory: '4Gi' } : { cpu: cpuLimit, memory: '4Gi' });
      expect(env.find((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__MAX_CONCURRENT_COMPACTIONS')?.value).toBe(expected);
      expect(env.find((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__L0_MAX_SSTS')?.value).toBe('48');
      expect(env.find((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__UNFLUSHED_BUDGET_BYTES')?.value).toBe('134217728');
      expect(env.find((entry) => entry.name === 'RIVET__STORAGE__ALARMS__MAX_OPERATIONS')?.value).toBe('64');
      expect(env.find((entry) => entry.name === 'RIVET__STORAGE__KV_COMMANDS__SHORT_IDLE_CLOSE_MS')?.value).toBe('60000');
      expect(env.find((entry) => entry.name === 'RIVET__STORAGE__KV_COMMANDS__VOLUME_IDLE_CLOSE_MS')?.value).toBe('300000');
      expect(env.find((entry) => entry.name === 'RIVET__STORAGE__VOLUME_CLIENT__CLOSE_AFTER_IDLE_MS')?.value).toBe('300000');
      expect(env.find((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES')?.value).toBe(String(1536 * 1024 * 1024));
      expect(env.find((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES')?.value).toBe(String(128 * 1024 * 1024));
    }

    const s3Env = await renderEnv(
      { cpu: '2', memory: '4Gi' },
      undefined,
      { kind: 's3', bucket: 'example-rivet', region: 'us-east-1', serviceAccountName: 'rivet' },
    );
    expect(s3Env.find((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__MAX_CONCURRENT_COMPACTIONS')?.value).toBe('4');
    expect(s3Env.find((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__L0_MAX_SSTS')?.value).toBe('48');
    expect(s3Env.find((entry) => entry.name === 'RIVET__STORAGE__ALARMS__MAX_OPERATIONS')?.value).toBe('64');
    expect(s3Env.find((entry) => entry.name === 'RIVET__STORAGE__KV_COMMANDS__SHORT_IDLE_CLOSE_MS')?.value).toBe('60000');
    expect(s3Env.find((entry) => entry.name === 'RIVET__STORAGE__KV_COMMANDS__VOLUME_IDLE_CLOSE_MS')?.value).toBe('300000');
    expect(s3Env.find((entry) => entry.name === 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES')?.value).toBe(String(512 * 1024 * 1024));
    expect(s3Env.find((entry) => entry.name === 'RIVET__STORAGE__VOLUME_CLIENT__CLOSE_AFTER_IDLE_MS')?.value).toBe('300000');
    expect(s3Env.find((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES')?.value).toBe(String(1536 * 1024 * 1024));
    expect(s3Env.find((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES')?.value).toBe(String(128 * 1024 * 1024));

    const overridden = await renderEnv(
      { cpu: '2', memory: '4Gi' },
      [
        { name: 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES', value: '536870912' },
        { name: 'RIVET__STORAGE__KV_COMMANDS__SHORT_IDLE_CLOSE_MS', value: '15000' },
        { name: 'RIVET__STORAGE__COLD_STORE__MAX_CONCURRENT_COMPACTIONS', value: '3' },
        { name: 'CUSTOM_FLAG', value: 'enabled' },
      ],
    );
    expect(overridden.filter((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES')).toEqual([
      { name: 'RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES', value: '536870912' },
    ]);
    expect(overridden.filter((entry) => entry.name === 'RIVET__STORAGE__KV_COMMANDS__SHORT_IDLE_CLOSE_MS')).toEqual([
      { name: 'RIVET__STORAGE__KV_COMMANDS__SHORT_IDLE_CLOSE_MS', value: '15000' },
    ]);
    expect(overridden.filter((entry) => entry.name === 'RIVET__STORAGE__COLD_STORE__MAX_CONCURRENT_COMPACTIONS')).toEqual([
      { name: 'RIVET__STORAGE__COLD_STORE__MAX_CONCURRENT_COMPACTIONS', value: '3' },
    ]);
    expect(overridden.filter((entry) => entry.name === 'CUSTOM_FLAG')).toEqual([
      { name: 'CUSTOM_FLAG', value: 'enabled' },
    ]);

    await expect(renderEnv({ memory: '4Gi' }, [{ name: 'BAD-NAME', value: '1' }])).rejects.toThrow(/extraEnv name/u);
    for (const reserved of [
      'POD_IP',
      'RIVET__AUTH__ADMIN_TOKEN',
      'RIVET__STORAGE__ZONE',
      'RIVET__API_PEER__ADVERTISE_ADDRESS',
    ]) {
      await expect(renderEnv({ memory: '4Gi' }, [{ name: reserved, value: 'override' }])).rejects.toThrow(/reserved environment variable/u);
    }
    await expect(renderEnv({ memory: '4Gi' }, [
      { name: 'RIVET__STORAGE__ALARMS__MAX_OPERATIONS', value: '32' },
      { name: 'RIVET__STORAGE__ALARMS__MAX_OPERATIONS', value: '64' },
    ])).rejects.toThrow(/duplicate entry/u);
    await expect(rivetControlPlaneComposition.render({
      resourceId: 'incluster.rivet',
      spec: {
        ...baseSpec,
        extraEnv: [{ name: 'CUSTOM_FLAG', value: 'enabled', extra: 'rejected' }],
        resources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '4Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/spec is invalid/u);
  });

  test('scales MAX_WORKER_OPEN_VOLUME_BYTES monotonically from pod memory limit across file-system and s3 modes', async () => {
    const mib = 1024 * 1024;
    const baseSpec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 1,
      terminationGracePeriodSeconds: 660,
      storage: { size: '10Gi', storageClass: 'gp3' },
      storeName: 'retained',
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      tolerations: [],
      nodeSelector: { 'kubernetes.io/os': 'linux' },
    };
    const renderOpenVolumeBytes = async (
      memoryLimit?: string,
      options?: {
        extraEnv?: Array<{ name: string; value: string }>;
        objectStorage?: { kind: 's3'; bucket: string; region: string; serviceAccountName: string };
      },
    ) => {
      const rendered = await rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: {
          ...baseSpec,
          ...(options?.objectStorage ? { objectStorage: options.objectStorage } : {}),
          ...(options?.extraEnv ? { extraEnv: options.extraEnv } : {}),
          resources: memoryLimit === undefined
            ? { requests: { cpu: '100m', memory: '256Mi' } }
            : { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: memoryLimit } },
        },
        output: (value) => value,
        plan: { strict: true },
      });
      const engine = rendered.map(manifestOf).find((resource) => resource.kind === 'StatefulSet');
      const env = (engine?.spec as { template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } } })
        ?.template?.spec?.containers?.[0]?.env ?? [];
      return env.filter((entry) => entry.name === 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES');
    };

    const cases: Array<[string | undefined, number]> = [
      [undefined, 512 * mib],
      ['0', 512 * mib],
      ['not-a-qty', 512 * mib],
      ['128Mi', 16 * mib],
      ['512Mi', 64 * mib],
      ['1Gi', 128 * mib],
      ['2Gi', 256 * mib],
      ['3Gi', 384 * mib],
      ['4Gi', 512 * mib],
      ['6Gi', 768 * mib],
      ['8Gi', 1024 * mib],
      ['16Gi', 2048 * mib],
      ['32Gi', 2048 * mib],
    ];
    for (const [limit, expected] of cases) {
      expect(await renderOpenVolumeBytes(limit)).toEqual([
        { name: 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES', value: String(expected) },
      ]);
      expect(await renderOpenVolumeBytes(limit, {
        objectStorage: { kind: 's3', bucket: 'example-rivet', region: 'us-east-1', serviceAccountName: 'rivet' },
      })).toEqual([
        { name: 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES', value: String(expected) },
      ]);
    }

    const ramp = await Promise.all(['128Mi', '512Mi', '1Gi', '2Gi', '3Gi', '4Gi', '6Gi', '8Gi', '16Gi', '32Gi'].map(async (limit) =>
      Number((await renderOpenVolumeBytes(limit))[0]?.value)));
    for (let i = 1; i < ramp.length; i += 1) {
      expect(ramp[i]).toBeGreaterThanOrEqual(ramp[i - 1] ?? 0);
    }

    expect(await renderOpenVolumeBytes('4Gi', {
      extraEnv: [{ name: 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES', value: '268435456' }],
    })).toEqual([
      { name: 'RIVET__STORAGE__KV_COMMANDS__MAX_WORKER_OPEN_VOLUME_BYTES', value: '268435456' },
    ]);
  });

  test('targets <storeName>-ssm SecretStore when secretStore is ssm-parameter-store without double-suffixing', async () => {
    const baseSpec = {
      namespace: 'platform-rivet',
      service: 'rivet',
      image: 'rivetdev/engine:3.1.3@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      replicas: 1,
      terminationGracePeriodSeconds: 660,
      storage: { size: '50Gi', storageClass: 'gp3' },
      tokenSecretName: 'rivet-token',
      credentialsPath: '/example-platform/retained/rivet/admin',
      namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
      tolerations: [],
      nodeSelector: { 'kubernetes.io/os': 'linux' },
      resources: { requests: { cpu: '1', memory: '3Gi' }, limits: { memory: '4Gi' } },
    };

    const renderStoreRef = async (storeName: string, secretStore?: 'secrets-manager' | 'ssm-parameter-store') => {
      const rendered = await rivetControlPlaneComposition.render({
        resourceId: 'incluster.rivet',
        spec: {
          ...baseSpec,
          storeName,
          ...(secretStore ? { secretStore } : {}),
        },
        output: (value) => value,
        plan: { strict: true },
      });
      const extSecret = rendered.map(manifestOf).find((entry) => entry.kind === 'ExternalSecret');
      return (extSecret?.spec as { secretStoreRef?: { kind?: string; name?: string } })?.secretStoreRef;
    };

    expect(await renderStoreRef('platform-secret-store')).toEqual({ kind: 'SecretStore', name: 'platform-secret-store' });
    expect(await renderStoreRef('platform-secret-store', 'ssm-parameter-store')).toEqual({ kind: 'SecretStore', name: 'platform-secret-store-ssm' });
    expect(await renderStoreRef('platform-secret-store-ssm', 'ssm-parameter-store')).toEqual({ kind: 'SecretStore', name: 'platform-secret-store-ssm' });
  });

  test('strips null and empty nodeSelector entries on StatefulSet manifests and omits nodeSelector when empty', async () => {
    const baseOptions = {
      name: 'rivet',
      namespace: 'platform-rivet',
      image: RIVET_DEFAULT_ENGINE_IMAGE,
      replicas: 1,
      diskSize: '5Gi',
      storageClassName: 'gp3',
      terminationGracePeriodSeconds: 660,
      tokenSecretName: 'rivet-token',
      tokenSecretKey: 'token',
      namespacePools: [{ namespace: 'default', pools: ['actors'] }],
      resources: { requests: { cpu: '250m', memory: '512Mi' } },
    };
    const renderSelector = async (nodeSelector: Readonly<Record<string, string | null>>) => {
      const rendered = await renderPlatformComposition(
        { resourceId: 'incluster.rivet', spec: {}, output: (value) => value, plan: { strict: true } },
        'archimancy-test-rivet',
        'TestRivet',
        'platform-rivet',
        () => {
          createRivetControlPlaneResources({ ...baseOptions, nodeSelector });
          return { ready: true, phase: 'Ready', failed: false };
        },
      );
      const sts = rendered.map(manifestOf).find((entry) => entry.kind === 'StatefulSet');
      return (sts?.spec as { template?: { spec?: Record<string, unknown> } })?.template?.spec;
    };

    const filteredSpec = await renderSelector({
      'kubernetes.io/os': 'linux',
      'archimancy.com/capacity-class': null,
      'karpenter.sh/nodepool': null,
      'topology.kubernetes.io/zone': '',
    });
    expect(filteredSpec?.nodeSelector).toEqual({ 'kubernetes.io/os': 'linux' });

    const emptySpec = await renderSelector({
      'archimancy.com/capacity-class': null,
      'karpenter.sh/nodepool': null,
      'topology.kubernetes.io/zone': '',
    });
    expect(emptySpec && 'nodeSelector' in emptySpec).toBe(false);
  });
});
