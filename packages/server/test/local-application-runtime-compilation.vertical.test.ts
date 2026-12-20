import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { applicationSourceWorkspaceRoot, discoverApplicationGraphWithExports } from '@archimancy/compiler';
import { applicationAlchemyOperationalIdentity } from '@archimancy/deployment-alchemy/operational-identity';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { expect, it } from 'vitest';
import { recoverRetainedDebugMember } from '../../compiler/src/artifacts/retained-debug-capsule.js';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { createApiLocalNativeCompilerIssuer, isApiCompilerIssuedLocalWorkloads } from '../src/local-native-compiler-issuer.js';
import { executeApiLocalNativeFreshCapability } from '../src/local-native-execution-dispatch.js';
import type { LocalNativeFreshExecutionCapability } from '../src/local-native-operation-authority.js';
import { createLocalNativeOperationAuthority } from '../src/local-native-operation-authority.js';
import { captureLocalNativeSourceRevision } from '../src/local-native-source-revision.js';

it('compiles an actual public HTTP application into API-owned generated workload declarations', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-runtime-')));
  const entrypoint = resolve('packages/server/test/fixtures/local-native-http-application.ts');
  const options = { operationId: 'development', application: 'native-http-application', entrypoint,
    compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
    releasedSnapshotRoot: join(root, 'released-v071'), configurationEnvironment: {},
    environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'old-state.json')] };
  const issuer = createApiLocalNativeCompilerIssuer({ ...options, environment: 'fresh' });
  try {
    const issued = await issuer.issue('development');
    if (!issued?.compilerExecution) throw new Error('Missing API-issued provider compiler input');
    const compiled = issued.compilerExecution.workloads;
    if (!compiled) throw new Error('API issuer did not connect generated workloads');
    expect(isApiCompilerIssuedLocalWorkloads(compiled)).toBe(true);
    expect(isApiCompilerIssuedLocalWorkloads(structuredClone(compiled))).toBe(false);
    expect(compiled.processes).toHaveLength(1);
    expect(compiled.processes[0]?.artifact).toMatchObject({ role: 'http', nodeId: 'server.api' });
    expect(compiled.processes[0]?.props.args[0]).toContain(join(root, 'runtime'));
    const readiness = compiled.processes[0]?.props.healthUrl;
    if (!readiness) throw new Error('Missing generated loopback readiness');
    expect(new URL(readiness)).toMatchObject({ protocol: 'http:', hostname: '127.0.0.1', pathname: '/readyz' });
    expect(Number(new URL(readiness).port)).toBeGreaterThan(0);
    expect(compiled.processes[0]?.props.sourceArtifact.digest).toBe(compiled.processes[0]?.artifact.digest);
    expect(issued.selection.workloads?.physicalResourceIds).toEqual(compiled.contribution.nodes.map(node => node.id).sort());
    expect(issued.executionMaterialization?.workloadDigest).toBe(issued.selection.workloads?.digest);
    expect(issued.selection.physicalResourceIds).toHaveLength(3);
    const store = await openLocalNativeAtomicOperationStore(join(root, 'authority'), {
      application: options.application, operationId: options.operationId, apiOwner: 'runtime-compilation-fixture' });
    try {
      const authority = createLocalNativeOperationAuthority(store, issuer);
      const admitted = await authority.admit('development');
      expect(admitted.selection.workloads).toEqual(issued.selection.workloads);
      expect(admitted.selection.applicationPlanDigest).toBe(issued.selection.applicationPlanDigest);
      if (!issued.executionMaterialization) throw new Error('Missing compiler execution materialization');
      const unexpectedEffect = async (): Promise<never> => { throw new Error('Unexpected effect before compiler validation'); };
      const capability: LocalNativeFreshExecutionCapability = {
        authority: admitted, materialization: issued.executionMaterialization,
        compilerExecution: issued.compilerExecution,
        lease: { identity: applicationAlchemyOperationalIdentity({ application: options.application, name: options.operationId }),
          owner: 'inert-compiler-check', token: 'unused', acquiredAt: '2026-10-06T00:00:00.000Z', epoch: 1,
          assertCurrent: unexpectedEffect, heartbeat: unexpectedEffect, readRecord: unexpectedEffect,
          listRecordKeys: unexpectedEffect, commitRecord: unexpectedEffect },
      };
      await expect(executeApiLocalNativeFreshCapability({ ...capability,
        compilerExecution: { ...issued.compilerExecution, workloads: structuredClone(compiled) },
      }, { stateRoot: root }, unexpectedEffect)).rejects.toThrow('COMPILER_EXECUTION_AUTHORITY_INVALID');
      await expect(executeApiLocalNativeFreshCapability({ ...capability,
        materialization: { ...issued.executionMaterialization, workloadDigest: `sha256:${'f'.repeat(64)}` },
      }, { stateRoot: root }, unexpectedEffect)).rejects.toThrow('COMPILER_EXECUTION_AUTHORITY_INVALID');
      // Valid compilation cannot accidentally fall through the old finite
      // provider-only executor and publish Ready for an unowned workload.
      await expect(executeApiLocalNativeFreshCapability(capability, { stateRoot: root }, unexpectedEffect))
        .rejects.toThrow('LOCAL_APPLICATION_LIFETIME_REQUIRED');
      // State-machine control only: real issued compilation and SQLite claim,
      // inert readiness receipt. No process, Docker or SQL acceptance here.
      const lifetime = createLocalNativeOperationAuthority(store, issuer, { async observe({ selection, assertCurrent }) {
        await assertCurrent();
        return { apiVersion: 'archimancy.localNativeFreshObservation/v1alpha1', observedAt: '2026-10-06T00:00:00.000Z',
          checks: ['artifact-roots', 'containers', 'generic-supervisor-records', 'host-ports', 'retained-volumes'],
          implementations: [...new Set(selection.members.map(member => member.implementationId))],
          genericSupervisorRecordPaths: selection.freshObservation.genericSupervisorRecordPaths,
          daemonContexts: [{ context: 'inert-daemon', daemonId: 'inert-fixture-daemon' }], collisions: [] };
      } });
      const terminal = await lifetime.runApplication('development', true, async (active, lifecycle) => {
        const process = active.compilerExecution?.workloads?.processes[0];
        if (!process) throw new Error('Missing issued application process');
        const processReceipt = { nodeId: process.nodeId, pid: 99510, healthUrl: process.props.healthUrl,
          configurationDigest: process.props.configurationDigest };
        const processes = [processReceipt];
        await active.lease.assertCurrent();
        await expect(lifecycle.ready([{ ...processReceipt, nodeId: 'runtime:foreign' }]))
          .rejects.toThrow('READINESS_RECEIPT_INVALID');
        const ready = await lifecycle.ready(processes);
        expect(ready).toMatchObject({ revision: 3, epoch: active.lease.epoch,
          applicationExecution: { state: 'ready', processes } });
        expect(ready.execution).toBeUndefined();
        expect(await lifetime.liveApplicationStatus('development')).toEqual(ready);
        await expect(lifetime.admit('development')).rejects.toThrow('FRONTIER_UNRESOLVED');
        const candidate = await lifecycle.refresh();
        expect(await lifetime.liveApplicationStatus('development')).toEqual(ready);
        await expect(lifecycle.beginUpdate({ ...candidate })).rejects.toThrow('LOCAL_APPLICATION_UPDATE_CANDIDATE_STALE');
        expect(await lifetime.liveApplicationStatus('development')).toEqual(ready);
        await lifecycle.beginUpdate(candidate);
        expect(await lifetime.liveApplicationStatus('development')).toMatchObject({
          revision: 4, applicationExecution: { state: 'updating', processes: [] },
        });
        const updated = await lifecycle.ready(processes);
        expect(updated.revision).toBe(5);
        const declined = await lifecycle.refresh();
        await lifecycle.beginUpdate(declined);
        await expect(lifecycle.rollbackUpdate(declined, [{ ...processReceipt, configurationDigest: `sha256:${'f'.repeat(64)}` }]))
          .rejects.toThrow('LOCAL_APPLICATION_ROLLBACK_RECEIPT_INVALID');
        // A process relaunched by the rollback serves the previous declaration under a new pid.
        const relaunched = [{ ...processReceipt, pid: 99511 }];
        await lifecycle.rollbackUpdate(declined, relaunched);
        expect(await lifetime.liveApplicationStatus('development')).toEqual({ ...updated, revision: 7,
          applicationExecution: { ...updated.applicationExecution, processes: relaunched } });
        return { apiVersion: 'archimancy.localNativeApplicationCompletion/v1alpha1',
          retainedIdentityDigest: `sha256:${'a'.repeat(64)}`,
          implementations: [...new Set(active.authority.selection.members.map(member => member.implementationId))].sort() };
      });
      expect(terminal).toMatchObject({ revision: 8, applicationExecution: { state: 'stopped', processes: [] } });
      expect(terminal.execution).toBeUndefined();
      expect(terminal.epoch).toBeUndefined();
      expect(terminal.pending).toBeUndefined();
      expect(await lifetime.admit('development')).toEqual(terminal);
    } finally { store.close(); }
  } finally {
    await issuer.close();
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);

it('reproves selected role bootstrap configuration in the Local compiler child', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-profile-bootstrap-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.api-profile-bootstrap-'));
  const entrypoint = join(sourceRoot, 'application.ts');
  const issuer = createApiLocalNativeCompilerIssuer({
    operationId: 'development', application: 'native-http-application',
    entrypoint, compositionName: 'composition', profile: 'local',
    privateArtifactRoot: root, releasedSnapshotRoot: join(root, 'released-v071'),
    configurationEnvironment: { OPERATOR_ID: 'neutral-operator', OPERATOR_ISSUER: 'https://identity.example.test',
      OPERATOR_SUBJECT: 'neutral-subject' },
    environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'old-state.json')],
  });
  try {
    const template = await readFile(resolve('packages/server/test/fixtures/local-native-http-application.ts'), 'utf8');
    await writeFile(entrypoint, "import { config } from '@archimancy/archimancy';\n"
      + template.replace('export const composition', `
application.role('operator').bootstrapFromProfile('local', IdentityProvider, {
  kind: 'human', id: config.env('OPERATOR_ID'), issuer: config.env('OPERATOR_ISSUER'),
  subject: config.env('OPERATOR_SUBJECT'),
});
export const composition`));
    const issued = await issuer.issue('development');
    const workloads = issued?.compilerExecution?.workloads;
    expect(isApiCompilerIssuedLocalWorkloads(workloads)).toBe(true);
    expect(workloads?.processes.map(process => process.artifact.nodeId)).toEqual(['server.api']);
  } finally {
    await issuer.close();
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);

// Allow time for two isolated compiler calls under shared load.
it('recompiles the consuming workload from a side installation while keeping its sibling digest', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-side-revision-')));
  const installs = await mkdtemp(resolve('packages/e2e/test/fixtures/.api-side-revision-'));
  const issuer = createApiLocalNativeCompilerIssuer({
    operationId: 'development', application: 'native-http-application',
    entrypoint: join(installs, 'original', 'app.ts'), compositionName: 'composition', profile: 'local',
    privateArtifactRoot: root, releasedSnapshotRoot: join(root, 'released-v071'), configurationEnvironment: {},
    environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'old-state.json')],
  });
  try {
    const template = await readFile(resolve('packages/server/test/fixtures/local-native-http-application.ts'), 'utf8');
    const source = "import { message } from 'neutral-local-revision';\n"
      + template.replace("'generated application is running'", 'message')
        .replace('export const composition', `export const SiblingPing = application.http('sibling').post('ping', '/ping', {
  input: type({}), output: type({ message: 'string' }),
}, async () => ({ message: 'neutral-stable-sibling' })).public();
export const composition`);
    for (const [name, version] of [['original', '1.0.0'], ['candidate', '2.0.0']] as const) {
      const workspace = join(installs, name);
      const dependency = join(workspace, 'node_modules', 'neutral-local-revision');
      await mkdir(dependency, { recursive: true });
      await writeFile(join(workspace, 'app.ts'), source);
      await writeFile(join(workspace, 'package.json'), JSON.stringify({
        name: 'neutral-side-revision', dependencies: { 'neutral-local-revision': version },
      }));
      await writeFile(join(workspace, 'bun.lock'), JSON.stringify({
        lockfileVersion: 1, workspaces: { '': { dependencies: { 'neutral-local-revision': version } } },
        packages: { 'neutral-local-revision': [`neutral-local-revision@${version}`, '', {}] },
      }));
      await writeFile(join(dependency, 'package.json'), JSON.stringify({
        name: 'neutral-local-revision', version, type: 'module', exports: './index.mjs',
      }));
      await writeFile(join(dependency, 'index.mjs'), `export const message = 'neutral-dependency-${version}';`);
    }
    const beforeExecution = (await issuer.issue('development'))?.compilerExecution;
    const before = beforeExecution?.workloads;
    const prepared = await captureLocalNativeSourceRevision(join(installs, 'candidate', 'app.ts'), applicationSourceWorkspaceRoot);
    const afterExecution = (await issuer.issue('development', prepared))?.compilerExecution;
    const after = afterExecution?.workloads;
    if (!before || !after || !beforeExecution || !afterExecution) throw new Error('Missing compiled side installation');
    const workloadProcess = (workloads: typeof before, nodeId: string) => {
      const found = workloads.processes.find(value => value.artifact.nodeId === nodeId);
      if (!found) throw new Error('Missing compiled HTTP workload');
      return found.props;
    };
    const previous = workloadProcess(before, 'server.api'), candidate = workloadProcess(after, 'server.api');
    expect(afterExecution.selectedPlan).toEqual(beforeExecution.selectedPlan);
    expect(after.requirementsDigest).toBe(before.requirementsDigest);
    expect(candidate.configurationDigest).not.toBe(previous.configurationDigest);
    expect(await readFile(previous.sourceArtifact.path, 'utf8')).toContain('neutral-dependency-1.0.0');
    expect(await readFile(candidate.sourceArtifact.path, 'utf8')).toContain('neutral-dependency-2.0.0');
    const incumbentSibling = workloadProcess(before, 'server.sibling');
    const candidateSibling = workloadProcess(after, 'server.sibling');
    expect(candidateSibling.sourceArtifact.digest).toBe(incumbentSibling.sourceArtifact.digest);
    expect(candidateSibling.configurationDigest).toBe(incumbentSibling.configurationDigest);
    expect(candidate.healthUrl).toBe(previous.healthUrl);
  } finally {
    await issuer.close();
    await rm(installs, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
}, 180_000);

it('keeps a profile-selected host identity identical between API discovery and compilation when a web manifest exists', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-built-web-identity-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.api-built-web-identity-'));
  const entrypoint = join(sourceRoot, 'app.ts');
  try {
    await cp(resolve('packages/compiler/test/fixtures/native-local-http-migration.ts'), entrypoint);
    for (const path of ['native-local-http-migrations', 'native-local-http-after.sql']) {
      await cp(resolve('packages/compiler/test/fixtures', path), join(sourceRoot, path), { recursive: true });
    }
    await mkdir(join(sourceRoot, '.archimancy/web-artifacts'), { recursive: true });
    await mkdir(join(sourceRoot, '.output/server'), { recursive: true });
    const code = 'export const inertIdentityFixture = true;';
    const sha = (value: string) => createHash('sha256').update(value).digest('hex');
    await writeFile(join(sourceRoot, '.output/server/index.mjs'), code);
    const artifacts = [{ path: 'server/index.mjs', bytes: Buffer.byteLength(code), digest: sha(code) }];
    await writeFile(join(sourceRoot, '.archimancy/web-artifacts/server.json'), JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol,
      apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'app.ts', output: '.output', target: 'server',
      entrypoint: 'server/index.mjs', artifacts, digest: `sha256:${sha(JSON.stringify(artifacts))}`,
    }));
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local', isolation: 'worker' });
    if (!discovered.ok) throw new Error(discovered.error.message);
    const hosts = discovered.value.graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'ApplicationHost');
    expect(hosts.map(node => node.id)).toEqual(['provider.application-host']);
    const identities = discovered.value.graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
    expect(identities.map(node => node.id)).toEqual(['provider.identity-provider']);
    const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'native-http-application',
      entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
      releasedSnapshotRoot: join(root, 'released-v071'), configurationEnvironment: {}, environment: 'fresh',
      genericSupervisorRecordPaths: [join(root, 'legacy-state.json')] });
    const issued = await issuer.issue('development');
    const workloads = issued?.compilerExecution?.workloads;
    const host = workloads?.processes.find(process => process.props.environmentNames.includes('HOST'));
    if (!workloads || !host) throw new Error('Missing API-issued built web workload');
    expect(host.artifact.nodeId).toBe(hosts[0]?.id);
    expect(host.artifact.executionNodeIds).toEqual([...hosts, ...identities].map(node => node.id));
    expect(isApiCompilerIssuedLocalWorkloads(workloads)).toBe(true);
    expect(isApiCompilerIssuedLocalWorkloads(structuredClone(workloads))).toBe(false);
    expect(await readFile(host.artifact.source, 'utf8')).toContain('context/server/index.mjs');
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);

it('joins a real public journal-bound model migration before generated HTTP without a Secret surrogate', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-migrated-runtime-')));
  try {
    const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'native-http-application',
      entrypoint: resolve('packages/compiler/test/fixtures/native-local-http-migration.ts'), compositionName: 'composition',
      profile: 'local', privateArtifactRoot: root, releasedSnapshotRoot: join(root, 'released-v071'),
      configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'old-state.json')] });
    const issued = await issuer.issue('development');
    const workloads = issued?.compilerExecution?.workloads;
    if (!workloads) throw new Error('Missing source-issued application workloads');
    expect(isApiCompilerIssuedLocalWorkloads(workloads)).toBe(true);
    expect(workloads.migrations).toHaveLength(1);
    const migration = workloads.migrations[0];
    if (!migration) throw new Error('Missing migration');
    expect(migration.artifact.spec.postgresMigration?.schemaVersion).toBe('archimancy.postgresMigration/v1alpha5');
    expect(migration.artifact.spec.credentialProjections).toBeUndefined();
    expect(migration.artifact.spec.postgresMigration?.retainedExecution?.afterFrameworkSqlDigest).toMatch(/^sha256:/u);
    expect(workloads.processes.some(process => process.dependencyNodeIds.includes(migration.nodeId))).toBe(true);
    expect(workloads.contribution.nodes.some(node => node.id === migration.nodeId
      && node.spec.resourceType === 'alchemy/Local/PostgresMigration')).toBe(true);
    expect(issued?.selection.managedEventLogs).toHaveLength(1);
    expect(issued?.executionMaterialization?.managedEventLogs).toHaveLength(1);
    const eventLog = issued?.executionMaterialization?.managedEventLogs?.[0];
    if (!eventLog) throw new Error('Missing actual managed transport allocation');
    expect(issued?.selection.physicalResourceIds).toEqual(expect.arrayContaining([
      `${eventLog.implementationId}.data`, `${eventLog.implementationId}.container`, `${eventLog.implementationId}.stream`,
    ]));
    expect(workloads.processes.filter(process => process.props.environmentNames.includes('HOST'))).toHaveLength(1);
    const processor = workloads.processes.find(process => process.artifact.role === 'processor');
    if (!processor) throw new Error('Missing generated processor');
    const databaseConnections = workloads.connections.filter(connection => connection.workloadIdentity === processor.nodeId);
    expect(databaseConnections).toHaveLength(1);
    expect(processor.props.environmentNames).toContain(databaseConnections[0]?.connectionEnvName);
    // Recover the exact generated entrypoint from the retained debug capsule.
    // Bundled dependencies can retain their own generic connection defaults.
    const processorDirectory = dirname(processor.artifact.source);
    const debugRoot = resolve(processorDirectory, '../..');
    const processorSource = (await recoverRetainedDebugMember(debugRoot,
      relative(debugRoot, join(processorDirectory, 'processor.generated.ts')))).toString('utf8');
    expect(processorSource).toContain(`const processorDatabaseUrl = requiredEnv(${JSON.stringify(databaseConnections[0]?.connectionEnvName)});`);
    expect(processorSource).not.toContain('process.env.DATABASE_URL');
    expect(processorSource).not.toContain('Missing required environment variable DATABASE_URL');
    expect(workloads.consumers).toHaveLength(1);
    const consumer = workloads.consumers?.[0];
    if (!consumer) throw new Error('Missing generated processor consumer');
    expect(consumer).toMatchObject({ workloadIdentity: processor.nodeId, name: processor.artifact.eventConsumer?.name,
      ackWaitMs: 30_000, maxDeliver: 5 });
    expect(processor.dependencyNodeIds).toContain(consumer.nodeId);
    expect(workloads.contribution.edges).toContainEqual({ from: consumer.streamNodeId, to: consumer.nodeId, relationship: 'requiresReady' });
    expect(workloads.contribution.edges).toContainEqual({ from: consumer.nodeId, to: processor.nodeId, relationship: 'requiresReady' });
    expect(workloads.eventLogs?.length).toBeGreaterThan(0);
    for (const connection of workloads.eventLogs ?? []) {
      expect(workloads.processes.find(process => process.nodeId === connection.workloadIdentity)?.dependencyNodeIds)
        .toContain(connection.readinessNodeId);
    }
    expect(issued?.selection.physicalResourceIds).toHaveLength(2 + 3 + workloads.contribution.nodes.length);
    if (!issued) throw new Error('Missing source-issued managed selection');
    const store = await openLocalNativeAtomicOperationStore(join(root, 'managed-authority'), {
      application: issued.selection.application, operationId: 'development', apiOwner: 'managed-inventory-fixture' });
    try {
      // Admission only: no fresh physical observation or provider effect.
      const authority = createLocalNativeOperationAuthority(store, issuer);
      const admitted = await authority.admit('development');
      expect(admitted.selection.managedEventLogs).toEqual(issued.selection.managedEventLogs);
      expect(admitted.selection.workloads?.processResourceIds).toEqual(workloads.processes.map(value => value.nodeId).sort());
      expect(admitted.selection.workloads?.migrationResourceIds).toEqual([migration.nodeId]);
      expect(admitted.selection.workloads?.consumerResourceIds).toEqual([consumer.nodeId]);
      expect(admitted.selection.physicalResourceIds).toEqual(issued.selection.physicalResourceIds);
    } finally { store.close(); }
    expect(isApiCompilerIssuedLocalWorkloads(structuredClone(workloads))).toBe(false);
  } finally { await rm(root, { recursive: true }); }
}, 90_000);


it('admits ordered supplemental migrations from original public Local source without downgrading the v6 contract', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-ordered-native-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.api-ordered-native-'));
  const entrypoint = join(sourceRoot, 'app.ts');
  try {
    await cp(resolve('packages/compiler/test/fixtures/native-local-http-migration.ts'), entrypoint);
    for (const path of ['native-local-http-migrations', 'native-local-http-after.sql']) {
      await cp(resolve('packages/compiler/test/fixtures', path), join(sourceRoot, path), { recursive: true });
    }
    await writeFile(join(sourceRoot, 'native-local-http-migrations/zzzz_ordered.sql'), 'SELECT 1;\n');
    const issuer = createApiLocalNativeCompilerIssuer({ operationId: 'development', application: 'native-http-application',
      entrypoint, compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
      releasedSnapshotRoot: join(root, 'released-v071'), configurationEnvironment: {}, environment: 'fresh',
      genericSupervisorRecordPaths: [join(root, 'old-state.json')] });
    const issued = await issuer.issue('development');
    const workloads = issued?.compilerExecution?.workloads;
    const migration = workloads?.migrations[0];
    if (!workloads || !migration) throw new Error('Missing original source migration');
    expect(isApiCompilerIssuedLocalWorkloads(workloads)).toBe(true);
    expect(migration.artifact.spec.postgresMigration?.schemaVersion).toBe('archimancy.postgresMigration/v1alpha6');
    expect(migration.artifact.spec.postgresMigration?.sourceHistory?.entries).toHaveLength(1);
    expect(migration.artifact.spec.postgresMigration?.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'zzzz_ordered.sql', phase: 'before-framework' }),
      expect.objectContaining({ phase: 'after-framework' }),
    ]));
    expect(migration.artifact.spec.sourceDescriptor.supplementalSqlPaths).toEqual([
      expect.objectContaining({ key: 'zzzz_ordered.sql' }),
    ]);
    expect(migration.artifact.spec.credentialProjections).toBeUndefined();
    expect(workloads.processes.some(process => process.dependencyNodeIds.includes(migration.nodeId))).toBe(true);
    // Cache replay retains the same genuine workload and rechecks its source identity.
    expect((await issuer.issue('development'))?.compilerExecution?.workloads).toBe(workloads);
  } finally {
    await rm(sourceRoot, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
