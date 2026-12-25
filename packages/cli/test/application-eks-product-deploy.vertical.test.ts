import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { applicationObjectStoreRemoteState, createApplicationMemoryObjectStore } from '../../deployment-alchemy/src/index.js';
import { applicationEksProductWorkloadDatabases, compileApplicationEksProductPlan } from '../../deployment-compiler/src/eks-product-plan.js';
import { digestApplicationDeploymentValue } from '../../deployment-contract/src/index.js';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import { neutralIdentity, neutralIdentityPlatformOutputs, neutralProductSpec } from '../../deployment-compiler/test/fixtures/eks-product-spec.js';
import {
  applicationEksProductWebBuildTargetFilename,
  runApplicationEksProductDeploy,
  writeApplicationEksProductWebBuildTarget,
} from '../src/application-eks-product-command.js';
import { runCli } from '../src/cli.js';

// A neutral product project: its definition maps one profile onto the shared platform; it declares no entrypoint,
// so the plan comes from the definition and the platform's published outputs only.
const spec = neutralProductSpec({ objects: { bucket: 'objects-alpha' } });
let project: string;

beforeAll(async () => {
  project = await mkdtemp(join(tmpdir(), 'archimancy-product-deploy-'));
  await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'neutral-product', type: 'module', archimancy: { product: 'product.mjs' } }));
  await writeFile(join(project, 'product.mjs'), `export default ${JSON.stringify({ apiVersion: 'archimancy.eksProductDefinition/v1alpha1', profiles: { 'aws-staging': spec } })};\n`);
  await writeFile(join(project, 'platform-outputs.json'), JSON.stringify(neutralPlatformOutputs()));
});
afterAll(async () => { await rm(project, { recursive: true, force: true }); });

async function deploy(...args: string[]) {
  return deployFrom(project, args);
}

async function deployFrom(cwd: string, args: readonly string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let code: number;
  try {
    code = await runCli(['deploy', ...args], { cwd, stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) });
  } catch (error) {
    code = -1;
    stderr.push(error instanceof Error ? error.message : String(error));
  }
  return { code, stdout: stdout.join(''), stderr: stderr.join('\n') };
}

describe('archimancy deploy --profile for a product on a shared platform', () => {
  it('plan-only reads the published outputs and prints the namespace, secrets, database roles, objects and placement', async () => {
    const result = await deploy('--profile', 'aws-staging', '--plan-only', '--platform-outputs', 'platform-outputs.json');
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Namespace guestbook-staging; hostname guestbook.staging.example.test on platform-gateway/internal (https).');
    expect(result.stdout).toContain('Database default: guestbook_staging_default at platform-rw.platform-postgres.svc.cluster.local:5432; runtime connection guestbook-db-default');
    expect(result.stdout).toContain('Secret guestbook-session (cookie-secret) from External Secrets.');
    expect(result.stdout).toContain('through workload-scoped Pod Identity');
    expect(result.stdout).toContain('Plan only: no cloud API was called.');
    // The written plan and bindings are exactly the product profile's.
    const expected = compileApplicationEksProductPlan(neutralPlatformOutputs(), spec);
    const out = join(project, '.archimancy', 'product', 'aws-staging');
    expect(JSON.parse(await readFile(join(out, 'product-plan.json'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(expected.plan)));
    expect(JSON.parse(await readFile(join(out, 'product-bindings.json'), 'utf8'))).toEqual(JSON.parse(JSON.stringify(expected.bindings)));
  });

  it('requires a scoped apply and published outputs before compiling', async () => {
    const apply = await deploy('--profile', 'aws-staging', '--platform-outputs', 'platform-outputs.json');
    expect(apply.code).toBe(2);
    expect(apply.stderr).toMatch(/^PRODUCT_APPLY_SCOPE_REQUIRED: /mu);
    const missing = await deploy('--profile', 'aws-staging', '--plan-only');
    expect(missing.code).toBe(2);
    expect(missing.stderr).toMatch(/^PRODUCT_PLATFORM_OUTPUTS_REQUIRED: /mu);
  });

  it('compiles with the explicit staging instance and passes that same instance to apply', async () => {
    const profile = 'aws-staging';
    const namespace = 'guestbook-staging';
    const module = join(project, 'entrypoint-product.mjs');
    const entrypoint = join(project, 'application.ts');
    const platformOutputs = join(project, 'scoped-platform-outputs.json');
    const outputs = neutralPlatformOutputs();
    const repository = 'guestbook/web';
    const clusterManifests = join(project, 'kubernetes');
    const stagingInstance = join(clusterManifests, 'staging', 'application.yaml');
    const otherInstance = join(clusterManifests, 'application.yaml');
    const instance = (namespace: string) => JSON.stringify({
      apiVersion: 'guestbook.example.test/v1alpha1', kind: 'GuestBook',
      metadata: { name: 'guestbook', namespace }, spec: { name: 'guestbook', profile: 'starter' },
    });
    await mkdir(join(clusterManifests, 'staging'), { recursive: true });
    await Promise.all([
      writeFile(entrypoint, 'export {};\n'),
      writeFile(module, `export default ${JSON.stringify({
        apiVersion: 'archimancy.eksProductDefinition/v1alpha1', profiles: { [profile]: { ...spec, repository } },
      })};\n`),
      writeFile(platformOutputs, JSON.stringify({
        ...outputs,
        retained: { ...outputs.retained, repositories: [...outputs.retained.repositories, {
          name: repository, uri: `${outputs.platform.accountId}.dkr.ecr.${outputs.platform.region}.amazonaws.com/${repository}`,
        }] },
      })),
      writeFile(stagingInstance, instance(namespace)),
      writeFile(otherInstance, instance('guestbook-production')),
      writeFile(join(clusterManifests, 'local.yaml'), instance('default')),
    ]);
    const applied = vi.fn(async (_input: { readonly planOnly?: boolean }) => 0);
    const compile = async ({ outDir, installationSpecPath }: { outDir: string; installationSpecPath?: string }) => {
      expect(installationSpecPath).toBeDefined();
      const graph = join(outDir, 'application-graph.json');
      await mkdir(outDir, { recursive: true });
      await Promise.all([
        writeFile(graph, JSON.stringify({
          apiVersion: 'archimancy.appGraph/v1alpha1', metadata: { name: 'guestbook', namespace }, nodes: [], edges: [],
        })),
        writeFile(join(outDir, 'typekro-composition.json'), JSON.stringify({
          apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
          spec: { applicationGraph: { path: graph }, selectedProfile: profile },
        })),
        writeFile(join(outDir, 'application-implementation-plans.json'), JSON.stringify({ plans: [{
          schemaVersion: 'archimancy.implementationPlan/v1alpha1', application: 'guestbook', profile: { id: profile },
          implementations: [], bindings: [], dependencies: [],
        }] })),
        writeFile(join(outDir, 'resources.json'), JSON.stringify([{
          kind: 'ResourceGraphDefinition', metadata: { name: 'guestbook' },
          spec: { schema: { group: 'guestbook.example.test', apiVersion: 'v1alpha1', kind: 'GuestBook' } },
        }])),
      ]);
    };
    const deps = { compile: vi.fn(compile), apply: applied };
    const io = { cwd: project, stdout: vi.fn(), stderr: vi.fn() };
    const options = { module, profile, entrypoint, platformOutputs };
    await expect(runApplicationEksProductDeploy({
      ...options, outDir: join(project, 'unscoped'), planOnly: false, instance: otherInstance,
    }, io, deps)).rejects.toThrow('PRODUCT_NAMESPACE_MISMATCH');
    expect(applied).not.toHaveBeenCalled();

    const outDir = join(project, 'staged');
    await expect(runApplicationEksProductDeploy({
      ...options, outDir, planOnly: true, instance: stagingInstance,
    }, io, deps)).resolves.toBe(0);
    expect(applied).not.toHaveBeenCalled();
    expect(await readFile(join(outDir, 'application', 'instances', 'guestbook.yaml'), 'utf8')).toContain(`namespace: ${namespace}`);

    await expect(runApplicationEksProductDeploy({
      ...options, outDir, planOnly: false, instance: stagingInstance,
    }, io, deps)).resolves.toBe(0);
    expect(deps.compile).toHaveBeenLastCalledWith(expect.objectContaining({ installationSpecPath: stagingInstance }));
    expect(applied).toHaveBeenCalledOnce();
    expect(applied).toHaveBeenCalledWith(expect.objectContaining({ instance: expect.objectContaining({
      name: 'guestbook', namespace, spec: { name: 'guestbook', profile: 'starter' },
    }) }));
  }, 30_000);

  it('loads the other product definition only when explicitly selected', async () => {
    const producer = neutralProductSpec({ identity: neutralIdentity, machineIdentity: {
      grants: [{ client: 'event-reader', revision: 1, consumer: 'reports', role: 'entry-reader', scopes: ['entries:read'] }],
    } });
    const consumer = neutralProductSpec({ product: 'reports', machineIdentity: {
      clients: [{ client: 'event-reader', revision: 1, producer: 'guestbook' }],
    } });
    const profile = 'machine-staging';
    const definition = (profiles: Record<string, unknown>) => `export default ${JSON.stringify({ apiVersion: 'archimancy.eksProductDefinition/v1alpha1', profiles })};\n`;
    const pairedProject = await mkdtemp(join(project, 'paired-'));
    await writeFile(join(pairedProject, 'package.json'), JSON.stringify({ name: 'neutral-product', type: 'module', archimancy: { product: 'producer.mjs' } }));
    await writeFile(join(pairedProject, 'producer.mjs'), definition({ [profile]: producer }));
    await writeFile(join(pairedProject, 'consumer.mjs'), definition({ [profile]: consumer }));
    await writeFile(join(pairedProject, 'platform-identity-outputs.json'), JSON.stringify(neutralIdentityPlatformOutputs()));
    const args = ['--profile', profile, '--plan-only', '--platform-outputs', 'platform-identity-outputs.json'];
    const unpaired = await deployFrom(pairedProject, args);
    expect(unpaired.stderr).toContain('PRODUCT_MACHINE_CLIENT_UNPAIRED');
    const paired = await deployFrom(pairedProject, [...args, '--peer-products', 'consumer.mjs']);
    expect(paired.code).toBe(0);
    expect(paired.stdout).toMatch(/Machine client machine-[a-f0-9]{32} receives role entry-reader\./u);
  });

  it('binds each workload connection to the product database whose connection Secret its implementation names', () => {
    const access = (workloadIdentity: string, implementationId: string) => ({ workloadIdentity, environmentScopeIdentity: 'process', implementationId, tables: [], functions: [], deferredStores: [] });
    const two = neutralProductSpec({ databases: [{ id: 'main' }, { id: 'rights' }] });
    const configurations: Record<string, unknown> = { a: { connectionSecret: { name: 'guestbook-db-main' } }, b: { nested: ['guestbook-db-rights'] }, c: { name: 'other' } };
    const bound = applicationEksProductWorkloadDatabases(two, [access('runtime:gateway', 'a'), access('runtime:worker', 'b')], (id) => configurations[id]);
    expect(bound.databases?.map(({ id, workloads }) => [id, workloads?.map(({ workloadIdentity }) => workloadIdentity)])).toEqual([['main', ['runtime:gateway']], ['rights', ['runtime:worker']]]);
    expect(() => applicationEksProductWorkloadDatabases(two, [access('runtime:gateway', 'c')], (id) => configurations[id])).toThrow(/PRODUCT_DATABASE_BINDING_UNRESOLVED/u);
    // One database: every connection binds it.
    const one = applicationEksProductWorkloadDatabases(neutralProductSpec(), [access('runtime:gateway', 'c')], (id) => configurations[id]);
    expect(one.databases?.[0]?.workloads).toHaveLength(1);
  });

  it('stores machine history and outer lock in shared remote state, and forwards planOnly preview without locking or writing', async () => {
    const remoteProject = await mkdtemp(join(project, 'remote-product-'));
    const profile = 'machine-staging';
    const namespace = 'guestbook-staging';
    const repository = 'guestbook/web';
    const producer = neutralProductSpec({
      repository,
      identity: neutralIdentity,
      machineIdentity: {
        grants: [{ client: 'event-reader', revision: 1, consumer: 'reports', role: 'entry-reader', scopes: ['entries:read'] }],
      },
    });
    const consumer = neutralProductSpec({
      product: 'reports',
      machineIdentity: {
        clients: [{ client: 'event-reader', revision: 1, producer: 'guestbook' }],
      },
    });
    const outputs = neutralIdentityPlatformOutputs();
    const outputsWithRepo = {
      ...outputs,
      retained: {
        ...outputs.retained,
        repositories: [...outputs.retained.repositories, {
          name: repository, uri: `${outputs.platform.accountId}.dkr.ecr.${outputs.platform.region}.amazonaws.com/${repository}`,
        }],
      },
    };
    const modulePath = join(remoteProject, 'producer.mjs');
    const peerPath = join(remoteProject, 'consumer.mjs');
    const entrypoint = join(remoteProject, 'application.ts');
    const platformOutputs = join(remoteProject, 'platform-outputs.json');
    const instancePath = join(remoteProject, 'kubernetes', 'staging', 'application.yaml');
    await mkdir(join(remoteProject, 'kubernetes', 'staging'), { recursive: true });
    await Promise.all([
      writeFile(join(remoteProject, 'package.json'), JSON.stringify({ name: 'neutral-remote-product', type: 'module' })),
      writeFile(entrypoint, 'export {};\n'),
      writeFile(modulePath, `export default ${JSON.stringify({ apiVersion: 'archimancy.eksProductDefinition/v1alpha1', profiles: { [profile]: producer } })};\n`),
      writeFile(peerPath, `export default ${JSON.stringify({ apiVersion: 'archimancy.eksProductDefinition/v1alpha1', profiles: { [profile]: consumer } })};\n`),
      writeFile(platformOutputs, JSON.stringify(outputsWithRepo)),
      writeFile(instancePath, JSON.stringify({
        apiVersion: 'guestbook.example.test/v1alpha1', kind: 'GuestBook',
        metadata: { name: 'guestbook', namespace }, spec: { name: 'guestbook', profile: 'starter' },
      })),
    ]);
    const compile = async ({ outDir }: { outDir: string }) => {
      const graph = join(outDir, 'application-graph.json');
      await mkdir(outDir, { recursive: true });
      await Promise.all([
        writeFile(graph, JSON.stringify({
          apiVersion: 'archimancy.appGraph/v1alpha1', metadata: { name: 'guestbook', namespace }, nodes: [], edges: [],
        })),
        writeFile(join(outDir, 'typekro-composition.json'), JSON.stringify({
          apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
          spec: { applicationGraph: { path: graph }, selectedProfile: profile },
        })),
        writeFile(join(outDir, 'application-implementation-plans.json'), JSON.stringify({ plans: [{
          schemaVersion: 'archimancy.implementationPlan/v1alpha1', application: 'guestbook', profile: { id: profile },
          implementations: [], bindings: [], dependencies: [],
        }] })),
        writeFile(join(outDir, 'resources.json'), JSON.stringify([{
          kind: 'ResourceGraphDefinition', metadata: { name: 'guestbook' },
          spec: { schema: { group: 'guestbook.example.test', apiVersion: 'v1alpha1', kind: 'GuestBook' } },
        }])),
      ]);
    };

    const store = createApplicationMemoryObjectStore();
    const remoteState = applicationObjectStoreRemoteState({ store, prefix: 'products/guestbook/staging' });
    const stateDigest = digestApplicationDeploymentValue({ cluster: outputs.cluster.arn, product: producer.product, environment: producer.environment });
    const stateKey = `product-${stateDigest.slice(7)}`;
    const remoteHistoryKey = `products/guestbook/staging/eks-products/${stateKey}.json`;
    const io = { cwd: remoteProject, stdout: vi.fn(), stderr: vi.fn() };
    const applied = vi.fn(async (_input: { readonly planOnly?: boolean }) => 0);

    // Plan-only preview with remote state succeeds without taking a lock even when another host holds it,
    // forwards planOnly: true to apply, and never writes machineHistory.
    const held = await remoteState.leaseProvider.acquire({ key: stateKey, digest: stateDigest }, { owner: 'other-host:1', ttlMs: 60_000 });
    await expect(runApplicationEksProductDeploy({
      module: modulePath, profile, planOnly: true, platformOutputs, peerProducts: [peerPath],
      entrypoint, instance: instancePath, outDir: join(remoteProject, 'out-plan'),
    }, io, { compile, apply: applied, remoteState })).resolves.toBe(0);
    expect(applied).toHaveBeenCalledOnce();
    expect(applied).toHaveBeenCalledWith(expect.objectContaining({ planOnly: true }));
    expect(await store.get(remoteHistoryKey)).toBeUndefined();

    // Real apply refuses while another host holds the remote writer lock.
    await expect(runApplicationEksProductDeploy({
      module: modulePath, profile, planOnly: false, platformOutputs, peerProducts: [peerPath],
      entrypoint, instance: instancePath, outDir: join(remoteProject, 'out-apply'),
    }, io, { compile, apply: applied, remoteState })).rejects.toThrow(/held by other-host:1/);
    await held.release();

    // Once released, apply writes machineHistory into remote storage (not local disk) and passes planOnly: undefined.
    applied.mockClear();
    await expect(runApplicationEksProductDeploy({
      module: modulePath, profile, planOnly: false, platformOutputs, peerProducts: [peerPath],
      entrypoint, instance: instancePath, outDir: join(remoteProject, 'out-apply'),
    }, io, { compile, apply: applied, remoteState })).resolves.toBe(0);
    expect(applied).toHaveBeenCalledOnce();
    expect(applied.mock.calls[0]?.[0]?.planOnly).toBeUndefined();
    const persisted = await store.get(remoteHistoryKey);
    expect(persisted?.text).toContain('event-reader');
    await expect(access(join(remoteProject, '.archimancy', 'state', 'eks-products', `${stateKey}.json`))).rejects.toThrow();
  }, 30_000);

  it('rejects resilience.podDisruptionBudgets overlapping a compiler-emitted PodDisruptionBudget in pass-2 planning', async () => {
    const pdbProject = await mkdtemp(join(tmpdir(), 'archimancy-product-pdb-'));
    try {
      const profile = 'aws-staging';
      const namespace = 'guestbook-staging';
      const modulePath = join(pdbProject, 'product.mjs');
      const entrypoint = join(pdbProject, 'application.ts');
      const platformOutputs = join(pdbProject, 'platform-outputs.json');
      const outputs = neutralPlatformOutputs();
      const pdbSpec = neutralProductSpec({
        resilience: {
          podDisruptionBudgets: [
            { workload: 'application-host', maxUnavailable: 1 },
          ],
        },
      });
      await Promise.all([
        writeFile(entrypoint, 'export {};\n'),
        writeFile(modulePath, `export default ${JSON.stringify({
          apiVersion: 'archimancy.eksProductDefinition/v1alpha1',
          profiles: { [profile]: pdbSpec },
        })};\n`),
        writeFile(platformOutputs, JSON.stringify(outputs)),
      ]);
      const makeCompile = (resources: readonly unknown[]) => async ({ outDir }: { outDir: string }) => {
        const graph = join(outDir, 'application-graph.json');
        await mkdir(outDir, { recursive: true });
        await Promise.all([
          writeFile(graph, JSON.stringify({
            apiVersion: 'archimancy.appGraph/v1alpha1', metadata: { name: 'guestbook', namespace }, nodes: [], edges: [],
          })),
          writeFile(join(outDir, 'typekro-composition.json'), JSON.stringify({
            apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
            spec: { applicationGraph: { path: graph }, selectedProfile: profile },
          })),
          writeFile(join(outDir, 'application-implementation-plans.json'), JSON.stringify({ plans: [{
            schemaVersion: 'archimancy.implementationPlan/v1alpha1', application: 'guestbook', profile: { id: profile },
            implementations: [], bindings: [], dependencies: [],
          }] })),
          writeFile(join(outDir, 'resources.json'), JSON.stringify(resources)),
        ]);
      };
      const io = { cwd: pdbProject, stdout: vi.fn(), stderr: vi.fn() };

      // Overlapping compiler-emitted PDB fails closed in pass 2.
      await expect(runApplicationEksProductDeploy({
        module: modulePath, profile, planOnly: true, platformOutputs, entrypoint, outDir: join(pdbProject, 'out-conflict'),
      }, io, {
        compile: makeCompile([
          {
            kind: 'Deployment',
            metadata: { name: 'application-host', namespace },
            spec: { template: { metadata: { labels: { 'app.kubernetes.io/name': 'application-host' } }, spec: { containers: [{ name: 'host', image: 'example.invalid/host:1' }] } } },
          },
          {
            apiVersion: 'policy/v1',
            kind: 'PodDisruptionBudget',
            metadata: { name: 'application-host', namespace },
            spec: { maxUnavailable: 1, selector: { matchLabels: { 'app.kubernetes.io/name': 'application-host' } } },
          },
        ]),
      })).rejects.toThrow(/PRODUCT_RESILIENCE_DUPLICATE_PDB.*application-host/u);

      // Disjoint compiler-emitted PDB (different workload) or PDB in another namespace is admitted cleanly.
      await expect(runApplicationEksProductDeploy({
        module: modulePath, profile, planOnly: true, platformOutputs, entrypoint, outDir: join(pdbProject, 'out-ok'),
      }, io, {
        compile: makeCompile([
          {
            kind: 'PodDisruptionBudget',
            metadata: { name: 'other-workload', namespace },
            spec: { maxUnavailable: 1, selector: { matchLabels: { 'app.kubernetes.io/name': 'other-workload' } } },
          },
          {
            kind: 'PodDisruptionBudget',
            metadata: { name: 'application-host', namespace: 'unrelated-ns' },
            spec: { maxUnavailable: 1, selector: { matchLabels: { 'app.kubernetes.io/name': 'application-host' } } },
          },
        ]),
      })).resolves.toBe(0);
    } finally {
      await rm(pdbProject, { recursive: true, force: true });
    }
  });

  it('records build-target metadata under .output and fails closed on --skip-app-build cross-namespace reuse', async () => {
    const buildProject = await mkdtemp(join(project, 'build-target-'));
    const profile = 'aws-staging';
    const prodProfile = 'aws-production';
    const repository = 'guestbook/web';
    const stagingSpec = neutralProductSpec({ repository });
    const prodSpec = neutralProductSpec({ repository, environment: 'production' });
    const outputs = neutralPlatformOutputs();
    const outputsWithRepo = {
      ...outputs,
      retained: {
        ...outputs.retained,
        repositories: [...outputs.retained.repositories, {
          name: repository,
          uri: `${outputs.platform.accountId}.dkr.ecr.${outputs.platform.region}.amazonaws.com/${repository}`,
        }],
      },
    };
    const modulePath = join(buildProject, 'product.mjs');
    const entrypoint = join(buildProject, 'application.ts');
    const platformOutputs = join(buildProject, 'platform-outputs.json');
    const stagingInstance = join(buildProject, 'kubernetes', 'staging', 'application.yaml');
    const writeManifest = (namespace: string) => JSON.stringify({
      apiVersion: 'guestbook.example.test/v1alpha1',
      kind: 'GuestBook',
      metadata: { name: 'guestbook', namespace },
      spec: { name: 'guestbook', profile: 'starter' },
    });
    await mkdir(join(buildProject, 'kubernetes', 'staging'), { recursive: true });
    await Promise.all([
      writeFile(join(buildProject, 'package.json'), JSON.stringify({ name: 'neutral-build-target', type: 'module' })),
      writeFile(entrypoint, 'export {};\n'),
      writeFile(modulePath, `export default ${JSON.stringify({
        apiVersion: 'archimancy.eksProductDefinition/v1alpha1',
        profiles: { [profile]: stagingSpec, [prodProfile]: prodSpec },
      })};\n`),
      writeFile(platformOutputs, JSON.stringify(outputsWithRepo)),
      writeFile(stagingInstance, writeManifest('guestbook-staging')),
    ]);

    // When .output does not exist, writing metadata is a no-op (does not create .output).
    await expect(writeApplicationEksProductWebBuildTarget([buildProject], {
      product: 'guestbook', environment: 'production', namespace: 'guestbook-production',
    })).resolves.toEqual([]);
    await expect(access(join(buildProject, '.output'))).rejects.toThrow();

    // When .output exists, metadata is written under .output/.archimancy-build-target.json (deduping roots).
    await mkdir(join(buildProject, '.output', 'server'), { recursive: true });
    await writeFile(join(buildProject, '.output', 'server', 'index.mjs'), 'export default {};\n');
    const written = await writeApplicationEksProductWebBuildTarget([buildProject, buildProject], {
      product: 'guestbook', environment: 'production', namespace: 'guestbook-production',
    });
    const metadataPath = join(buildProject, '.output', applicationEksProductWebBuildTargetFilename);
    expect(written).toEqual([metadataPath]);
    expect(JSON.parse(await readFile(metadataPath, 'utf8'))).toEqual({
      schemaVersion: 1,
      product: 'guestbook',
      environment: 'production',
      namespace: 'guestbook-production',
    });

    const compile = vi.fn(async ({ outDir }: { outDir: string }) => {
      const graph = join(outDir, 'application-graph.json');
      await mkdir(outDir, { recursive: true });
      await Promise.all([
        writeFile(graph, JSON.stringify({
          apiVersion: 'archimancy.appGraph/v1alpha1', metadata: { name: 'guestbook', namespace: 'guestbook-staging' }, nodes: [], edges: [],
        })),
        writeFile(join(outDir, 'typekro-composition.json'), JSON.stringify({
          apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
          spec: { applicationGraph: { path: graph }, selectedProfile: profile },
        })),
        writeFile(join(outDir, 'application-implementation-plans.json'), JSON.stringify({ plans: [{
          schemaVersion: 'archimancy.implementationPlan/v1alpha1', application: 'guestbook', profile: { id: profile },
          implementations: [], bindings: [], dependencies: [],
        }] })),
        writeFile(join(outDir, 'resources.json'), JSON.stringify([{
          kind: 'ResourceGraphDefinition', metadata: { name: 'guestbook' },
          spec: { schema: { group: 'guestbook.example.test', apiVersion: 'v1alpha1', kind: 'GuestBook' } },
        }])),
      ]);
    });
    const apply = vi.fn(async () => 0);
    const io = { cwd: buildProject, stdout: vi.fn(), stderr: vi.fn() };
    const options = {
      module: modulePath, profile, planOnly: false, skipAppBuild: true,
      platformOutputs, entrypoint, instance: stagingInstance, outDir: join(buildProject, 'out'),
    };

    // Cached production artifact reused for staging fails closed before compile or apply.
    await expect(runApplicationEksProductDeploy(options, io, { compile, apply })).rejects.toThrow(/APPLICATION_WEB_ARTIFACT_NAMESPACE_MISMATCH.*guestbook-production.*guestbook-staging/u);
    expect(compile).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();

    // Cached artifact from another product fails closed as well.
    await writeApplicationEksProductWebBuildTarget([buildProject], {
      product: 'other-product', environment: 'staging', namespace: 'other-product-staging',
    });
    await expect(runApplicationEksProductDeploy(options, io, { compile, apply })).rejects.toThrow(/APPLICATION_WEB_ARTIFACT_NAMESPACE_MISMATCH/u);
    expect(compile).not.toHaveBeenCalled();

    // Malformed JSON and invalid metadata schemas fail closed.
    await writeFile(metadataPath, '{not-json\n');
    await expect(runApplicationEksProductDeploy(options, io, { compile, apply })).rejects.toThrow(/APPLICATION_WEB_ARTIFACT_NAMESPACE_MISMATCH/u);
    await writeFile(metadataPath, JSON.stringify({ schemaVersion: 2, product: 'guestbook', environment: 'staging', namespace: 'guestbook-staging' }));
    await expect(runApplicationEksProductDeploy(options, io, { compile, apply })).rejects.toThrow(/APPLICATION_WEB_ARTIFACT_NAMESPACE_MISMATCH/u);
    expect(compile).not.toHaveBeenCalled();

    // Matching target metadata passes cleanly and forwards buildTarget to compile.
    await writeApplicationEksProductWebBuildTarget([buildProject], {
      product: 'guestbook', environment: 'staging', namespace: 'guestbook-staging',
    });
    await expect(runApplicationEksProductDeploy(options, io, { compile, apply })).resolves.toBe(0);
    expect(compile).toHaveBeenCalledOnce();
    expect(compile).toHaveBeenCalledWith(expect.objectContaining({
      buildTarget: { product: 'guestbook', environment: 'staging', namespace: 'guestbook-staging' },
    }));
    expect(apply).toHaveBeenCalledOnce();

    // Absent sidecar remains backward-compatible for pre-existing legacy .output artifacts.
    compile.mockClear();
    apply.mockClear();
    await rm(metadataPath);
    await expect(runApplicationEksProductDeploy(options, io, { compile, apply })).resolves.toBe(0);
    expect(compile).toHaveBeenCalledOnce();
    expect(apply).toHaveBeenCalledOnce();
  }, 30_000);
});
