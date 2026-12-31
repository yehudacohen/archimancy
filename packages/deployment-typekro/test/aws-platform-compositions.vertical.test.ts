import { describe, expect, test } from 'vitest';
import { applicationTypeKroPlatformCompositions, certManagerDns01Composition } from '../src/aws-platform-compositions.js';
import { postgresTenantDatabasesComposition } from '../src/aws-platform-postgres.js';

function platformComposition(name: string) {
  const composition = applicationTypeKroPlatformCompositions[name];
  if (!composition) throw new Error(`Missing platform composition ${name}.`);
  return composition;
}

describe('AWS platform TypeKro compositions', () => {
  test('registers the released-TypeKro platform compositions and the product profile under the plan identities', () => {
    // The tenant database setup is registered by the Alchemy target, which supplies its SQL.
    expect(Object.keys(applicationTypeKroPlatformCompositions).sort()).toEqual([
      'aws-load-balancer-controller', 'cert-manager-dns01', 'cnpg-postgres', 'default-storage-class',
      'eks-product-identity', 'eks-product-identity-clients', 'eks-product-identity-routes', 'eks-product-job-runtime',
      'eks-product-public-ingress', 'eks-product-resilience', 'eks-product-satellite-broker-routes', 'eks-product-satellite-http-routes', 'eks-product-secrets',
      'eks-product-setup-jobs', 'eks-product-tenant', 'envoy-gateway', 'external-dns-route53',
      'external-secrets', 'external-secrets-confinement', 'flux-install', 'hatchet-workflow-engine', 'karpenter-pool', 'karpenter-spot-pool', 'metrics-server', 'nats-event-log', 'platform-secret-stores', 'rivet-control-plane', 'workflow-engine-product-tenants', 'workflow-engine-setup',
    ]);
  });

  test('refuses a spec that does not match the composition contract', async () => {
    await expect(certManagerDns01Composition.render({
      resourceId: 'incluster.cert-manager',
      spec: { namespace: 'cert-manager', issuers: [] },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/incluster\.cert-manager spec is invalid/u);
  });

  test('renders CloudNativePG with declarative pg_stat_statements and optional single-AZ nodeSelector', async () => {
    const rendered = await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: {
        operatorNamespace: 'cnpg-system',
        chartVersion: '0.23.2',
        namespace: 'platform-postgres',
        cluster: 'platform',
        imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
        instances: 1,
        storage: { size: '20Gi', storageClass: 'gp3' },
        maxConnections: 500,
        availabilityZone: 'us-east-1a',
        tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        nodeSelector: { 'archimancy.com/stable': 'true' },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const clusterManifest = rendered
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'Cluster');
    expect(clusterManifest).toMatchObject({
      spec: {
        instances: 1,
        postgresql: {
          shared_preload_libraries: ['pg_stat_statements'],
          parameters: {
            wal_compression: 'zstd',
            checkpoint_timeout: '30min',
            checkpoint_completion_target: '0.9',
            max_wal_size: '1GB',
            min_wal_size: '256MB',
            autovacuum_naptime: '15s',
            autovacuum_vacuum_scale_factor: '0.05',
            autovacuum_analyze_scale_factor: '0.05',
            idle_in_transaction_session_timeout: '60s',
            statement_timeout: '180s',
            tcp_keepalives_idle: '30',
            tcp_keepalives_interval: '10',
            tcp_keepalives_count: '3',
            tcp_user_timeout: '30000',
            hot_standby_feedback: 'on',
            max_standby_streaming_delay: '120s',
            max_connections: '500',
            'pg_stat_statements.max': '5000',
            'pg_stat_statements.track': 'top',
          },
        },
        affinity: {
          enablePodAntiAffinity: false,
          nodeSelector: {
            'archimancy.com/stable': 'true',
            'topology.kubernetes.io/zone': 'us-east-1a',
          },
        },
      },
    });
  });

  test('emits a type: ro readPooler only when instances >= 3 and fails closed when instances < 3', async () => {
    const baseSpec = {
      operatorNamespace: 'cnpg-system',
      chartVersion: '0.29.2',
      namespace: 'platform-postgres',
      cluster: 'platform',
      imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
      storage: { size: '20Gi' },
      tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
      nodeSelector: { 'archimancy.com/stable': 'true' },
      readPooler: {
        name: 'platform-pooler-ro',
        instances: 2,
        maxClientConnections: 1000,
        defaultPoolSize: 10,
        maxDbConnections: 20,
      },
    };
    await expect(platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: { ...baseSpec, instances: 2 },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/PLATFORM_POSTGRES_READ_POOLER_REQUIRES_THREE_INSTANCES/u);

    const rendered = await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: { ...baseSpec, instances: 3 },
      output: (value) => value,
      plan: { strict: true },
    });
    const readPoolerManifest = rendered
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'Pooler'
        && Reflect.get(Reflect.get(resource, 'metadata') ?? {}, 'name') === 'platform-pooler-ro');
    expect(readPoolerManifest).toMatchObject({
      kind: 'Pooler',
      metadata: { name: 'platform-pooler-ro', namespace: 'platform-postgres' },
      spec: {
        cluster: { name: 'platform' },
        type: 'ro',
        instances: 2,
      },
    });

    // CNPG 1.30+ also supports type: 'r' (primary + standbys), which is allowed on 2-instance clusters.
    const renderedR = await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: { ...baseSpec, instances: 2, readPooler: { ...baseSpec.readPooler, type: 'r' } },
      output: (value) => value,
      plan: { strict: true },
    });
    const rPoolerManifest = renderedR
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'Pooler'
        && Reflect.get(Reflect.get(resource, 'metadata') ?? {}, 'name') === 'platform-pooler-ro');
    expect(rPoolerManifest).toMatchObject({
      kind: 'Pooler',
      spec: { cluster: { name: 'platform' }, type: 'r', instances: 2 },
    });
  });

  test('renders a karpenter-pool NodePool with its declared lifetime, disruption budget and drain bound, or the defaults', async () => {
    const render = async (extra: Record<string, unknown>) => {
      const rendered = await platformComposition('karpenter-pool').render({
        resourceId: 'incluster.karpenter-pool.engine',
        spec: {
          name: 'engine', nodeClass: 'karpenter', zones: ['us-east-1a', 'us-east-1b'], instanceFamilies: ['m7g'], instanceSizes: ['large'],
          cpuLimit: '12', consolidateAfter: '1m', ...extra,
        },
        output: (value) => value,
        plan: { strict: true },
      });
      const declaration = rendered.find((entry) => {
        const resource = entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined;
        return resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'NodePool';
      });
      return declaration?.props && typeof declaration.props === 'object' ? Reflect.get(declaration.props, 'resource') : undefined;
    };
    expect(await render({ expireAfter: '720h', disruptionBudgetNodes: '1', terminationGracePeriod: '30m' })).toMatchObject({
      spec: {
        template: { spec: { expireAfter: '720h', terminationGracePeriod: '30m' } },
        disruption: { consolidationPolicy: 'WhenEmpty', consolidateAfter: '1m', budgets: [{ nodes: '1' }] },
      },
    });
    const defaults = await render({});
    expect(defaults).toMatchObject({ spec: { template: { spec: { expireAfter: '4h' } }, disruption: { budgets: [{ nodes: '100%' }] } } });
    expect(JSON.stringify(defaults)).not.toContain('terminationGracePeriod');
  });

  test('renders karpenter-spot-pool with explicit spot-only capacityTypes and Rivet API Service with trafficDistribution PreferClose', async () => {
    const karpenterRendered = await platformComposition('karpenter-spot-pool').render({
      resourceId: 'incluster.karpenter-spot-pool',
      spec: {
        name: 'karpenter',
        namespace: 'kube-system',
        clusterName: 'example-cluster',
        interruptionQueue: 'example-karpenter',
        nodeRole: 'example-karpenter-node',
        discoveryTag: 'example-cluster',
        zones: ['us-east-1a'],
        stableTaintKey: 'archimancy.com/capacity-class',
        amiAlias: 'al2023@v20261112',
        capacityTypes: ['spot'],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const nodePoolDeclaration = karpenterRendered.find((entry) => {
      const resource = entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined;
      return resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'NodePool';
    });
    const nodePoolManifest = nodePoolDeclaration?.props && typeof nodePoolDeclaration.props === 'object'
      ? Reflect.get(nodePoolDeclaration.props, 'resource')
      : undefined;
    const nodePoolExecutionRecord = nodePoolDeclaration?.props && typeof nodePoolDeclaration.props === 'object'
      ? String(Reflect.get(nodePoolDeclaration.props, 'artifactExecutionRecord') ?? '')
      : '';
    expect(JSON.stringify(nodePoolManifest)).toContain('"key":"karpenter.sh/capacity-type","operator":"In","values":["spot"]');
    expect(JSON.stringify(nodePoolManifest)).not.toContain('"on-demand"');
    expect(JSON.stringify(nodePoolManifest)).toContain('"key":"karpenter.k8s.aws/instance-family","operator":"In","values":["r6g","r7g","r8g","m6g","m7g","m8g"]');
    expect(JSON.stringify(nodePoolManifest)).toContain('"key":"karpenter.k8s.aws/instance-size","operator":"In","values":["xlarge","2xlarge","4xlarge"]');
    expect(JSON.stringify(nodePoolManifest)).toContain('"key":"karpenter.k8s.aws/instance-memory","operator":"Gt","values":["30000"]');
    expect(JSON.stringify(nodePoolManifest)).toContain('"key":"topology.kubernetes.io/zone","operator":"In","values":["us-east-1a"]');
    expect(nodePoolExecutionRecord).toContain('"karpenter.sh/capacity-type"');
    expect(nodePoolExecutionRecord).toContain('"spot"');
    expect(nodePoolExecutionRecord).toContain('"2xlarge"');
    expect(nodePoolExecutionRecord).toContain('"karpenter.k8s.aws/instance-memory"');
    expect(nodePoolExecutionRecord).toContain('"30000"');
    expect(nodePoolExecutionRecord).not.toContain('"on-demand"');

    const nodeClassDeclaration = karpenterRendered.find((entry) => {
      const resource = entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined;
      return resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'EC2NodeClass';
    });
    const nodeClassManifest = nodeClassDeclaration?.props && typeof nodeClassDeclaration.props === 'object'
      ? Reflect.get(nodeClassDeclaration.props, 'resource')
      : undefined;
    const nodeClassExecutionRecord = nodeClassDeclaration?.props && typeof nodeClassDeclaration.props === 'object'
      ? String(Reflect.get(nodeClassDeclaration.props, 'artifactExecutionRecord') ?? '')
      : '';
    expect(nodeClassManifest).toMatchObject({
      kind: 'EC2NodeClass',
      spec: {
        kubelet: {
          maxPods: 40,
          systemReserved: { cpu: '200m', memory: '1Gi', 'ephemeral-storage': '1Gi' },
          kubeReserved: { cpu: '200m', memory: '1Gi', 'ephemeral-storage': '1Gi' },
          evictionHard: { 'memory.available': '750Mi', 'nodefs.available': '10%', 'imagefs.available': '10%' },
          evictionSoft: { 'memory.available': '1536Mi' },
          evictionSoftGracePeriod: { 'memory.available': '30s' },
          evictionMaxPodGracePeriod: 60,
        },
      },
    });
    expect(nodeClassExecutionRecord).toContain('"evictionHard"');
    expect(nodeClassExecutionRecord).toContain('"key":"maxPods","value":{"kind":"literal","value":40}');

    const defaultCapacityRendered = await platformComposition('karpenter-spot-pool').render({
      resourceId: 'incluster.karpenter-spot-pool-default',
      spec: {
        name: 'karpenter',
        namespace: 'kube-system',
        clusterName: 'example-cluster',
        interruptionQueue: 'example-karpenter',
        nodeRole: 'example-karpenter-node',
        discoveryTag: 'example-cluster',
        zones: ['us-east-1a'],
        stableTaintKey: 'archimancy.com/capacity-class',
        amiAlias: 'al2023@v20261112',
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const defaultNodePool = defaultCapacityRendered
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'NodePool');
    const defaultNodeClass = defaultCapacityRendered
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'EC2NodeClass');
    expect(JSON.stringify(defaultNodePool)).toContain('"key":"karpenter.k8s.aws/instance-family","operator":"In","values":["r6g","r7g","r8g","m6g","m7g","m8g"]');
    expect(JSON.stringify(defaultNodePool)).toContain('"key":"karpenter.k8s.aws/instance-size","operator":"In","values":["xlarge","2xlarge","4xlarge"]');
    expect(JSON.stringify(defaultNodePool)).toContain('"key":"karpenter.k8s.aws/instance-memory","operator":"Gt","values":["30000"]');
    expect(defaultNodeClass).toMatchObject({ kind: 'EC2NodeClass', spec: { kubelet: { maxPods: 40 } } });

    const rivetRendered = await platformComposition('rivet-control-plane').render({
      resourceId: 'incluster.rivet',
      spec: {
        namespace: 'platform-rivet',
        service: 'rivet',
        image: 'rivetdev/engine:latest',
        replicas: 1,
        terminationGracePeriodSeconds: 30,
        storage: { size: '10Gi', storageClass: 'gp3' },
        storeName: 'platform',
        tokenSecretName: 'rivet-token',
        credentialsPath: '/platform/rivet/token',
        namespacePools: [{ namespace: 'guestbook-staging', pools: ['actors'] }],
        tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        nodeSelector: { 'archimancy.com/stable': 'true' },
        resources: { requests: { cpu: '250m', memory: '1Gi' }, limits: { memory: '2Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const rivetApiService = rivetRendered
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => {
        if (!resource || typeof resource !== 'object' || Reflect.get(resource, 'kind') !== 'Service') return false;
        const metadata = Reflect.get(resource, 'metadata');
        return metadata && typeof metadata === 'object' && Reflect.get(metadata, 'name') === 'rivet';
      });
    expect(rivetApiService).toMatchObject({
      kind: 'Service',
      spec: {
        type: 'ClusterIP',
        trafficDistribution: 'PreferClose',
      },
    });
  });

  test('renders hatchet-workflow-engine with merged sharedEnv WAL/retention tuning and AZ nodeSelector on api and engine, plus Rivet AZ nodeSelector', async () => {
    const engineRendered = await platformComposition('hatchet-workflow-engine').render({
      resourceId: 'incluster.workflow-engine',
      spec: {
        namespace: 'platform-hatchet',
        chartVersion: '0.13.3',
        serverVersion: 'v0.94.10',
        targets: { database: 'workflow-engine-database', server: 'workflow-engine-server' },
        tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        nodeSelector: { 'archimancy.com/stable': 'true', 'topology.kubernetes.io/zone': 'us-east-1a' },
        apiResources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '512Mi' } },
        engineResources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
        sharedEnv: {
          SERVER_LIMITS_DEFAULT_TENANT_RETENTION_PERIOD: '168h',
          SERVER_FLUSH_ITEMS_THRESHOLD: '50',
          SERVER_FLUSH_PERIOD_MILLISECONDS: '100',
          SCHEDULER_CONCURRENCY_POLLING_MIN_INTERVAL: '1s',
          SCHEDULER_CONCURRENCY_POLLING_MAX_INTERVAL: '10s',
          SERVER_OPERATIONS_POLL_INTERVAL: '5',
          DATABASE_MAX_CONNS: '20',
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const helmRelease = engineRendered
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'HelmRelease');
    const readSharedConfigSha = (rendered: typeof engineRendered, target: 'api' | 'engine' = 'engine') => {
      const release = rendered
        .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
        .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'HelmRelease');
      const specObj = release && typeof release === 'object' ? Reflect.get(release, 'spec') : undefined;
      const valuesObj = specObj && typeof specObj === 'object' ? Reflect.get(specObj, 'values') : undefined;
      const targetObj = valuesObj && typeof valuesObj === 'object' ? Reflect.get(valuesObj, target) : undefined;
      const annotations = targetObj && typeof targetObj === 'object' ? Reflect.get(targetObj, 'podAnnotations') : undefined;
      return annotations && typeof annotations === 'object' ? Reflect.get(annotations, 'archimancy.com/shared-config-sha256') : undefined;
    };
    const initialSha = readSharedConfigSha(engineRendered, 'engine');
    expect(typeof initialSha).toBe('string');
    expect(String(initialSha)).toMatch(/^[0-9a-f]{64}$/u);
    expect(readSharedConfigSha(engineRendered, 'api')).toBe(initialSha);
    expect(helmRelease).toMatchObject({
      kind: 'HelmRelease',
      spec: {
        values: {
          sharedConfig: {
            env: {
              SERVER_MSGQUEUE_KIND: 'postgres',
              SERVER_LIMITS_DEFAULT_TENANT_RETENTION_PERIOD: '168h',
              SERVER_FLUSH_ITEMS_THRESHOLD: '50',
              SERVER_FLUSH_PERIOD_MILLISECONDS: '100',
              SCHEDULER_CONCURRENCY_POLLING_MIN_INTERVAL: '1s',
              SCHEDULER_CONCURRENCY_POLLING_MAX_INTERVAL: '10s',
              SERVER_OPERATIONS_POLL_INTERVAL: '5',
              DATABASE_MAX_CONNS: '20',
            },
          },
          api: {
            nodeSelector: { 'archimancy.com/stable': 'true', 'topology.kubernetes.io/zone': 'us-east-1a' },
            podAnnotations: { 'archimancy.com/shared-config-sha256': initialSha },
          },
          engine: {
            nodeSelector: { 'archimancy.com/stable': 'true', 'topology.kubernetes.io/zone': 'us-east-1a' },
            podAnnotations: { 'archimancy.com/shared-config-sha256': initialSha },
          },
        },
      },
    });
    const reorderedRendered = await platformComposition('hatchet-workflow-engine').render({
      resourceId: 'incluster.workflow-engine',
      spec: {
        namespace: 'platform-hatchet',
        chartVersion: '0.13.3',
        serverVersion: 'v0.94.10',
        targets: { database: 'workflow-engine-database', server: 'workflow-engine-server' },
        tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        nodeSelector: { 'archimancy.com/stable': 'true', 'topology.kubernetes.io/zone': 'us-east-1a' },
        apiResources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '512Mi' } },
        engineResources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
        sharedEnv: {
          DATABASE_MAX_CONNS: '20',
          SERVER_OPERATIONS_POLL_INTERVAL: '5',
          SCHEDULER_CONCURRENCY_POLLING_MAX_INTERVAL: '10s',
          SCHEDULER_CONCURRENCY_POLLING_MIN_INTERVAL: '1s',
          SERVER_FLUSH_PERIOD_MILLISECONDS: '100',
          SERVER_FLUSH_ITEMS_THRESHOLD: '50',
          SERVER_LIMITS_DEFAULT_TENANT_RETENTION_PERIOD: '168h',
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const updatedRendered = await platformComposition('hatchet-workflow-engine').render({
      resourceId: 'incluster.workflow-engine',
      spec: {
        namespace: 'platform-hatchet',
        chartVersion: '0.13.3',
        serverVersion: 'v0.94.10',
        targets: { database: 'workflow-engine-database', server: 'workflow-engine-server' },
        tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        nodeSelector: { 'archimancy.com/stable': 'true', 'topology.kubernetes.io/zone': 'us-east-1a' },
        apiResources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '512Mi' } },
        engineResources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
        sharedEnv: {
          SERVER_LIMITS_DEFAULT_TENANT_RETENTION_PERIOD: '168h',
          SERVER_FLUSH_ITEMS_THRESHOLD: '100',
          SERVER_FLUSH_PERIOD_MILLISECONDS: '250',
          SCHEDULER_CONCURRENCY_POLLING_MIN_INTERVAL: '1s',
          SCHEDULER_CONCURRENCY_POLLING_MAX_INTERVAL: '10s',
          SERVER_OPERATIONS_POLL_INTERVAL: '5',
          DATABASE_MAX_CONNS: '20',
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    expect(readSharedConfigSha(reorderedRendered, 'engine')).toBe(initialSha);
    expect(readSharedConfigSha(updatedRendered, 'engine')).not.toBe(initialSha);

    const rivetPinned = await platformComposition('rivet-control-plane').render({
      resourceId: 'incluster.rivet',
      spec: {
        namespace: 'platform-rivet',
        service: 'rivet',
        image: 'rivetdev/engine:latest',
        replicas: 1,
        terminationGracePeriodSeconds: 30,
        storage: { size: '10Gi', storageClass: 'gp3' },
        storeName: 'platform',
        tokenSecretName: 'rivet-token',
        credentialsPath: '/platform/rivet/token',
        namespacePools: [{ namespace: 'guestbook-staging', pools: ['actors'] }],
        tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        nodeSelector: { 'archimancy.com/stable': 'true', 'topology.kubernetes.io/zone': 'us-east-1a' },
        resources: { requests: { cpu: '250m', memory: '1Gi' }, limits: { memory: '2Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const rivetStatefulSet = rivetPinned
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'StatefulSet');
    expect(rivetStatefulSet).toMatchObject({
      kind: 'StatefulSet',
      spec: {
        template: {
          spec: {
            nodeSelector: {
              'archimancy.com/stable': 'true',
              'topology.kubernetes.io/zone': 'us-east-1a',
            },
          },
        },
      },
    });
  });

  test('declares a transaction-mode PgBouncer Pooler for the cluster, capped per database, on the stable nodes', async () => {
    const rendered = await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: {
        operatorNamespace: 'cnpg-system', chartVersion: '0.29.2', namespace: 'platform-postgres', cluster: 'platform',
        imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', instances: 2, storage: { size: '20Gi', storageClass: 'gp3' },
        tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        nodeSelector: { 'archimancy.com/stable': 'true' },
        pooler: { name: 'platform-pooler-rw', instances: 2, maxClientConnections: 1000, defaultPoolSize: 20, maxDbConnections: 40 },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const kindOf = (kind: string) => rendered
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === kind);
    expect(kindOf('Pooler')).toMatchObject({
      metadata: { name: 'platform-pooler-rw', namespace: 'platform-postgres' },
      spec: {
        cluster: { name: 'platform' }, type: 'rw', instances: 2,
        pgbouncer: { poolMode: 'transaction', parameters: { max_client_conn: '1000', default_pool_size: '20', max_db_connections: '40', reserve_pool_size: '0', server_idle_timeout: '60' } },
        template: { spec: { nodeSelector: { 'archimancy.com/stable': 'true' } } },
      },
    });
    const defaultPooler = kindOf('Pooler');
    expect(defaultPooler).toBeDefined();
    if (!defaultPooler) throw new Error('Expected Pooler resource.');
    expect(Reflect.get(Reflect.get(Reflect.get(defaultPooler, 'spec'), 'pgbouncer'), 'parameters')).not.toHaveProperty('reserve_pool_timeout');

    // Explicit PgBouncer tuning parameters override defaults and emit reserve_pool_timeout when set.
    const tuned = await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: {
        operatorNamespace: 'cnpg-system', chartVersion: '0.29.2', namespace: 'platform-postgres', cluster: 'platform',
        imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', instances: 2, storage: { size: '20Gi', storageClass: 'gp3' },
        tolerations: [], nodeSelector: {},
        pooler: {
          name: 'platform-pooler-rw', instances: 2, maxClientConnections: 1000, defaultPoolSize: 20, maxDbConnections: 40,
          serverIdleTimeout: 300, reservePoolSize: 5, reservePoolTimeout: 3,
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const tunedPooler = tuned
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'Pooler');
    expect(tunedPooler).toMatchObject({
      spec: {
        pgbouncer: {
          poolMode: 'transaction',
          parameters: {
            max_client_conn: '1000',
            default_pool_size: '20',
            max_db_connections: '40',
            reserve_pool_size: '5',
            reserve_pool_timeout: '3',
            server_idle_timeout: '300',
          },
        },
      },
    });

    // Zero is valid for serverIdleTimeout and reservePoolSize, while reservePoolTimeout must be positive.
    await expect(platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: {
        operatorNamespace: 'cnpg-system', chartVersion: '0.29.2', namespace: 'platform-postgres', cluster: 'platform',
        imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', instances: 2, storage: { size: '20Gi' },
        tolerations: [], nodeSelector: {},
        pooler: {
          name: 'platform-pooler-rw', instances: 2, maxClientConnections: 1000, defaultPoolSize: 20, maxDbConnections: 40,
          serverIdleTimeout: 0, reservePoolSize: 0,
        },
      },
      output: (value) => value,
      plan: { strict: true },
    })).resolves.toBeDefined();
    for (const invalidPooler of [
      { serverIdleTimeout: -1 },
      { serverIdleTimeout: 1.5 },
      { reservePoolSize: -1 },
      { reservePoolSize: 1.5 },
      { reservePoolTimeout: 0 },
      { reservePoolTimeout: -1 },
      { reservePoolTimeout: 1.5 },
    ]) {
      await expect(platformComposition('cnpg-postgres').render({
        resourceId: 'incluster.postgres',
        spec: {
          operatorNamespace: 'cnpg-system', chartVersion: '0.29.2', namespace: 'platform-postgres', cluster: 'platform',
          imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', instances: 2, storage: { size: '20Gi' },
          tolerations: [], nodeSelector: {},
          pooler: {
            name: 'platform-pooler-rw', instances: 2, maxClientConnections: 1000, defaultPoolSize: 20, maxDbConnections: 40,
            ...invalidPooler,
          },
        },
        output: (value) => value,
        plan: { strict: true },
      })).rejects.toThrow(/spec is invalid/u);
    }
    // No pooler is declared unless the plan asks for one.
    const without = await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: { operatorNamespace: 'cnpg-system', chartVersion: '0.29.2', namespace: 'platform-postgres', cluster: 'platform',
        imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', instances: 2, storage: { size: '20Gi' }, tolerations: [], nodeSelector: {} },
      output: (value) => value, plan: { strict: true },
    });
    expect(without.some((entry) => entry.props && typeof entry.props === 'object' && Reflect.get(Reflect.get(entry.props, 'resource') ?? {}, 'kind') === 'Pooler')).toBe(false);
  });

  test('takes base backups as CSI volume snapshots on their own schedule while WAL archiving stays on the object store', async () => {
    const spec = {
      operatorNamespace: 'cnpg-system', chartVersion: '0.29.2', namespace: 'platform-postgres', cluster: 'platform',
      imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', instances: 2, storage: { size: '20Gi' }, tolerations: [], nodeSelector: {},
    };
    const backup = { destinationPath: 's3://example-backups/postgres/platform', endpointURL: 'https://s3.us-east-1.amazonaws.com', serverName: 'platform-g1', schedule: '0 0 3 * * *', retention: '30d' };
    const render = async (withSnapshots: boolean) => (await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: { ...spec, backup: { ...backup, ...(withSnapshots ? { volumeSnapshots: { className: 'platform-ebs', schedule: '0 0 1 * * *', keep: 7 } } : {}) } },
      output: (value) => value, plan: { strict: true },
    })).map((entry) => (entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined));
    const all = (resources: readonly unknown[], kind: string) => resources.filter((resource): resource is object => typeof resource === 'object' && resource !== null).filter((resource) => Reflect.get(resource, 'kind') === kind);
    const snapshots = await render(true);
    expect(all(snapshots, 'Cluster')[0]).toMatchObject({ spec: { backup: {
      barmanObjectStore: {
        destinationPath: backup.destinationPath,
        wal: { compression: 'gzip', maxParallel: 4 },
        data: { compression: 'gzip', immediateCheckpoint: true },
      },
      volumeSnapshot: { className: 'platform-ebs', snapshotOwnerReference: 'backup', online: true },
    } } });
    expect(all(snapshots, 'VolumeSnapshotClass')).toMatchObject([{ apiVersion: 'snapshot.storage.k8s.io/v1', metadata: { name: 'platform-ebs' }, driver: 'ebs.csi.aws.com', deletionPolicy: 'Delete' }]);
    // Retention: a CronJob that may only list and delete this namespace's Backups keeps the newest `keep` completed snapshots.
    expect(all(snapshots, 'Role')).toMatchObject([{ metadata: { name: 'platform-snapshot-prune', namespace: 'platform-postgres' }, rules: [{ apiGroups: ['postgresql.cnpg.io'], resources: ['backups'], verbs: ['get', 'list', 'delete'] }] }]);
    // typecast: rendered CronJob manifest shape for the retention assertions.
    const prune = all(snapshots, 'CronJob')[0] as { spec: { jobTemplate: { spec: { template: { spec: { serviceAccountName: string; containers: { image: string; env: { name: string; value: string }[]; command: string[] }[] } } } } } };
    const [container] = prune.spec.jobTemplate.spec.template.spec.containers;
    expect(container).toBeDefined();
    if (!container) throw new Error('The prune CronJob declares no container.');
    expect(prune.spec.jobTemplate.spec.template.spec.serviceAccountName).toBe('platform-snapshot-prune');
    // Framework-owned official images, both pinned by multi-arch index digest; kubectl is mounted as an image volume.
    expect(container.image).toMatch(/^docker\.io\/library\/busybox:[\d.]+@sha256:[a-f0-9]{64}$/u);
    // typecast: the pod spec's image volume, which the typed CronJob shape above leaves out.
    const podSpec = prune.spec.jobTemplate.spec.template.spec as unknown as { volumes: { name: string; image?: { reference: string } }[] };
    expect(podSpec.volumes.find(({ name }) => name === 'kubectl')?.image?.reference).toMatch(/^registry\.k8s\.io\/kubectl:v[\d.]+@sha256:[a-f0-9]{64}$/u);
    expect(container.env).toEqual(expect.arrayContaining([{ name: 'KEEP', value: '7' }, { name: 'CLUSTER', value: 'platform' }, { name: 'NAMESPACE', value: 'platform-postgres' }]));
    // Only completed snapshot Backups are listed (oldest first), and with KEEP or fewer of them nothing is deleted.
    const script = container.command.join(' ');
    expect(script).toContain('--sort-by=.metadata.creationTimestamp');
    expect(script).toMatch(/if \[ "\$count" -le "\$KEEP" \]; then .*exit 0; fi/su);
    expect(script.indexOf('exit 0')).toBeLessThan(script.indexOf('xargs'));
    expect(script).toMatch(/eq \.spec\.method "volumeSnapshot".*eq \.status\.phase "completed"/u);
    expect(script).toMatch(/head -n "\$\(\(count - KEEP\)\)".*xargs \/kubectl\/bin\/kubectl delete backups/su);
    const schedules = all(snapshots, 'ScheduledBackup').map((resource) => Reflect.get(resource, 'spec'));
    expect(schedules).toMatchObject([{ method: 'barmanObjectStore', schedule: '0 0 3 * * *' }, { method: 'volumeSnapshot', schedule: '0 0 1 * * *' }]);
    // Without the option nothing about snapshots is declared.
    const plain = await render(false);
    expect(all(plain, 'VolumeSnapshotClass')).toEqual([]);
    expect(all(plain, 'ScheduledBackup')).toHaveLength(1);
    expect(all(plain, 'CronJob')).toEqual([]);
    expect(JSON.stringify(all(plain, 'Cluster'))).not.toContain('volumeSnapshot');
    // Default compression stays gzip when omitted.
    expect(all(plain, 'Cluster')[0]).toMatchObject({ spec: { backup: {
      barmanObjectStore: {
        wal: { compression: 'gzip', maxParallel: 4 },
        data: { compression: 'gzip', immediateCheckpoint: true },
      },
    } } });
    // Explicit zstd compression projects into data, wal, and externalClusters restore config.
    const zstd = (await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: {
        ...spec,
        backup: {
          ...backup,
          serverName: 'platform-g2',
          restoreFromServerName: 'platform-g1',
          dataCompression: 'zstd',
          walCompression: 'zstd',
        },
      },
      output: (value) => value, plan: { strict: true },
    })).map((entry) => (entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined));
    expect(all(zstd, 'Cluster')[0]).toMatchObject({ spec: {
      backup: {
        barmanObjectStore: {
          wal: { compression: 'zstd', maxParallel: 4 },
          data: { compression: 'zstd', immediateCheckpoint: true },
        },
      },
      externalClusters: [{
        name: 'platform-g1',
        barmanObjectStore: {
          wal: { compression: 'zstd', maxParallel: 4 },
        },
      }],
    } });
    // Invalid compression algorithms fail ArkType spec validation cleanly.
    await expect(platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: { ...spec, backup: { ...backup, dataCompression: 'lz4' } },
      output: (value) => value, plan: { strict: true },
    })).rejects.toThrow(/dataCompression/u);
    await expect(platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: { ...spec, backup: { ...backup, walCompression: 'snappy' } },
      output: (value) => value, plan: { strict: true },
    })).rejects.toThrow(/walCompression/u);
  });

  test('scales CNPG max_wal_size/min_wal_size cleanly with volume size and renders soft primary-AZ nodeAffinity for unpinned single-replica Rivet', async () => {
    const rendered100Gi = await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: {
        operatorNamespace: 'cnpg-system',
        chartVersion: '0.29.2',
        namespace: 'platform-postgres',
        cluster: 'platform',
        imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
        instances: 2,
        storage: { size: '100Gi', storageClass: 'gp3' },
        resources: { requests: { cpu: '250m', memory: '1Gi' }, limits: { memory: '2Gi' } },
        tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        nodeSelector: { 'archimancy.com/stable': 'true' },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const cluster100Gi = rendered100Gi
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'Cluster');
    expect(cluster100Gi).toMatchObject({
      spec: {
        instances: 2,
        // Each instance requests what it uses, so it is never packed best-effort onto a full node.
        resources: { requests: { cpu: '250m', memory: '1Gi' }, limits: { memory: '2Gi' } },
        postgresql: {
          parameters: {
            wal_compression: 'zstd',
            checkpoint_timeout: '30min',
            checkpoint_completion_target: '0.9',
            max_wal_size: '4GB',
            min_wal_size: '1GB',
            shared_buffers: '256MB',
            effective_cache_size: '1024MB',
            work_mem: '4MB',
            maintenance_work_mem: '64MB',
            autovacuum_work_mem: '64MB',
            random_page_cost: '1.1',
          },
        },
        affinity: {
          enablePodAntiAffinity: true,
        },
      },
    });

    const rendered1Ti = await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: {
        operatorNamespace: 'cnpg-system',
        chartVersion: '0.29.2',
        namespace: 'platform-postgres',
        cluster: 'platform',
        imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
        instances: 2,
        storage: { size: '1Ti', storageClass: 'gp3' },
        tolerations: [],
        nodeSelector: {},
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const cluster1Ti = rendered1Ti
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'Cluster');
    expect(cluster1Ti).toMatchObject({
      spec: {
        postgresql: {
          parameters: {
            max_wal_size: '8GB',
            min_wal_size: '1GB',
            random_page_cost: '1.1',
          },
        },
      },
    });

    const rendered4GiDefault = await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: {
        operatorNamespace: 'cnpg-system',
        chartVersion: '0.29.2',
        namespace: 'platform-postgres',
        cluster: 'platform',
        imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
        instances: 2,
        storage: { size: '100Gi', storageClass: 'gp3' },
        resources: { requests: { cpu: '500m', memory: '2Gi' }, limits: { memory: '4Gi' } },
        tolerations: [],
        nodeSelector: {},
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const cluster4GiDefault = rendered4GiDefault
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'Cluster');
    expect(cluster4GiDefault).toMatchObject({
      spec: {
        postgresql: {
          parameters: {
            shared_buffers: '1GB',
            effective_cache_size: '3GB',
            work_mem: '16MB',
            maintenance_work_mem: '128MB',
            autovacuum_work_mem: '64MB',
            random_page_cost: '1.1',
          },
        },
      },
    });

    const rendered4Gi = await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: {
        operatorNamespace: 'cnpg-system',
        chartVersion: '0.29.2',
        namespace: 'platform-postgres',
        cluster: 'platform',
        imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
        instances: 2,
        storage: { size: '100Gi', storageClass: 'gp3' },
        resources: { requests: { cpu: '500m', memory: '2Gi' }, limits: { memory: '4Gi' } },
        parameters: { work_mem: '24MB' },
        tolerations: [],
        nodeSelector: {},
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const cluster4Gi = rendered4Gi
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'Cluster');
    expect(cluster4Gi).toMatchObject({
      spec: {
        postgresql: {
          parameters: {
            shared_buffers: '1GB',
            effective_cache_size: '3GB',
            work_mem: '24MB',
            random_page_cost: '1.1',
          },
        },
      },
    });

    const rivetPreferred = await platformComposition('rivet-control-plane').render({
      resourceId: 'incluster.rivet',
      spec: {
        namespace: 'platform-rivet',
        service: 'rivet',
        image: 'rivetdev/engine:latest',
        replicas: 1,
        terminationGracePeriodSeconds: 30,
        storage: { size: '10Gi', storageClass: 'gp3' },
        storeName: 'platform',
        tokenSecretName: 'rivet-token',
        credentialsPath: '/platform/rivet/token',
        namespacePools: [{ namespace: 'guestbook-staging', pools: ['actors'] }],
        tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        nodeSelector: { 'archimancy.com/stable': 'true' },
        preferredAvailabilityZone: 'us-east-1a',
        resources: { requests: { cpu: '250m', memory: '1Gi' }, limits: { memory: '2Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const rivetStatefulSetPreferred = rivetPreferred
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'StatefulSet');
    expect(rivetStatefulSetPreferred).toMatchObject({
      kind: 'StatefulSet',
      spec: {
        template: {
          spec: {
            nodeSelector: { 'archimancy.com/stable': 'true' },
            affinity: {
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
            },
          },
        },
      },
    });
    // The immutable configure Job must not gain nodeAffinity mutations on existing clusters.
    const rivetConfigureJob = rivetPreferred
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'Job');
    const jobSpec = rivetConfigureJob && typeof rivetConfigureJob === 'object' ? Reflect.get(rivetConfigureJob, 'spec') : undefined;
    const jobTemplate = jobSpec && typeof jobSpec === 'object' ? Reflect.get(jobSpec, 'template') : undefined;
    const jobPodSpec = jobTemplate && typeof jobTemplate === 'object' ? Reflect.get(jobTemplate, 'spec') : undefined;
    expect(jobPodSpec && typeof jobPodSpec === 'object' ? Reflect.get(jobPodSpec, 'affinity') : undefined).toBeUndefined();
  });

  test('enables Karpenter SpotToSpotConsolidation=true with overridable policy/kubelet, renders metrics-server, and adds CNPG primary anti-affinity', async () => {
    const requireComposition = (name: string) => {
      const entry = applicationTypeKroPlatformCompositions[name];
      if (!entry) throw new Error(`Missing platform composition ${name}`);
      return entry;
    };
    const karpenterDefault = await requireComposition('karpenter-spot-pool').render({
      resourceId: 'incluster.karpenter-spot-pool-defaults',
      spec: {
        name: 'karpenter',
        namespace: 'kube-system',
        clusterName: 'example-cluster',
        interruptionQueue: 'example-karpenter',
        nodeRole: 'example-karpenter-node',
        discoveryTag: 'example-cluster',
        zones: ['us-east-1a'],
        stableTaintKey: 'archimancy.com/capacity-class',
        amiAlias: 'al2023@v20261112',
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const controllerRelease = karpenterDefault
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => {
        if (!resource || typeof resource !== 'object' || Reflect.get(resource, 'kind') !== 'HelmRelease') return false;
        const metadata = Reflect.get(resource, 'metadata');
        return metadata && typeof metadata === 'object' && Reflect.get(metadata, 'name') === 'karpenter';
      });
    expect(controllerRelease).toMatchObject({
      kind: 'HelmRelease',
      spec: {
        values: {
          settings: {
            featureGates: {
              spotToSpotConsolidation: true,
            },
          },
        },
      },
    });

    const defaultNodePool = karpenterDefault
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'NodePool');
    expect(defaultNodePool).toMatchObject({
      kind: 'NodePool',
      spec: { disruption: { consolidationPolicy: 'WhenEmpty', consolidateAfter: '5m' } },
    });

    const defaultNodeClass = karpenterDefault
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'EC2NodeClass');
    expect(defaultNodeClass).toMatchObject({
      kind: 'EC2NodeClass',
      spec: {
        blockDeviceMappings: [
          {
            deviceName: '/dev/xvda',
            ebs: {
              volumeSize: '40Gi',
              volumeType: 'gp3',
              encrypted: true,
              deleteOnTermination: true,
            },
          },
        ],
        kubelet: {
          imageGCHighThresholdPercent: 75,
          imageGCLowThresholdPercent: 60,
        },
      },
    });

    const karpenterOverridden = await requireComposition('karpenter-spot-pool').render({
      resourceId: 'incluster.karpenter-spot-pool-override',
      spec: {
        name: 'karpenter',
        namespace: 'kube-system',
        clusterName: 'example-cluster',
        interruptionQueue: 'example-karpenter',
        nodeRole: 'example-karpenter-node',
        discoveryTag: 'example-cluster',
        zones: ['us-east-1a', 'us-east-1b'],
        stableTaintKey: 'archimancy.com/capacity-class',
        amiAlias: 'al2023@v20261112',
        spotInstanceFamilies: ['r8g'],
        spotInstanceSizes: ['2xlarge'],
        spotMinMemoryMiB: 60000,
        spotToSpotConsolidation: false,
        consolidationPolicy: 'WhenEmptyOrUnderutilized',
        consolidateAfter: '10m',
        rootVolumeSizeGiB: 60,
        kubelet: {
          maxPods: 32,
          evictionHard: { 'memory.available': '1Gi' },
          imageGCHighThresholdPercent: 70,
          imageGCLowThresholdPercent: 50,
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const overriddenNodePool = karpenterOverridden
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'NodePool');
    const overriddenNodeClass = karpenterOverridden
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'EC2NodeClass');
    expect(JSON.stringify(overriddenNodePool)).toContain('"key":"karpenter.k8s.aws/instance-family","operator":"In","values":["r8g"]');
    expect(JSON.stringify(overriddenNodePool)).toContain('"key":"karpenter.k8s.aws/instance-memory","operator":"Gt","values":["60000"]');
    expect(overriddenNodePool).toMatchObject({
      spec: { disruption: { consolidationPolicy: 'WhenEmptyOrUnderutilized', consolidateAfter: '10m' } },
    });
    expect(overriddenNodeClass).toMatchObject({
      spec: {
        blockDeviceMappings: [
          {
            deviceName: '/dev/xvda',
            ebs: {
              volumeSize: '60Gi',
              volumeType: 'gp3',
              encrypted: true,
              deleteOnTermination: true,
            },
          },
        ],
        kubelet: {
          maxPods: 32,
          evictionHard: { 'memory.available': '1Gi' },
          imageGCHighThresholdPercent: 70,
          imageGCLowThresholdPercent: 50,
        },
      },
    });

    const metricsServerRendered = await requireComposition('metrics-server').render({
      resourceId: 'incluster.metrics-server',
      spec: {
        namespace: 'kube-system',
        chartVersion: '3.13.0',
        tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/stable': 'true' },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const metricsRelease = metricsServerRendered
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'HelmRelease');
    expect(metricsRelease).toMatchObject({
      kind: 'HelmRelease',
      metadata: { name: 'metrics-server', namespace: 'kube-system' },
      spec: {
        chart: { spec: { chart: 'metrics-server', version: '3.13.0' } },
        values: {
          args: ['--kubelet-preferred-address-types=InternalIP'],
          resources: { requests: { cpu: '25m', memory: '64Mi' }, limits: { memory: '256Mi' } },
        },
      },
    });

    const hatchetAntiAffinity = await requireComposition('hatchet-workflow-engine').render({
      resourceId: 'incluster.workflow-engine-cost',
      spec: {
        namespace: 'platform-hatchet',
        chartVersion: '0.13.3',
        serverVersion: 'v0.94.10',
        targets: { database: 'workflow-engine-database', server: 'workflow-engine-server' },
        tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
        nodeSelector: { 'kubernetes.io/os': 'linux' },
        preferredAvailabilityZone: 'us-east-1a',
        avoidPostgresPrimary: true,
        apiResources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '512Mi' } },
        engineResources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    // typecast: rendered HelmRelease manifest shape for scheduling assertion.
    const hatchetRelease = hatchetAntiAffinity
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'HelmRelease') as {
      spec?: {
        values?: {
          api?: { nodeSelector?: Record<string, unknown>; affinity?: { nodeAffinity?: { preferredDuringSchedulingIgnoredDuringExecution?: unknown[] }; podAntiAffinity?: unknown } };
          engine?: { nodeSelector?: Record<string, unknown>; affinity?: { nodeAffinity?: { preferredDuringSchedulingIgnoredDuringExecution?: unknown[] }; podAntiAffinity?: unknown } };
        };
      };
    } | undefined;
    expect(JSON.stringify(hatchetRelease)).toContain('"cnpg.io/instanceRole"');
    expect(JSON.stringify(hatchetRelease)).not.toContain('requiredDuringSchedulingIgnoredDuringExecution');
    for (const component of [hatchetRelease?.spec?.values?.api, hatchetRelease?.spec?.values?.engine]) {
      // Dropped placement keys are explicitly nulled so RFC 7396 merge-patch prunes stale HelmRelease keys.
      expect(component?.nodeSelector).toEqual({
        'kubernetes.io/os': 'linux',
        'archimancy.com/capacity-class': null,
        'karpenter.sh/nodepool': null,
        'topology.kubernetes.io/zone': null,
      });
      expect(component?.affinity?.nodeAffinity?.preferredDuringSchedulingIgnoredDuringExecution).toEqual([
        {
          weight: 100,
          preference: {
            matchExpressions: [
              { key: 'topology.kubernetes.io/zone', operator: 'In', values: ['us-east-1a'] },
            ],
          },
        },
      ]);
    }

    const rivetAntiAffinity = await requireComposition('rivet-control-plane').render({
      resourceId: 'incluster.rivet-cost',
      spec: {
        namespace: 'platform-rivet',
        service: 'rivet',
        image: 'rivetdev/engine:latest',
        replicas: 1,
        terminationGracePeriodSeconds: 30,
        storage: { size: '10Gi', storageClass: 'gp3' },
        storeName: 'platform',
        tokenSecretName: 'rivet-token',
        credentialsPath: '/platform/rivet/token',
        namespacePools: [{ namespace: 'guestbook-staging', pools: ['actors'] }],
        tolerations: [],
        nodeSelector: { 'kubernetes.io/os': 'linux', 'topology.kubernetes.io/zone': 'us-east-1a' },
        avoidPostgresPrimary: true,
        resources: { requests: { cpu: '250m', memory: '512Mi' }, limits: { memory: '2Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const rivetSts = rivetAntiAffinity
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'StatefulSet');
    expect(JSON.stringify(rivetSts)).toContain('"cnpg.io/instanceRole"');
  });

  test('RFC 7396 JSON Merge Patch actually removes dropped nodeSelector keys from previously applied HelmRelease objects', async () => {
    const requireComposition = (name: string) => {
      const entry = applicationTypeKroPlatformCompositions[name];
      if (!entry) throw new Error(`Missing platform composition ${name}`);
      return entry;
    };
    const isPlainObject = (value: unknown): value is Record<string, unknown> =>
      value !== null && typeof value === 'object' && !Array.isArray(value);
    // Exact RFC 7396 JSON Merge Patch semantics used by Kubernetes `application/merge-patch+json`.
    const applyJsonMergePatch = (target: unknown, patch: unknown): unknown => {
      if (!isPlainObject(patch)) {
        return patch;
      }
      const base: Record<string, unknown> = isPlainObject(target) ? { ...target } : {};
      for (const [key, value] of Object.entries(patch)) {
        if (value === null) {
          delete base[key];
        } else {
          base[key] = applyJsonMergePatch(base[key], value);
        }
      }
      return base;
    };

    // Simulate a live previously-applied HelmRelease that still has stale hard placement keys in etcd.
    const previouslyAppliedHelmRelease = {
      apiVersion: 'helm.toolkit.fluxcd.io/v2',
      kind: 'HelmRelease',
      metadata: { name: 'hatchet', namespace: 'platform-hatchet' },
      spec: {
        values: {
          api: {
            nodeSelector: {
              'kubernetes.io/os': 'linux',
              'archimancy.com/capacity-class': 'stable',
              'topology.kubernetes.io/zone': 'us-east-1a',
            },
          },
          engine: {
            nodeSelector: {
              'kubernetes.io/os': 'linux',
              'archimancy.com/capacity-class': 'stable',
              'topology.kubernetes.io/zone': 'us-east-1a',
            },
          },
        },
      },
    };

    const rendered = await requireComposition('hatchet-workflow-engine').render({
      resourceId: 'incluster.workflow-engine',
      spec: {
        namespace: 'platform-hatchet',
        chartVersion: '0.13.3',
        serverVersion: 'v0.94.10',
        targets: { database: 'workflow-engine-database', server: 'workflow-engine-server' },
        tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
        nodeSelector: { 'kubernetes.io/os': 'linux' },
        preferredAvailabilityZone: 'us-east-1a',
        avoidPostgresPrimary: true,
        apiResources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '512Mi' } },
        engineResources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const renderedHelmRelease = rendered
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'HelmRelease');
    expect(renderedHelmRelease).toBeDefined();

    // typecast: RFC 7396 merge-patched HelmRelease manifest shape for applied-object assertions.
    const applied = applyJsonMergePatch(previouslyAppliedHelmRelease, renderedHelmRelease) as {
      spec: {
        values: {
          api: { nodeSelector: Record<string, unknown>; affinity?: { nodeAffinity?: { preferredDuringSchedulingIgnoredDuringExecution?: unknown[] } } };
          engine: { nodeSelector: Record<string, unknown>; affinity?: { nodeAffinity?: { preferredDuringSchedulingIgnoredDuringExecution?: unknown[] } } };
        };
      };
    };

    for (const component of [applied.spec.values.api, applied.spec.values.engine]) {
      expect(Object.hasOwn(component.nodeSelector, 'archimancy.com/capacity-class')).toBe(false);
      expect(Object.hasOwn(component.nodeSelector, 'topology.kubernetes.io/zone')).toBe(false);
      expect(component.nodeSelector).toEqual({ 'kubernetes.io/os': 'linux' });
      expect(component.affinity?.nodeAffinity?.preferredDuringSchedulingIgnoredDuringExecution).toEqual([
        {
          weight: 100,
          preference: {
            matchExpressions: [
              { key: 'topology.kubernetes.io/zone', operator: 'In', values: ['us-east-1a'] },
            ],
          },
        },
      ]);
    }
  });
  test('renders EnvoyProxy with default replicas 2 and honors explicit replicas and container resources', async () => {
    const baseSpec = {
      namespace: 'envoy-gateway-system',
      version: 'v1.10.0',
      tolerations: [],
      nodeSelector: {},
      gatewayClassName: 'platform',
      routeNamespaceLabel: 'archimancy.com/gateway',
      routeHostnames: {
        productLabel: 'archimancy.com/product',
        environmentLabel: 'archimancy.com/environment',
        environments: [{ name: 'staging', zone: 'staging.example.com', gateway: 'internal' }],
      },
      gateways: [{
        name: 'internal',
        listener: { name: 'http', protocol: 'HTTP', port: 80 },
        certificates: [],
      }],
    };
    const renderProxy = async (extra: Record<string, unknown>) => {
      const rendered = await platformComposition('envoy-gateway').render({
        resourceId: 'incluster.envoy-gateway',
        spec: { ...baseSpec, ...extra },
        output: (value) => value,
        plan: { strict: true },
      });
      // typecast: rendered EnvoyProxy manifest shape is inspected structurally in assertions below.
      return rendered
        .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
        .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'EnvoyProxy') as unknown as {
        spec: { provider: { kubernetes: { envoyDeployment: Record<string, unknown> } } };
      };
    };

    const defaultProxy = await renderProxy({});
    expect(defaultProxy.spec.provider.kubernetes.envoyDeployment).toMatchObject({ replicas: 2 });
    expect(defaultProxy.spec.provider.kubernetes.envoyDeployment).not.toHaveProperty('container');

    const sizedProxy = await renderProxy({
      replicas: 1,
      resources: { requests: { cpu: '25m', memory: '128Mi' }, limits: { memory: '512Mi' } },
    });
    expect(sizedProxy.spec.provider.kubernetes.envoyDeployment).toMatchObject({
      replicas: 1,
      container: {
        resources: { requests: { cpu: '25m', memory: '128Mi' }, limits: { memory: '512Mi' } },
      },
    });
  });

  test('renders ParameterStore SecretStore, SSM roleSecrets, and SSM SecureString tenant setup script', async () => {
    const stores = await platformComposition('platform-secret-stores').render({
      resourceId: 'incluster.platform-secret-stores',
      spec: {
        region: 'us-east-1',
        stores: [{ namespace: 'platform-postgres', storeName: 'retained-ssm', roleArn: 'output://secrets.reader.postgres/roleArn', service: 'ParameterStore' }],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const storeResource = stores
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'SecretStore');
    expect(storeResource).toMatchObject({
      metadata: { name: 'retained-ssm', namespace: 'platform-postgres' },
      spec: { provider: { aws: { service: 'ParameterStore', region: 'us-east-1' } } },
    });

    const pg = await platformComposition('cnpg-postgres').render({
      resourceId: 'incluster.postgres',
      spec: {
        operatorNamespace: 'cnpg-system',
        chartVersion: '0.29.2',
        namespace: 'platform-postgres',
        cluster: 'platform',
        imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
        instances: 1,
        storage: { size: '20Gi', storageClass: 'gp3' },
        tolerations: [],
        nodeSelector: {},
        storeName: 'retained',
        ssmStoreName: 'retained-ssm',
        roleSecrets: [{ name: 'alpha-staging-runtime', remoteKey: '/alpha/staging/postgres/roles/runtime', store: 'ssm-parameter-store' }],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const roleExternalSecret = pg
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'ExternalSecret');
    expect(roleExternalSecret).toMatchObject({
      metadata: { name: 'alpha-staging-runtime', namespace: 'platform-postgres' },
      spec: { secretStoreRef: { kind: 'SecretStore', name: 'retained-ssm' } },
    });

    const tenants = await postgresTenantDatabasesComposition.render({
      resourceId: 'incluster.postgres-tenants',
      spec: {
        namespace: 'platform-postgres',
        serviceAccount: 'tenant-setup',
        superuserSecret: 'platform-superuser',
        host: 'platform-rw.platform-postgres.svc.cluster.local',
        port: 5432,
        region: 'us-east-1',
        images: { postgres: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCli: 'public.ecr.aws/aws-cli/aws-cli:2.28.0' },
        tolerations: [],
        nodeSelector: {},
        databases: [{
          product: 'alpha',
          environment: 'staging',
          id: 'kratos',
          application: 'alpha',
          database: 'alpha_staging_kratos',
          secretName: '/alpha/staging/postgres/installations/kratos',
          runtimeRole: 'archimancy_i_alpha_kratos',
          secretStore: 'ssm-parameter-store',
          encryptionKeyArn: 'output://retained.encryption-key/keyArn',
          script: 'SELECT 1;',
        }],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    // typecast: rendered Kubernetes Job manifest shape is inspected structurally in assertions below.
    const setupJob = tenants
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'Job') as unknown as {
      spec: { template: { spec: { initContainers: Array<{ command: string[]; env: Array<{ name: string; value: string }> }> } } };
    };
    const [initContainer] = setupJob.spec.template.spec.initContainers;
    expect(initContainer?.command.join(' ')).toContain('aws ssm put-parameter --name "$SECRET_NAME" --type SecureString --tier Standard');
    expect(initContainer?.command.join(' ')).not.toContain('create-secret');
    expect(initContainer?.env).toContainEqual({ name: 'KMS_KEY', value: 'output://retained.encryption-key/keyArn' });
  });

  test('renders aws-load-balancer-controller with createIngressClassResource gated by albIngress', async () => {
    const renderValues = async (extra: Record<string, unknown>) => {
      const rendered = await platformComposition('aws-load-balancer-controller').render({
        resourceId: 'incluster.gateway.internal.lb-controller',
        spec: {
          namespace: 'aws-load-balancer-controller',
          serviceAccount: 'aws-load-balancer-controller',
          chartVersion: '3.7.0',
          region: 'us-east-1',
          tolerations: [],
          nodeSelector: { 'kubernetes.io/os': 'linux' },
          clusterName: 'output://cluster/clusterName',
          vpcId: 'output://foundation.network/vpcId',
          binding: {
            name: 'internal-gateway',
            namespace: 'platform-gateway',
            serviceName: 'envoy-example-internal',
            servicePort: 443,
            targetGroupArn: 'output://gateway.internal.lb.target-group/targetGroupArn',
          },
          ...extra,
        },
        output: (value) => value,
        plan: { strict: true },
      });
      // typecast: HelmRelease manifest shape is inspected structurally in assertions below.
      const release = rendered
        .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
        .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'HelmRelease') as unknown as {
        spec: { values: Record<string, unknown> };
      };
      return release.spec.values;
    };

    expect(await renderValues({})).toMatchObject({
      enableServiceMutatorWebhook: false,
      createIngressClassResource: false,
    });
    expect(await renderValues({ albIngress: false })).toMatchObject({
      enableServiceMutatorWebhook: false,
      createIngressClassResource: false,
    });
    expect(await renderValues({ albIngress: true })).toMatchObject({
      enableServiceMutatorWebhook: false,
      createIngressClassResource: true,
    });
  });

  test('external-dns-route53 renders gateway-tlsroute source and extraDnsZones filters cleanly', async () => {
    const rendered = await platformComposition('external-dns-route53').render({
      resourceId: 'incluster.external-dns',
      spec: {
        namespace: 'external-dns',
        serviceAccount: 'external-dns',
        chartVersion: '1.15.0',
        region: 'us-east-1',
        tolerations: [],
        nodeSelector: { 'kubernetes.io/os': 'linux' },
        policy: 'sync',
        txtOwnerId: 'example-cluster',
        recordTypes: ['A', 'AAAA', 'CNAME', 'TXT'],
        sources: ['gateway-httproute', 'gateway-tlsroute', 'service'],
        zones: [
          { name: 'staging.example.test', hostedZoneId: 'output://retained.zone.staging.public/hostedZoneId' },
          { name: 'edge.example.org', hostedZoneId: 'output://external.zone.edge.example.org/hostedZoneId' },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    // typecast: HelmRelease manifest shape is inspected structurally in assertions below.
    const release = rendered
      .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'HelmRelease') as unknown as {
      spec: { values: { sources: string[]; domainFilters: string[]; extraArgs: Record<string, unknown> } };
    };
    expect(release.spec.values.sources).toEqual(['gateway-httproute', 'gateway-tlsroute', 'service']);
    expect(release.spec.values.domainFilters).toEqual(['staging.example.test', 'edge.example.org']);
    expect(release.spec.values.extraArgs['zone-id-filter']).toEqual([
      'output://retained.zone.staging.public/hostedZoneId',
      'output://external.zone.edge.example.org/hostedZoneId',
    ]);
  });

  test('karpenter-spot-pool emits optional kubelet registryPullQPS and registryBurst on AL2023 and rejects invalid or non-AL2023 configs', async () => {
    const baseSpec = {
      name: 'karpenter',
      namespace: 'kube-system',
      clusterName: 'example-cluster',
      interruptionQueue: 'example-karpenter',
      nodeRole: 'example-karpenter-node',
      discoveryTag: 'example-cluster',
      zones: ['us-east-1a'],
      stableTaintKey: 'archimancy.com/capacity-class',
      amiAlias: 'al2023@v20261112',
    };

    const renderNodeClassKubelet = async (specOverrides: Record<string, unknown>) => {
      const rendered = await platformComposition('karpenter-spot-pool').render({
        resourceId: 'incluster.karpenter-spot-pool-registry-limits',
        spec: { ...baseSpec, ...specOverrides },
        output: (value) => value,
        plan: { strict: true },
      });
      const nodeClass = rendered
        .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
        .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === 'EC2NodeClass');
      const spec = nodeClass && typeof nodeClass === 'object' ? Reflect.get(nodeClass, 'spec') : undefined;
      return spec && typeof spec === 'object' ? Reflect.get(spec, 'kubelet') : undefined;
    };

    const defaultKubelet = await renderNodeClassKubelet({});
    expect(defaultKubelet).not.toHaveProperty('registryPullQPS');
    expect(defaultKubelet).not.toHaveProperty('registryBurst');

    const withBoth = await renderNodeClassKubelet({
      kubelet: { registryPullQPS: 20, registryBurst: 40 },
    });
    expect(withBoth).toMatchObject({ registryPullQPS: 20, registryBurst: 40 });

    const withQpsOnly = await renderNodeClassKubelet({
      kubelet: { registryPullQPS: 10 },
    });
    expect(withQpsOnly).toMatchObject({ registryPullQPS: 10 });
    expect(withQpsOnly).not.toHaveProperty('registryBurst');

    await expect(renderNodeClassKubelet({ kubelet: { registryPullQPS: 0 } })).rejects.toThrow(/spec is invalid/u);
    await expect(renderNodeClassKubelet({ kubelet: { registryPullQPS: -5 } })).rejects.toThrow(/spec is invalid/u);
    await expect(renderNodeClassKubelet({ kubelet: { registryPullQPS: 2.5 } })).rejects.toThrow(/spec is invalid/u);
    await expect(renderNodeClassKubelet({ kubelet: { registryBurst: 0 } })).rejects.toThrow(/spec is invalid/u);
    await expect(renderNodeClassKubelet({ kubelet: { registryPullQPS: 15 } })).rejects.toThrow(/registryBurst \(10, kubelet default\).*registryPullQPS \(15\)/u);
    await expect(renderNodeClassKubelet({ kubelet: { registryBurst: 4 } })).rejects.toThrow(/registryBurst \(4\).*registryPullQPS \(5, kubelet default\)/u);
    await expect(renderNodeClassKubelet({ kubelet: { registryPullQPS: 20, registryBurst: 10 } })).rejects.toThrow(/registryBurst \(10\).*registryPullQPS \(20\)/u);
    await expect(renderNodeClassKubelet({ amiAlias: 'bottlerocket@v20261112', kubelet: { registryPullQPS: 10 } })).rejects.toThrow(/require an al2023@ AMI alias/u);
    await expect(renderNodeClassKubelet({ amiAlias: 'bottlerocket@v20261112', kubelet: { registryBurst: 40 } })).rejects.toThrow(/require an al2023@ AMI alias/u);
  });

  test('renders dedicated per-gateway EnvoyProxy, public HTTPS Terminate, HTTP->HTTPS redirect, ClientTrafficPolicy, and multiple TargetGroupBindings', async () => {
    const rendered = await platformComposition('envoy-gateway').render({
      resourceId: 'incluster.envoy-gateway',
      spec: {
        namespace: 'platform-gateway',
        version: 'v1.10.0',
        tolerations: [],
        nodeSelector: {},
        gatewayClassName: 'archimancy',
        routeNamespaceLabel: 'archimancy.com/gateway',
        routeHostnames: {
          productLabel: 'archimancy.com/product',
          environmentLabel: 'archimancy.com/environment',
          environments: [{ name: 'staging', zone: 'staging.example.test', gateway: 'internal' }],
          allowPublicTlsRoute: true,
          publicCustomHostnames: [{ product: 'alpha', environment: 'staging', hostnames: ['app.example.org'] }],
        },
        gateways: [
          {
            name: 'public',
            listener: { name: 'http', protocol: 'HTTP', port: 80 },
            certificates: [],
            tlsListener: {
              name: 'https',
              port: 443,
              certificates: [{ secretName: 'public-edge-tls', dnsNames: ['*.edge.example.org'], issuer: 'letsencrypt-edge-example-org' }],
            },
            httpRedirect: true,
            envoyProxy: {
              name: 'public-proxy',
              replicas: 3,
              enableProxyProtocol: true,
              proxyProtocolListeners: ['http', 'https'],
            },
            tlsPassthroughListeners: [{ name: 'broker-tls', port: 8443, allowedNamespaces: 'All' }],
          },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });

    const resources = rendered
      .map((entry): unknown => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'));
    const manifestName = (entry: Record<string, unknown>): unknown => {
      const metadata = entry.metadata;
      return metadata && typeof metadata === 'object' ? Reflect.get(metadata, 'name') : undefined;
    };

    expect(resources.find((r) => r.kind === 'EnvoyProxy' && manifestName(r) === 'public-proxy')).toMatchObject({
      spec: { provider: { kubernetes: { envoyDeployment: { replicas: 3 } } } },
    });
    const hostnamePolicy = resources.find((r) => r.kind === 'ValidatingAdmissionPolicy' && manifestName(r) === 'archimancy-gateway-route-hostnames');
    expect(hostnamePolicy).toMatchObject({
      spec: {
        validations: expect.arrayContaining([
          expect.objectContaining({
            expression: expect.stringContaining('(variables.isPublicHttpRoute || variables.isPublicTlsRoute) && (h in variables.publicHostnames'),
          }),
        ]),
      },
    });
    expect(resources.find((r) => r.kind === 'Certificate' && manifestName(r) === 'public-edge-tls')).toMatchObject({
      spec: {
        secretName: 'public-edge-tls',
        issuerRef: { name: 'letsencrypt-edge-example-org', kind: 'ClusterIssuer' },
        dnsNames: ['*.edge.example.org'],
      },
    });
    expect(resources.find((r) => r.kind === 'Gateway' && manifestName(r) === 'public')).toMatchObject({
      spec: {
        infrastructure: { parametersRef: { group: 'gateway.envoyproxy.io', kind: 'EnvoyProxy', name: 'public-proxy' } },
        listeners: expect.arrayContaining([
          expect.objectContaining({ name: 'http', protocol: 'HTTP', port: 80, allowedRoutes: { namespaces: { from: 'Same' } } }),
          expect.objectContaining({
            name: 'https',
            protocol: 'HTTPS',
            port: 443,
            tls: { mode: 'Terminate', certificateRefs: [{ kind: 'Secret', name: 'public-edge-tls' }] },
            allowedRoutes: {
              namespaces: {
                from: 'Selector',
                selector: { matchExpressions: [{ key: 'archimancy.com/gateway', operator: 'In', values: ['public', 'internal'] }] },
              },
            },
          }),
          expect.objectContaining({ name: 'broker-tls', protocol: 'TLS', port: 8443, tls: { mode: 'Passthrough' } }),
        ]),
      },
    });
    // Without httpRedirect, port 80 also admits split-horizon + public namespaces via matchExpressions (never from: 'All').
    const renderedNoRedirect = await platformComposition('envoy-gateway').render({
      resourceId: 'incluster.envoy-gateway-no-redirect',
      spec: {
        namespace: 'platform-gateway',
        version: 'v1.10.0',
        tolerations: [],
        nodeSelector: {},
        gatewayClassName: 'archimancy',
        routeNamespaceLabel: 'archimancy.com/gateway',
        routeHostnames: {
          productLabel: 'archimancy.com/product',
          environmentLabel: 'archimancy.com/environment',
          environments: [{ name: 'staging', zone: 'staging.example.test', gateway: 'internal' }],
          publicCustomHostnames: [{ product: 'alpha', environment: 'staging', hostnames: ['app.example.org'] }],
        },
        gateways: [
          {
            name: 'public',
            listener: { name: 'http', protocol: 'HTTP', port: 80 },
            certificates: [],
            tlsListener: {
              name: 'https',
              port: 443,
              certificates: [{ secretName: 'public-edge-tls', dnsNames: ['*.edge.example.org'], issuer: 'letsencrypt-edge-example-org' }],
            },
          },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const noRedirectPublicGateway = renderedNoRedirect
      .map((entry): unknown => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
      .find((r) => r.kind === 'Gateway' && manifestName(r) === 'public');
    expect(noRedirectPublicGateway).toMatchObject({
      spec: {
        listeners: expect.arrayContaining([
          expect.objectContaining({
            name: 'http',
            allowedRoutes: {
              namespaces: {
                from: 'Selector',
                selector: { matchExpressions: [{ key: 'archimancy.com/gateway', operator: 'In', values: ['public', 'internal'] }] },
              },
            },
          }),
          expect.objectContaining({
            name: 'https',
            allowedRoutes: {
              namespaces: {
                from: 'Selector',
                selector: { matchExpressions: [{ key: 'archimancy.com/gateway', operator: 'In', values: ['public', 'internal'] }] },
              },
            },
          }),
        ]),
      },
    });
    expect(resources.find((r) => r.kind === 'HTTPRoute' && manifestName(r) === 'public-http-redirect')).toMatchObject({
      spec: {
        parentRefs: [{ group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'public', sectionName: 'http' }],
        rules: [{ filters: [{ type: 'RequestRedirect', requestRedirect: { scheme: 'https', statusCode: 301 } }] }],
      },
    });
    const defaultProxyPolicy = resources.find((r) => r.kind === 'ClientTrafficPolicy' && manifestName(r) === 'public-proxy-protocol');
    expect(defaultProxyPolicy).toMatchObject({
      spec: {
        targetRefs: [
          { group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'public', sectionName: 'http' },
          { group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'public', sectionName: 'https' },
        ],
        proxyProtocol: { optional: false },
      },
    });
    const defaultProxySpec = defaultProxyPolicy ? Reflect.get(defaultProxyPolicy, 'spec') : undefined;
    expect(defaultProxySpec).not.toHaveProperty('enableProxyProtocol');
    expect(defaultProxySpec).not.toHaveProperty('clientIPDetection');

    const controllerRendered = await platformComposition('aws-load-balancer-controller').render({
      resourceId: 'incluster.gateway.internal.lb-controller',
      spec: {
        namespace: 'aws-load-balancer-controller',
        serviceAccount: 'aws-load-balancer-controller',
        chartVersion: '3.7.0',
        region: 'us-east-1',
        tolerations: [],
        nodeSelector: {},
        clusterName: 'output://cluster/clusterName',
        vpcId: 'output://foundation.network/vpcId',
        binding: { name: 'internal-gateway', namespace: 'platform-gateway', serviceName: 'envoy-internal', servicePort: 443, targetGroupArn: 'output://gateway.internal.lb.target-group/targetGroupArn' },
        additionalBindings: [
          { name: 'public-gateway-http', namespace: 'platform-gateway', serviceName: 'envoy-public', servicePort: 80, targetGroupArn: 'output://gateway.public.lb.target-group.http/targetGroupArn' },
          { name: 'public-gateway-https', namespace: 'platform-gateway', serviceName: 'envoy-public', servicePort: 443, targetGroupArn: 'output://gateway.public.lb.target-group.https/targetGroupArn' },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const bindings = controllerRendered
      .map((entry): unknown => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object' && Reflect.get(entry, 'kind') === 'TargetGroupBinding'));
    expect(bindings.map((b) => manifestName(b))).toEqual([
      'internal-gateway', 'public-gateway-http', 'public-gateway-https',
    ]);
  });

  test('refuses serviceType LoadBalancer on the internal gateway envoyProxy', async () => {
    await expect(platformComposition('envoy-gateway').render({
      resourceId: 'incluster.envoy-gateway',
      spec: {
        namespace: 'platform-gateway',
        version: 'v1.10.0',
        tolerations: [],
        nodeSelector: {},
        gatewayClassName: 'archimancy',
        routeNamespaceLabel: 'archimancy.com/gateway',
        routeHostnames: {
          productLabel: 'archimancy.com/product',
          environmentLabel: 'archimancy.com/environment',
          environments: [{ name: 'staging', zone: 'staging.example.test', gateway: 'internal' }],
        },
        gateways: [
          {
            name: 'internal',
            listener: { name: 'https', protocol: 'HTTPS', port: 443 },
            certificates: [{ environment: 'staging', secretName: 'wildcard-staging', dnsName: '*.staging.example.test', issuer: 'letsencrypt' }],
            envoyProxy: { name: 'internal-proxy', serviceType: 'LoadBalancer' },
          },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/gateway internal envoyProxy\.serviceType cannot be "LoadBalancer"/u);
  });

  test('omits retainedCertificateStore, wildcard restore ExternalSecret, and PushSecret when certificateRetention is omitted', async () => {
    const rendered = await platformComposition('envoy-gateway').render({
      resourceId: 'incluster.envoy-gateway',
      spec: {
        namespace: 'platform-gateway',
        version: 'v1.10.0',
        tolerations: [],
        nodeSelector: { 'kubernetes.io/os': 'linux' },
        gatewayClassName: 'envoy',
        routeNamespaceLabel: 'archimancy.com/gateway',
        routeHostnames: {
          gatewayLabel: 'archimancy.com/gateway',
          productLabel: 'archimancy.com/product',
          environmentLabel: 'archimancy.com/environment',
          environments: [{ name: 'staging', zone: 'staging.example.test', gateway: 'internal' }],
        },
        gateways: [
          {
            name: 'internal',
            listener: { name: 'https', protocol: 'HTTPS', port: 443 },
            certificates: [{ environment: 'staging', secretName: 'wildcard-staging', dnsName: '*.staging.example.test', issuer: 'letsencrypt-staging' }],
          },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const manifests = rendered
      .map((entry): unknown => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'));
    const manifestName = (entry: Record<string, unknown>): unknown => {
      const metadata = entry.metadata;
      return metadata && typeof metadata === 'object' ? Reflect.get(metadata, 'name') : undefined;
    };
    expect(manifests.some((entry) => entry.kind === 'SecretStore')).toBe(false);
    expect(manifests.some((entry) => entry.kind === 'ExternalSecret')).toBe(false);
    expect(manifests.some((entry) => entry.kind === 'PushSecret')).toBe(false);
    expect(manifests.some((entry) => entry.kind === 'Certificate' && manifestName(entry) === 'wildcard-staging')).toBe(true);
    expect(manifests.some((entry) => entry.kind === 'Gateway' && manifestName(entry) === 'internal')).toBe(true);
  });


  test('renders sectionName-scoped SecurityPolicy extAuth and cross-namespace ReferenceGrant only when configured', async () => {
    const baseSpec = {
      namespace: 'platform-gateway',
      version: 'v1.10.0',
      tolerations: [],
      nodeSelector: { 'kubernetes.io/os': 'linux' },
      gatewayClassName: 'envoy',
      routeNamespaceLabel: 'archimancy.com/gateway',
      routeHostnames: {
        gatewayLabel: 'archimancy.com/gateway',
        productLabel: 'archimancy.com/product',
        environmentLabel: 'archimancy.com/environment',
        environments: [{ name: 'staging', zone: 'staging.example.test', gateway: 'internal' }],
      },
    };
    const toManifests = (rendered: readonly { readonly props?: unknown }[]) =>
      rendered
        .map((entry): unknown => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
        .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'));

    // Without extAuth: zero SecurityPolicy or ReferenceGrant emitted.
    const baseline = toManifests(await platformComposition('envoy-gateway').render({
      resourceId: 'incluster.envoy-gateway',
      spec: {
        ...baseSpec,
        gateways: [{ name: 'public', listener: { name: 'http', protocol: 'HTTP', port: 80 }, certificates: [] }],
      },
      output: (value) => value,
      plan: { strict: true },
    }));
    expect(baseline.some((entry) => entry.kind === 'SecurityPolicy')).toBe(false);
    expect(baseline.some((entry) => entry.kind === 'ReferenceGrant')).toBe(false);

    // Same-namespace extAuth scoped to http & https: SecurityPolicy emitted, no ReferenceGrant.
    const sameNs = toManifests(await platformComposition('envoy-gateway').render({
      resourceId: 'incluster.envoy-gateway',
      spec: {
        ...baseSpec,
        gateways: [{
          name: 'public',
          listener: { name: 'http', protocol: 'HTTP', port: 80 },
          certificates: [],
          tlsListener: { name: 'https', port: 443, certificates: [{ secretName: 'public-tls', dnsNames: ['*.example.org'], issuer: 'letsencrypt-staging' }] },
          tlsPassthroughListeners: [{ name: 'broker-tls', port: 8443 }],
          extAuth: {
            http: {
              serviceName: 'edge-auth',
              port: 8080,
              path: '/check',
              headersToBackend: ['x-auth-decision'],
            },
            headersToExtAuth: ['x-forwarded-for'],
            failOpen: false,
            listeners: ['http', 'https'],
          },
        }],
      },
      output: (value) => value,
      plan: { strict: true },
    }));
    expect(sameNs.some((entry) => entry.kind === 'ReferenceGrant')).toBe(false);
    const sameNsPolicy = sameNs.find((entry) => entry.kind === 'SecurityPolicy');
    expect(sameNsPolicy).toMatchObject({
      apiVersion: 'gateway.envoyproxy.io/v1alpha1',
      kind: 'SecurityPolicy',
      metadata: { name: 'public-ext-auth', namespace: 'platform-gateway' },
      spec: {
        targetRefs: [
          { group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'public', sectionName: 'http' },
          { group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'public', sectionName: 'https' },
        ],
        extAuth: {
          failOpen: false,
          headersToExtAuth: ['x-forwarded-for'],
          http: {
            backendRefs: [{ name: 'edge-auth', port: 8080 }],
            path: '/check',
            headersToBackend: ['x-auth-decision'],
          },
        },
      },
    });
    // typecast: narrows rendered Kubernetes SecurityPolicy spec for field absence assertion.
    expect((sameNsPolicy?.spec as { extAuth?: { http?: Record<string, unknown> } })?.extAuth?.http)
      .not.toHaveProperty('headersToExtAuth');

    // Cross-namespace extAuth: emits scoped ReferenceGrant in target namespace.
    const crossNs = toManifests(await platformComposition('envoy-gateway').render({
      resourceId: 'incluster.envoy-gateway',
      spec: {
        ...baseSpec,
        gateways: [{
          name: 'public',
          listener: { name: 'http', protocol: 'HTTP', port: 80 },
          certificates: [],
          extAuth: {
            http: { serviceName: 'edge-auth', namespace: 'platform-auth', port: 8080 },
            failOpen: true,
            listeners: ['http'],
          },
        }],
      },
      output: (value) => value,
      plan: { strict: true },
    }));
    expect(crossNs.find((entry) => entry.kind === 'SecurityPolicy')).toMatchObject({
      spec: {
        extAuth: {
          failOpen: true,
          http: { backendRefs: [{ name: 'edge-auth', namespace: 'platform-auth', port: 8080 }] },
        },
      },
    });
    expect(crossNs.find((entry) => entry.kind === 'ReferenceGrant')).toMatchObject({
      apiVersion: 'gateway.networking.k8s.io/v1beta1',
      kind: 'ReferenceGrant',
      metadata: { name: 'public-ext-auth', namespace: 'platform-auth' },
      spec: {
        from: [{ group: 'gateway.envoyproxy.io', kind: 'SecurityPolicy', namespace: 'platform-gateway' }],
        to: [{ group: '', kind: 'Service', name: 'edge-auth' }],
      },
    });
  });

  test('strips empty nodeSelector entries on typed workflow-engine Jobs and sanitizes HelmRelease inputs while retaining RFC 7396 null tombstones', async () => {
    const manifestOf = (rendered: readonly { readonly props?: unknown }[], kind: string) =>
      rendered
        .map((entry) => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
        .find((resource) => resource && typeof resource === 'object' && Reflect.get(resource, 'kind') === kind);
    const prop = (value: unknown, key: string): unknown =>
      value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
    const jobPodSpec = (rendered: readonly { readonly props?: unknown }[]) =>
      prop(prop(prop(manifestOf(rendered, 'Job'), 'spec'), 'template'), 'spec');

    // 1. Typed batch/v1 Job: workflow-engine-setup strips empty values and omits empty nodeSelector.
    const setupBase = {
      namespace: 'platform-hatchet',
      serviceAccount: 'workflow-engine-setup',
      region: 'us-east-1',
      encryptionKeyArn: 'arn:aws:kms:us-east-1:123456789012:key/00000000-0000-0000-0000-000000000000',
      storeName: 'platform-secret-store',
      adminEmail: 'admin@example.test',
      images: { awsCli: 'public.ecr.aws/aws-cli/aws-cli:2.15.0', keysets: 'ghcr.io/hatchet-dev/hatchet/hatchet-admin:v0.94.10' },
      secrets: {
        keysets: '/example/platform/hatchet-keysets',
        admin: '/example/platform/hatchet-admin',
        database: '/example/platform/hatchet-database',
      },
      targets: { database: 'workflow-engine-database', server: 'workflow-engine-server' },
      tolerations: [],
    };
    const setupWithEmpty = await platformComposition('workflow-engine-setup').render({
      resourceId: 'incluster.workflow-engine-setup',
      spec: { ...setupBase, nodeSelector: { 'kubernetes.io/os': 'linux', 'topology.kubernetes.io/zone': '' } },
      output: (value) => value,
      plan: { strict: true },
    });
    expect(prop(jobPodSpec(setupWithEmpty), 'nodeSelector')).toEqual({ 'kubernetes.io/os': 'linux' });

    const setupAllEmpty = await platformComposition('workflow-engine-setup').render({
      resourceId: 'incluster.workflow-engine-setup',
      spec: { ...setupBase, nodeSelector: { 'topology.kubernetes.io/zone': '' } },
      output: (value) => value,
      plan: { strict: true },
    });
    const setupEmptyPodSpec = jobPodSpec(setupAllEmpty);
    expect(setupEmptyPodSpec && typeof setupEmptyPodSpec === 'object' && 'nodeSelector' in setupEmptyPodSpec).toBe(false);

    // 2. Typed batch/v1 Job: workflow-engine-product-tenants strips empty values and omits empty nodeSelector.
    const tenantsBase = {
      namespace: 'platform-hatchet',
      serviceAccount: 'workflow-engine-tenants',
      region: 'us-east-1',
      encryptionKeyArn: 'arn:aws:kms:us-east-1:123456789012:key/00000000-0000-0000-0000-000000000000',
      awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.15.0',
      apiUrl: 'http://hatchet-api.platform-hatchet.svc:8080',
      adminSecret: 'workflow-engine-admin',
      tenants: [{ slug: 'guestbook', credentialsPath: '/example/guestbook/hatchet-token' }],
      tolerations: [],
    };
    const tenantWithEmpty = await platformComposition('workflow-engine-product-tenants').render({
      resourceId: 'incluster.workflow-engine-tenants',
      spec: { ...tenantsBase, nodeSelector: { 'kubernetes.io/os': 'linux', 'karpenter.sh/nodepool': '' } },
      output: (value) => value,
      plan: { strict: true },
    });
    expect(prop(jobPodSpec(tenantWithEmpty), 'nodeSelector')).toEqual({ 'kubernetes.io/os': 'linux' });

    const tenantAllEmpty = await platformComposition('workflow-engine-product-tenants').render({
      resourceId: 'incluster.workflow-engine-tenants',
      spec: { ...tenantsBase, nodeSelector: { 'karpenter.sh/nodepool': '' } },
      output: (value) => value,
      plan: { strict: true },
    });
    const tenantEmptyPodSpec = jobPodSpec(tenantAllEmpty);
    expect(tenantEmptyPodSpec && typeof tenantEmptyPodSpec === 'object' && 'nodeSelector' in tenantEmptyPodSpec).toBe(false);

    // 3. Unstructured HelmRelease: sanitizes empty custom selector entries while keeping RFC 7396 null tombstones for dropped managed keys.
    const helmRendered = await platformComposition('hatchet-workflow-engine').render({
      resourceId: 'incluster.workflow-engine',
      spec: {
        namespace: 'platform-hatchet',
        chartVersion: '0.13.3',
        serverVersion: 'v0.94.10',
        targets: { database: 'workflow-engine-database', server: 'workflow-engine-server' },
        tolerations: [],
        nodeSelector: { 'kubernetes.io/os': 'linux', 'custom.example.com/empty': '', 'topology.kubernetes.io/zone': '' },
        apiResources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '512Mi' } },
        engineResources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const values = prop(prop(manifestOf(helmRendered, 'HelmRelease'), 'spec'), 'values');
    const expectedSelector = {
      'kubernetes.io/os': 'linux',
      'archimancy.com/capacity-class': null,
      'karpenter.sh/nodepool': null,
      'topology.kubernetes.io/zone': null,
    };
    expect(prop(prop(values, 'api'), 'nodeSelector')).toEqual(expectedSelector);
    expect(prop(prop(values, 'engine'), 'nodeSelector')).toEqual(expectedSelector);
  });

  test('emits ClientTrafficPolicy clientIPDetection alongside proxyProtocol { optional: false } on HTTP/HTTPS listeners only', async () => {
    const rendered = await platformComposition('envoy-gateway').render({
      resourceId: 'incluster.envoy-gateway',
      spec: {
        namespace: 'platform-gateway',
        version: 'v1.10.0',
        tolerations: [],
        nodeSelector: {},
        gatewayClassName: 'archimancy',
        routeNamespaceLabel: 'archimancy.com/gateway',
        routeHostnames: {
          productLabel: 'archimancy.com/product',
          environmentLabel: 'archimancy.com/environment',
          environments: [{ name: 'staging', zone: 'staging.example.test', gateway: 'internal' }],
        },
        gateways: [
          {
            name: 'public',
            listener: { name: 'http', protocol: 'HTTP', port: 80 },
            certificates: [],
            tlsListener: {
              name: 'https',
              port: 443,
              certificates: [{ secretName: 'public-edge-tls', dnsNames: ['*.edge.example.org'], issuer: 'letsencrypt-edge-example-org' }],
            },
            envoyProxy: { name: 'public-proxy', enableProxyProtocol: true },
            clientIpDetection: {
              xForwardedFor: {
                trustedCidrs: ['10.0.0.0/16', '2001:db8::/32'],
              },
            },
            tlsPassthroughListeners: [{ name: 'broker-tls', port: 8443 }],
          },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const policy = rendered
      .map((entry): unknown => entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined)
      .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
      .find((r) => {
        const metadata = Reflect.get(r, 'metadata');
        return r.kind === 'ClientTrafficPolicy' && metadata && typeof metadata === 'object' && Reflect.get(metadata, 'name') === 'public-proxy-protocol';
      });
    expect(policy).toMatchObject({
      spec: {
        targetRefs: [
          { group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'public', sectionName: 'http' },
          { group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'public', sectionName: 'https' },
        ],
        proxyProtocol: { optional: false },
        clientIPDetection: {
          xForwardedFor: {
            trustedCIDRs: ['10.0.0.0/16', '2001:db8::/32'],
          },
        },
      },
    });
    expect(policy ? Reflect.get(policy, 'spec') : undefined).not.toHaveProperty('enableProxyProtocol');
  });

  test('renders extraEnv forwarded through the platform rivet composition onto the StatefulSet container', async () => {
    const rendered = await platformComposition('rivet-control-plane').render({
      resourceId: 'incluster.rivet',
      spec: {
        namespace: 'platform-rivet',
        service: 'rivet',
        image: 'ghcr.io/rivet-dev/engine:3.1.3',
        replicas: 1,
        terminationGracePeriodSeconds: 660,
        storage: { size: '50Gi', storageClass: 'gp3-encrypted' },
        storeName: 'platform-secret-store',
        tokenSecretName: 'rivet-token',
        credentialsPath: '/platform/rivet/admin',
        namespacePools: [{ namespace: 'default', pools: ['actors', 'events'] }],
        tolerations: [],
        nodeSelector: { 'kubernetes.io/os': 'linux' },
        resources: { requests: { cpu: '1', memory: '3Gi' }, limits: { memory: '4Gi' } },
        extraEnv: [
          { name: 'RIVET__STORAGE__META_CACHE_BYTES', value: '536870912' },
          { name: 'RUST_LOG', value: 'info' },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const sts = rendered
      .map((entry): unknown => (entry.props && typeof entry.props === 'object' ? Reflect.get(entry.props, 'resource') : undefined))
      .find((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object' && Reflect.get(entry, 'kind') === 'StatefulSet'));
    const prop = (value: unknown, key: string): unknown => (value && typeof value === 'object' ? Reflect.get(value, key) : undefined);
    // typecast: rendered StatefulSet pod spec shape is inspected directly in this test.
    const containers = prop(prop(prop(sts, 'spec'), 'template'), 'spec') as { containers?: { env?: { name: string; value?: string }[] }[] } | undefined;
    const env = containers?.containers?.[0]?.env ?? [];
    expect(env).toEqual(expect.arrayContaining([
      { name: 'RIVET__STORAGE__META_CACHE_BYTES', value: '536870912' },
      { name: 'RUST_LOG', value: 'info' },
    ]));
  });
});
