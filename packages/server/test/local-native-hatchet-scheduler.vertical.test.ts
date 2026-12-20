import { gunzipSync } from 'node:zlib';
import { lstat, mkdtemp, realpath, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { applicationRuntimeEndpointEnvironmentName, validateApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { createApiLocalNativeCompilerIssuer, isApiCompilerIssuedLocalWorkloads } from '../src/local-native-compiler-issuer.js';

it('compiles original exported workflow schedules with the selected same-root Hatchet Scheduler', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-hatchet-scheduler-')));
  try {
    const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'native-http-application',
      entrypoint: resolve('packages/server/test/fixtures/local-native-hatchet-scheduler-app.ts'), compositionName: 'composition',
      profile: 'local', privateArtifactRoot: root, releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {},
      environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy.json')] });
    const issued = await issuer.issue('development');
    const workloads = issued?.compilerExecution?.workloads;
    if (!workloads) throw new Error('Missing genuine API-owned workloads');
    expect(isApiCompilerIssuedLocalWorkloads(workloads)).toBe(true);
    const scheduler = issued.compilerExecution?.selectedPlan.implementations.find(value => value.identity.provider.export === 'Scheduler.hatchet');
    const control = workloads.processes.find(process => process.artifact.nodeId.startsWith('schedule-control.'));
    if (!scheduler || !control) throw new Error('Missing selected scheduler control');
    const credential = workloads.workflows?.find(value => value.workloadIdentity === control.nodeId);
    expect(credential).toBeDefined();
    expect(control.dependencyNodeIds).toContain(credential?.readinessNodeId);
    expect(control.props.environmentNames).toEqual(expect.arrayContaining(['HATCHET_CLIENT_HOST_PORT',
      'HATCHET_CLIENT_API_URL', 'HATCHET_CLIENT_TLS_STRATEGY', 'HATCHET_CLIENT_TOKEN']));
    const source = gunzipSync(await readFile(join(dirname(control.artifact.source), 'gateway.generated.ts.gz'))).toString('utf8');
    expect(source).toContain('token: requiredEnv(binding.tokenEnvironment)');
    expect(source).toContain('hostPort: requiredEnv(binding.hostPortEnvironment)');
    expect(source).not.toContain('process.env[binding.hostPortEnvironment] ?? binding.hostPort');
    expect(source).not.toContain('process.env[binding.tokenEnvironment] ?? process.env.HATCHET_CLIENT_TOKEN');
    expect(workloads.contribution.nodes.some(node => node.id.includes(scheduler.id))).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);


it('refuses an unbound original scheduler before runtime bundling rather than projecting the legacy target', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-unbound-scheduler-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.unbound-hatchet-scheduler-'));
  try {
    const source = await readFile(resolve('packages/server/test/fixtures/local-native-hatchet-scheduler-app.ts'), 'utf8');
    const entrypoint = join(sourceRoot, 'application.ts');
    await writeFile(entrypoint, source.replace('  profile.provide(Scheduler, localScheduler);', ''));
    const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'native-http-application',
      entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
      releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, environment: 'fresh',
      genericSupervisorRecordPaths: [join(root, 'legacy.json')] });
    await expect(issuer.issue('development')).rejects.toThrow(/LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED: reactive:schedule-control.native-http-application; providers=provider.scheduler; schedules=schedule\.\S+\. Provide a Scheduler/);
    await expect(lstat(join(root, 'runtime'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 90_000);


it('issues the exact same-root schedule-control endpoint and internal authority to a public schedule-calling processor', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'native-schedule-caller-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.native-schedule-caller-'));
  try {
    const original = await readFile(resolve('packages/server/test/fixtures/local-native-hatchet-scheduler-app.ts'), 'utf8');
    const entrypoint = join(sourceRoot, 'application.ts');
    await writeFile(entrypoint, original.replace('app, defineApplicationProviderRuntime', 'app, event, schedule, defineApplicationProviderRuntime')
      .replace('export const composition = application.composition;', `
export const Tick = schedule({ id: 'neutral.tick.v1', input: type({ id: 'string' }), overlapBy: ({ id }) => id,
  requirements: { configuration: 'dynamic', cardinality: 'high' } }, async ({ id }) => ({ id }));
const Changed = event('neutral.changed.v1', { payload: type({ id: 'string', revision: 'string' }) });
const state = application.database.bind('neutral-stream-state', { provider: binding, schema: {} });
const Changes = application.stream(Changed, { database: state, retention: { maxAgeSeconds: 3600 },
  partitionBy: ({ id }) => id, authorize: () => false });
Changes.onEvent(async function configureNeutralTick(input) {
  await Tick.schedule({ id: input.id, revision: input.revision, every: '1h', input: { id: input.id } });
});
export const composition = application.composition;`));
    const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'native-http-application',
      entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
      releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, environment: 'fresh',
      genericSupervisorRecordPaths: [join(root, 'legacy.json')] });
    const issued = await issuer.issue('development'), workloads = issued?.compilerExecution?.workloads;
    if (!workloads) throw new Error('Missing actual compiled schedule caller');
    const caller = workloads.processes.find(process => process.artifact.nodeId === 'streamProcessor.configure-neutral-tick');
    const control = workloads.processes.find(process => process.artifact.nodeId === 'schedule-control.native-http-application');
    if (!caller || !control) throw new Error('Missing same-root caller/control');
    const environmentName = applicationRuntimeEndpointEnvironmentName(control.artifact.nodeId);
    expect(caller.artifact.runtimeEndpoints).toContainEqual({ nodeId: control.artifact.nodeId, environmentName });
    expect(caller.props.environmentNames).toContain(environmentName);
    expect(caller.props.environmentNames).not.toContain('ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT');
    expect(caller.dependencyNodeIds).toContain(control.nodeId);
    expect(caller.artifact.frameworkCredentials).toContainEqual({ kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' });
    expect(control.artifact.frameworkCredentials).toContainEqual({ kind: 'internal-operation', environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' });
    expect(caller.artifact.requiredNativeEnvironment).toEqual({ apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1',
      coverage: 'compiler-registered-readers',
      environmentNames: ['ARCHIMANCY_DATABASE_NEUTRAL_STREAM_STATE_URL', 'ARCHIMANCY_INTERNAL_OPERATION_SECRET', environmentName] });
    expect(validateApplicationRuntimeArtifact(caller.artifact)).toEqual([]);
    const generated = gunzipSync(await readFile(join(dirname(caller.artifact.source), 'stream-processor.generated.ts.gz'))).toString('utf8');
    expect(generated).toContain(`new URL('/__archimancy/v1/internal/schedules/manage', requiredEnv("${environmentName}")).toString()`);
    expect(generated).not.toContain("requiredEnv('ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT')");
  } finally { await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 90000);


it('carries the selected declared physical tuple through the genuine issuer and materialization without provider execution', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'native-hatchet-physical-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.native-hatchet-physical-'));
  let issuer: ReturnType<typeof createApiLocalNativeCompilerIssuer> | undefined;
  try {
    const source = await readFile(resolve('packages/server/test/fixtures/local-native-hatchet-scheduler-app.ts'), 'utf8');
    const entrypoint = join(sourceRoot, 'application.ts');
    await writeFile(entrypoint, source.replace("name: 'native-lifetime-hatchet',",
      "physical: { databasePort: 25441, apiPort: 25442, grpcPort: 25443 }, name: 'native-lifetime-hatchet',"));
    issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'native-http-application',
      entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
      releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, environment: 'fresh',
      genericSupervisorRecordPaths: [join(root, 'legacy.json')] });
    const selected = await issuer.issue('development');
    const workflow = selected?.selection.managedWorkflows?.[0];
    expect(workflow?.allocation).toMatchObject({ databasePort: 25441, apiPort: 25442, grpcPort: 25443 });
    expect(selected?.executionMaterialization?.managedWorkflows?.[0]).toEqual(workflow?.allocation);
    expect(selected?.compilerExecution?.selectedPlan.implementations.find(value => value.identity.provider.export === 'WorkflowEngine.hatchet')?.configuration)
      .toMatchObject({ physical: { databasePort: 25441, apiPort: 25442, grpcPort: 25443 } });
    expect(workflow?.physicalDeclarationDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(selected?.migration).toMatchObject({ state: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' });
  } finally {
    await issuer?.close();
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
}, 180_000);
