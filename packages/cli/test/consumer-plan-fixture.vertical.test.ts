import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationKubernetesApiClientLabel, applicationKubernetesApiClientLabelValue, readApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { neutralIdentityPlatformOutputs, neutralProductSpec } from '../../deployment-compiler/test/fixtures/eks-product-spec.js';
import { recordApplicationConsumerPlanFixture, replayApplicationConsumerPlanFixture } from '../src/consumer-plan-fixture.js';

// The real emission is exercised by the compiler's own suites and by replaying recorded product fixtures through
// `check:consumer-plans`; here its result is controlled so each refusal is a neutral, exact case.
const emission = vi.hoisted((): { result: unknown; failure: unknown; outputDirectories: string[] } => ({ result: undefined, failure: undefined, outputDirectories: [] }));
vi.mock('@archimancy/compiler', async original => ({
  ...await original<typeof import('@archimancy/compiler')>(),
  emitApplicationDeploymentGraph: async (request: { readonly outputDirectory: string }) => {
    emission.outputDirectories.push(request.outputDirectory);
    if (emission.failure) throw emission.failure;
    return emission.result;
  },
}));

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
beforeEach(() => { emission.result = undefined; emission.failure = undefined; emission.outputDirectories = []; });

const namespace = 'guestbook-staging';
const workload = (name: string, memory: string, replicas: number, labels: Record<string, string> = {}) => ({ id: name, template: {
  apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name, namespace },
  spec: { replicas, template: { metadata: { labels: { app: name, ...labels } }, spec: {
    containers: [{ name: 'main', resources: { requests: { cpu: '100m', memory }, limits: { cpu: '500m', memory } } }] } } } } });

async function digests(root: string): Promise<Record<string, string>> {
  const rows = await readdir(root, { recursive: true, withFileTypes: true });
  return Object.fromEntries(await Promise.all(rows.filter(row => row.isFile()).map(async row => {
    const path = join(row.parentPath, row.name);
    return [path.slice(root.length), createHash('sha256').update(await readFile(path)).digest('hex')];
  })));
}

/** A compiled-bundle folder with absolute paths, a code bundle and the graph it names, plus platform outputs. */
async function recorded(options: { readonly quota?: { readonly cpu: string; readonly memory: string; readonly pods: number }; readonly outputs?: unknown } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-consumer-plan-fixture-'));
  roots.push(root);
  const compile = join(root, 'project', 'out', 'typekro');
  await mkdir(join(compile, 'http', 'api'), { recursive: true });
  const graphPath = join(compile, 'application-graph.json');
  await writeFile(graphPath, JSON.stringify({ apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph',
    metadata: { name: 'guestbook', namespace }, nodes: [], edges: [], providerRequirements: [], providerBindings: [] }));
  await writeFile(join(compile, 'typekro-composition.json'), JSON.stringify({ spec: {
    applicationGraph: { apiVersion: 'archimancy.appGraph/v1alpha1', path: graphPath, digest: `sha256:${'a'.repeat(64)}` },
    http: [{ name: 'api', manifest: join(compile, 'http', 'api', 'manifest.json') }] } }));
  await writeFile(join(compile, 'http', 'api', 'manifest.json'), '{}');
  await writeFile(join(compile, 'http', 'api', 'server.mjs'), 'export const code = true;\n');
  const outputs = join(root, 'platform-outputs.v1.json');
  await writeFile(outputs, JSON.stringify(options.outputs ?? neutralIdentityPlatformOutputs()));
  const fixture = join(root, 'fixture');
  await recordApplicationConsumerPlanFixture({ out: fixture, bundlePath: join(compile, 'typekro-composition.json'),
    projectRoot: join(root, 'project'), profile: 'aws-platform',
    instance: { name: 'guestbook', namespace, spec: { name: 'guestbook', profile: 'starter' } },
    spec: neutralProductSpec(options.quota ? { quota: options.quota } : {}), peers: [], machineHistory: [], platformOutputs: outputs });
  return { root, compile, fixture };
}

describe('consumer plan fixtures', () => {
  it('records the compiler JSON without code bundles and replays a private copy, leaving the fixture byte-identical', async () => {
    const { compile, fixture } = await recorded();
    const files = await readdir(join(fixture, 'compile'), { recursive: true });
    expect(files).toContain(join('http', 'api', 'manifest.json'));
    expect(files.some(file => file.endsWith('.mjs'))).toBe(false);
    const recordedFixture = JSON.parse(await readFile(join(fixture, 'fixture.json'), 'utf8'));
    expect(recordedFixture).toMatchObject({ apiVersion: 'archimancy.consumerPlanFixture/v1alpha1', product: 'guestbook', environment: 'staging',
      compileRoot: compile, bundle: 'typekro-composition.json', instance: { namespace } });
    const before = await digests(fixture);
    emission.result = { resources: [workload('api', '256Mi', 2)] };
    const replay = await replayApplicationConsumerPlanFixture(fixture);
    expect(replay).toMatchObject({ namespace, findings: [] });
    expect(replay.objects).toBeGreaterThan(1);
    expect(await digests(fixture)).toEqual(before);
    // The emission wrote to the replay's own scratch directory, never beside the recorded or copied bundle.
    expect(emission.outputDirectories).toHaveLength(1);
    expect(emission.outputDirectories[0]?.startsWith(fixture)).toBe(false);
    expect(emission.outputDirectories[0]?.startsWith(compile)).toBe(false);
  });

  it('reproduces a tenant quota too small for the generated workloads at their rollout peak', async () => {
    const { fixture } = await recorded({ quota: { cpu: '4', memory: '2Gi', pods: 96 } });
    emission.result = { resources: [workload('api', '1Gi', 2), workload('worker', '512Mi', 1)] };
    const replay = await replayApplicationConsumerPlanFixture(fixture);
    expect(replay.findings).toEqual([expect.objectContaining({ check: 'quota', code: 'CONSUMER_PLAN_QUOTA_EXCEEDED', object: 'ResourceQuota/tenant',
      message: expect.stringContaining('allows requests.memory 2048Mi; the rollout peak needs 4096Mi') })]);
  });

  it('reproduces Kubernetes API egress that the published facts cannot prove', async () => {
    const outputs = neutralIdentityPlatformOutputs();
    const { fixture } = await recorded({ outputs });
    emission.result = { resources: [workload('gateway', '128Mi', 1, { [applicationKubernetesApiClientLabel]: applicationKubernetesApiClientLabelValue })] };
    const withoutService = readApplicationAwsPlatformOutputs(JSON.stringify({ ...outputs, cluster: { ...outputs.cluster, serviceCidr: undefined } }));
    expect((await replayApplicationConsumerPlanFixture(fixture, { facts: withoutService })).findings).toEqual([
      expect.objectContaining({ check: 'kubernetes-api-reachability', code: 'CONSUMER_PLAN_KUBERNETES_API_NOT_PROVABLE' })]);
    // Once the platform publishes its Service range, the tenant's generated policy admits both destinations.
    const withService = readApplicationAwsPlatformOutputs(JSON.stringify({ ...outputs, cluster: { ...outputs.cluster, serviceCidr: '172.20.0.0/16' } }));
    expect((await replayApplicationConsumerPlanFixture(fixture, { facts: withService })).findings).toEqual([]);
  });

  it('reproduces a deployment graph refused for an unplaced execution, by its own code', async () => {
    const { fixture } = await recorded();
    emission.failure = new Error('Application deployment graph is invalid: [DEPLOYMENT_GRAPH_INVALID] Runtime-access envelope execution '
      + 'archimancy://applications/guestbook/execution-boundaries/6%3Aserver%7C38%3Aserver.standalone%7C0%3A is not assigned to a physical workload.');
    expect((await replayApplicationConsumerPlanFixture(fixture)).findings).toEqual([expect.objectContaining({
      check: 'graph', code: 'DEPLOYMENT_GRAPH_INVALID', message: expect.stringContaining('is not assigned to a physical workload') })]);
  });

  it('refuses a directory that is not a fixture', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-consumer-plan-empty-'));
    roots.push(root);
    await writeFile(join(root, 'fixture.json'), '{"apiVersion":"other"}');
    await expect(replayApplicationConsumerPlanFixture(root)).rejects.toThrow(/CONSUMER_PLAN_FIXTURE_INVALID/u);
  });
});
