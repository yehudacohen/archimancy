// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { executeApplicationLocalPostgresWithAlchemy, withApplicationLocalPostgresAlchemyApplication } from '@archimancy/deployment-alchemy/local-postgres';
import { applicationAlchemyOperationalIdentity } from '@archimancy/deployment-alchemy/operational-identity';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { discoverApplicationGraphWithExports } from '@archimancy/compiler';
import { MAX_API_LOCAL_NATIVE_RETAINED_OUTPUT_BUDGET_BYTES, openApiLocalNativeOperationController,
  projectApiLocalNativeRuntimeCapabilities } from '@archimancy/server/local-native-operation-api';
import { expect, test } from 'vitest';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { createApiLocalNativeCompilerIssuer, createApiLocalNativeOperationAuthority, resolveApiLocalNativeRetainedOutputBudgetBytes } from '../src/local-native-compiler-issuer.js';
import { executeApiLocalNativeFreshCapability,
  observeApiLocalNativeRetainedCapabilities } from '../src/local-native-execution-dispatch.js';
import type { LocalNativeFreshExecutionCapability,
  LocalNativeOperationState } from '../src/local-native-operation-authority.js';
import { createReleasedV071SourceSnapshot } from './fixtures/released-v071-source-snapshot.js';

const entrypoint = resolve('packages/server/test/fixtures/local-native-api-issuer-app.ts');
const operationId = 'development';
const application = 'trusted-native-api';
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-issuer-')));
  const configurationEnvironment: Record<string, string> = { C1791_CONTEXT: 'local-daemon' };
  const options: Parameters<typeof createApiLocalNativeCompilerIssuer>[0] = { operationId, application, entrypoint,
    compositionName: 'composition', profile: 'local', privateArtifactRoot: root,
    releasedSnapshotRoot: join(root, 'released-v071-snapshot'), configurationEnvironment,
    environment: 'retained', genericSupervisorRecordPaths: [join(root, 'generic-supervisor-state.json')] };
  return { root, options, configurationEnvironment, issuer: createApiLocalNativeCompilerIssuer(options) };
}

test('names missing native PostgreSQL declarations before operation CAS or private artifact writes', async () => {
  const { root, options } = await fixture();
  const temporaryRoot = resolve('.archimancy-tmp');
  await mkdir(temporaryRoot, { recursive: true });
  const sourceRoot = await mkdtemp(join(temporaryRoot, 'native-missing-declaration-'));
  const sourcePath = join(sourceRoot, 'application.ts');
  const original = await readFile(resolve('packages/server/test/fixtures/local-native-api-in-process-app.ts'), 'utf8');
  const complete = "Database.postgres.local({ context: 'in-process-daemon', image,\n  physical: { port: 24341, containerName: 'in-process-primary', volumeName: 'in-process-primary-data' } })";
  const physical = "physical: { port: 24341, containerName: 'in-process-primary', volumeName: 'in-process-primary-data' }";
  let commits = 0;
  const store = { async read() { return undefined; }, async compareAndSet() { commits += 1; return true; } };
  const input = { ...options, application: 'in-process-native-api', entrypoint: sourcePath };
  try {
    expect(original).toContain(complete);
    for (const [declaration, fields] of [
      ["{ context: 'neutral-selected-daemon', maxConnections: 64 }", 'image,physical.port,physical.containerName,physical.volumeName'],
      ["{ context: 'neutral-selected-daemon', image, maxConnections: 64 }", 'physical.port,physical.containerName,physical.volumeName'],
      [`{ context: 'neutral-selected-daemon', ${physical}, maxConnections: 64 }`, 'image'],
    ]) {
      await writeFile(sourcePath, original.replace(complete, `Database.postgres.local(${declaration})`));
      await expect(createApiLocalNativeOperationAuthority(store, input).admit(operationId)).rejects.toThrow(
        new RegExp(`LOCAL_NATIVE_COMPILER_PHYSICAL_DECLARATION_INVALID: provider=Database\\.postgres\\.local implementation=.+ missing=${fields}$`, 'u'));
      expect(commits).toBe(0);
      expect(await readdir(root)).toEqual([]);
    }
    await writeFile(sourcePath, original.replace(complete,
      `Database.postgres.local({ context: 'neutral-selected-daemon', image, ${physical}, maxConnections: 64 })`));
    const issued = await createApiLocalNativeCompilerIssuer(input).issue(operationId);
    expect(issued?.executionMaterialization?.localPostgres[0]?.resources).toMatchObject({
      context: 'neutral-selected-daemon', image: `registry.example/postgres@sha256:${'b'.repeat(64)}`,
      port: 24341, containerName: 'in-process-primary', volumeName: 'in-process-primary-data', maxConnections: 64,
    });
    expect(commits).toBe(0);
    expect(await readdir(root)).toEqual([]);

    // An omitted context is the host's: DOCKER_CONTEXT, else the Docker CLI's current context, else `default`.
    await writeFile(sourcePath, original.replace(complete, `Database.postgres.local({ image, ${physical}, maxConnections: 64 })`));
    const contextOf = async (environment: Record<string, string>, current: string | undefined) => {
      const probed: unknown[] = [];
      const issuer = createApiLocalNativeCompilerIssuer({ ...input, configurationEnvironment: { ...options.configurationEnvironment, ...environment },
        currentDockerContext: async probeEnvironment => { probed.push(probeEnvironment.NEUTRAL_MARKER); return current; } });
      const issued = await issuer.issue(operationId);
      return { context: issued?.executionMaterialization?.localPostgres[0]?.resources.context,
        member: issued?.selection.members[0]?.physical.dockerContext, probed };
    };
    expect(await contextOf({ DOCKER_CONTEXT: 'neutral-env-daemon' }, 'neutral-cli-daemon'))
      .toEqual({ context: 'neutral-env-daemon', member: 'neutral-env-daemon', probed: [] });
    expect(await contextOf({ NEUTRAL_MARKER: 'host' }, 'neutral-cli-daemon'))
      .toEqual({ context: 'neutral-cli-daemon', member: 'neutral-cli-daemon', probed: ['host'] });
    expect(await contextOf({}, undefined)).toMatchObject({ context: 'default', member: 'default' });
    expect(commits).toBe(0);
  } finally { await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 90_000);

test('server recompiles native siblings and the selected external registry without accepting a request plan or callback', async () => {
  const { root, issuer, configurationEnvironment } = await fixture();
  try {
    configurationEnvironment.C1791_ADMIN = 'must-not-enter-materialization';
    configurationEnvironment.C1791_RUNTIME = 'must-not-enter-materialization-either';
    expect(await issuer.issue('foreign')).toBeUndefined();
    const issued = await issuer.issue(operationId);
    expect(issued?.selection).toMatchObject({ application, profile: 'local' });
    expect(issued?.compilerExecution?.privateArtifactRoot).toBe(root);
    expect(Object.isFrozen(issued?.compilerExecution)).toBe(true);
    expect(issued?.selection.applicationPlanDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
    const implementationIds = [...new Set(issued?.selection.members.map(member => member.implementationId))].sort();
    expect(issued?.selection.physicalResourceIds).toEqual(implementationIds.flatMap(id =>
      [`${id}.container`, `${id}.data`]).sort());
    expect(issued?.selection.members).toHaveLength(3);
    expect(new Set(issued?.selection.members.map(member => member.implementationId)).size).toBe(2);
    expect(issued?.selection.members.filter(member => member.physical.loopbackPort === 24331)).toHaveLength(2);
    expect(issued?.selection.members.filter(member => member.physical.loopbackPort === 24332)).toHaveLength(1);
    expect(issued?.selection.members.find(member => member.physical.loopbackPort === 24331)?.administratorCredentialSource)
      .toEqual({ source: 'environment', reference: 'C1791_ADMIN' });
    expect(issued?.executionMaterialization).toMatchObject({
      apiVersion: 'archimancy.localNativeCompilerExecutionMaterialization/v1alpha1',
      selectedPlanDigest: issued?.selection.selectedPlanDigest,
      requirementsDigest: issued?.selection.requirementsDigest,
    });
    expect(issued?.executionMaterialization.localPostgres).toHaveLength(2);
    expect(issued?.executionMaterialization.runtimeConnections)
      .toEqual(issued?.compilerExecution?.runtimeConnections);
    expect(issued?.executionMaterialization.runtimeConnections).toEqual([
      expect.objectContaining({ consumerNodeId: 'model.record', consumerKind: 'model',
        connectionEnvName: 'ARCHIMANCY_TRANSACTIONAL_DATABASE_RECORD_DATABASE_URL' }),
    ]);
    expect(issued?.executionMaterialization.localPostgres.map(binding => binding.resources.port).sort())
      .toEqual([24331, 24332]);
    expect(issued?.selection.executionMaterializationDigest)
      .toBe(digestApplicationDeploymentValue(issued?.executionMaterialization));
    const selectedPlan = issued?.compilerExecution?.selectedPlan;
    const selectedConfiguration = selectedPlan?.implementations[0]?.configuration;
    expect(Object.isFrozen(selectedPlan)).toBe(true);
    expect(Object.isFrozen(selectedPlan?.implementations)).toBe(true);
    expect(Object.isFrozen(selectedConfiguration)).toBe(true);
    expect(() => Object.defineProperty(selectedConfiguration ?? {}, 'administratorCredential', {
      enumerable: true,
      get: () => ({ reference: 'UNSELECTED_ADMIN' }),
    })).toThrow();
    expect(JSON.stringify(issued?.executionMaterialization)).not.toContain('must-not-enter-materialization');
    expect(issued?.migration).toMatchObject({ state: 'blocked', code: 'V071_SOURCE_RECEIPT_MISSING',
      assessmentDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u) });
    expect(await readdir(root)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

test('source-owned dispatch lends branded compiler objects and borrowed resources to the native Alchemy executor', async () => {
  const { root, issuer } = await fixture();
  try {
    const issued = await issuer.issue(operationId);
    if (!issued?.executionMaterialization || !issued.compilerExecution) {
      throw new Error('Expected compiler execution authority.');
    }
    const selectionDigest = `sha256:${createHash('sha256')
      .update(JSON.stringify(issued.selection)).digest('hex')}`;
    const authority: LocalNativeOperationState = {
      apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1',
      revision: 2,
      operationId,
      selectionDigest,
      selection: issued.selection,
      epoch: 2,
      pending: { id: `fresh-activation:${'b'.repeat(64)}`, epoch: 2 },
      migration: {
        state: 'fresh-activated',
        observationDigest: `sha256:${'b'.repeat(64)}`,
        observedAt: '2026-10-02T12:00:00.000Z',
      },
    };
    const lease = {
      identity: applicationAlchemyOperationalIdentity({ application, name: operationId }),
      owner: 'development-api:test',
      token: 'test-token',
      acquiredAt: '2026-10-02T12:00:00.000Z',
      epoch: 2,
      assertCurrent: async () => {},
      heartbeat: async () => {},
      readRecord: async (key: string) => key === 'local-native-operation/v1alpha1'
        ? { revision: 2, value: authority }
        : undefined,
      listRecordKeys: async () => ['local-native-operation/v1alpha1'],
      commitRecord: async () => 1,
    };
    const capability: LocalNativeFreshExecutionCapability = {
      authority,
      lease,
      materialization: issued.executionMaterialization,
      compilerExecution: issued.compilerExecution,
    };
    let executions = 0;
    const executorBindings: Array<{ endpoint: { protocol: 'postgresql'; hostname: '127.0.0.1'; port: number } }> = [];
    const dispatched = await executeApiLocalNativeFreshCapability(capability, { stateRoot: root }, async input => {
      executions += 1;
      expect(input.lease).not.toBe(lease);
      expect(input.lease?.identity).toEqual(lease.identity);
      expect(input.lease?.epoch).toBe(lease.epoch);
      expect(input.selectedPlan).toBe(issued.compilerExecution?.selectedPlan);
      expect(input.selectionAuthority).toBe(issued.compilerExecution?.selectionAuthority);
      expect(input.requirements).toBe(issued.compilerExecution?.requirements);
      expect(input.resources).toEqual(issued.executionMaterialization?.localPostgres.map(entry => entry.resources));
      return {
        retained: input.resources.map((resource, index) => ({
          implementationId: resource.implementationId,
          daemonId: `daemon:${resource.context}`,
          containerId: String(index + 1).repeat(64),
          containerName: resource.containerName,
          volumeName: resource.volumeName,
          port: resource.port,
        })),
        runtime: input.resources.map(resource => {
          const binding = {
            apiVersion: 'archimancy.localPostgresRuntimeBinding/v1alpha1' as const,
            endpoint: { protocol: 'postgresql' as const,
              hostname: '127.0.0.1' as const, port: resource.port },
            role: 'archimancy_runtime' as const,
            database: 'archimancy' as const,
          } as { apiVersion: 'archimancy.localPostgresRuntimeBinding/v1alpha1';
            endpoint: { protocol: 'postgresql'; hostname: '127.0.0.1'; port: number };
            role: 'archimancy_runtime'; database: 'archimancy'; environmentValue(): string };
          Object.defineProperty(binding, 'environmentValue', { enumerable: false,
            value: () => 'postgresql://restricted:test@127.0.0.1/archimancy' });
          executorBindings.push(binding);
          return { implementationId: resource.implementationId, binding };
        }),
      };
    });
    expect(executions).toBe(1);
    expect(dispatched.receipt).toMatchObject({
      apiVersion: 'archimancy.localNativeFreshExecutionReceipt/v1alpha1',
      implementations: issued.executionMaterialization.localPostgres
        .map(entry => entry.implementationId).sort(),
    });
    expect(dispatched.receipt.retainedIdentityDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(dispatched.runtimeEnvironment).toEqual([
      expect.objectContaining({ consumerNodeId: 'model.record',
        environmentName: 'ARCHIMANCY_TRANSACTIONAL_DATABASE_RECORD_DATABASE_URL' }),
    ]);
    expect(dispatched.runtimeEnvironment[0]?.binding.environmentValue())
      .toContain('postgresql://restricted:test@127.0.0.1');
    const executorBinding = executorBindings[0];
    if (!executorBinding) throw new Error('Expected executor runtime binding.');
    executorBinding.endpoint.port = 65535;
    expect(dispatched.runtimeEnvironment[0]?.binding.endpoint.port).toBe(24331);
    expect(JSON.stringify(dispatched)).not.toContain('restricted:test');
    await expect(executeApiLocalNativeFreshCapability({
      ...capability,
      lease: undefined,
    } as unknown as LocalNativeFreshExecutionCapability, { stateRoot: root }, async () => {
      executions += 1;
      return { retained: [], runtime: [] };
    })).rejects.toThrow('LOCAL_NATIVE_EXECUTION_BORROWED_AUTHORITY_INVALID');
    await expect(executeApiLocalNativeFreshCapability({
      ...capability,
      lease: {
        ...lease,
        identity: applicationAlchemyOperationalIdentity({ application: 'foreign', name: operationId }),
      },
    }, { stateRoot: root }, async () => {
      executions += 1;
      return { retained: [], runtime: [] };
    })).rejects.toThrow('LOCAL_NATIVE_EXECUTION_BORROWED_AUTHORITY_INVALID');
    await expect(executeApiLocalNativeFreshCapability({
      ...capability,
      lease: { ...lease, assertCurrent: async () => { throw new Error('STALE_CLAIM'); } },
    }, { stateRoot: root }, async () => {
      executions += 1;
      return { retained: [], runtime: [] };
    })).rejects.toThrow('LOCAL_NATIVE_EXECUTION_BORROWED_AUTHORITY_INVALID');
    expect(executions).toBe(1);
    await expect(executeApiLocalNativeFreshCapability({
      ...capability,
      compilerExecution: {
        ...issued.compilerExecution,
        requirements: structuredClone(issued.compilerExecution.requirements),
      },
    }, { stateRoot: root }, async () => {
      executions += 1;
      return { retained: [], runtime: [] };
    })).rejects.toThrow('LOCAL_NATIVE_COMPILER_EXECUTION_AUTHORITY_INVALID');
    expect(executions).toBe(1);
    const substitutedPlan = structuredClone(issued.compilerExecution.selectedPlan);
    const mutableConfiguration = substitutedPlan.implementations[0]?.configuration;
    if (!mutableConfiguration || typeof mutableConfiguration !== 'object' || Array.isArray(mutableConfiguration)) {
      throw new Error('Expected selected implementation configuration.');
    }
    Object.defineProperty(mutableConfiguration, 'administratorCredential', {
      enumerable: true,
      get: () => ({ apiVersion: 'archimancy.configurationBinding/v1alpha1', kind: 'secret',
        source: 'environment', reference: 'UNSELECTED_ADMIN', required: true }),
    });
    await expect(executeApiLocalNativeFreshCapability({
      ...capability,
      compilerExecution: { ...issued.compilerExecution, selectedPlan: substitutedPlan },
    }, { stateRoot: root }, async () => {
      executions += 1;
      return { retained: [], runtime: [] };
    })).rejects.toThrow('LOCAL_NATIVE_COMPILER_EXECUTION_AUTHORITY_INVALID');
    expect(executions).toBe(1);
    const previousAdministrator = process.env.C1791_ADMIN;
    const previousRuntime = process.env.C1791_RUNTIME;
    process.env.C1791_ADMIN = 'source-owned-administrator';
    process.env.C1791_RUNTIME = 'source-owned-runtime';
    try {
      await expect(executeApiLocalNativeFreshCapability(capability, { stateRoot: root }, input =>
        executeApplicationLocalPostgresWithAlchemy({ ...input,
          dockerCommand: async () => { throw new Error('DOCKER_READ_SENTINEL'); },
        }))).rejects.toThrow('LOCAL_POSTGRES_DOCKER_CONTEXT_UNRESOLVED');
    } finally {
      if (previousAdministrator === undefined) delete process.env.C1791_ADMIN;
      else process.env.C1791_ADMIN = previousAdministrator;
      if (previousRuntime === undefined) delete process.env.C1791_RUNTIME;
      else process.env.C1791_RUNTIME = previousRuntime;
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

test('retained dispatch re-observes exact ready identities and projects restricted runtime bindings without apply authority', async () => {
  const { root, issuer } = await fixture();
  try {
    const issued = await issuer.issue(operationId);
    if (!issued?.executionMaterialization || !issued.compilerExecution) {
      throw new Error('Expected compiler execution authority.');
    }
    const retained = issued.executionMaterialization.localPostgres.map((entry, index) => ({
      implementationId: entry.implementationId,
      daemonId: `daemon:${entry.resources.context}`,
      containerId: String(index + 1).repeat(64),
      containerName: entry.resources.containerName,
      volumeName: entry.resources.volumeName,
      port: entry.resources.port,
    }));
    const authority: LocalNativeOperationState = {
      apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1',
      revision: 3,
      operationId,
      selectionDigest: `sha256:${createHash('sha256').update(JSON.stringify(issued.selection)).digest('hex')}`,
      selection: issued.selection,
      migration: {
        state: 'fresh-activated',
        observationDigest: `sha256:${'b'.repeat(64)}`,
        observedAt: '2026-10-02T12:00:00.000Z',
      },
      execution: {
        state: 'ready',
        epoch: 2,
        receiptDigest: `sha256:${'c'.repeat(64)}`,
        implementations: retained.map(entry => entry.implementationId).sort(),
        retainedIdentityDigest: digestApplicationDeploymentValue(retained),
      },
    };
    let observations = 0;
    let runtimeObservations = 0;
    const projected = await observeApiLocalNativeRetainedCapabilities({
      authority,
      materialization: issued.executionMaterialization,
      compilerExecution: issued.compilerExecution,
    }, { stateRoot: root }, async input => {
      observations += 1;
      expect(input).not.toHaveProperty('apply');
      expect(input).not.toHaveProperty('prepareFresh');
      for (const [index, resource] of input.resources.entries()) {
        const identity = retained[index];
        if (!identity) throw new Error('Missing retained test identity.');
        await input.ready(resource, identity, async () => {});
      }
      return retained;
    }, async input => {
      runtimeObservations += 1;
      const port = issued.executionMaterialization?.localPostgres.find(entry =>
        entry.resources.port === input.port)?.resources.port;
      if (!port) throw new Error('Unexpected runtime port.');
      const binding = {
        apiVersion: 'archimancy.localPostgresRuntimeBinding/v1alpha1' as const,
        endpoint: { protocol: 'postgresql' as const, hostname: '127.0.0.1' as const, port },
        role: 'archimancy_runtime' as const,
        database: 'archimancy' as const,
      } as { apiVersion: 'archimancy.localPostgresRuntimeBinding/v1alpha1';
        endpoint: { protocol: 'postgresql'; hostname: '127.0.0.1'; port: number };
        role: 'archimancy_runtime'; database: 'archimancy'; environmentValue(): string };
      Object.defineProperty(binding, 'environmentValue', {
        enumerable: false,
        value: () => `postgresql://restricted@127.0.0.1:${port}/archimancy`,
      });
      return binding;
    });
    expect(observations).toBe(1);
    expect(runtimeObservations).toBe(2);
    expect(projected).toEqual([
      expect.objectContaining({ consumerNodeId: 'model.record',
        environmentName: 'ARCHIMANCY_TRANSACTIONAL_DATABASE_RECORD_DATABASE_URL' }),
    ]);
    const projectedEntry = projected[0];
    if (!projectedEntry) throw new Error('Expected one projected runtime entry.');
    const sharedConsumers = Object.freeze([
      projectedEntry,
      Object.freeze({
        ...projectedEntry,
        consumerNodeId: 'query.record-by-id',
        environmentName: 'ARCHIMANCY_TRANSACTIONAL_DATABASE_RECORD_BY_ID_DATABASE_URL',
      }),
    ]);
    const sharedCapabilities = projectApiLocalNativeRuntimeCapabilities(sharedConsumers);
    expect(sharedCapabilities).toHaveLength(1);
    expect(sharedCapabilities[0]?.bindingId).toContain(projectedEntry.implementationId);
    expect(sharedCapabilities[0]?.value()).toContain('postgresql://restricted');
    const sharedCapability = sharedCapabilities[0];
    if (!sharedCapability) throw new Error('Expected a projected runtime capability.');
    expect(Object.keys(sharedCapability)).toEqual(['bindingId']);
    expect(Object.getOwnPropertyDescriptor(sharedCapability, 'value')).toMatchObject({
      enumerable: false, configurable: false, writable: false,
    });
    expect(Object.isFrozen(sharedCapability)).toBe(true);
    expect(JSON.stringify(sharedCapabilities)).not.toContain('postgresql://restricted');
    const secondSharedConsumer = sharedConsumers[1];
    if (!secondSharedConsumer) throw new Error('Expected the aliased consumer slot.');
    const conflictingBinding = {
      ...projectedEntry.binding,
      environmentValue: () => 'postgresql://different@127.0.0.1/archimancy',
    };
    await expect(async () => projectApiLocalNativeRuntimeCapabilities([
      projectedEntry,
      { ...secondSharedConsumer, binding: conflictingBinding },
    ])).rejects.toThrow('LOCAL_NATIVE_RUNTIME_CAPABILITY_SET_INVALID');
    expect(JSON.stringify(projected)).not.toContain('postgresql://restricted');
    const execution = authority.execution;
    if (!execution) throw new Error('Expected ready execution.');
    await expect(observeApiLocalNativeRetainedCapabilities({
      authority: { ...authority, execution: { ...execution, retainedIdentityDigest: `sha256:${'0'.repeat(64)}` } },
      materialization: issued.executionMaterialization,
      compilerExecution: issued.compilerExecution,
    }, { stateRoot: root }, async input => {
      for (const [index, resource] of input.resources.entries()) {
        const identity = retained[index];
        if (!identity) throw new Error('Missing retained test identity.');
        await input.ready(resource, identity, async () => {});
      }
      return retained;
    }, async input => {
      const binding = {
        apiVersion: 'archimancy.localPostgresRuntimeBinding/v1alpha1' as const,
        endpoint: { protocol: 'postgresql' as const, hostname: '127.0.0.1' as const, port: input.port },
        role: 'archimancy_runtime' as const,
        database: 'archimancy' as const,
      } as { apiVersion: 'archimancy.localPostgresRuntimeBinding/v1alpha1';
        endpoint: { protocol: 'postgresql'; hostname: '127.0.0.1'; port: number };
        role: 'archimancy_runtime'; database: 'archimancy'; environmentValue(): string };
      Object.defineProperty(binding, 'environmentValue', { enumerable: false, value: () => 'private' });
      return binding;
    })).rejects.toThrow('LOCAL_NATIVE_RETAINED_IDENTITY_CHANGED');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

test('private operation controller exposes only sanitized admission while the API owns compiler coordinates and storage', async () => {
  const { root, options } = await fixture();
  const controller = await openApiLocalNativeOperationController({
    ...options,
    stateRoot: join(root, 'authority'),
    privateArtifactRoot: join(root, 'artifacts'),
    apiOwner: 'development-api:test',
  });
  try {
    expect(await controller.status()).toBeUndefined();
    // Admission also returns its numeric phase observation and sink status (4f2c40a2); status() never does.
    const { admissionObservation, admissionObservationPersistence, ...admitted } = await controller.admit();
    expect(admitted).toEqual({
      apiVersion: 'archimancy.developmentLocalOperationAdmission/v1alpha1',
      operationId,
      revision: 1,
      phase: 'blocked',
      code: 'V071_SOURCE_RECEIPT_MISSING',
    });
    expect(admissionObservation?.state).toBe('complete');
    expect(['active', 'closed', 'unavailable']).toContain(admissionObservationPersistence?.state);
    expect(await controller.status()).toEqual(admitted);
    for (const projected of [admitted, admissionObservation, admissionObservationPersistence]) {
      expect(JSON.stringify(projected)).not.toContain('localPostgres');
      expect(JSON.stringify(projected)).not.toContain('credential');
      expect(JSON.stringify(projected)).not.toContain('epoch');
      expect(JSON.stringify(projected)).not.toContain(root);
    }
    const runtimeConnections = await controller.runtimeConnections();
    expect(runtimeConnections).toEqual([
      expect.objectContaining({
        consumerNodeId: 'model.record',
        consumerKind: 'model',
        connectionEnvName: 'ARCHIMANCY_TRANSACTIONAL_DATABASE_RECORD_DATABASE_URL',
      }),
    ]);
    expect(JSON.stringify(runtimeConnections)).not.toContain('credential');
    expect(JSON.stringify(runtimeConnections)).not.toContain('postgresql://');
  } finally {
    await controller.close();
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);

test('fresh recapture changes configuration/profile selection; persisted replay cannot recast its source or frontier', async () => {
  const { root, options, configurationEnvironment } = await fixture();
  const values = new Map<string, LocalNativeOperationState>();
  const store = { async read(id: string) { return values.get(id); }, async compareAndSet(expected: number | undefined, next: LocalNativeOperationState) {
    if (values.get(next.operationId)?.revision !== expected) return false;
    values.set(next.operationId, next); return true;
  } };
  try {
    let forgedCallbackCalled = false;
    const forgedSource = { ...options,
      issue: () => { forgedCallbackCalled = true; throw new Error('FORGED_CALLBACK_CALLED'); },
    };
    const authority = createApiLocalNativeOperationAuthority(store, forgedSource);
    const admitted = await authority.admit(operationId);
    expect(forgedCallbackCalled).toBe(false);
    expect(admitted.selection.executionMaterializationDigest)
      .toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(await authority.admit(operationId)).toEqual(admitted);
    configurationEnvironment.C1791_CONTEXT = 'changed-daemon';
    await expect(authority.admit(operationId)).rejects.toThrow('SELECTION_CHANGED');
    configurationEnvironment.C1791_CONTEXT = 'local-daemon';
    const changedProfile = createApiLocalNativeOperationAuthority(store, { ...options, profile: 'alternate' });
    await expect(changedProfile.admit(operationId)).rejects.toThrow('SELECTION_CHANGED');
    values.set(operationId, { ...admitted, revision: 2, epoch: 7, pending: { id: 'native:apply', epoch: 7 } });
    await expect(authority.admit(operationId)).rejects.toThrow('FRONTIER_UNRESOLVED');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);

test('source, Secret reference, sibling alias and physical edits revoke blocked replay before CAS/effects', async () => {
  const { root, options } = await fixture();
  const temporaryRoot = resolve('.archimancy-tmp');
  await mkdir(temporaryRoot, { recursive: true });
  const sourceRoot = await mkdtemp(join(temporaryRoot, 'c1791-api-source-'));
  const sourcePath = join(sourceRoot, 'application.ts');
  const original = await readFile(entrypoint, 'utf8');
  const values = new Map<string, LocalNativeOperationState>();
  const store = { async read(id: string) { return values.get(id); }, async compareAndSet(expected: number | undefined, next: LocalNativeOperationState) {
    if (values.get(next.operationId)?.revision !== expected) return false;
    values.set(next.operationId, next); return true;
  } };
  const authority = createApiLocalNativeOperationAuthority(store, { ...options, entrypoint: sourcePath });
  try {
    await writeFile(sourcePath, original);
    const admitted = await authority.admit(operationId);
    for (const changed of [
      `${original}\nexport const sourceRevision = 'changed';\n`,
      original.replace("secret.env('C1791_ADMIN')", "secret.env('C1791_ADMIN_CHANGED')"),
      original.replace("port: 24331", "port: 24333"),
      original.replace('ContainerRegistry.local()', 'ContainerRegistry.orbstack()'),
      original.replace("  profile.provide(TransactionalDatabase.named('primary-alias'), primary);\n", ''),
    ]) {
      await writeFile(sourcePath, changed);
      await expect(authority.admit(operationId)).rejects.toThrow('SELECTION_CHANGED');
      expect(values.get(operationId)).toEqual(admitted);
    }
    await writeFile(sourcePath, original.replace('port: 24332', 'port: 24331'));
    await expect(authority.admit(operationId)).rejects.toThrow('PHYSICAL_CLAIM_COLLISION');
    expect(values.get(operationId)).toEqual(admitted);
  } finally { await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 120_000);

test('trusted API recapture and the same atomic operational store survive restart without an active epoch', async () => {
  const { root, options, configurationEnvironment } = await fixture();
  let snapshot: Awaited<ReturnType<typeof createReleasedV071SourceSnapshot>> | undefined;
  const first = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'first-api' });
  try {
    const admitted = await createApiLocalNativeOperationAuthority(first, options).admit(operationId);
    expect(admitted.migration.state).toBe('blocked');
    expect(admitted.epoch).toBeUndefined();
    await first.close();
    const restarted = await openLocalNativeAtomicOperationStore(root, { application, operationId, apiOwner: 'restarted-api' });
    try {
      expect(await createApiLocalNativeOperationAuthority(restarted, options).admit(operationId)).toEqual(admitted);
      snapshot = await createReleasedV071SourceSnapshot(root, application);
      await expect(createApiLocalNativeOperationAuthority(restarted, options).admit(operationId))
        .rejects.toThrow('MIGRATION_CHANGED');
      configurationEnvironment.C1791_CONTEXT = 'changed-on-restart';
      await expect(createApiLocalNativeOperationAuthority(restarted, options).admit(operationId))
        .rejects.toThrow('SELECTION_CHANGED');
      expect(await restarted.read(operationId)).toEqual(admitted);
    } finally { await restarted.close(); }
  } finally { await first.close(); await snapshot?.reopen(); await rm(root, { recursive: true, force: true }); }
}, 90_000);

test('fresh API construction owns Docker, port, artifact and supervisor absence observation under its atomic claim', async () => {
  const { root, options } = await fixture();
  const bin = join(root, 'bin');
  await mkdir(bin, { mode: 0o700 });
  const docker = join(bin, 'docker');
  const lsof = join(bin, 'lsof');
  await writeFile(docker, `#!/bin/sh
case "$*" in
  *" info --format {{.ID}}") echo "daemon:api-owned" ;;
  *) exit 0 ;;
esac
`, { mode: 0o700 });
  await writeFile(lsof, '#!/bin/sh\necho "lsof inspection unavailable" >&2\nexit 1\n', { mode: 0o700 });
  await chmod(docker, 0o700);
  await chmod(lsof, 0o700);
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}:${previousPath ?? ''}`;
  const store = await openLocalNativeAtomicOperationStore(root, {
    application,
    operationId,
    apiOwner: 'fresh-api',
  });
  try {
    const authority = createApiLocalNativeOperationAuthority(store, {
      ...options,
      environment: 'fresh',
    });
    await expect(authority.activateFresh(operationId))
      .rejects.toThrow('LOCAL_NATIVE_OPERATION_FRESH_HOST_PORT_OBSERVATION_UNAVAILABLE');
    await writeFile(lsof, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const active = await authority.activateFresh(operationId);
    expect(active).toMatchObject({ revision: 2, epoch: expect.any(Number),
      migration: { state: 'fresh-activated' }, pending: { epoch: expect.any(Number) } });
    await expect(authority.activateFresh(operationId)).rejects.toThrow('FRONTIER_UNRESOLVED');
  } finally {
    store.close();
    process.env.PATH = previousPath;
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);

test('candidate graph and inventory changes revoke durable blocked replay at the same migration code', async () => {
  const { root, options } = await fixture();
  const snapshot = await createReleasedV071SourceSnapshot(root, application,
    'alternate-output/typekro/application-deployment-graph.json');
  const store = new Map<string, LocalNativeOperationState>();
  const authority = createApiLocalNativeOperationAuthority({
    read: async id => store.get(id),
    async compareAndSet(expected, next) {
      if (store.get(next.operationId)?.revision !== expected) return false;
      store.set(next.operationId, next); return true;
    },
  }, options);
  try {
    const admitted = await authority.admit(operationId);
    expect(admitted.migration.state).toBe('blocked');
    if (admitted.migration.state !== 'blocked') throw new Error('Expected blocked retained migration.');
    expect(admitted.migration.code).toBe('V071_SOURCE_CODEC_UNAVAILABLE');
    await snapshot.rewriteGraph({ ...snapshot.graph, sourceRevision: 'changed' });
    await expect(authority.admit(operationId)).rejects.toThrow('MIGRATION_CHANGED');
    expect(store.get(operationId)).toEqual(admitted);
  } finally { await snapshot.reopen(); await rm(root, { recursive: true, force: true }); }
}, 90_000);

test('in-process implementations, including native-database-dependent ones, join the admitted cohort readiness-only; a foreign database dependency stays refused by identity', async () => {
  const { root, options } = await fixture();
  const inProcess = { ...options, application: 'in-process-native-api',
    entrypoint: resolve('packages/server/test/fixtures/local-native-api-in-process-app.ts') };
  try {
    const issued = await createApiLocalNativeCompilerIssuer(inProcess).issue(operationId);
    const execution = issued?.compilerExecution;
    const gateway = execution?.selectedPlan.implementations.find(value =>
      value.identity.provider.export === 'WorkflowGateway.local');
    if (!execution || !gateway) throw new Error('Missing in-process implementation');
    expect(gateway).toMatchObject({ lifecycle: 'application' });
    expect(gateway.deploymentContributor).toBeUndefined();
    expect(execution.requirements.requirements.filter(value => value.implementationId === gateway.id))
      .toMatchObject([{ phase: 'readiness', contract: gateway.readiness, coveredNodes: [] }]);
    expect(execution.requirements.contributions.find(value => value.implementation.id === gateway.id)?.contribution)
      .toEqual({ nodes: [], edges: [], compositionFragments: [] });
    // It owns no physical resource and enters no native materialization.
    expect(issued?.selection.physicalResourceIds.filter(id => id.includes(gateway.id))).toEqual([]);
    expect(issued?.executionMaterialization.localPostgres).toHaveLength(1);
    expect(execution.selectionAuthority.selectedBindingIds).toHaveLength(execution.selectedPlan.bindings.length);
    // The source-owned executor's complete-requirements reconstruction accepts
    // the readiness-only member and reaches its first pre-effect Docker read.
    const reachesFirstDockerRead = async (value: typeof issued) => {
      const compilerExecution = value?.compilerExecution;
      if (!value?.executionMaterialization || !compilerExecution) throw new Error('Missing execution materialization');
      const authority: LocalNativeOperationState = { apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1',
        revision: 2, operationId, selectionDigest: `sha256:${createHash('sha256').update(JSON.stringify(value.selection)).digest('hex')}`,
        selection: value.selection, epoch: 2, pending: { id: `fresh-activation:${'c'.repeat(64)}`, epoch: 2 },
        migration: { state: 'fresh-activated', observationDigest: `sha256:${'c'.repeat(64)}`, observedAt: '2026-10-07T12:00:00.000Z' } };
      const lease = { identity: applicationAlchemyOperationalIdentity({ application: inProcess.application, name: operationId }),
        owner: 'development-api:test', token: 'test-token', acquiredAt: '2026-10-07T12:00:00.000Z', epoch: 2,
        assertCurrent: async () => {}, heartbeat: async () => {},
        readRecord: async (key: string) => key === 'local-native-operation/v1alpha1' ? { revision: 2, value: authority } : undefined,
        listRecordKeys: async () => ['local-native-operation/v1alpha1'], commitRecord: async () => 1 };
      const dockerReads: string[] = [];
      await expect(executeApiLocalNativeFreshCapability({ authority, lease, materialization: value.executionMaterialization,
        compilerExecution }, { stateRoot: root }, input => executeApplicationLocalPostgresWithAlchemy({ ...input,
        dockerCommand: async (_context: string, args: readonly string[]) => {
          dockerReads.push(args.join(' ')); throw new Error('DOCKER_READ_SENTINEL');
        } }))).rejects.toThrow('LOCAL_POSTGRES_DOCKER_CONTEXT_UNRESOLVED');
      expect(dockerReads).toHaveLength(1);
    };
    await reachesFirstDockerRead(issued);
    // A native-database-dependent in-process member is admitted readiness-only,
    // ordered after its database's readiness, with no resource of its own.
    const dependent = await createApiLocalNativeCompilerIssuer({ ...inProcess, profile: 'dependent' }).issue(operationId);
    const dependentExecution = dependent?.compilerExecution;
    const analytics = dependentExecution?.selectedPlan.implementations.find(value =>
      value.identity.provider.export === 'Analytics.postgres');
    const database = dependentExecution?.selectedPlan.implementations.find(value =>
      value.identity.provider.export === 'Database.postgres.local');
    if (!dependentExecution || !analytics || !database) throw new Error('Missing dependent in-process implementation');
    expect(dependentExecution.selectedPlan.dependencies.filter(edge => edge.consumer === analytics.id)
      .map(edge => edge.dependency)).toEqual([database.id]);
    const [analyticsReadiness, ...extra] = dependentExecution.requirements.requirements
      .filter(value => value.implementationId === analytics.id);
    expect(extra).toEqual([]);
    expect(analyticsReadiness).toMatchObject({ phase: 'readiness', contract: analytics.readiness, coveredNodes: [] });
    expect(analyticsReadiness?.prerequisites).toEqual(dependentExecution.requirements.requirements
      .filter(value => value.implementationId === database.id && value.phase === 'readiness').map(value => value.id));
    expect(dependentExecution.requirements.contributions.find(value => value.implementation.id === analytics.id)?.contribution)
      .toEqual({ nodes: [], edges: [], compositionFragments: [] });
    expect(dependent?.selection.physicalResourceIds.filter(id => id.includes(analytics.id))).toEqual([]);
    expect(dependent?.executionMaterialization.localPostgres).toHaveLength(1);
    await reachesFirstDockerRead(dependent);
    // Conditional selection: a member the graph never injects need not be
    // supported. The in-process member over a foreign database and the callable
    // member with a Secret projection are unreached here, so they are pruned
    // from the selected plan and named in the selection, never silently dropped.
    const foreign = await createApiLocalNativeCompilerIssuer({ ...inProcess, profile: 'foreign-database' }).issue(operationId);
    expect(foreign?.selection.prunedImplementations).toEqual([expect.objectContaining({
      provider: '@archimancy/archimancy#Analytics.postgres@0.1.0', lifecycle: 'application' })]);
    expect(foreign?.compilerExecution.selectedPlan.implementations.map(value => value.identity.provider.export))
      .not.toContain('Analytics.postgres');
    expect(foreign?.compilerExecution.selectedPlan.bindings.length).toBe(foreign?.compilerExecution.selectedPlan.implementations.length);
    const unreachedCallable = await createApiLocalNativeCompilerIssuer({ ...inProcess, profile: 'callable-runtime' }).issue(operationId);
    expect(unreachedCallable?.selection.prunedImplementations).toEqual([expect.objectContaining({
      provider: '@example/neutral-callable#deterministic@1.0.0', lifecycle: 'application' })]);
    // The pruned set is part of the cohort identity; an unpruned selection has none.
    expect(unreachedCallable?.selection.cohortDigest).not.toBe(foreign?.selection.cohortDigest);
    expect(issued?.selection.prunedImplementations).toBeUndefined();
    // A pruned member that would own infrastructure is refused, with the reason named.
    await expect(createApiLocalNativeCompilerIssuer({ ...inProcess, profile: 'unreached-infrastructure' }).issue(operationId)).rejects.toThrow(
      /^LOCAL_NATIVE_COMPILER_COHORT_UNSUPPORTED: @example\/neutral-infrastructure-callable#deterministic@1\.0\.0 lifecycle=application contributor=@example\/neutral-infrastructure-callable\/contributor unreached=ownsInfrastructureOrState$/u);
    // A literal-environment-only binding is admitted readiness-only, with no resource of its own.
    const callable = await createApiLocalNativeCompilerIssuer({ ...inProcess, profile: 'callable-environment' }).issue(operationId);
    const callableExecution = callable?.compilerExecution;
    const callableMember = callableExecution?.selectedPlan.implementations.find(value =>
      value.identity.provider.package === '@example/neutral-environment-callable');
    if (!callableExecution || !callableMember) throw new Error('Missing admitted callable implementation');
    expect(callableExecution.requirements.requirements.filter(value => value.implementationId === callableMember.id)
      .map(value => value.phase)).toEqual(['readiness']);
    expect(callable?.selection.physicalResourceIds.filter(id => id.includes(callableMember.id))).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);

test('an external runtime-only identity is admitted with its declared settings resolved only from typed configuration; retained identity infrastructure stays refused', async () => {
  const { root, options } = await fixture();
  const external = { ...options, application: 'external-identity-native-api', profile: 'external-identity',
    entrypoint: resolve('packages/server/test/fixtures/local-native-api-external-identity-app.ts'),
    configurationEnvironment: { NEUTRAL_LOCAL_IDENTITY_ISSUER: 'https://identity.neutral.example/' } };
  const ambient = process.env.NEUTRAL_LOCAL_IDENTITY_ISSUER;
  try {
    const issued = await createApiLocalNativeCompilerIssuer(external).issue(operationId);
    const execution = issued?.compilerExecution;
    const identity = execution?.selectedPlan.implementations.find(value => value.identity.provider.export === 'Identity.external');
    if (!execution || !identity) throw new Error('Missing admitted external identity');
    expect(identity).toMatchObject({ lifecycle: 'external' });
    expect(identity.deploymentContributor).toBeUndefined();
    // Readiness-only member: no contribution, no physical resource, no native materialization.
    expect(execution.requirements.requirements.filter(value => value.implementationId === identity.id))
      .toMatchObject([{ phase: 'readiness', contract: identity.readiness, coveredNodes: [] }]);
    expect(execution.requirements.contributions.find(value => value.implementation.id === identity.id)?.contribution)
      .toEqual({ nodes: [], edges: [], compositionFragments: [] });
    expect(issued?.selection.physicalResourceIds.filter(id => id.includes(identity.id))).toEqual([]);
    expect(issued?.executionMaterialization.localPostgres).toHaveLength(1);
    // A missing or malformed value is diagnosed by reference name; an ambient
    // process value is never read in place of the API host's configuration.
    process.env.NEUTRAL_LOCAL_IDENTITY_ISSUER = 'https://ambient.neutral.example/';
    // Typed discovery already refuses the absent required source before admission.
    await expect(createApiLocalNativeCompilerIssuer({ ...external, configurationEnvironment: {} }).issue(operationId))
      .rejects.toThrow('Required application configuration NEUTRAL_LOCAL_IDENTITY_ISSUER is not set.');
    await expect(createApiLocalNativeCompilerIssuer({ ...external,
      configurationEnvironment: { NEUTRAL_LOCAL_IDENTITY_ISSUER: 'not a url' } }).issue(operationId))
      .rejects.toThrow('Application configuration NEUTRAL_LOCAL_IDENTITY_ISSUER must be an absolute URL.');
    // Configuration is printed and never redacted: a resolved URL carrying credentials, a query or a
    // fragment is refused by setting name, and the value is never echoed.
    for (const [issuer, reason] of [['https://neutral:neutral-pass@identity.neutral.example/', 'its URL carries credentials'],
      ['https://identity.neutral.example/?key=neutral-value', 'its URL carries a query or fragment']]) {
      const refusal = createApiLocalNativeCompilerIssuer({ ...external,
        configurationEnvironment: { NEUTRAL_LOCAL_IDENTITY_ISSUER: issuer } }).issue(operationId);
      await expect(refusal).rejects.toThrow(new RegExp(`^CONFIGURATION_SECRET_SETTING: \\S+ \\S+: ${reason}`, 'u'));
      await expect(refusal).rejects.not.toThrow(/neutral-(?:pass|value)/u);
    }
    // An optional declared setting that is unset has no value to project: the
    // issuer refuses it by reference instead of omitting it or reading ambiently.
    process.env.NEUTRAL_LOCAL_IDENTITY_AUDIENCE = 'ambient-audience';
    const optional = { ...external, profile: 'external-identity-optional' };
    await expect(createApiLocalNativeCompilerIssuer(optional).issue(operationId)).rejects.toThrow(
      /^LOCAL_NATIVE_COMPILER_CONFIGURATION_SOURCE_UNRESOLVED: \S+Identity\.externalOptional\S+ NEUTRAL_LOCAL_IDENTITY_AUDIENCE$/u);
    expect((await createApiLocalNativeCompilerIssuer({ ...optional, configurationEnvironment: {
      ...external.configurationEnvironment, NEUTRAL_LOCAL_IDENTITY_AUDIENCE: 'neutral-audience' } }).issue(operationId))?.selection.profile)
      .toBe('external-identity-optional');
    // Declaring the same settings does not admit retained identity infrastructure without a local contributor.
    await expect(createApiLocalNativeCompilerIssuer({ ...external, profile: 'provisioned-identity' }).issue(operationId))
      .rejects.toThrow(/^LOCAL_NATIVE_COMPILER_COHORT_UNSUPPORTED: @neutral\/identity#Identity\.provisioned@1\.0\.0 lifecycle=retained$/u);
  } finally {
    if (ambient === undefined) delete process.env.NEUTRAL_LOCAL_IDENTITY_ISSUER;
    else process.env.NEUTRAL_LOCAL_IDENTITY_ISSUER = ambient;
    delete process.env.NEUTRAL_LOCAL_IDENTITY_AUDIENCE;
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);


test('original-shape nested qualified identity projects private config and hydrates its genuine inline browser before admission', async () => {
  const { root, options } = await fixture();
  const input = { ...options, application: 'nested-identity-native-api', profile: 'local',
    entrypoint: resolve('packages/server/test/fixtures/local-native-api-nested-identity-app.ts'),
    configurationEnvironment: { NEUTRAL_BROWSER_ISSUER: 'https://browser.invalid',
      NEUTRAL_BROWSER_PUBLIC: 'https://browser.invalid/public', NEUTRAL_BROWSER_ADMIN: 'https://browser.invalid/admin',
      NEUTRAL_EVIDENCE_ISSUER: 'https://evidence.invalid' } };
  try {
    const issuer = createApiLocalNativeCompilerIssuer(input);
    const issued = await issuer.issue(operationId);
    const execution = issued?.compilerExecution;
    if (!execution?.workloads?.processes.length) throw new Error('Missing actual generated workload');
    const values = execution.workloads.processes.flatMap(process => process.configuration?.map(value => value.environmentName) ?? []);
    expect(values).toContain('NEUTRAL_EVIDENCE_ISSUER');
    expect(values).toContain('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL');
    const browser = execution.selectedPlan.implementations.find(member => member.identity.capability.qualifier === 'neutral-browser');
    expect(browser?.callbackRuntime?.kind).toBe('captured-identity-callbacks');
    expect(execution.selectedPlan.bindings.some(binding => binding.implementation === browser?.id)).toBe(false);
    const controller = await openApiLocalNativeOperationController({ ...input, environment: 'fresh',
      stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'controller-artifacts'), apiOwner: 'neutral-b07-api' });
    try {
      // This source-only fixture clears B07; it supplies no migration evidence or activation grant.
      expect(await controller.admit()).toMatchObject({ revision: 1, phase: 'blocked',
        code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' });
    } finally { await controller.close(); }
    const privateRoot = execution.selectedPlan.implementations.find(member => member.privateRuntime?.configuration?.length);
    const originalWorkload = execution.workloads.processes[0];
    if (!privateRoot || !originalWorkload) throw new Error('Missing exact private-file generation');
    const file = join(originalWorkload.props.cwd, 'private-configuration', createHash('sha256').update(privateRoot.id).digest('hex') + '.json');
    const replay = await issuer.issue(operationId);
    expect(replay?.compilerExecution?.workloads?.processes[0]?.props.cwd).toBe(originalWorkload.props.cwd);
    const originalBytes = await readFile(file);
    await rm(file);
    // Cache replay never repairs the missing file: it refuses.
    await expect(issuer.issue(operationId)).rejects.toThrow('NATIVE_PRIVATE_CONFIGURATION_FILE_CHANGED');
    // The refused generation left the cache (287c8cc8), so the next issue compiles afresh from
    // source into a new generation. The damaged one is not repaired: its missing file stays missing.
    const recompiled = (await issuer.issue(operationId))?.compilerExecution?.workloads?.processes[0];
    if (!recompiled) throw new Error('Missing recompiled native workload');
    expect(recompiled.props.cwd).not.toBe(originalWorkload.props.cwd);
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    const current = join(recompiled.props.cwd, 'private-configuration', basename(file));
    expect(await readFile(current)).toEqual(originalBytes);
    const altered = JSON.parse(originalBytes.toString('utf8'));
    altered.slots[0].value = 'https://tampered.example.invalid/';
    await writeFile(current, JSON.stringify(altered));
    await expect(issuer.issue(operationId)).rejects.toThrow('NATIVE_PRIVATE_CONFIGURATION_FILE_CHANGED');
    await writeFile(current, originalBytes);
    // Reuse the same issuer so this checks its compilation cache as well as output identity.
    input.configurationEnvironment.NEUTRAL_EVIDENCE_ISSUER = 'https://rotated.invalid';
    const rotated = await issuer.issue(operationId);
    const originalProcess = execution.workloads.processes[0];
    const rotatedProcess = rotated?.compilerExecution?.workloads?.processes[0];
    expect(rotatedProcess?.configuration?.find(value => value.environmentName === 'NEUTRAL_EVIDENCE_ISSUER')?.value)
      .toBe('https://rotated.invalid');
    expect(rotatedProcess?.props.configurationDigest).not.toBe(originalProcess?.props.configurationDigest);
    expect(rotatedProcess?.props.cwd).not.toBe(originalProcess?.props.cwd);

    await expect(createApiLocalNativeCompilerIssuer({ ...input, configurationEnvironment: {
      ...input.configurationEnvironment, NEUTRAL_EVIDENCE_ISSUER: undefined } }).issue(operationId))
      .rejects.toThrow(/NEUTRAL_EVIDENCE_ISSUER/u);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);


test('public native controller accepts required PostgreSQL access identity on a separate selected database', async () => {
  const { root, options } = await fixture();
  const input = { ...options, application: 'native-required-access-api',
    entrypoint: resolve('packages/server/test/fixtures/local-native-api-rls-access-app.ts'), configurationEnvironment: {} };
  const controller = await openApiLocalNativeOperationController({ ...input,
    stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'artifacts'), apiOwner: 'neutral-rls-api' });
  try {
    const issued = await createApiLocalNativeCompilerIssuer(input).issue(operationId);
    const members = issued?.compilerExecution?.selectedPlan.implementations ?? [];
    expect(members).toHaveLength(2);
    expect(members.filter(member => member.configuration && typeof member.configuration === 'object'
      && !Array.isArray(member.configuration) && Object.hasOwn(member.configuration, 'access')))
      .toEqual([expect.objectContaining({ configuration: expect.objectContaining({ access: expect.objectContaining({
        kind: 'postgresRls', default: 'required', column: 'tenantId', setting: 'archimancy.context.workspace',
      }) }) })]);
    expect(issued?.executionMaterialization?.localPostgres.map(member => member.resources.volumeName).sort())
      .toEqual(['access-primary-data', 'access-rights-data']);
    // Admission passes the policy boundary; this compile-only fixture does not grant retained activation.
    expect(await controller.admit()).toMatchObject({ revision: 1, phase: 'blocked', code: 'V071_SOURCE_RECEIPT_MISSING' });
    expect(await controller.status()).toMatchObject({ phase: 'blocked' });
  } finally { await controller.close(); await rm(root, { recursive: true, force: true }); }
}, 60_000);

test('native ApplicationHost preserves the original nested private identity and genuine browser environment', async () => {
  const { root, options } = await fixture();
  const input = { ...options, application: 'nested-identity-native-api', profile: 'local',
    entrypoint: resolve('packages/server/test/fixtures/local-native-api-nested-identity-host-app.ts'),
    configurationEnvironment: { NEUTRAL_BROWSER_ISSUER: 'https://browser.invalid',
      NEUTRAL_BROWSER_PUBLIC: 'https://browser.invalid/public', NEUTRAL_BROWSER_ADMIN: 'https://browser.invalid/admin',
      NEUTRAL_EVIDENCE_ISSUER: 'https://evidence.invalid' } };
  try {
    const issued = await createApiLocalNativeCompilerIssuer(input).issue(operationId);
    const execution = issued?.compilerExecution;
    if (!execution?.workloads) throw new Error('Missing actual native compiled workloads');
    const host = execution.workloads.processes.find(process => process.props.environmentNames.includes('HOST'));
    if (!host) throw new Error('Missing actual emitted native ApplicationHost');
    expect(host.artifact.executionNodeIds?.length).toBeGreaterThan(0);
    expect(host.configuration).toEqual(expect.arrayContaining([
      expect.objectContaining({ environmentName: 'NEUTRAL_EVIDENCE_ISSUER', value: 'https://evidence.invalid' }),
      expect.objectContaining({ environmentName: 'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', value: 'https://browser.invalid/public' }),
      expect.objectContaining({ environmentName: 'ARCHIMANCY_ORY_KRATOS_ADMIN_URL', value: 'https://browser.invalid/admin' }),
    ]));
    expect(host.props.environmentNames).toContain('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL');
    // Identity endpoints are declared non-secret settings: never in the redaction set.
    for (const name of ['ARCHIMANCY_ORY_KRATOS_PUBLIC_URL', 'ARCHIMANCY_ORY_KRATOS_ADMIN_URL', 'ARCHIMANCY_ORY_KRATOS_ISSUER']) {
      expect(host.props.sensitiveEnvironmentNames).not.toContain(name);
    }
    expect(host.configuration?.find(slot => slot.environmentName === 'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL')?.delivery).toBeUndefined();
    expect(host.props.environmentNames).not.toContain('NEUTRAL_EVIDENCE_ISSUER');
    expect(host.configuration?.find(slot => slot.environmentName === 'NEUTRAL_EVIDENCE_ISSUER')?.delivery).toBe('privateFile');
    const privateRoot = execution.selectedPlan.implementations.find(member => member.privateRuntime?.configuration?.length);
    const browser = execution.selectedPlan.implementations.find(member => member.identity.capability.qualifier === 'neutral-browser');
    if (!privateRoot || !browser) throw new Error('Missing original nested selected identity topology');
    expect(host.configuration?.filter(slot => slot.implementationId === privateRoot.id)).toHaveLength(1);
    expect(host.configuration?.some(slot => slot.implementationId === browser.id)).toBe(true);
    expect(execution.selectedPlan.bindings.some(binding => binding.implementation === browser.id)).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);


test('native internal GET query gateway receives the selected private identity proof and browser environment', async () => {
  const { root, options } = await fixture();
  const input = { ...options, application: 'nested-identity-query-native-api', profile: 'local',
    entrypoint: resolve('packages/server/test/fixtures/local-native-api-nested-identity-query-app.ts'),
    configurationEnvironment: { NEUTRAL_BROWSER_ISSUER: 'https://browser.invalid',
      NEUTRAL_BROWSER_PUBLIC: 'https://browser.invalid/public', NEUTRAL_BROWSER_ADMIN: 'https://browser.invalid/admin',
      NEUTRAL_EVIDENCE_ISSUER: 'https://evidence.invalid' } };
  try {
    const direct = await discoverApplicationGraphWithExports(input.entrypoint, 'composition', {
      profile: input.profile, configuration: input.configurationEnvironment });
    if (!direct.ok) throw new Error(direct.error.message);
    expect(direct.value.graph.nodes.find(node => node.id === 'gateway.administration-http-query-receiver'))
      .toMatchObject({ authenticationOrigin: 'identity-provider' });
    const issued = await createApiLocalNativeCompilerIssuer(input).issue(operationId);
    const execution = issued?.compilerExecution;
    const gateway = execution?.workloads?.processes.find(process => process.artifact.nodeId.includes('administration-http-query-receiver'));
    if (!gateway) throw new Error('Missing actual internal GET query receiver');
    expect(gateway.configuration?.find(value => value.environmentName === 'NEUTRAL_EVIDENCE_ISSUER'))
      .toMatchObject({ value: 'https://evidence.invalid', delivery: 'privateFile', valueType: 'url' });
    expect(gateway.configuration?.find(value => value.environmentName === 'ARCHIMANCY_ORY_KRATOS_PUBLIC_URL'))
      .toMatchObject({ value: 'https://browser.invalid/public' });
    expect(gateway.props.sensitiveEnvironmentNames).not.toContain('ARCHIMANCY_ORY_KRATOS_PUBLIC_URL');
    expect(gateway.props.environmentNames).not.toContain('NEUTRAL_EVIDENCE_ISSUER');
    const files = await readdir(join(gateway.props.cwd, 'private-configuration'));
    expect(files.length).toBeGreaterThan(0);
    expect(JSON.stringify(issued?.selection)).not.toContain('https://evidence.invalid');
    const controller = await openApiLocalNativeOperationController({ ...input, environment: 'fresh',
      stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'controller-artifacts'), apiOwner: 'neutral-query-b07-api' });
    try {
      expect(await controller.admit()).toMatchObject({ revision: 1, phase: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' });
    } finally { await controller.close(); }
    await expect(createApiLocalNativeCompilerIssuer({ ...input, configurationEnvironment: {
      ...input.configurationEnvironment, NEUTRAL_EVIDENCE_ISSUER: undefined } }).issue(operationId))
      .rejects.toThrow(/NEUTRAL_EVIDENCE_ISSUER/u);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);


test('public native artifact budget rejects invalid host policy before state or private-root writes', async () => {
  const { root, options } = await fixture();
  try {
    for (const retainedOutputBudgetBytes of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1,
      MAX_API_LOCAL_NATIVE_RETAINED_OUTPUT_BUDGET_BYTES + 1, 4 * 1024 * 1024 * 1024, Number.MAX_SAFE_INTEGER]) {
      const input = { ...options, retainedOutputBudgetBytes };
      expect(() => createApiLocalNativeCompilerIssuer(input)).toThrow('Invalid retained artifact budget');
      await expect(openApiLocalNativeOperationController({ ...input, environment: 'fresh', apiOwner: 'neutral-budget-api',
        stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'uncreated') }))
        .rejects.toThrow('Invalid retained artifact budget');
      expect(await readdir(root)).toEqual([]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('public native artifact budget is measured and bound to the immutable host-selected compile generation', async () => {
  const { root, options } = await fixture();
  const base = { ...options, application: 'nested-identity-native-api', profile: 'local',
    entrypoint: resolve('packages/server/test/fixtures/local-native-api-nested-identity-app.ts'),
    configurationEnvironment: { NEUTRAL_BROWSER_ISSUER: 'https://browser.invalid',
      NEUTRAL_BROWSER_PUBLIC: 'https://browser.invalid/public', NEUTRAL_BROWSER_ADMIN: 'https://browser.invalid/admin',
      NEUTRAL_EVIDENCE_ISSUER: 'https://evidence.invalid' } };
  try {
    let commits = 0;
    const store = { async read() { return undefined; }, async compareAndSet() { commits++; return true; } };
    // Emission runs in the owned compiler process (f14d8543), so the refusal crosses as the closed
    // emission code; its bounded, redacted private cause names the budget (6e7af87b).
    await expect(createApiLocalNativeOperationAuthority(store, { ...base, retainedOutputBudgetBytes: 0 }).admit(operationId))
      .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', emissionFailure: { cause: {
        code: 'ARTIFACT_RETENTION_BUDGET_EXCEEDED',
        message: expect.stringMatching(/^ARTIFACT_RETENTION_BUDGET_EXCEEDED: measured logical bytes [1-9][0-9]* exceed retained budget 0\.$/u) } } });
    expect(commits).toBe(0);
    const selected = { ...base, retainedOutputBudgetBytes: 2 * 1024 * 1024 * 1024 };
    const issuer = createApiLocalNativeCompilerIssuer(selected);
    const first = await issuer.issue(operationId), process = first?.compilerExecution?.workloads?.processes[0];
    if (!process) throw new Error('Missing actual emitted native workload');
    const inventoryFor = async (artifact: { readonly source: string }) => {
      let directory = dirname(artifact.source), observed: { retainedBudgetBytes: number; logicalBytes: number; retention: string; entries: readonly { path: string }[] } | undefined;
      while (directory.startsWith(root + '/')) {
        try { observed = JSON.parse(await readFile(join(directory, 'artifact-inventory.json'), 'utf8')); }
        catch (cause) {
          if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'ENOENT') throw cause;
        }
        directory = dirname(directory);
      }
      if (!observed) throw new Error('Missing compiler-owned retained artifact inventory');
      return observed;
    };
    const inventory = await inventoryFor(process.artifact);
    expect(inventory.retainedBudgetBytes).toBe(selected.retainedOutputBudgetBytes);
    expect(inventory.logicalBytes).toBeGreaterThan(0);
    expect(inventory.logicalBytes).toBeLessThanOrEqual(inventory.retainedBudgetBytes);
    expect(inventory.retention).toBe('retained');
    expect(inventory.entries.some(entry => entry.path.endsWith('.generated.ts.gz'))).toBe(true);
    expect(inventory.entries.some(entry => entry.path.endsWith('esbuild-meta.json.gz'))).toBe(true);
    expect(inventory.entries.some(entry => entry.path.endsWith('.generated.ts'))).toBe(false);
    // Host policy is captured at construction; later mutation cannot retarget an issued generation.
    selected.retainedOutputBudgetBytes = 0;
    expect((await issuer.issue(operationId))?.compilerExecution?.workloads?.processes[0]?.props.cwd).toBe(process.props.cwd);
    const normal = await createApiLocalNativeCompilerIssuer(base).issue(operationId);
    const normalProcess = normal?.compilerExecution?.workloads?.processes[0];
    if (!normalProcess) throw new Error('Missing default-budget generation');
    expect(normalProcess.props.cwd).not.toBe(process.props.cwd);
    expect((await inventoryFor(normalProcess.artifact)).retainedBudgetBytes)
      .toBe(700 * 1024 * 1024);
    const controller = await openApiLocalNativeOperationController({ ...base, retainedOutputBudgetBytes: 2 * 1024 * 1024 * 1024,
      environment: 'fresh', stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'controller-artifacts'), apiOwner: 'neutral-budget-api' });
    try {
      expect(await controller.admit()).toMatchObject({ revision: 1, phase: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' });
    } finally { await controller.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);


test('native artifact policy has a named2GiB ceiling and diagnostic zero without widening the compiler contract', () => {
  expect(MAX_API_LOCAL_NATIVE_RETAINED_OUTPUT_BUDGET_BYTES).toBe(2 * 1024 * 1024 * 1024);
  expect(resolveApiLocalNativeRetainedOutputBudgetBytes()).toBe(700 * 1024 * 1024);
  expect(resolveApiLocalNativeRetainedOutputBudgetBytes(0)).toBe(0);
  expect(resolveApiLocalNativeRetainedOutputBudgetBytes(MAX_API_LOCAL_NATIVE_RETAINED_OUTPUT_BUDGET_BYTES))
    .toBe(MAX_API_LOCAL_NATIVE_RETAINED_OUTPUT_BUDGET_BYTES);
  for (const value of [MAX_API_LOCAL_NATIVE_RETAINED_OUTPUT_BUDGET_BYTES + 1, 4 * 1024 * 1024 * 1024, Number.MAX_SAFE_INTEGER]) {
    expect(() => resolveApiLocalNativeRetainedOutputBudgetBytes(value)).toThrow('native API maximum');
  }
});


test('admits an application private named Postgres slot and materializes only its selected native connection', async () => {
  const { root, options } = await fixture();
  const issuer = createApiLocalNativeCompilerIssuer({ ...options, application: 'native-private-postgres-slot',
    entrypoint: resolve('packages/server/test/fixtures/local-native-api-private-postgres-app.ts') });
  try {
    const issued = await issuer.issue(operationId);
    const execution = issued?.compilerExecution;
    const owner = execution?.selectedPlan.implementations.find(member => member.privateRuntime?.postgres.length);
    const database = execution?.selectedPlan.implementations.find(member => member.identity.provider.export === 'Database.postgres.local');
    if (!execution || !owner || !database) throw new Error('Missing selected private Postgres implementation');
    expect(owner.lifecycle).toBe('application');
    expect(owner.privateRuntime?.postgres).toEqual([{ alias: 'requestControl',
      databaseProviderNodeId: owner.privateRuntime?.postgres[0]?.databaseProviderNodeId }]);
    const connection = execution.runtimeConnections.find(value => value.consumerKind === 'provider');
    if (!connection) throw new Error('Missing exact private connection');
    expect(connection.providerNodeId).toBe(owner.privateRuntime?.postgres[0]?.databaseProviderNodeId);
    expect(connection.implementationId).toBe(database.id);
    expect(issued?.executionMaterialization.runtimeConnections).toContainEqual(connection);
    expect(issued?.executionMaterialization.localPostgres.map(value => value.implementationId)).toEqual([database.id]);
    expect(execution.workloads?.connections.some(value => value.implementationId === database.id
      && value.connectionEnvName === connection.connectionEnvName
      && value.consumers.some(consumer => consumer.connection.consumerNodeId === connection.consumerNodeId))).toBe(true);
    expect(execution.requirements.contributions.find(value => value.implementation.id === owner.id)?.contribution)
      .toEqual({ nodes: [], edges: [], compositionFragments: [] });
    expect(execution.workloads?.processes.some(value => value.props.environmentNames.includes(connection.connectionEnvName))).toBe(true);
    // Exercise the actual effect-side selected-requirements fence, not just the issuer.
    // The fixed source-owned Docker sentinel guarantees no daemon/provider IO.
    if (!issued || !execution.workloads || !issued.executionMaterialization) throw new Error('Missing exact application workloads');
    const dockerReads: string[] = [];
    const effectInput = { stateRoot: join(root, 'effect-state'), application: issued.selection.application,
      deploymentName: operationId, selectionDigest: issued.executionMaterialization.selectedPlanDigest,
      resources: issued.executionMaterialization.localPostgres.map(value => value.resources),
      contributions: execution.contributions, selectedPlan: execution.selectedPlan,
      selectionAuthority: execution.selectionAuthority, requirements: execution.requirements,
      requirementsDigest: execution.requirementsDigest, artifactDirectories: execution.artifactDirectories,
      dockerCommand: async (_context: string, args: readonly string[]) => {
        dockerReads.push(args.join(' ')); throw new Error('NEUTRAL_PRIVATE_PG_DOCKER_SENTINEL');
      } };
    const unused = async () => { throw new Error('NEUTRAL_PRIVATE_PG_APPLICATION_USE_UNEXPECTED'); };
    await expect(withApplicationLocalPostgresAlchemyApplication(effectInput,
      structuredClone(execution.workloads), unused)).rejects.toThrow('LOCAL_APPLICATION_COMPILER_AUTHORITY_INVALID');
    expect(dockerReads).toEqual([]);
    // The provider-only route cannot invent application connection evidence.
    await expect(executeApplicationLocalPostgresWithAlchemy(effectInput))
      .rejects.toThrow('LOCAL_POSTGRES_SELECTED_REQUIREMENTS_INVALID');
    expect(dockerReads).toEqual([]);
    await expect(withApplicationLocalPostgresAlchemyApplication(effectInput, execution.workloads, unused))
      .rejects.toThrow('LOCAL_POSTGRES_DOCKER_CONTEXT_UNRESOLVED');
    expect(dockerReads).toHaveLength(1);
    // Successful HTTP emission intentionally owns its generated runtime tree.
    expect(await readdir(root)).toContain('runtime');
  } finally { await issuer.close(); await rm(root, { recursive: true, force: true }); }
}, 120_000);
