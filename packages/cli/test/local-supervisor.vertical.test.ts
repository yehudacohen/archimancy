import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
// typecast-file-boundary: Supervisor fixtures preserve exact plan discriminants and inspect optional binding arrays after asserting their fixture shape.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ApplicationHost, app, applicationGraphFor } from '@archimancy/archimancy';
import { digestLocalSupervisorPlan, type LocalSupervisorPlan } from '@archimancy/deployment-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';

// CLI route checks below are inert. Legacy supervisor component tests keep
// their existing injected drivers; no real API controller is selected here.
const apiRoute = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('@archimancy/server/local-native-operation-api', () => ({ openApiLocalNativeOperationController: apiRoute.open }));
vi.mock('@archimancy/dev/server', () => ({ createDevelopmentDaemon: vi.fn(async () => ({
  origin: 'http://127.0.0.1:12346', sessionToken: 'neutral-token', bridgeToken: 'neutral-bridge',
  async start() {}, async stop() {},
})) }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
import { readLocalApplicationGraph, readLocalApplicationHostCommand, readLocalApplicationHostFrameworkCredentials, readLocalRuntimeArtifacts, runLocalDevelopmentCommand, startLocalDevelopmentWatcher } from '../src/local-development-command.js';
import {
  type LocalRetainOnlyTransitionRequest,
  type LocalSupervisorDriver,
  resetLocalSupervisor,
  startLocalSupervisor,
} from '../src/local-supervisor.js';

describe('local supervisor', () => {
  it('routes a compiler-emitted host through the API without requiring a package build script', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-api-no-build-'));
    const directory = join(root, '.archimancy/local-build/typekro');
    await mkdir(directory, { recursive: true });
    await mkdir(join(root, 'src'));
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'api-only' }));
    const entrypoint = join(root, 'src/application.ts');
    await writeFile(entrypoint, 'export const application = {};');
    const source = join(directory, 'host.mjs');
    await writeFile(source, 'export const host = true;');
    const digest = `sha256:${createHash('sha256').update(await readFile(source)).digest('hex')}`;
    const application = app('api-only', { namespace: 'api-only' });
    application.provide(ApplicationHost, ApplicationHost.managed({ name: 'api-only', namespace: 'api-only', replicas: 1 }));
    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Expected authored application graph.');
    const host = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'ApplicationHost');
    if (!host) throw new Error('Expected authored application host.');
    await writeFile(join(directory, 'application-graph.json'), JSON.stringify(graph));
    await writeFile(join(directory, 'typekro-composition.json'), JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, applicationHost: { nodeId: host.id, frameworkCredentials: [], localRuntime: { source, digest } } },
    }));
    const startProcess = vi.fn(async () => { throw new Error('SEPARATE_SUPERVISOR_FORBIDDEN'); });
    const close = vi.fn(async () => {});
    apiRoute.open.mockResolvedValue({ close, async startApplication() { throw new Error('controlled-api-start-observed'); } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ admission: { phase: 'blocked', revision: 1 } }))));
    const builds: Array<Record<string, unknown>> = [];
    await expect(runLocalDevelopmentCommand(entrypoint, { target: 'local', profile: 'local', portal: false },
      { cwd: root, stdout() {}, stderr() {} }, {
        async runBuild(_entrypoint, options) { builds.push(options); return 0; },
        supervisor: { driver: { ...fakeDriver([]), startProcess }, allocatePort: portBroker() },
      })).rejects.toThrow('controlled-api-start-observed');
    expect(startProcess).not.toHaveBeenCalled();
    expect(apiRoute.open).toHaveBeenCalledWith(expect.objectContaining({ application: 'api-only', entrypoint, profile: 'local' }));
    expect(close).toHaveBeenCalledOnce();
    expect(builds[0]).toMatchObject({ localDevelopment: true, outputRetention: 'retained' });
  });

  it('cleans only a build directory created by the failed local session', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-output-cleanup-'));
    const outDir = join(root, '.archimancy', 'local-build');
    await mkdir(join(root, 'src'), { recursive: true });
    const entrypoint = join(root, 'src/application.ts');
    await writeFile(entrypoint, 'export const application = {};');
    await expect(runLocalDevelopmentCommand(entrypoint, { target: 'local', profile: 'local', portal: false, outDir },
      { cwd: root, stdout() {}, stderr() {} }, {
        async runBuild() {
          await mkdir(join(outDir, 'typekro'), { recursive: true });
          await writeFile(join(outDir, 'typekro', 'application-graph.json'), '{}');
          return 1;
        },
      })).resolves.toBe(1);
    await expect(access(outDir)).rejects.toThrow();
  });

  it('preserves pre-existing caller output on a failed local session', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-output-preserve-'));
    const outDir = join(root, 'caller-output');
    await mkdir(outDir, { recursive: true });
    const sentinel = join(outDir, 'keep.txt');
    await writeFile(sentinel, 'caller-owned');
    const entrypoint = join(root, 'application.ts');
    await writeFile(entrypoint, 'export const application = {};');
    await expect(runLocalDevelopmentCommand(entrypoint, { target: 'local', profile: 'local', portal: false, outDir },
      { cwd: root, stdout() {}, stderr() {} }, {
        async runBuild() { return 1; },
      })).resolves.toBe(1);
    await expect(readFile(sentinel, 'utf8')).resolves.toBe('caller-owned');
  });

  it('runs the public Node build host and reads the retained graph on reload', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-native-dev-handoff-'));
    const outDir = join(root, '.archimancy', 'local-build');
    const runner = resolve(process.cwd(), 'packages/cli/src/node-build-runner.mjs');
    const request = (entrypoint: string) => JSON.stringify({
      entrypoint,
      options: { typekro: true, compositionName: 'guestBookStack', localDevelopment: true,
        executionTarget: 'local', outputRetention: 'retained', outDir },
      cwd: process.cwd(),
    });
    const run = (entrypoint: string) => new Promise<{ code: number; output: string }>((resolveRun, reject) => {
      const child = spawn(process.execPath, [runner, request(entrypoint)], { cwd: process.cwd(), env: { ...process.env, TMPDIR: process.env.TMPDIR ?? '/tmp' } });
      let output = '';
      child.stdout.on('data', chunk => { output += String(chunk); });
      child.stderr.on('data', chunk => { output += String(chunk); });
      child.once('error', reject);
      child.once('close', code => resolveRun({ code: code ?? 1, output }));
    });
    const first = await run('examples/guestbook.ts');
    expect(first.code, first.output).toBe(0);
    const graphPath = join(outDir, 'typekro', 'application-graph.json');
    const bundlePath = join(outDir, 'typekro', 'typekro-composition.json');
    await expect(readLocalApplicationGraph(graphPath, 'local')).resolves.toMatchObject({ metadata: { name: 'guestbook-stack' } });
    await expect(readLocalRuntimeArtifacts(bundlePath, outDir, 'local')).resolves.toBeDefined();
    const reload = await run('examples/guestbook.ts');
    expect(reload.code, reload.output).toBe(0);
    await expect(readLocalApplicationGraph(graphPath, 'local')).resolves.toMatchObject({ metadata: { name: 'guestbook-stack' } });
    const failed = await run('examples/missing.ts');
    expect(failed.code).not.toBe(0);
    await expect(access(graphPath)).resolves.toBeUndefined();
  }, 120_000);

  it('materializes nested profile values on initial load and source reload without rewriting symbolic artifacts', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-profile-'));
    const path = join(root, 'application-graph.json');
    const stream = '${(schema.spec.profile) == "starter" ? ("LOCAL_EVENTS") : ((schema.spec.profile) == "developer" ? ("DEV_EVENTS") : (schema.spec.providers.events.stream))}';
    const graph = { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'notes' },
      nodes: [{ id: 'provider.events', kind: 'provider', config: { stream } }],
    };
    await writeFile(path, JSON.stringify(graph));
    const starter = await readLocalApplicationGraph(path, 'starter', { profile: 'developer' });
    expect(starter.nodes[0]).toMatchObject({ config: { stream: 'LOCAL_EVENTS' } });
    const developer = await readLocalApplicationGraph(path, 'developer');
    expect(developer.nodes[0]).toMatchObject({ config: { stream: 'DEV_EVENTS' } });
    const external = await readLocalApplicationGraph(path, 'external', { providers: { events: { stream: 'INSTALLED_EVENTS' } } });
    expect(external.nodes[0]).toMatchObject({ config: { stream: 'INSTALLED_EVENTS' } });
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(graph);
  });

  it('rejects reuse of a selected-profile graph under another profile or digest', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-selected-profile-'));
    const path = join(root, 'application-graph.json');
    const source = JSON.stringify({ apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'selected' }, nodes: [], edges: [] });
    await writeFile(path, source);
    const manifest = { apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle', spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, selectedProfile: 'local', applicationGraph: { path, digest: `sha256:${createHash('sha256').update(source).digest('hex')}` } } };
    const bundlePath = join(root, 'typekro-composition.json');
    await writeFile(bundlePath, JSON.stringify(manifest));
    await expect(readLocalApplicationGraph(path, 'local')).resolves.toMatchObject({ metadata: { name: 'selected' } });
    await expect(readLocalApplicationGraph(path, 'external')).rejects.toThrow('Recompile with --profile external');
    await writeFile(path, source + '\n');
    await expect(readLocalApplicationGraph(path, 'local')).rejects.toThrow('compiled path and digest');
    await writeFile(path, source);
    await writeFile(bundlePath, JSON.stringify({ ...manifest, spec: { ...manifest.spec, selectedProfile: null } }));
    await expect(readLocalApplicationGraph(path, 'local')).rejects.toThrow('invalid assembly profile');
  });

  it('watches authored source changes while ignoring generated build output', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-watch-'));
    const sourceDirectory = join(root, 'src');
    const outDir = join(root, '.archimancy', 'local-build');
    await mkdir(sourceDirectory, { recursive: true });
    await mkdir(outDir, { recursive: true });
    const entrypoint = join(sourceDirectory, 'app.ts');
    const generated = join(outDir, 'runtime.mjs');
    await writeFile(entrypoint, 'export const version = 1;\n');
    await writeFile(join(root, 'package.json'), '{}\n');
    await writeFile(generated, 'export const generated = 1;\n');
    const observed: string[][] = [];
    const abort = new AbortController();
    const watcher = startLocalDevelopmentWatcher({
      projectRoot: root,
      applicationEntrypoint: entrypoint,
      outDir,
      signal: abort.signal,
      async rebuild(changes) { observed.push([...changes]); },
      onError(error) { throw error; },
    });
    try {
      await once(watcher, 'ready');

      await writeFile(entrypoint, 'export const version = 2;\n');
      await expect.poll(() => new Set(observed.flat()).size).toBe(1);
      expect(new Set(observed.flat())).toEqual(new Set([entrypoint]));

      const rebuildCount = observed.length;
      await writeFile(generated, 'export const generated = 2;\n');
      await new Promise((resolveWait) => setTimeout(resolveWait, 250));
      expect(observed).toHaveLength(rebuildCount);
    } finally {
      abort.abort();
      await watcher.close();
    }
  });

  it('admits only digest-verified generated host executables inside the build root', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-host-artifact-'));
    const source = join(root, 'host.mjs');
    const contents = 'export const ready = true;';
    await writeFile(source, contents);
    const runtime = { source, digest: `sha256:${createHash('sha256').update(contents).digest('hex')}` };
    const manifest = join(root, 'bundle.json');
    const write = (localRuntime: unknown) => writeFile(manifest, JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle', spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, applicationHost: { nodeId: 'provider.host', ...(localRuntime === undefined ? {} : { localRuntime }) } } }));
    await write(runtime);
    await expect(readLocalApplicationHostCommand(manifest, root)).resolves.toEqual({ command: 'node', args: [source] });
    await writeFile(source, contents + '\n');
    await expect(readLocalApplicationHostCommand(manifest, root)).rejects.toThrow('digest mismatch');
    await write({ ...runtime, source: '../outside.mjs' });
    await expect(readLocalApplicationHostCommand(manifest, root)).rejects.toThrow('escapes its build root');
    await write(undefined);
    await expect(readLocalApplicationHostCommand(manifest, root)).resolves.toBeUndefined();
  });

  it('retains compiler consumer policies and rejects malformed authority before startup', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-consumer-artifacts-'));
    const source = join(root, 'processor.mjs');
    const contents = 'export const ready = true;';
    await writeFile(source, contents);
    const digest = `sha256:${createHash('sha256').update(contents).digest('hex')}`;
    const manifest = join(root, 'bundle.json');
    const eventConsumer = { providerNodeId: 'provider.events', name: 'reader', filterSuffixes: ['commands.write.v1.>'], ackWaitMs: 30_000, maxDeliver: 5, maxAckPending: 16 };
    const write = (policy: unknown) => writeFile(manifest, JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle', spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, processors: [{ name: 'reader', nodeId: 'processor.reader', source, digest, eventConsumer: policy }] } }));
    await write(eventConsumer);
    expect((await readLocalRuntimeArtifacts(manifest, root))[0]?.eventConsumer).toEqual(eventConsumer);
    for (const invalid of [null, { ...eventConsumer, filterSuffixes: ['>'] }, { ...eventConsumer, ackWaitMs: -1 }]) {
      await write(invalid);
      await expect(readLocalRuntimeArtifacts(manifest, root)).rejects.toThrow('event consumer');
    }
  });

  it('admits only digest-verified compiler runtime artifacts inside the build root', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-artifacts-'));
    const artifactDirectory = join(root, 'processors', 'example');
    await mkdir(artifactDirectory, { recursive: true });
    const source = join(artifactDirectory, 'processor.mjs');
    const contents = 'export const ready = true;\n';
    await writeFile(source, contents);
    const digest = `sha256:${createHash('sha256').update(contents).digest('hex')}`;
    const manifest = join(root, 'typekro-composition.json');
    await writeFile(manifest, JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, processors: [{ name: 'example', nodeId: 'processor.example', source, digest }] },
    }));

    await expect(readLocalRuntimeArtifacts(manifest, root)).resolves.toEqual([{
      name: 'example', nodeId: 'processor.example', role: 'processor', source, digest,
    }]);
    await writeFile(source, 'export const ready = false;\n');
    await expect(readLocalRuntimeArtifacts(manifest, root)).rejects.toThrow(/digest mismatch/u);

    await writeFile(manifest, JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, processors: [{ name: 'escape', nodeId: 'processor.escape', source: join(root, '..', 'escape.mjs'), digest }] },
    }));
    await expect(readLocalRuntimeArtifacts(manifest, root)).rejects.toThrow(/escapes its build root/u);
  });

  it('retains exact compiled workflow caller ownership and rejects ambiguous metadata', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-workflow-authority-'));
    const source = join(root, 'worker.mjs');
    const contents = 'export const ready = true;\n';
    await writeFile(source, contents);
    const digest = `sha256:${createHash('sha256').update(contents).digest('hex')}`;
    const manifest = join(root, 'typekro-composition.json');
    const caller = { nodeId: 'server.orders', identity: 'system:serviceaccount:default:orders' };
    const workflowGateway = { endpoint: 'http://worker:8081', namespace: 'default', callers: [caller] };
    const artifact = { name: 'worker', nodeId: 'workflow-worker.orders', source, digest, workflowGateway };
    const bundle = { apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle', spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, workflows: [artifact] } };
    await writeFile(manifest, JSON.stringify(bundle));
    expect((await readLocalRuntimeArtifacts(manifest, root))[0]).toMatchObject({ role: 'workflow', workflowGateway });
    workflowGateway.callers.push(caller);
    await writeFile(manifest, JSON.stringify(bundle));
    await expect(readLocalRuntimeArtifacts(manifest, root)).rejects.toThrow('unique non-empty workload and caller identities');
  });

  it('loads generated finite Job controllers as first-class runtime artifacts', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-jobs-'));
    const source = join(root, 'job-controller.mjs');
    const contents = 'export const controller = true;\n';
    await writeFile(source, contents);
    const digest = `sha256:${createHash('sha256').update(contents).digest('hex')}`;
    const manifest = join(root, 'typekro-composition.json');
    await writeFile(manifest, JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, jobs: [{ name: 'jobs', nodeId: 'provider.JobRuntime', source, digest }] },
    }));
    await expect(readLocalRuntimeArtifacts(manifest, root)).resolves.toEqual([{
      name: 'jobs', nodeId: 'provider.JobRuntime', role: 'job', source, digest,
    }]);
  });

  it('selects paired local artifacts only for local execution and rejects partial local variants', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-variant-'));
    const artifactDirectory = join(root, 'lakehouse', 'example');
    await mkdir(artifactDirectory, { recursive: true });
    const cloudSource = join(artifactDirectory, 'publisher.mjs');
    const localSource = join(artifactDirectory, 'publisher.local.mjs');
    const cloudContent = 'export const provider = "s3";\n';
    const localContent = 'export const provider = "duckdb";\n';
    await writeFile(cloudSource, cloudContent);
    await writeFile(localSource, localContent);
    const cloudDigest = `sha256:${createHash('sha256').update(cloudContent).digest('hex')}`;
    const localDigest = `sha256:${createHash('sha256').update(localContent).digest('hex')}`;
    const manifest = join(root, 'typekro-composition.json');
    const bundle = (overrides: Record<string, unknown> = {}) => ({
      apiVersion: 'archimancy.com/v1alpha1',
      kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol,
        lakehousePublishers: [{
          name: 'example', nodeId: 'lakehouse.example', source: cloudSource, digest: cloudDigest,
          localSource, localDigest, ...overrides,
        }],
      },
    });
    await writeFile(manifest, JSON.stringify(bundle()));

    await expect(readLocalRuntimeArtifacts(manifest, root, 'local')).resolves.toEqual([
      expect.objectContaining({ source: localSource, digest: localDigest, role: 'lakehouse' }),
    ]);
    await expect(readLocalRuntimeArtifacts(manifest, root, 'aws')).resolves.toEqual([
      expect.objectContaining({ source: cloudSource, digest: cloudDigest, role: 'lakehouse' }),
    ]);

    await writeFile(manifest, JSON.stringify(bundle({ localDigest: undefined })));
    await expect(readLocalRuntimeArtifacts(manifest, root, 'local')).rejects.toThrow(/localSource and localDigest together/u);
    await writeFile(manifest, JSON.stringify(bundle({ localDigest: 'sha256:not-a-digest' })));
    await expect(readLocalRuntimeArtifacts(manifest, root, 'local')).rejects.toThrow(/invalid local runtime artifact/u);
  });

  it('admits only closed, unique framework credential dependencies from compiler bundles', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-runtime-credentials-'));
    const source = join(root, 'agent.mjs');
    const contents = 'export const ready = true;\n';
    await writeFile(source, contents);
    const digest = `sha256:${createHash('sha256').update(contents).digest('hex')}`;
    const manifest = join(root, 'typekro-composition.json');
    const bundle = (frameworkCredentials: unknown) => ({
      apiVersion: 'archimancy.com/v1alpha1',
      kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, agents: [{ name: 'assistant', nodeId: 'agent.assistant', source, digest, frameworkCredentials }] },
    });
    await writeFile(manifest, JSON.stringify(bundle([
      { kind: 'agent-query-context', environmentName: 'ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET' },
      { kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' },
    ])));
    await expect(readLocalRuntimeArtifacts(manifest, root)).resolves.toEqual([
      expect.objectContaining({
        role: 'agent',
        frameworkCredentials: [
          { kind: 'agent-query-context', environmentName: 'ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET' },
          { kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' },
        ],
      }),
    ]);

    await writeFile(manifest, JSON.stringify(bundle([
      { kind: 'ambient-root', environmentName: 'AWS_SECRET_ACCESS_KEY' },
    ])));
    await expect(readLocalRuntimeArtifacts(manifest, root)).rejects.toThrow(/frameworkCredentials\[0\].*invalid/u);

    await writeFile(manifest, JSON.stringify(bundle([
      { kind: 'internal-operation', environmentName: 'AWS_SECRET_ACCESS_KEY' },
    ])));
    await expect(readLocalRuntimeArtifacts(manifest, root)).rejects.toThrow(/noncanonical environment name/u);

    await writeFile(manifest, JSON.stringify(bundle([
      { kind: 'context', environmentName: 'ARCHIMANCY_CONTEXT_SECRET' },
      { kind: 'cursor', environmentName: 'ARCHIMANCY_CONTEXT_SECRET' },
    ])));
    await expect(readLocalRuntimeArtifacts(manifest, root)).rejects.toThrow(/repeats an environment name/u);
  });

  it('hydrates the application host credential contract independently of sibling runtimes', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-host-credentials-'));
    const manifest = join(root, 'typekro-composition.json');
    await writeFile(manifest, JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1',
      kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol,
        applicationHost: {
          nodeId: 'provider.ApplicationHost',
          frameworkCredentials: [
            { kind: 'cursor', environmentName: 'ARCHIMANCY_CURSOR_SECRET' },
            { kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' },
          ],
        },
      },
    }));
    await expect(readLocalApplicationHostFrameworkCredentials(manifest)).resolves.toEqual([
      { kind: 'cursor', environmentName: 'ARCHIMANCY_CURSOR_SECRET' },
      { kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' },
    ]);
  });

  it('admits and normalizes compiler-owned container recipes for target planning', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-runtime-container-'));
    const artifactDirectory = join(root, 'processors', 'example');
    const context = join(artifactDirectory, 'container');
    await mkdir(context, { recursive: true });
    const source = join(artifactDirectory, 'processor.mjs');
    const contents = 'export const ready = true;\n';
    await writeFile(source, contents);
    await writeFile(join(context, 'Dockerfile'), 'FROM node:22.20.0-bookworm-slim\n');
    const digest = `sha256:${createHash('sha256').update(contents).digest('hex')}`;
    const manifest = join(root, 'typekro-composition.json');
    await writeFile(manifest, JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, processors: [{
        name: 'example', nodeId: 'processor.example', source, digest,
        container: {
          image: 'archimancy/example:generated', imageName: 'example', tag: 'generated', baseImage: 'node:22.20.0-bookworm-slim',
          contextPath: context, dockerfilePath: join(context, 'Dockerfile'), entrypoint: '/app/processor.mjs', command: ['node', '/app/processor.mjs'],
          sourceDigest: `sha256:${'b'.repeat(64)}`,
        },
      }] },
    }));

    await expect(readLocalRuntimeArtifacts(manifest, root)).resolves.toEqual([expect.objectContaining({
      nodeId: 'processor.example', role: 'processor', digest,
      container: expect.objectContaining({ contextPath: context, dockerfilePath: join(context, 'Dockerfile') }),
    })]);
  });

  it('admits digest-bound operator dispatchers and their manifests as one local authority artifact', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-operator-'));
    const typekro = join(root, 'typekro');
    const operator = join(root, 'operators', 'example');
    await mkdir(typekro, { recursive: true });
    await mkdir(join(operator, 'bundle'), { recursive: true });
    const source = join(operator, 'bundle', 'handler.js');
    const contents = 'export async function handle() { return JSON.stringify({ operations: [] }); }\n';
    await writeFile(source, contents);
    const digest = `sha256:${createHash('sha256').update(contents).digest('hex')}`;
    const operatorManifest = join(operator, 'operator-manifest.json');
    await writeFile(operatorManifest, JSON.stringify({
      apiVersion: 'archimancy.operator/v1alpha1', kind: 'OperatorBundle',
      spec: { bundle: { artifacts: [{ kind: 'javascript-bundle', path: source, digest }] } },
    }));
    const manifest = join(typekro, 'typekro-composition.json');
    await writeFile(manifest, JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle',
      spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, operators: [{ name: 'example', manifest: operatorManifest, outDir: operator }] },
    }));

    await expect(readLocalRuntimeArtifacts(manifest, root)).resolves.toEqual([{
      name: 'example', nodeId: 'operator.example', role: 'operator', source, manifest: operatorManifest, digest,
    }]);
  });

  it('persists public evidence, isolates credentials, and rejects concurrent ownership', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-supervisor-'));
    const events: string[] = [];
    const driver = fakeDriver(events);
    const io = { cwd: root, stdout: (message: string) => events.push(message), stderr: (message: string) => events.push(message) };
    const first = await startLocalSupervisor(plan(), io, { driver, stateRoot: join(root, 'state'), allocatePort: portBroker() });

    expect(first.state.resources).toEqual([
      { resourceId: 'database', runtimeId: 'runtime:database', kind: 'container' },
      { resourceId: 'web', runtimeId: 'runtime:web', kind: 'process', pid: 4242 },
    ]);
    expect(JSON.stringify(first.state)).not.toContain('generated-secret');
    const credentials = await readFile(join(root, 'state', 'credentials.json'), 'utf8');
    expect(credentials).toMatch(/credential:database:password/);
    expect(credentials).toContain('resolved-worker-token');
    expect(events).toContain('worker-token:resolved-worker-token');
    await expect(startLocalSupervisor(plan(), io, { driver, stateRoot: join(root, 'state'), allocatePort: portBroker() })).rejects.toThrow(/already active/);

    await first.stop();
    expect(events).toEqual(expect.arrayContaining(['healthy:database', 'healthy:web', 'stop:runtime:web', 'stop:runtime:database']));
    expect(events).toContain('schedule-state:web:schedules.json');
  });

  it('retains undeclared credentials across restart without projecting them to workers', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-retained-credential-'));
    const stateRoot = join(root, 'state');
    await mkdir(stateRoot);
    const path = join(stateRoot, 'credentials.json');
    const retainedKey = 'credential:framework:http-context';
    const retainedValue = 'retained-obsolete-context-test-key';
    await writeFile(path, JSON.stringify({ [retainedKey]: retainedValue }), { mode: 0o600 });
    const events: string[] = [];
    const driver = fakeDriver(events);
    const start = driver.startProcess;
    driver.startProcess = async (resource, environment) => {
      expect(JSON.stringify(environment)).not.toContain(retainedValue);
      return start(resource, environment);
    };
    const io = { cwd: root, stdout: (message: string) => events.push(message), stderr: (message: string) => events.push(message) };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = await startLocalSupervisor(plan(), io, { driver, stateRoot, allocatePort: portBroker() });
      try {
        expect(JSON.parse(await readFile(path, 'utf8'))[retainedKey]).toBe(retainedValue);
        expect(JSON.stringify(session.state)).not.toContain(retainedValue);
        expect(events.join('\n')).not.toContain(retainedValue);
      } finally {
        await session.stop();
      }
    }
  });

  it('stops already-started resources when a later dependency fails health', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-supervisor-failure-'));
    const events: string[] = [];
    const driver = fakeDriver(events, 'web');
    const io = { cwd: root, stdout: (message: string) => events.push(message), stderr: (message: string) => events.push(message) };

    await expect(startLocalSupervisor(plan(), io, { driver, stateRoot: join(root, 'state'), allocatePort: portBroker() })).rejects.toThrow('web failed health');
    expect(events).toEqual(expect.arrayContaining(['stop:runtime:web', 'stop:runtime:database']));
  });

  it('reloads only selected process groups while retaining provider containers and credentials', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-reload-'));
    const events: string[] = [];
    const driver = fakeDriver(events);
    const io = { cwd: root, stdout: (message: string) => events.push(message), stderr: (message: string) => events.push(message) };
    const session = await startLocalSupervisor(plan(), io, { driver, stateRoot: join(root, 'state'), allocatePort: portBroker() });
    const credentialsBefore = await readFile(join(root, 'state', 'credentials.json'), 'utf8');
    events.length = 0;

    await session.reload(['web']);

    expect(events).toEqual(expect.arrayContaining(['stop:runtime:web', 'start:web', 'healthy:web', 'Reloaded local groups: web']));
    expect(events).not.toContain('stop:runtime:database');
    expect(events).not.toContain('start:database');
    expect(await readFile(join(root, 'state', 'credentials.json'), 'utf8')).toBe(credentialsBefore);
    await session.stop();
  });

  it('reconciles structural add, provider update, and removal in dependency order under one lease', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-reconcile-'));
    const events: string[] = [];
    const driver = fakeDriver(events);
    const io = { cwd: root, stdout: (message: string) => events.push(message), stderr: (message: string) => events.push(message) };
    const original = plan();
    const session = await startLocalSupervisor(original, io, { driver, stateRoot: join(root, 'state'), allocatePort: portBroker() });
    const originalPort = session.state.bindings['port:web:http'];
    const worker = {
      id: 'worker', kind: 'process' as const, command: 'node', args: ['worker.mjs'], cwd: '.', environment: [],
      watch: ['src'], reloadGroup: 'worker', dependsOn: ['database'], lifecycle: { ownership: 'application' as const, retention: 'ephemeral' as const },
      health: { kind: 'process' as const, timeoutMs: 1_000 }, provenance: { graphNodeId: 'processor.worker' },
    };
    const withWorker: LocalSupervisorPlan = { ...original, resources: [...original.resources, worker] };
    events.length = 0;

    await session.reconcile(withWorker);
    expect(events).toEqual(expect.arrayContaining(['start:worker', 'healthy:worker']));
    expect(events).not.toContain('stop:runtime:database');
    expect(events).not.toContain('stop:runtime:web');

    const updated: LocalSupervisorPlan = {
      ...withWorker,
      resources: withWorker.resources.map((resource) => resource.id === 'database'
        ? { ...resource, image: 'postgres:18-alpine' }
        : resource),
    };
    events.length = 0;
    await session.reconcile(updated);
    expect(events.indexOf('stop:runtime:worker')).toBeLessThan(events.indexOf('stop:runtime:database'));
    expect(events.indexOf('stop:runtime:web')).toBeLessThan(events.indexOf('stop:runtime:database'));
    expect(events.indexOf('start:database')).toBeLessThan(events.indexOf('start:web'));
    expect(events.indexOf('start:database')).toBeLessThan(events.indexOf('start:worker'));
    expect(session.state.bindings['port:web:http']).toBe(originalPort);

    events.length = 0;
    await session.reconcile({ ...updated, resources: updated.resources.filter(({ id }) => id !== 'worker') });
    expect(events).toEqual(expect.arrayContaining(['stop:runtime:worker', 'remove:runtime:worker']));
    expect(events).not.toContain('stop:runtime:database');
    expect(events).not.toContain('stop:runtime:web');
    await session.stop();
  });

  it('restores the previous healthy process plan when structural reconciliation fails', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-rollback-'));
    const events: string[] = [];
    const driver = fakeDriver(events, undefined, (resource) => resource.kind === 'process' && resource.args.includes('--broken'));
    const io = { cwd: root, stdout: (message: string) => events.push(message), stderr: (message: string) => events.push(message) };
    const original = plan();
    const session = await startLocalSupervisor(original, io, { driver, stateRoot: join(root, 'state'), allocatePort: portBroker() });
    const originalPlanDigest = session.state.planDigest;
    const broken: LocalSupervisorPlan = {
      ...original,
      resources: original.resources.map((resource) => resource.id === 'web' && resource.kind === 'process'
        ? { ...resource, args: [...resource.args, '--broken'] }
        : resource),
    };
    events.length = 0;

    await expect(session.reconcile(broken)).rejects.toThrow(/previous healthy plan was restored/u);

    expect(events.filter((event) => event === 'start:web')).toHaveLength(2);
    expect(session.state.planDigest).toBe(originalPlanDigest);
    expect(session.state.resources.some(({ resourceId }) => resourceId === 'web')).toBe(true);
    await session.stop();
  });

  it('requires an exact retain-only manifest before removing a retained resource and preserves detached inventory across reset', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-retain-only-'));
    const events: string[] = [];
    const removals: { readonly resourceId: string; readonly removeRetainedVolumes?: boolean }[] = [];
    const driver = retainedAliasDriver(events, removals);
    const source = retainedAliasPlan();
    const target = { ...source, resources: source.resources.filter(({ id }) => id !== 'database.legacy') };
    const stateRoot = join(root, 'state');
    const session = await startLocalSupervisor(source, { cwd: root, stdout() {}, stderr() {} }, { driver, stateRoot, allocatePort: portBroker() });
    const exact = retainOnlyRequest(session.state.leaseId, source, target);
    events.length = 0;

    const invalid: (LocalRetainOnlyTransitionRequest | undefined)[] = [
      undefined,
      { ...exact, leaseId: 'stale-lease' },
      { ...exact, sourcePlanDigest: 'sha256:stale' },
      { ...exact, removedResources: [] },
      { ...exact, removedResources: [...exact.removedResources, { resourceId: 'unrelated', runtimeId: 'runtime:unrelated', kind: 'container', volumes: [] }] },
      { ...exact, preservedResources: exact.preservedResources.map((resource) => ({ ...resource, runtimeId: 'changed-physical-id' })) },
    ];
    for (const request of invalid) {
      await expect(session.reconcile(target, request)).rejects.toThrow(/retain-only|Retain-only/u);
      expect(events).toEqual([]);
      expect(removals).toEqual([]);
    }
    const changedPhysicalTarget = {
      ...target,
      resources: target.resources.map((resource) => resource.kind === 'container' && resource.id === 'database.canonical'
        ? { ...resource, volumes: resource.volumes.map((volume) => ({ ...volume, name: 'replacement-volume' })) }
        : resource),
    };
    await expect(session.reconcile(
      changedPhysicalTarget,
      retainOnlyRequest(session.state.leaseId, source, changedPhysicalTarget),
    )).rejects.toThrow('changes physical identity');
    expect(events).toEqual([]);
    expect(removals).toEqual([]);

    await session.reconcile(target, exact);
    expect(removals).toEqual([{ resourceId: 'database.legacy', removeRetainedVolumes: false }]);
    expect(session.state.retainedInventory).toEqual([
      expect.objectContaining({
        volumeId: 'volume:legacy',
        resourceId: 'database.legacy',
        sourceRuntimeId: 'runtime:database.legacy',
        sourcePlanDigest: digestLocalSupervisorPlan(source),
        lastLifecycleOwner: 'application',
      }),
    ]);
    const transition = JSON.parse(await readFile(join(stateRoot, 'retain-only-transition.json'), 'utf8')) as { readonly status: string };
    expect(transition.status).toBe('committed');

    events.length = 0;
    await session.reset();
    expect(events).not.toContain('remove:runtime:database.legacy:true');
    expect(JSON.parse(await readFile(join(stateRoot, 'retained-inventory.json'), 'utf8'))).toMatchObject({
      apiVersion: 'archimancy.localRetainedInventory/v1alpha1',
      volumes: [expect.objectContaining({ volumeId: 'volume:legacy' })],
    });
  });

  it('recovers an exact retain-only transition after a lost removal acknowledgement without restarting the obsolete writer', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-retain-recovery-'));
    const stateRoot = join(root, 'state');
    const events: string[] = [];
    const removals: { readonly resourceId: string; readonly removeRetainedVolumes?: boolean }[] = [];
    let loseAcknowledgement = true;
    const driver = retainedAliasDriver(events, removals);
    const remove = driver.remove;
    driver.remove = async (resource, options) => {
      await remove(resource, options);
      if (resource.resourceId === 'database.legacy' && loseAcknowledgement) {
        loseAcknowledgement = false;
        throw new Error('lost remove acknowledgement');
      }
    };
    const source = retainedAliasPlan();
    const target = { ...source, resources: source.resources.filter(({ id }) => id !== 'database.legacy') };
    const first = await startLocalSupervisor(source, { cwd: root, stdout() {}, stderr() {} }, { driver, stateRoot, allocatePort: portBroker() });
    const request = retainOnlyRequest(first.state.leaseId, source, target);

    await expect(first.reconcile(target, request)).rejects.toThrow('lost remove acknowledgement');
    expect(JSON.parse(await readFile(join(stateRoot, 'retain-only-transition.json'), 'utf8'))).toMatchObject({ status: 'prepared' });
    const activeResetEvents = events.length;
    const activeResetRemovals = removals.length;
    await expect(first.reset()).rejects.toThrow('Local reset refused while retain-only transition');
    expect(events).toHaveLength(activeResetEvents);
    expect(removals).toHaveLength(activeResetRemovals);
    await first.stop();
    const stoppedResetEvents = events.length;
    const stoppedResetRemovals = removals.length;
    await expect(resetLocalSupervisor(stateRoot, { cwd: root, stdout() {}, stderr() {} }, driver))
      .rejects.toThrow('Local reset refused while retain-only transition');
    expect(events).toHaveLength(stoppedResetEvents);
    expect(removals).toHaveLength(stoppedResetRemovals);
    events.length = 0;

    const recovered = await startLocalSupervisor(target, { cwd: root, stdout() {}, stderr() {} }, { driver, stateRoot, allocatePort: portBroker() });
    const recoveredLeaseId = recovered.state.leaseId;
    try {
      expect(events.filter((event) => event === 'start:database.legacy')).toHaveLength(0);
      expect(removals.filter(({ resourceId }) => resourceId === 'database.legacy')).toHaveLength(2);
      expect(recovered.state.retainedInventory).toEqual([
        expect.objectContaining({ volumeId: 'volume:legacy', sourceRuntimeId: 'runtime:database.legacy' }),
      ]);
      expect(JSON.parse(await readFile(join(stateRoot, 'retain-only-transition.json'), 'utf8'))).toMatchObject({
        status: 'committed', completedRemovedResourceIds: ['database.legacy'],
      });
      const targetReady = JSON.parse(await readFile(join(stateRoot, 'retain-only-transition.json'), 'utf8')) as Record<string, unknown>;
      targetReady.status = 'target-ready';
      delete targetReady.committedAt;
      await writeFile(join(stateRoot, 'retain-only-transition.json'), `${JSON.stringify(targetReady, null, 2)}\n`);
    } finally {
      await recovered.stop();
    }

    events.length = 0;
    const completedRemovalCount = removals.filter(({ resourceId }) => resourceId === 'database.legacy').length;
    const committed = await startLocalSupervisor(target, { cwd: root, stdout() {}, stderr() {} }, { driver, stateRoot, allocatePort: portBroker() });
    try {
      expect(events).not.toContain('start:database.legacy');
      expect(removals.filter(({ resourceId }) => resourceId === 'database.legacy')).toHaveLength(completedRemovalCount);
      expect(JSON.parse(await readFile(join(stateRoot, 'retain-only-transition.json'), 'utf8'))).toMatchObject({
        status: 'committed',
        completedRemovedResourceIds: ['database.legacy'],
        recoveryLeaseIds: expect.arrayContaining([recoveredLeaseId, committed.state.leaseId]),
      });
    } finally {
      await committed.stop();
    }
  });

  it('fails closed on unknown retained transition and inventory schemas before driver mutation', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-retain-schema-'));
    const events: string[] = [];
    const removals: { readonly resourceId: string; readonly removeRetainedVolumes?: boolean }[] = [];
    const driver = retainedAliasDriver(events, removals);
    const transitionStateRoot = join(root, 'transition-state');
    await mkdir(transitionStateRoot, { recursive: true });
    await writeFile(join(transitionStateRoot, 'retain-only-transition.json'), JSON.stringify({
      apiVersion: 'archimancy.localRetainOnlyTransition/v2',
    }));

    await expect(startLocalSupervisor(
      retainedAliasPlan(),
      { cwd: root, stdout() {}, stderr() {} },
      { driver, stateRoot: transitionStateRoot, allocatePort: portBroker() },
    )).rejects.toThrow('unsupported apiVersion');
    await expect(access(join(transitionStateRoot, 'lease.json'))).rejects.toThrow();
    await writeFile(join(transitionStateRoot, 'retain-only-transition.json'), 'null');
    await expect(startLocalSupervisor(
      retainedAliasPlan(),
      { cwd: root, stdout() {}, stderr() {} },
      { driver, stateRoot: transitionStateRoot, allocatePort: portBroker() },
    )).rejects.toThrow('is malformed');
    await expect(access(join(transitionStateRoot, 'lease.json'))).rejects.toThrow();
    expect(events).toEqual([]);
    expect(removals).toEqual([]);
    await writeFile(join(transitionStateRoot, 'retain-only-transition.json'), JSON.stringify({
      apiVersion: 'archimancy.localRetainOnlyTransition/v1alpha1',
      status: 'unknown',
    }));
    await expect(startLocalSupervisor(
      retainedAliasPlan(),
      { cwd: root, stdout() {}, stderr() {} },
      { driver, stateRoot: transitionStateRoot, allocatePort: portBroker() },
    )).rejects.toThrow('is malformed');
    await expect(access(join(transitionStateRoot, 'lease.json'))).rejects.toThrow();

    const inventoryStateRoot = join(root, 'inventory-state');
    await mkdir(inventoryStateRoot, { recursive: true });
    await writeFile(join(inventoryStateRoot, 'retained-inventory.json'), JSON.stringify({
      apiVersion: 'archimancy.localRetainedInventory/v2',
      volumes: [],
    }));
    await expect(resetLocalSupervisor(inventoryStateRoot, { cwd: root, stdout() {}, stderr() {} }, driver))
      .rejects.toThrow('unsupported apiVersion');
    await writeFile(join(inventoryStateRoot, 'retained-inventory.json'), JSON.stringify({
      apiVersion: 'archimancy.localRetainedInventory/v1alpha1',
      volumes: [null],
    }));
    await expect(resetLocalSupervisor(inventoryStateRoot, { cwd: root, stdout() {}, stderr() {} }, driver))
      .rejects.toThrow('is malformed');
    await writeFile(join(inventoryStateRoot, 'retained-inventory.json'), 'false');
    await expect(resetLocalSupervisor(inventoryStateRoot, { cwd: root, stdout() {}, stderr() {} }, driver))
      .rejects.toThrow('is malformed');
    expect(events).toEqual([]);
    expect(removals).toEqual([]);
  });

  it('serializes reset behind an admitted reconcile and rechecks pending retain-only intent before cleanup', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-retain-reset-race-'));
    const stateRoot = join(root, 'state');
    const events: string[] = [];
    const removals: { readonly resourceId: string; readonly removeRetainedVolumes?: boolean }[] = [];
    const driver = retainedAliasDriver(events, removals);
    const sourceBase = retainedAliasPlan();
    const applicationProcess = {
      id: 'process.app', kind: 'process' as const, command: 'node', args: [], cwd: '.',
      environment: [], watch: [], reloadGroup: 'app', dependsOn: ['database.canonical'],
      lifecycle: { ownership: 'application' as const, retention: 'ephemeral' as const },
      health: { kind: 'process' as const, timeoutMs: 1_000 }, provenance: { graphNodeId: 'server.app' },
    };
    const source: LocalSupervisorPlan = { ...sourceBase, resources: [...sourceBase.resources, applicationProcess] };
    const target: LocalSupervisorPlan = { ...source, resources: source.resources.filter(({ id }) => id !== 'database.legacy') };
    let releaseReload!: () => void;
    let observeReload!: () => void;
    const reloadPaused = new Promise<void>((resolvePause) => { observeReload = resolvePause; });
    const reloadRelease = new Promise<void>((resolveRelease) => { releaseReload = resolveRelease; });
    let pauseNextApplicationStop = true;
    const stop = driver.stop;
    driver.stop = async (resource) => {
      if (resource.resourceId === 'process.app' && pauseNextApplicationStop) {
        pauseNextApplicationStop = false;
        observeReload();
        await reloadRelease;
      }
      await stop(resource);
    };
    const remove = driver.remove;
    driver.remove = async (resource, options) => {
      await remove(resource, options);
      if (resource.resourceId === 'database.legacy') throw new Error('lost remove acknowledgement');
    };
    const session = await startLocalSupervisor(source, { cwd: root, stdout() {}, stderr() {} }, {
      driver, stateRoot, allocatePort: portBroker(),
    });
    const request = retainOnlyRequest(session.state.leaseId, source, target);

    const reload = session.reload(['app']);
    await reloadPaused;
    const reconcile = session.reconcile(target, request);
    const reset = session.reset();
    const reconcileRejected = expect(reconcile).rejects.toThrow('lost remove acknowledgement');
    const resetRejected = expect(reset).rejects.toThrow('Local reset refused while retain-only transition');
    releaseReload();
    await reload;
    await reconcileRejected;
    await resetRejected;
    expect(removals.filter(({ resourceId }) => resourceId === 'database.legacy'))
      .toEqual([{ resourceId: 'database.legacy', removeRetainedVolumes: false }]);
    expect(removals.some(({ removeRetainedVolumes }) => removeRetainedVolumes === true)).toBe(false);
    await session.stop();
  });

  it('recovers a retained transition after target startup fails without removing a detached volume twice', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-retain-target-recovery-'));
    const stateRoot = join(root, 'state');
    const events: string[] = [];
    const removals: { readonly resourceId: string; readonly removeRetainedVolumes?: boolean }[] = [];
    const driver = retainedAliasDriver(events, removals);
    const startContainer = driver.startContainer;
    let failTarget = false;
    driver.startContainer = async (resource, environment, ports, identity) => {
      if (failTarget && resource.id === 'database.canonical') {
        failTarget = false;
        throw new Error('target startup interrupted');
      }
      return startContainer(resource, environment, ports, identity);
    };
    const source = retainedAliasPlan();
    const target = {
      ...source,
      resources: source.resources
        .filter(({ id }) => id !== 'database.legacy')
        .map((resource) => resource.id === 'database.canonical'
          ? { ...resource, image: 'postgres:17.1-alpine' }
          : resource),
    };
    const first = await startLocalSupervisor(source, { cwd: root, stdout() {}, stderr() {} }, { driver, stateRoot, allocatePort: portBroker() });
    const request = retainOnlyRequest(first.state.leaseId, source, target);
    failTarget = true;

    await expect(first.reconcile(target, request)).rejects.toThrow('removed writers remain stopped');
    expect(JSON.parse(await readFile(join(stateRoot, 'retain-only-transition.json'), 'utf8'))).toMatchObject({
      status: 'target-failed', completedRemovedResourceIds: ['database.legacy'],
    });
    expect(first.state.planDigest).toBe(digestLocalSupervisorPlan(source));
    await first.stop();
    events.length = 0;

    const recovered = await startLocalSupervisor(target, { cwd: root, stdout() {}, stderr() {} }, { driver, stateRoot, allocatePort: portBroker() });
    try {
      expect(events).not.toContain('start:database.legacy');
      expect(removals.filter(({ resourceId }) => resourceId === 'database.legacy')).toHaveLength(1);
      expect(recovered.state.retainedInventory).toEqual([
        expect.objectContaining({ volumeId: 'volume:legacy', sourceRuntimeId: 'runtime:database.legacy' }),
      ]);
      expect(JSON.parse(await readFile(join(stateRoot, 'retain-only-transition.json'), 'utf8'))).toMatchObject({
        status: 'committed', completedRemovedResourceIds: ['database.legacy'],
      });
    } finally {
      await recovered.stop();
    }
  });

  it.each(['crash', 'stable', 'reload'])('bounds crash loops and permits recovery after %s', async (recovery) => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-crash-budget-'));
    const events: string[] = [];
    const controlled = controlledExitDriver(events);
    const io = { cwd: root, stdout: (message: string) => events.push(message), stderr: (message: string) => events.push(message) };
    const session = await startLocalSupervisor(plan(), io, { driver: controlled.driver, stateRoot: join(root, 'state'), allocatePort: portBroker() });
    let clock: ReturnType<typeof vi.spyOn> | undefined;
    try {
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        controlled.exit('web');
        await expect.poll(() => events.some((event) => event.includes(`web exited unexpectedly and recovered on attempt ${attempt}.`)), { timeout: 5000 }).toBe(true);
      }
      if (recovery === 'stable') {
        const advanced = Date.now() + 60_001;
        clock = vi.spyOn(Date, 'now').mockReturnValue(advanced);
      }
      if (recovery === 'reload') await session.reload();
      controlled.exit('web');
      if (recovery !== 'crash') {
        await expect.poll(() => events.filter((event) => event.includes('web exited unexpectedly and recovered on attempt 1.')).length).toBe(2);
        expect(events.filter((event) => event === 'start:web')).toHaveLength(recovery === 'reload' ? 8 : 7);
      } else {
        expect((await session.failed).message).toContain('exhausted automatic recovery');
        expect(events.filter((event) => event === 'start:web')).toHaveLength(6);
      }
      expect(events.filter((event) => event === 'start:database')).toHaveLength(1);
    } finally {
      clock?.mockRestore();
      await session.stop();
    }
  }, 15_000);

  it('recovers an unexpectedly exited process without restarting retained providers', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-recovery-'));
    const events: string[] = [];
    const controlled = controlledExitDriver(events);
    const io = { cwd: root, stdout: (message: string) => events.push(message), stderr: (message: string) => events.push(message) };
    const session = await startLocalSupervisor(plan(), io, { driver: controlled.driver, stateRoot: join(root, 'state'), allocatePort: portBroker() });
    events.length = 0;

    controlled.exit('web');
    await expect.poll(() => events.filter((event) => event === 'start:web').length).toBe(1);
    await expect.poll(() => events.some((event) => /web exited unexpectedly and recovered/u.test(event))).toBe(true);

    expect(events).toEqual(expect.arrayContaining(['healthy:web', expect.stringMatching(/web exited unexpectedly and recovered/u)]));
    expect(events).not.toContain('start:database');
    expect(session.state.resources.find(({ resourceId }) => resourceId === 'web')?.runtimeId).toBe('runtime:web:2');
    await session.stop();
  });

  it('reloads, recovers, restarts, and resets a real supervised process under the persisted lease', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-process-live-'));
    const stateRoot = join(root, 'state');
    const boots = join(root, 'boots.txt');
    const source = join(root, 'server.mjs');
    await writeFile(source, [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "import { createServer } from 'node:http';",
      `const path = ${JSON.stringify(boots)};`,
      "let count = 0; try { count = Number(readFileSync(path, 'utf8')); } catch {}",
      "writeFileSync(path, String(count + 1));",
      "const server = createServer((_request, response) => { response.statusCode = 200; response.end('ready'); });",
      "server.listen(Number(process.env.PORT), '127.0.0.1');",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)));",
    ].join('\n'));
    const livePlan: LocalSupervisorPlan = {
      apiVersion: 'archimancy.localSupervisor/v1alpha1', application: 'live-process', target: 'aws-local', profile: 'developer', projectDigest: 'sha256:live-process', diagnostics: [],
      bindings: [
        { id: 'port:web:http', owner: 'web', kind: 'port', sensitivity: 'public' },
        { id: 'endpoint:web:http', owner: 'web', kind: 'endpoint', sensitivity: 'public' },
      ],
      resources: [{
        id: 'web', kind: 'process', command: process.execPath, args: [source], cwd: root,
        environment: [{ name: 'PORT', binding: 'port:web:http' }], watch: ['src'], reloadGroup: 'web', dependsOn: [],
        lifecycle: { ownership: 'application', retention: 'ephemeral' },
        health: { kind: 'http', path: '/', portBinding: 'port:web:http', timeoutMs: 5_000 }, provenance: { graphNodeId: 'server.web' },
      }],
    };
    const messages: string[] = [];
    const io = { cwd: root, stdout: (message: string) => messages.push(message), stderr: (message: string) => messages.push(message) };
    const first = await startLocalSupervisor(livePlan, io, { stateRoot });
    const firstPort = first.state.bindings['port:web:http'];
    let second: Awaited<ReturnType<typeof startLocalSupervisor>> | undefined;
    try {
      await expect.poll(async () => Number(await readFile(boots, 'utf8'))).toBe(1);
      await first.reload(['web']);
      await expect.poll(async () => Number(await readFile(boots, 'utf8'))).toBe(2);
      const pid = first.state.resources.find(({ resourceId }) => resourceId === 'web')?.pid;
      expect(pid).toBeDefined();
      if (pid) process.kill(pid, 'SIGKILL');
      await expect.poll(async () => Number(await readFile(boots, 'utf8')), { timeout: 5_000 }).toBe(3);
      await first.stop();

      second = await startLocalSupervisor(livePlan, io, { stateRoot });
      await expect.poll(async () => Number(await readFile(boots, 'utf8'))).toBe(4);
      expect(second.state.bindings['port:web:http']).toBe(firstPort);
      await second.reset();
      expect(await access(stateRoot).then(() => true).catch(() => false)).toBe(false);
    } finally {
      await second?.stop();
      await first.stop();
    }
  });

  it('reclaims a stale supervisor lease, stops the orphaned child, and preserves its public endpoint', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-supervisor-crash-'));
    const stateRoot = join(root, 'state');
    const source = join(root, 'server.mjs');
    await writeFile(source, [
      "import { createServer } from 'node:http';",
      "const server = createServer((_request, response) => { response.statusCode = 200; response.end('ready'); });",
      "server.listen(Number(process.env.PORT), '127.0.0.1');",
      "process.on('SIGTERM', () => server.close(() => process.exit(0)));",
    ].join('\n'));
    const livePlan: LocalSupervisorPlan = {
      apiVersion: 'archimancy.localSupervisor/v1alpha1', application: 'crash-recovery', target: 'aws-local', profile: 'developer', projectDigest: 'sha256:crash-recovery', diagnostics: [],
      bindings: [
        { id: 'port:web:http', owner: 'web', kind: 'port', sensitivity: 'public' },
        { id: 'endpoint:web:http', owner: 'web', kind: 'endpoint', sensitivity: 'public' },
      ],
      resources: [{
        id: 'web', kind: 'process', command: process.execPath, args: [source], cwd: root,
        environment: [{ name: 'PORT', binding: 'port:web:http' }], watch: ['src'], reloadGroup: 'web', dependsOn: [],
        lifecycle: { ownership: 'application', retention: 'ephemeral' },
        health: { kind: 'http', path: '/', portBinding: 'port:web:http', timeoutMs: 5_000 }, provenance: { graphNodeId: 'server.web' },
      }],
    };
    const planPath = join(root, 'plan.json');
    await writeFile(planPath, JSON.stringify(livePlan));
    const owner = spawn(process.execPath, [
      resolve('packages/cli/test/fixtures/local-supervisor-owner.mjs'),
      resolve('packages/cli/dist/local-supervisor.js'),
      planPath,
      stateRoot,
    ], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let recovered: Awaited<ReturnType<typeof startLocalSupervisor>> | undefined;
    try {
      const ready = await readFirstJsonLine(owner.stdout);
      expect(ready).toMatchObject({ ready: true });
      const persisted = JSON.parse(await readFile(join(stateRoot, 'state.json'), 'utf8')) as { readonly bindings: Record<string, string | number>; readonly resources: readonly { readonly pid?: number }[] };
      const orphanPid = persisted.resources[0]?.pid;
      const retainedPort = persisted.bindings['port:web:http'];
      expect(orphanPid).toBeDefined();
      owner.kill('SIGKILL');
      await once(owner, 'exit');
      if (orphanPid) expect(processIsAliveForTest(orphanPid)).toBe(true);

      recovered = await startLocalSupervisor(livePlan, { cwd: root, stdout() {}, stderr() {} }, { stateRoot });
      expect(recovered.state.bindings['port:web:http']).toBe(retainedPort);
      if (orphanPid) expect(processIsAliveForTest(orphanPid)).toBe(false);
      await recovered.reset();
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) owner.kill('SIGKILL');
      await recovered?.stop();
    }
  });

  it('forwards declared host credentials without leaking unrelated ambient variables or persisting values', async () => {
    const root = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-local-environment-'));
    const output = join(root, 'environment.json');
    const io = { cwd: root, stdout() {}, stderr() {} };
    const isolatedPlan = hostEnvironmentPlan(root, output);
    const hostEnvironment = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      DECLARED_CREDENTIAL: 'declared-value',
      DECLARED_JSON_CREDENTIAL: JSON.stringify({ username: 'user@example.test' }),
      UNDECLARED_CREDENTIAL: 'must-not-cross-boundary',
    };

    await expect(startLocalSupervisor(isolatedPlan, io, {
      stateRoot: join(root, 'missing-state'),
      hostEnvironment: { PATH: process.env.PATH, HOME: process.env.HOME },
    })).rejects.toThrow(/DECLARED_CREDENTIAL.*unavailable/u);

    const session = await startLocalSupervisor(isolatedPlan, io, {
      stateRoot: join(root, 'state'),
      hostEnvironment,
    });
    const observed = await readJsonEventually(output);
    expect(observed).toEqual({ declared: 'declared-value', encodedUser: 'user%40example.test', pathPresent: true });
    expect(JSON.stringify(session.state)).not.toContain('declared-value');
    expect(JSON.stringify(session.state)).not.toContain('must-not-cross-boundary');
    const credentials = await readFile(join(root, 'state', 'credentials.json'), 'utf8');
    expect(credentials).not.toContain('declared-value');
    expect(credentials).not.toContain('must-not-cross-boundary');
    await session.stop();
  });
});

async function readJsonEventually(path: string): Promise<unknown> {
  let last: unknown;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      return JSON.parse(await readFile(path, 'utf8'));
    } catch (cause) {
      last = cause;
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
  }
  throw last;
}

async function readFirstJsonLine(stream: NodeJS.ReadableStream): Promise<unknown> {
  return new Promise((resolveLine, reject) => {
    let buffered = '';
    const timeout = setTimeout(() => reject(new Error('Timed out waiting for the local supervisor owner.')), 10_000);
    stream.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      const newline = buffered.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timeout);
      resolveLine(JSON.parse(buffered.slice(0, newline)));
    });
    stream.on('error', (cause) => { clearTimeout(timeout); reject(cause); });
    stream.on('end', () => { clearTimeout(timeout); reject(new Error('Local supervisor owner exited before reporting readiness.')); });
  });
}

function processIsAliveForTest(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function hostEnvironmentPlan(root: string, output: string): LocalSupervisorPlan {
  return {
    apiVersion: 'archimancy.localSupervisor/v1alpha1',
    application: 'environment-isolation',
    target: 'aws-local',
    profile: 'developer',
    projectDigest: 'sha256:environment-isolation',
    diagnostics: [],
    bindings: [{
      id: 'host-environment:declared',
      owner: 'authority:host-environment',
      kind: 'hostEnvironment',
      sensitivity: 'sensitive',
      sourceEnvironment: 'DECLARED_CREDENTIAL',
    }, {
      id: 'host-environment:json-username',
      owner: 'authority:host-environment',
      kind: 'hostEnvironment',
      sensitivity: 'sensitive',
      sourceEnvironment: 'DECLARED_JSON_CREDENTIAL',
      sourceProperty: 'username',
    }],
    resources: [
      {
        id: 'authority:host-environment', kind: 'external', provider: 'operation-host-environment', responsibility: 'test authority',
        dependsOn: [], lifecycle: { ownership: 'external', retention: 'external' }, health: { kind: 'external', timeoutMs: 100 },
        provenance: { graphNodeId: 'framework.hostEnvironment' },
      },
      {
        id: 'probe', kind: 'process', command: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(process.argv[1], JSON.stringify({ declared: process.env.DECLARED, encodedUser: process.env.ENCODED_USER, leaked: process.env.UNDECLARED_CREDENTIAL, pathPresent: Boolean(process.env.PATH) })); setInterval(() => {}, 1000);`, output],
        cwd: root,
        environment: [
          { name: 'DECLARED', binding: 'host-environment:declared' },
          { name: 'ENCODED_USER', template: [{ kind: 'binding', binding: 'host-environment:json-username', transform: 'uriComponent' }] },
        ],
        watch: [], reloadGroup: 'probe', dependsOn: [], lifecycle: { ownership: 'application', retention: 'ephemeral' },
        health: { kind: 'process', timeoutMs: 1_000 }, provenance: { graphNodeId: 'probe' },
      },
    ],
  };
}

function fakeDriver(
  events: string[],
  failHealth?: string,
  failHealthWhen?: (resource: Parameters<LocalSupervisorDriver['waitHealthy']>[0]) => boolean,
): LocalSupervisorDriver {
  return {
    async startContainer(resource) { events.push(`start:${resource.id}`); return { resourceId: resource.id, runtimeId: `runtime:${resource.id}`, kind: 'container' }; },
    async startProcess(resource, environment) {
      events.push(`start:${resource.id}`);
      if (environment.ARCHIMANCY_SCHEDULE_STATE_PATH) events.push(`schedule-state:${resource.id}:${environment.ARCHIMANCY_SCHEDULE_STATE_PATH.split('/').at(-1)}`);
      if (environment.WORKER_TOKEN) events.push(`worker-token:${environment.WORKER_TOKEN}`);
      return { resourceId: resource.id, runtimeId: `runtime:${resource.id}`, kind: 'process', pid: 4242 };
    },
    async waitHealthy(resource) {
      if (resource.id === failHealth || failHealthWhen?.(resource)) throw new Error(`${resource.id} failed health`);
      events.push(`healthy:${resource.id}`);
    },
    async stop(resource) { events.push(`stop:${resource.runtimeId}`); },
    async remove(resource) { events.push(`remove:${resource.runtimeId}`); },
    async resolveBindings(resource) {
      return resource.readyOutputs?.length ? { [resource.readyOutputs[0]!.binding]: 'resolved-worker-token' } : {};
    },
  };
}

function controlledExitDriver(events: string[]): {
  readonly driver: LocalSupervisorDriver;
  exit(resourceId: string): void;
} {
  const exits = new Map<string, () => void>();
  const counts = new Map<string, number>();
  return {
    driver: {
      async startContainer(resource) {
        const count = (counts.get(resource.id) ?? 0) + 1;
        counts.set(resource.id, count);
        events.push(`start:${resource.id}`);
        return { resourceId: resource.id, runtimeId: `runtime:${resource.id}:${count}`, kind: 'container' };
      },
      async startProcess(resource) {
        const count = (counts.get(resource.id) ?? 0) + 1;
        counts.set(resource.id, count);
        events.push(`start:${resource.id}`);
        return { resourceId: resource.id, runtimeId: `runtime:${resource.id}:${count}`, kind: 'process', pid: 4_242 + count };
      },
      async waitHealthy(resource) { events.push(`healthy:${resource.id}`); },
      async stop(resource) {
        events.push(`stop:${resource.runtimeId}`);
        exits.get(resource.runtimeId)?.();
      },
      async remove(resource) { events.push(`remove:${resource.runtimeId}`); },
      async resolveBindings(resource) {
        return resource.readyOutputs?.length ? { [resource.readyOutputs[0]!.binding]: 'resolved-worker-token' } : {};
      },
      waitForExit(resource) {
        return new Promise<void>((resolveExit) => exits.set(resource.runtimeId, resolveExit));
      },
    },
    exit(resourceId) {
      const count = counts.get(resourceId);
      const runtimeId = count ? `runtime:${resourceId}:${count}` : undefined;
      if (!runtimeId || !exits.get(runtimeId)) throw new Error(`No monitored runtime for ${resourceId}.`);
      exits.get(runtimeId)!();
    },
  };
}

function portBroker(): () => Promise<number> {
  let port = 41_000;
  return async () => port++;
}

function retainedAliasPlan(): LocalSupervisorPlan {
  const database = (id: string, volume: string) => ({
    id,
    kind: 'container' as const,
    image: 'postgres:17-alpine',
    ports: [],
    environment: [],
    volumes: [{ name: volume, mountPath: '/var/lib/postgresql/data', retained: true }],
    dependsOn: [],
    lifecycle: { ownership: 'application' as const, retention: 'retained' as const },
    health: { kind: 'process' as const, timeoutMs: 1_000 },
    provenance: { graphNodeId: `provider.${id}` },
  });
  return {
    apiVersion: 'archimancy.localSupervisor/v1alpha1',
    application: 'retained-aliases',
    target: 'aws-local',
    profile: 'starter',
    projectDigest: 'sha256:retained-aliases',
    diagnostics: [],
    bindings: [],
    resources: [database('database.canonical', 'canonical'), database('database.legacy', 'legacy')],
  };
}

function retainOnlyRequest(
  leaseId: string,
  source: LocalSupervisorPlan,
  target: LocalSupervisorPlan,
): LocalRetainOnlyTransitionRequest {
  return {
    apiVersion: 'archimancy.localRetainOnlyTransitionRequest/v1alpha1',
    transitionId: 'retain-alias-transition-v1',
    application: source.application,
    target: source.target,
    profile: source.profile,
    projectDigest: source.projectDigest,
    leaseId,
    sourcePlanDigest: digestLocalSupervisorPlan(source),
    targetPlanDigest: digestLocalSupervisorPlan(target),
    removedResources: [{ resourceId: 'database.legacy', runtimeId: 'runtime:database.legacy', kind: 'container', volumes: [{ id: 'volume:legacy', retained: true }] }],
    preservedResources: [{ resourceId: 'database.canonical', runtimeId: 'runtime:database.canonical', kind: 'container', volumes: [{ id: 'volume:canonical', retained: true }] }],
  };
}

function retainedAliasDriver(
  events: string[],
  removals: { resourceId: string; removeRetainedVolumes?: boolean }[],
): LocalSupervisorDriver {
  return {
    async startContainer(resource) {
      events.push(`start:${resource.id}`);
      const suffix = resource.id.split('.').at(-1);
      return { resourceId: resource.id, runtimeId: `runtime:${resource.id}`, kind: 'container', volumes: [{ id: `volume:${suffix}`, retained: true }] };
    },
    async startProcess(resource) { events.push(`start:${resource.id}`); return { resourceId: resource.id, runtimeId: `runtime:${resource.id}`, kind: 'process', pid: 4242 }; },
    async waitHealthy(resource) { events.push(`healthy:${resource.id}`); },
    async stop(resource) { events.push(`stop:${resource.runtimeId}`); },
    async remove(resource, options) {
      removals.push({
        resourceId: resource.resourceId,
        ...(options?.removeRetainedVolumes !== undefined
          ? { removeRetainedVolumes: options.removeRetainedVolumes }
          : {}),
      });
      events.push(`remove:${resource.runtimeId}:${String(options?.removeRetainedVolumes)}`);
    },
    async resolveBindings() { return {}; },
  };
}

function plan(): LocalSupervisorPlan {
  return {
    apiVersion: 'archimancy.localSupervisor/v1alpha1', application: 'demo', target: 'aws-local', profile: 'starter', projectDigest: 'sha256:demo', diagnostics: [],
    bindings: [
      { id: 'credential:database:password', owner: 'database', kind: 'credential', sensitivity: 'sensitive' },
      { id: 'endpoint:database:postgres', owner: 'database', kind: 'endpoint', sensitivity: 'public' },
      { id: 'workflow:database:worker-token', owner: 'database', kind: 'targetOutput', sensitivity: 'sensitive' },
      { id: 'port:web:http', owner: 'web', kind: 'port', sensitivity: 'public' },
      { id: 'endpoint:web:http', owner: 'web', kind: 'endpoint', sensitivity: 'public' },
    ],
    resources: [
      {
        id: 'web', kind: 'process', command: 'bun', args: ['run', 'dev'], cwd: '.', environment: [{ name: 'DATABASE_URL', binding: 'endpoint:database:postgres' }, { name: 'WORKER_TOKEN', binding: 'workflow:database:worker-token' }, { name: 'PORT', binding: 'port:web:http' }], watch: ['src'], reloadGroup: 'web', dependsOn: ['database'], lifecycle: { ownership: 'application', retention: 'ephemeral' }, health: { kind: 'http', portBinding: 'port:web:http', path: '/healthz', timeoutMs: 1_000 }, provenance: { graphNodeId: 'server.web' },
      },
      {
        id: 'database', kind: 'container', image: 'postgres:17-alpine', ports: [{ name: 'postgres', containerPort: 5432, protocol: 'tcp' }], environment: [{ name: 'POSTGRES_PASSWORD', binding: 'credential:database:password' }], volumes: [], readyOutputs: [{ binding: 'workflow:database:worker-token', command: ['token', 'create'], encoding: 'trimmed-stdout' }], dependsOn: [], lifecycle: { ownership: 'application', retention: 'retained' }, health: { kind: 'tcp', portBinding: 'endpoint:database:postgres', timeoutMs: 1_000 }, provenance: { graphNodeId: 'provider.database' },
      },
    ],
  };
}
