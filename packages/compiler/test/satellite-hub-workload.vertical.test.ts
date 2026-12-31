// typecast-file-boundary: inspects emitted Kubernetes JSON and esbuild metafiles produced by the compiler pipeline.
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { emitApplicationDeploymentGraph } from '../src/application-deployment-graph.js';
import { emitGeneratedApplicationSatelliteHubs } from '../src/application-satellites/hub-workload.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

interface EnvVar {
  readonly name: string;
  readonly value?: string;
  readonly valueFrom?: {
    readonly secretKeyRef?: {
      readonly name?: string;
      readonly key?: string;
      readonly optional?: boolean;
    };
  };
}

interface EsbuildMetafile {
  readonly inputs: Readonly<Record<string, { readonly bytes: number }>>;
}

describe('application.satellite managed hub workload bundling and wiring', () => {
  it('bundles satellite.entrypoint into a buildable container artifact, projects DB and Secret envs, and emits deployment graph image nodes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-satellite-hub-workload-'));
    try {
      await mkdir(join(dir, 'node_modules', '@archimancy'), { recursive: true });
      await symlink(new URL('../../archimancy', import.meta.url).pathname, join(dir, 'node_modules', '@archimancy', 'archimancy'), 'dir');
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'neutral-satellite-app', type: 'module' }));
      await mkdir(join(dir, 'src'), { recursive: true });
      await mkdir(join(dir, 'scripts'), { recursive: true });
      await mkdir(join(dir, 'migrations'), { recursive: true });
      await writeFile(
        join(dir, 'migrations', '0001_init.sql'),
        'CREATE TABLE neutral_items (id text PRIMARY KEY, label text NOT NULL);\n',
      );
      await writeFile(
        join(dir, 'scripts', 'run-worker-hub.ts'),
        `
import { createServer } from 'node:http';
import { application } from '../src/application.js';

const port = Number(process.env.PORT ?? '8090');
export const hubAppName = application.name;
export function startWorkerHub() {
  return createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, hasDb: Boolean(process.env.DATABASE_URL), hasMac: Boolean(process.env.HUB_GRANT_MAC_SECRET) }));
  }).listen(port);
}
`,
      );

      const entrypoint = join(dir, 'src', 'application.ts');
      await writeFile(
        entrypoint,
        `
import { app, IdentityProvider } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const MODULE_SCOPE_HEADER = 'x-neutral-identity';
function parseNeutralIdentity(headerValue: string | null) {
  return headerValue === 'reader' ? 'reader' : undefined;
}

export const application = app('neutral-sat', { namespace: 'neutral-sat' });

// Exercises a provider with a private runtime callback referencing module-scope identifiers:
// when bundled into satellite-hub.mjs with applicationCompiledRuntime=true, importing the
// minified runtime bundle must NOT re-run serializeApplicationCallback and crash on mangled names!
application.provide(IdentityProvider, IdentityProvider.fromEvidence(async (request) => {
  const subject = parseNeutralIdentity(request.headers.get(MODULE_SCOPE_HEADER));
  if (!subject) return undefined;
  return {
    kind: 'provider-identity-evidence',
    principal: {
      id: subject,
      kind: 'human',
      authenticationMethod: 'neutral-header',
      audience: ['neutral-sat'],
      identity: { id: 'neutral:' + subject, kind: 'human', issuer: 'neutral', subject },
    },
    trustedContext: { neutral: true },
  };
}));

const items = pgTable('neutral_items', {
  id: text('id').primaryKey(),
  label: text('label').notNull(),
});

const database = application.database.postgres('primary', {
  schema: { items },
  migrations: { path: '../migrations' },
});

application.model(items, { name: 'Item', database });

application.secret('hub-grant-mac', {
  namespace: 'neutral-sat',
  secretName: 'neutral-hub-grant-mac',
  key: 'mac-key',
  env: 'HUB_GRANT_MAC_SECRET',
  ownership: 'external',
});

application.satellite('worker-hub', {
  entrypoint: 'scripts/run-worker-hub.ts',
  httpPort: 8090,
  brokerPort: 8443,
  database: { id: 'primary' },
  exposure: { visibility: 'internal', pathPrefix: '/v1/worker-hub' },
});

export const ping = application.http('api').post('ping', '/ping', {
  input: type({ body: 'string' }),
  output: type({ body: 'string' }),
}, async ({ input }) => ({ body: input.body })).public();

export const neutralSat = application.composition;
`,
      );

      const outDir = join(dir, 'out-k8s');
      const compiled = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'neutralSat',
        outDir,
        executionTarget: 'kubernetes',
        runtimeVersionRange: '^0.1.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: true,
          allowedHostImports: [],
          sourceMaps: { emit: true, includeSourceContent: false, redactPaths: true },
        },
      });
      expect(compiled.ok, compiled.ok ? undefined : JSON.stringify(compiled.error)).toBe(true);
      if (!compiled.ok) return;

      const satelliteArtifacts = compiled.value.artifacts.satelliteHubArtifacts ?? [];
      expect(satelliteArtifacts).toHaveLength(1);
      const hub = satelliteArtifacts[0]!;
      expect(hub.name).toBe('neutral-sat-worker-hub-hub');
      expect(hub.container.image).not.toMatch(/^archimancy\/.*:generated$/u);
      expect(hub.container.command).toEqual(['node', '/app/satellite-hub.mjs']);
      expect(hub.databaseConsumerNodeIds.length).toBeGreaterThan(0);

      // Verify Dockerfile and bundled ESM artifact exist and contain zero deploy-time TypeKro / K8s client modules.
      const [dockerfile, metaText] = await Promise.all([
        readFile(hub.container.dockerfilePath, 'utf8'),
        readFile(hub.metafilePath, 'utf8'),
      ]);
      expect(dockerfile).toContain('/app/satellite-hub.mjs');
      const meta = JSON.parse(metaText) as EsbuildMetafile;
      const inputPaths = Object.keys(meta.inputs);
      expect(inputPaths.filter((path) => /(?:^|\/)(?:node_modules\/typekro|packages\/typekro-adapter)(?:\/|$)|application-deployment-typekro/.test(path))).toEqual([]);
      expect(inputPaths.filter((path) => /@kubernetes\/client-node|runtime-kubernetes/.test(path))).toEqual([]);

      // Actually import and boot the emitted minified satellite-hub.mjs bundle:
      // must NOT fail with "Provider IdentityProvider private runtime constructor references module-scope identifier(s)"!
      // static-import-exception: executing the freshly emitted satellite-hub runtime artifact verifies startup boot cleanly.
      const bootedHub = await import(pathToFileURL(hub.sourcePath).href) as { readonly hubAppName: string };
      expect(bootedHub.hubAppName).toBe('neutral-sat');

      // Inspect emitted Deployment, Service, ServiceAccount, and HTTPRoute.
      const resources = compiled.value.artifacts.resources;
      const deployment = resources.find((resource) => resource.kind === 'Deployment' && resource.metadata.name === 'neutral-sat-worker-hub-hub');
      const service = resources.find((resource) => resource.kind === 'Service' && resource.metadata.name === 'neutral-sat-worker-hub-hub');
      const serviceAccount = resources.find((resource) => resource.kind === 'ServiceAccount' && resource.metadata.name === 'neutral-sat-worker-hub-hub');
      const httpRoute = resources.find((resource) => resource.kind === 'HTTPRoute' && resource.metadata.name === 'neutral-sat-worker-hub-hub');
      expect(deployment).toBeDefined();
      expect(service).toBeDefined();
      expect(serviceAccount).toBeDefined();
      expect(httpRoute).toBeDefined();

      const container = ((deployment!.spec as Record<string, unknown>).template as { spec: { containers: Array<{ name: string; image: string; command?: string[]; env: EnvVar[] }> } }).spec.containers[0]!;
      expect(container.name).toBe('satellite-hub');
      expect(container.image).toBe(hub.container.image);
      expect(container.command).toEqual(['node', '/app/satellite-hub.mjs']);

      const dbEnv = container.env.find((entry) => entry.name === 'DATABASE_URL');
      expect(dbEnv?.valueFrom?.secretKeyRef?.key).toBe('uri');
      expect(dbEnv?.valueFrom?.secretKeyRef?.name).toBeTruthy();

      const secretEnv = container.env.find((entry) => entry.name === 'HUB_GRANT_MAC_SECRET');
      expect(secretEnv?.valueFrom?.secretKeyRef).toMatchObject({
        name: 'neutral-hub-grant-mac',
        key: 'mac-key',
      });

      // Verify sibling HTTP workload receives ARCHIMANCY_SATELLITE_* discovery env vars.
      const httpDeployment = resources.find((resource) => resource.kind === 'Deployment' && resource.metadata.name !== 'neutral-sat-worker-hub-hub');
      expect(httpDeployment).toBeDefined();
      const httpEnv = ((httpDeployment!.spec as Record<string, unknown>).template as { spec: { containers: Array<{ env: EnvVar[] }> } }).spec.containers[0]!.env;
      expect(httpEnv.find((entry) => entry.name === 'ARCHIMANCY_SATELLITE_WORKER_HUB_HUB_URL')?.value).toBe('http://neutral-sat-worker-hub-hub.neutral-sat.svc.cluster.local:8090');
      expect(httpEnv.find((entry) => entry.name === 'ARCHIMANCY_SATELLITE_WORKER_HUB_BROKER_HOST')?.value).toBe('neutral-sat-worker-hub-hub.neutral-sat.svc.cluster.local');
      expect(httpEnv.find((entry) => entry.name === 'ARCHIMANCY_SATELLITE_WORKER_HUB_BROKER_PORT')?.value).toBe('8443');
      expect(httpEnv.find((entry) => entry.name === 'ARCHIMANCY_SATELLITE_HUB_URL')?.value).toBe('http://neutral-sat-worker-hub-hub.neutral-sat.svc.cluster.local:8090');

      // Verify typekro-composition.json manifest & application-deployment-graph.json emit a real containerImage artifact node!
      expect(compiled.value.artifacts.manifest.spec.satellites).toHaveLength(1);
      expect(compiled.value.artifacts.manifest.spec.satellites?.[0]?.container.image).toBe(hub.container.image);

      const graphJson = JSON.parse(await readFile(compiled.value.artifacts.applicationGraphJsonPath!, 'utf8'));
      await mkdir(join(dir, 'deployment-graph'), { recursive: true });
      const deploymentGraph = await emitApplicationDeploymentGraph({
        bundlePath: compiled.value.artifacts.manifestJsonPath,
        projectRoot: dir,
        outputDirectory: join(dir, 'deployment-graph'),
        graph: graphJson,
        sourceGraphDigest: compiled.value.artifacts.manifest.spec.applicationGraph!.digest,
        compilerVersion: '0.1.0',
        context: 'neutral-cluster',
        controlPlaneNamespace: 'neutral-sat',
        instance: 'neutral-sat',
        profile: 'default',
        strategy: 'direct',
        installationSpec: { name: 'neutral-sat', namespace: 'neutral-sat' },
      });
      const artifactNode = deploymentGraph.graph.nodes.find(
        (node) => node.kind === 'artifact' && node.id === 'artifact.satellite-hub.neutral-sat-worker-hub-hub',
      );
      expect(artifactNode).toBeDefined();
      if (artifactNode?.kind === 'artifact') {
        expect(artifactNode.spec.artifactType).toBe('containerImage');
        expect(artifactNode.spec.sourceDescriptor.logicalReference).toBe(hub.container.image);
      }

      // Verify EKS productBindings populates HTTPRoute hostnames, gateway sectionName, and product DB secret!
      const boundHubs = await emitGeneratedApplicationSatelliteHubs({
        graph: graphJson,
        entrypoint,
        outDir: join(dir, 'out-bound-hubs'),
        namespace: 'neutral-sat',
        productBindings: {
          apiVersion: 'archimancy.eksProductBindings/v1alpha1',
          application: 'neutral-sat',
          environment: 'staging',
          namespace: 'neutral-sat',
          hostname: 'neutral-sat.staging.example.test',
          gateway: { name: 'internal', namespace: 'platform-gateway', listener: 'https' },
          databases: [{
            id: 'primary',
            host: 'postgres.platform-db.svc.cluster.local',
            port: 5432,
            database: 'neutral_sat_staging_primary',
            connectionSecret: { name: 'neutral-sat-db-primary', key: 'uri' },
            workloads: [],
          }],
          secrets: [{ id: 'hub-grant-mac', name: 'neutral-hub-grant-mac', keys: ['mac-key'] }],
          registry: { accountId: '123456789012', region: 'us-east-1', repositoryPrefix: 'neutral-sat/api' },
          placement: { stateless: { topologySpreadConstraints: [] }, stateful: { nodeSelector: {}, tolerations: [] } },
        },
      });
      expect(boundHubs).toHaveLength(1);
      const boundRoute = boundHubs[0]!.resources.find((resource) => resource.kind === 'HTTPRoute');
      expect(boundRoute?.spec).toMatchObject({
        hostnames: ['neutral-sat.staging.example.test'],
        parentRefs: [{
          group: 'gateway.networking.k8s.io',
          kind: 'Gateway',
          name: 'internal',
          namespace: 'platform-gateway',
          sectionName: 'https',
        }],
      });
      const boundDeployment = boundHubs[0]!.resources.find((resource) => resource.kind === 'Deployment');
      const boundEnv = ((boundDeployment!.spec as Record<string, unknown>).template as { spec: { containers: Array<{ env: EnvVar[] }> } }).spec.containers[0]!.env;
      expect(boundEnv.find((entry) => entry.name === 'DATABASE_URL')?.valueFrom?.secretKeyRef).toMatchObject({
        name: 'neutral-sat-db-primary',
        key: 'uri',
      });

      // Verify lakehouse-bound satellite receives ARCHIMANCY_ICEBERG_* env vars and binds its external ServiceAccount.
      const lakehouseGraphJson = {
        ...graphJson,
        nodes: (graphJson.nodes as Array<Record<string, unknown>>).map((node) =>
          node.kind === 'satellite' && node.name === 'worker-hub'
            ? { ...node, lakehouse: { serviceAccount: 'neutral-sat-lakehouse-writer', operations: ['read', 'write'] } }
            : node,
        ),
      };
      const boundLakehouseHubs = await emitGeneratedApplicationSatelliteHubs({
        graph: lakehouseGraphJson,
        entrypoint,
        outDir: join(dir, 'out-bound-lakehouse-hubs'),
        namespace: 'neutral-sat',
        productBindings: {
          apiVersion: 'archimancy.eksProductBindings/v1alpha1',
          application: 'neutral-sat',
          environment: 'staging',
          namespace: 'neutral-sat',
          hostname: 'neutral-sat.staging.example.test',
          gateway: { name: 'internal', namespace: 'platform-gateway', listener: 'https' },
          databases: [{
            id: 'primary',
            host: 'postgres.platform-db.svc.cluster.local',
            port: 5432,
            database: 'neutral_sat_staging_primary',
            connectionSecret: { name: 'neutral-sat-db-primary', key: 'uri' },
            workloads: [],
          }],
          lakehouse: {
            tableBucketArn: 'arn:aws:s3tables:us-east-1:123456789012:bucket/neutral-lakehouse-history',
            region: 'us-east-1',
            endpoint: 'https://s3tables.us-east-1.amazonaws.com/iceberg',
            namespace: 'neutral_sat_staging',
            serviceAccount: 'neutral-sat-lakehouse',
          },
          secrets: [{ id: 'hub-grant-mac', name: 'neutral-hub-grant-mac', keys: ['mac-key'] }],
          registry: { accountId: '123456789012', region: 'us-east-1', repositoryPrefix: 'neutral-sat/api' },
          placement: { stateless: { topologySpreadConstraints: [] }, stateful: { nodeSelector: {}, tolerations: [] } },
        },
      });
      expect(boundLakehouseHubs).toHaveLength(1);
      const firstLakehouseHub = boundLakehouseHubs[0];
      if (!firstLakehouseHub) throw new Error('Expected compiled lakehouse satellite hub.');
      expect(firstLakehouseHub.resources.some((resource) => resource.kind === 'ServiceAccount')).toBe(false);
      const lhDeployment = firstLakehouseHub.resources.find((resource) => resource.kind === 'Deployment');
      if (!lhDeployment) throw new Error('Expected lakehouse satellite Deployment.');
      const lhPodSpec = ((lhDeployment.spec as Record<string, unknown>).template as {
        spec: { serviceAccountName?: string; containers: Array<{ env: EnvVar[] }> };
      }).spec;
      expect(lhPodSpec.serviceAccountName).toBe('neutral-sat-lakehouse-writer');
      const lhEnv = lhPodSpec.containers[0]?.env ?? [];
      expect(lhEnv.find((e) => e.name === 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN')?.value).toBe('arn:aws:s3tables:us-east-1:123456789012:bucket/neutral-lakehouse-history');
      expect(lhEnv.find((e) => e.name === 'ARCHIMANCY_ICEBERG_CATALOG_REGION')?.value).toBe('us-east-1');
      expect(lhEnv.find((e) => e.name === 'ARCHIMANCY_ICEBERG_NAMESPACE')?.value).toBe('neutral_sat_staging');
      expect(lhEnv.find((e) => e.name === 'ARCHIMANCY_ICEBERG_CATALOG_URI')?.value).toBe('https://s3tables.us-east-1.amazonaws.com/iceberg');

      // Verify local target does not emit Kubernetes satellite hub workloads (local-native stays clean).
      const localCompiled = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'neutralSat',
        outDir: join(dir, 'out-local'),
        executionTarget: 'local',
        runtimeVersionRange: '^0.1.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: true,
          allowedHostImports: [],
          sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true },
        },
      });
      expect(localCompiled.ok, localCompiled.ok ? undefined : JSON.stringify(localCompiled.error)).toBe(true);
      if (localCompiled.ok) {
        expect(localCompiled.value.artifacts.satelliteHubArtifacts ?? []).toEqual([]);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('preserves visibility public gatewayName when productBindings.gateway is internal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-satellite-public-gw-'));
    try {
      await mkdir(join(dir, 'node_modules', '@archimancy'), { recursive: true });
      await symlink(new URL('../../archimancy', import.meta.url).pathname, join(dir, 'node_modules', '@archimancy', 'archimancy'), 'dir');
      await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'neutral-sat-gw', type: 'module' }));
      await mkdir(join(dir, 'src'), { recursive: true });
      await mkdir(join(dir, 'scripts'), { recursive: true });
      await writeFile(join(dir, 'scripts', 'hub.ts'), 'export function startHub() { return null; }\n');
      const entrypoint = join(dir, 'src', 'application.ts');
      await writeFile(
        entrypoint,
        `
import { app } from '@archimancy/archimancy';
export const application = app('neutral-gw', { namespace: 'neutral-gw' });
application.satellite('public-hub', {
  entrypoint: 'scripts/hub.ts',
  httpPort: 8090,
  exposure: { visibility: 'public', hostname: 'satellites.example.test', pathPrefix: '/v1/satellite' },
});
application.satellite('internal-hub', {
  entrypoint: 'scripts/hub.ts',
  httpPort: 8091,
  exposure: { visibility: 'internal', pathPrefix: '/v1/internal-hub' },
});
export const neutralGw = application.composition;
`,
      );
      const compiled = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'neutralGw',
        outDir: join(dir, 'out-compile'),
        executionTarget: 'kubernetes',
        runtimeVersionRange: '^0.1.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: true,
          allowedHostImports: [],
          sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true },
        },
      });
      expect(compiled.ok, compiled.ok ? undefined : JSON.stringify(compiled.error)).toBe(true);
      if (!compiled.ok) return;

      const graphJson = JSON.parse(await readFile(compiled.value.artifacts.applicationGraphJsonPath!, 'utf8'));
      const baseProductBindings = {
        version: 'archimancy.eksProductBindings/v1alpha1',
        product: 'neutral-gw',
        environment: 'staging',
        namespace: 'neutral-gw-staging',
        hostname: 'neutral-gw.staging.internal.example.test',
        gateway: { name: 'internal', namespace: 'platform-gateway', listener: 'https' },
        publicGateway: {
          name: 'public',
          namespace: 'platform-gateway',
          listener: 'https',
          allowedPublicHostnames: ['satellites.example.test'],
          protectedDomain: 'example.test',
        },
        databases: [],
        eventLog: { url: 'nats://nats.platform-event-log.svc:4222', account: 'neutral-gw' },
      } as unknown as NonNullable<Parameters<typeof emitGeneratedApplicationSatelliteHubs>[0]['productBindings']>;

      const emitted = await emitGeneratedApplicationSatelliteHubs({
        graph: graphJson,
        entrypoint,
        outDir: join(dir, 'out-bound'),
        namespace: 'neutral-gw-staging',
        productBindings: baseProductBindings,
      });
      const routeOf = (name: string) => emitted.find((item) => item.satelliteName === name)?.resources.find((r) => r.kind === 'HTTPRoute') as {
        spec?: { parentRefs?: { name?: string; namespace?: string; sectionName?: string }[]; hostnames?: string[] };
      } | undefined;
      expect(routeOf('public-hub')?.spec?.parentRefs).toEqual([{
        group: 'gateway.networking.k8s.io',
        kind: 'Gateway',
        name: 'public',
        namespace: 'platform-gateway',
        sectionName: 'https',
      }]);
      expect(routeOf('public-hub')?.spec?.hostnames).toEqual(['satellites.example.test']);
      expect(routeOf('internal-hub')?.spec?.parentRefs).toEqual([{
        group: 'gateway.networking.k8s.io',
        kind: 'Gateway',
        name: 'internal',
        namespace: 'platform-gateway',
        sectionName: 'https',
      }]);

      // Public satellite hub fails closed when productBindings.publicGateway is absent.
      const { publicGateway: _omitted, ...bindingsWithoutPublic } = baseProductBindings;
      await expect(emitGeneratedApplicationSatelliteHubs({
        graph: graphJson,
        entrypoint,
        outDir: join(dir, 'out-no-public-gw'),
        namespace: 'neutral-gw-staging',
        productBindings: bindingsWithoutPublic,
      })).rejects.toThrow('SATELLITE_HUB_EXPOSURE_INVALID');

      // Public satellite hub fails closed when exposure.hostname is unlisted.
      await expect(emitGeneratedApplicationSatelliteHubs({
        graph: graphJson,
        entrypoint,
        outDir: join(dir, 'out-unlisted'),
        namespace: 'neutral-gw-staging',
        productBindings: {
          ...baseProductBindings,
          publicGateway: {
            ...baseProductBindings.publicGateway!,
            allowedPublicHostnames: ['other.example.test'],
          },
        },
      })).rejects.toThrow('SATELLITE_HUB_EXPOSURE_INVALID');

      // Public satellite hub omitting exposure.hostname falls back to productBindings.hostname and fails closed when unlisted.
      const fallbackEntrypoint = join(dir, 'src', 'application-fallback.ts');
      await writeFile(
        fallbackEntrypoint,
        `
import { app } from '@archimancy/archimancy';
export const application = app('neutral-gw-fallback', { namespace: 'neutral-gw' });
application.satellite('public-hub', {
  entrypoint: 'scripts/hub.ts',
  httpPort: 8090,
  exposure: { visibility: 'public', pathPrefix: '/v1/satellite' },
});
export const neutralGwFallback = application.composition;
`,
      );
      const fallbackCompiled = await compileTypeKroComposition({
        entrypoint: fallbackEntrypoint,
        compositionName: 'neutralGwFallback',
        outDir: join(dir, 'out-fallback-compile'),
        executionTarget: 'kubernetes',
        runtimeVersionRange: '^0.1.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: true,
          allowedHostImports: [],
          sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true },
        },
      });
      expect(fallbackCompiled.ok, fallbackCompiled.ok ? undefined : JSON.stringify(fallbackCompiled.error)).toBe(true);
      if (!fallbackCompiled.ok) return;
      const fallbackGraph = JSON.parse(await readFile(fallbackCompiled.value.artifacts.applicationGraphJsonPath!, 'utf8'));
      await expect(emitGeneratedApplicationSatelliteHubs({
        graph: fallbackGraph,
        entrypoint: fallbackEntrypoint,
        outDir: join(dir, 'out-fallback-bound'),
        namespace: 'neutral-gw-staging',
        productBindings: baseProductBindings,
      })).rejects.toThrow('SATELLITE_HUB_EXPOSURE_INVALID');
      // Internal satellite hub stays untouched even when productBindings.publicGateway is absent.
      const internalOnlyEntrypoint = join(dir, 'src', 'application-internal-only.ts');
      await writeFile(
        internalOnlyEntrypoint,
        `
import { app } from '@archimancy/archimancy';
export const application = app('neutral-gw-internal', { namespace: 'neutral-gw' });
application.satellite('internal-hub', {
  entrypoint: 'scripts/hub.ts',
  httpPort: 8091,
  exposure: { visibility: 'internal', pathPrefix: '/v1/internal-hub' },
});
export const neutralGwInternal = application.composition;
`,
      );
      const internalOnlyCompiled = await compileTypeKroComposition({
        entrypoint: internalOnlyEntrypoint,
        compositionName: 'neutralGwInternal',
        outDir: join(dir, 'out-internal-only-compile'),
        executionTarget: 'kubernetes',
        runtimeVersionRange: '^0.1.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: true,
          allowedHostImports: [],
          sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true },
        },
      });
      expect(internalOnlyCompiled.ok, internalOnlyCompiled.ok ? undefined : JSON.stringify(internalOnlyCompiled.error)).toBe(true);
      if (!internalOnlyCompiled.ok) return;
      const internalOnlyGraph = JSON.parse(await readFile(internalOnlyCompiled.value.artifacts.applicationGraphJsonPath!, 'utf8'));
      const internalOnlyEmitted = await emitGeneratedApplicationSatelliteHubs({
        graph: internalOnlyGraph,
        entrypoint: internalOnlyEntrypoint,
        outDir: join(dir, 'out-internal-only-bound'),
        namespace: 'neutral-gw-staging',
        productBindings: bindingsWithoutPublic,
      });
      expect(internalOnlyEmitted.find((item) => item.satelliteName === 'internal-hub')?.resources.find((r) => r.kind === 'HTTPRoute')).toMatchObject({
        spec: {
          parentRefs: [{
            group: 'gateway.networking.k8s.io',
            kind: 'Gateway',
            name: 'internal',
            namespace: 'platform-gateway',
            sectionName: 'https',
          }],
        },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
