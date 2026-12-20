import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import type { ApiLocalNativeOperationAdmission } from '@archimancy/server/local-native-operation-api';
import { afterEach, expect, it, vi } from 'vitest';

const daemonBoundary = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@archimancy/dev/server', () => ({ createDevelopmentDaemon: daemonBoundary.create }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
import { runLocalDevelopmentCommand } from '../src/local-development-command.js';

it.each(['refused', 'unconfirmed'])('delegates provider-ready native PG startup to the same API (%s)', async outcome => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-native-one-authority-'));
  const entrypoint = join(root, 'application.ts'), outDir = join(root, 'output');
  const starts = vi.fn(async () => { throw new Error('must-not-start-second-lifecycle'); });
  const runtimeConnections = vi.fn(async () => []);
  const retainedRuntimeCapabilities = vi.fn(async () => []);
  const executeFresh = vi.fn(async () => { throw new Error('must-not-invoke-private-execution'); });
  const close = vi.fn();
  const restartApplicationHost = vi.fn(async () => { throw new Error('Provider readiness must not restart a host'); });
  const startApplication = vi.fn(async () => {
    if (outcome === 'refused') throw new Error('LOCAL_APPLICATION_READINESS_UNCONFIRMED');
    return ready; // Provider Ready alone does not prove application Ready.
  });
  const ready = { apiVersion: 'archimancy.developmentLocalOperationAdmission/v1alpha1',
    operationId: 'development', revision: 3, phase: 'ready' } satisfies ApiLocalNativeOperationAdmission;
  const stopDaemon = vi.fn(async () => {});
  daemonBoundary.create.mockResolvedValue({ origin: 'http://127.0.0.1:12346',
    sessionToken: 'neutral-capability', bridgeToken: 'neutral-bridge', start: vi.fn(async () => {}), stop: stopDaemon });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ admission: ready }))));
  try {
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'native-one-authority', type: 'module' }));
    await writeFile(entrypoint, 'export const application = {};');
    const application = app('native-one-authority');
    const provider = Database.postgres.local({ context: 'explicit-test-context',
      image: `registry.example/postgres@sha256:${'a'.repeat(64)}`,
      physical: { port: 25431, containerName: 'native-pg', volumeName: 'native-pg-data' } });
    application.profile('local', profile => profile.provide(TransactionalDatabase, provider));
    const source = applicationGraphFor(application.composition);
    if (!source) throw new Error('Expected authored provider graph.');
    const plan = application.implementationPlan('local');
    const graph = applicationDeploymentGraphForImplementationPlan(source, plan, { configuration: {} });
    await expect(runLocalDevelopmentCommand(entrypoint, { profile: 'local', portal: false, outDir,
      compositionName: 'application' }, { cwd: root, stdout() {}, stderr() {} }, {
      async runBuild() {
        const directory = join(outDir, 'typekro'); await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'application-graph.json'), JSON.stringify(graph));
        await writeFile(join(directory, 'application-implementation-plans.json'), JSON.stringify({
          apiVersion: 'archimancy.implementationPlanSet/v1alpha1', application: graph.metadata.name, plans: [plan],
        }));
        return 0;
      },
      async openNativeOperationController() {
        return { async admit() { return ready; }, async status() { return ready; },
          bindProtectedCredentialSources() { throw new Error('NEUTRAL_CREDENTIAL_BINDING_UNUSED'); },
          protectedCredentialStatus: () => [],
          failed: new Promise<unknown>(() => {}),
          admissionObservation() { return undefined; },
          updateObservation() { return undefined; },
          recoveryObservation() { return undefined; },
          async workflowObservationBindings() { throw new Error('Provider readiness must not observe workflow bindings'); },
          async observeWorkflowRun() { throw new Error('Provider readiness must not observe workflow runs'); },
          async closeWithin() { throw new Error('This fixture must join close directly'); },
          closeObservation() { return undefined; },
          startupObservation() { return undefined; },
          processManifest() { return undefined; },
          async artifactKeepSet() { throw new Error('Provider readiness must not read the artifact keep set'); },
          async admittedDiscovery() { throw new Error('NEUTRAL_DISCOVERY_UNUSED'); },
          startApplication, restartApplicationHost,
          async updateApplication() { throw new Error('Provider readiness must not update an application'); },
          async stopApplication() { return undefined; },
          executeFresh, runtimeConnections, retainedRuntimeCapabilities, close };
      },
      supervisor: { driver: { startContainer: starts, startProcess: starts,
        async waitHealthy() {}, async stop() {}, async remove() {} } },
    })).rejects.toThrow('LOCAL_APPLICATION_READINESS_UNCONFIRMED');
    expect(startApplication).toHaveBeenCalledOnce();
    expect(restartApplicationHost).not.toHaveBeenCalled();
    expect(starts).not.toHaveBeenCalled();
    expect(executeFresh).not.toHaveBeenCalled();
    expect(runtimeConnections).not.toHaveBeenCalled();
    expect(retainedRuntimeCapabilities).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    expect(stopDaemon).toHaveBeenCalledOnce();
  } finally { await rm(root, { recursive: true, force: true }); }
});
