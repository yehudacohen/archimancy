// typecast-file-boundary: generated gateway JSON is narrowed after exact selected-query checks.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { createApplicationOperationAuthorityRuntime } from '@archimancy/operations';
import { AckPolicy, connect, RetentionPolicy, StorageType } from 'nats';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationMigrations } from '../../compiler/src/application-migrations/index.js';
import { applicationStaticAuthorityManifest, compileApplicationOperationCatalog } from '../../compiler/src/application-operations/index.js';
import { emitGeneratedApplicationProcessors } from '../../compiler/src/application-processors/index.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../../compiler/src/application-profile-authority.js';
import { emitGeneratedApplicationReactive } from '../../compiler/src/application-reactive/index.js';
import { application, externalPlan, graph, Parent, ParentById, parents } from '../../compiler/test/fixtures/disposable-native-generated/app.js';
import { describeLive, docker, sleep } from './live-e2e-helpers.js';
import { availableGeneratedProcessPort, emitGeneratedFetchGatewayProcess, startGeneratedProcess, stopGeneratedProcess, waitForGeneratedHttp, waitForGeneratedProcess } from './support/generated-process.js';

const execFileAsync = promisify(execFile);

describeLive('qualified Drizzle view on selected external PostgreSQL', () => {
  it.each([
    'command-query',
    'duplicate-replay',
    'transaction-rollback',
    'selected-authenticated-provider-replacement',
    'denied-identity-after-replacement',
    'revoked-authority-after-replacement',
    'database-restart',
    'in-flight-recovery',
  ] as const)('executes the selected generated PostgreSQL journey: %s', async scenario => {
    if (!graph) throw new Error('Expected the authored Drizzle application graph.');
    captureDiscoveredApplicationProfileAuthority(graph);
    const selectionResult = applicationImplementationGraphSelection(graph, externalPlan, {
      materializeRuntimeConnections: true,
    });
    const selected = selectionResult.graph;
    const authorities = selectionResult.bindings.map(binding => {
      const implementation = externalPlan.implementations.find(candidate =>
        candidate.id === binding.implementationId);
      if (!implementation) throw new Error(`Missing selected implementation ${binding.implementationId}.`);
      return {
        providerNodeId: binding.providerNodeId,
        bindingId: binding.bindingId,
        implementationId: binding.implementationId,
        profileDigest: externalPlan.profile.digest,
        configurationDigest: implementation.identity.configurationDigest,
      };
    });
    if (!inheritSelectedApplicationAssemblyProfileAuthority(
      graph,
      selected,
      'external',
      application.assemblyProfiles.list().map(profile => profile.name),
      authorities,
      externalPlan,
    )) {
      throw new Error('Expected selected external assembly-profile authority.');
    }
    const model = selected.nodes.find(node => node.kind === 'model' && node.name === 'Parent');
    const query = selected.nodes.find(node => node.kind === 'query' && node.name === 'Parent.parentById');
    const command = selected.nodes.find(node => node.kind === 'command' && node.name === 'models.Parent.create.v1');
    const identity = selected.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
    if (model?.kind !== 'model' || !model.runtime?.connectionEnvName || query?.kind !== 'query' || !query.selection
      || command?.kind !== 'command' || identity?.kind !== 'provider') {
      throw new Error('Selected qualified model, identity provider, or authored view is missing.');
    }
    const selection = query.selection;
    expect(Parent).toBe(parents);
    expect(model.materialization).toMatchObject({ backingResources: [], reconciliation: { ownership: 'external' } });
    expect(query.database?.providerNodeId).toBe(model.runtime?.providerNodeId);
    expect(selection.source.table).toBe('disposable_native_parents');
    const identityConfig = identity.config?.identity;
    expect(identityConfig && typeof identityConfig === 'object' && !Array.isArray(identityConfig)).toBe(true);
    expect(Reflect.get(identityConfig as object, 'authenticationMode')).toBe('provider-evidence');
    expect(identity.config?.selectedPrivateRuntime).toMatchObject({
      apiVersion: 'archimancy.providerRuntime/v1alpha1',
      implementation: 'selected-provider-evidence',
    });
    const assemblyBinding = identity.config?.assemblyBinding;
    if (!assemblyBinding || typeof assemblyBinding !== 'object' || Array.isArray(assemblyBinding)) {
      throw new Error('Selected private identity is missing its assembly binding.');
    }
    expect(externalPlan.bindings.some(binding =>
      binding.capability.interface === 'IdentityProvider@v1alpha1'
      && binding.implementation === Reflect.get(assemblyBinding, 'implementationId'))).toBe(true);

    const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
    const postgresPort = await availableGeneratedProcessPort();
    const container = `archimancy-qualified-drizzle-${suffix}`;
    const natsContainer = `archimancy-qualified-drizzle-nats-${suffix}`;
    const root = await mkdtemp(join(tmpdir(), 'archimancy-qualified-drizzle-live-'));
    const entrypoint = join(process.cwd(), 'packages/compiler/test/fixtures/disposable-native-generated/app.ts');
    const password = `qualified-${suffix}`;
    let client: ReturnType<typeof postgres> | undefined;
    let lockClient: ReturnType<typeof postgres> | undefined;
    let nats: Awaited<ReturnType<typeof connect>> | undefined;
    const processes: Array<ReturnType<typeof startGeneratedProcess>> = [];
    let failed = false;
    let primaryError: unknown;
    try {
      const [migration] = await emitGeneratedApplicationMigrations({
        graph, implementationPlan: externalPlan, entrypoint, outDir: join(root, 'migrations'),
      });
      if (!migration?.postgresMigration) throw new Error('Expected the selected generated PostgreSQL migration.');
      const reactive = await emitGeneratedApplicationReactive({
        graph: selected, entrypoint, outDir: join(root, 'reactive'), executionTarget: 'local',
      });
      const gateway = reactive.find(artifact => artifact.kind === 'queryGateway');
      if (!gateway) throw new Error('Expected the selected generated query gateway.');
      const frontGatewaySource = await emitGeneratedFetchGatewayProcess(selected, join(root, 'front-gateway'));
      const gatewaySource = await readFile(join(dirname(gateway.sourcePath), 'gateway.generated.ts'), 'utf8');
      expect(gatewaySource).toContain('materializePostgresApplicationQuerySelection');
      expect(gatewaySource).toContain(selection.digest);
      const processors = await emitGeneratedApplicationProcessors({
        graph: selected, implementationPlan: externalPlan, entrypoint,
        outDir: join(root, 'processors'), executionTarget: 'local',
      });
      const processor = processors.find(artifact => artifact.name === 'parent-commands');
      const consumer = processor?.resources.find(resource => resource.kind === 'Consumer');
      const filters = consumer?.spec?.filterSubjects;
      if (!processor || !Array.isArray(filters) || filters.some(filter => typeof filter !== 'string')) {
        throw new Error('Selected generated Parent command processor has no JetStream consumer.');
      }

      await execFileAsync('docker', [
        'run', '--detach', '--rm', '--name', container, '--publish', `127.0.0.1:${postgresPort}:5432`,
        '--env', 'POSTGRES_USER=archimancy', '--env', 'POSTGRES_PASSWORD',
        '--env', 'POSTGRES_DB=disposable-native-external', 'postgres:16-alpine',
      ], { cwd: process.cwd(), env: { ...process.env, POSTGRES_PASSWORD: password } });
      const connectionUrl = await publishedPostgresUrl(container, password);
      client = postgres(connectionUrl, { max: 1, connect_timeout: 2, onnotice: () => {} });
      await waitForPostgres(client);
      const parsedConnection = new URL(connectionUrl);
      await execFileAsync('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-f', migration.sourcePath], {
        cwd: process.cwd(), maxBuffer: 10 * 1024 * 1024,
        env: {
          ...process.env,
          PGHOST: parsedConnection.hostname,
          PGPORT: parsedConnection.port,
          PGUSER: decodeURIComponent(parsedConnection.username),
          PGPASSWORD: decodeURIComponent(parsedConnection.password),
          PGDATABASE: parsedConnection.pathname.slice(1),
        },
      });
      await docker([
        'run', '--detach', '--rm', '--name', natsContainer, '--publish', '127.0.0.1::4222',
        'nats:2.14.0-alpine', '--jetstream',
      ], process.cwd());
      const natsUrl = await publishedContainerUrl(natsContainer, '4222/tcp', 'nats');
      for (let attempt = 0; attempt < 12; attempt += 1) {
        try { nats = await connect({ servers: [natsUrl], timeout: 2_000 }); break; }
        catch { await sleep(500); }
      }
      if (!nats) throw new Error('Disposable selected JetStream provider did not become ready.');
      const manager = await nats.jetstreamManager();
      const stream = `QUALIFIED_DRIZZLE_${suffix.toUpperCase()}`;
      await manager.streams.add({
        name: stream, subjects: ['archimancy.>'], retention: RetentionPolicy.Limits,
        storage: StorageType.Memory, max_msgs: 10_000,
      });
      await manager.consumers.add(stream, {
        durable_name: processor.name, ack_policy: AckPolicy.Explicit,
        ack_wait: scenario === 'in-flight-recovery' ? 2_000_000_000 : 30_000_000_000,
        max_deliver: 5, max_ack_pending: 8,
        filter_subjects: filters,
      });
      const environment = {
        ARCHIMANCY_APPLICATION_NAME: selected.metadata.name,
        ARCHIMANCY_DEPLOYMENT_TARGET: 'local',
        ARCHIMANCY_PROFILE_VARIANT: 'external',
        ARCHIMANCY_ENVIRONMENT_ID: `qualified-drizzle-${suffix}`,
        ARCHIMANCY_NAMESPACE: String(selected.metadata.namespace ?? 'application-system'),
        ARCHIMANCY_NATS_SERVERS: JSON.stringify([natsUrl]),
        ARCHIMANCY_NATS_STREAM: stream,
        ARCHIMANCY_NATS_SUBJECT_PREFIX: 'archimancy',
        ARCHIMANCY_EVENT_TRANSPORT: 'nats',
        ARCHIMANCY_EVENT_LOG_PROVIDER: 'nats-jetstream',
        ARCHIMANCY_CURSOR_SECRET: `cursor-${suffix}`.repeat(4),
        ARCHIMANCY_CONTEXT_SECRET: `context-${suffix}`.repeat(4),
        ARCHIMANCY_INTERNAL_OPERATION_SECRET: `operation-${suffix}`.repeat(4),
        ARCHIMANCY_PROCESSOR_CONCURRENCY: '1',
        DATABASE_URL: connectionUrl,
        [model.runtime.connectionEnvName]: connectionUrl,
      };
      let commandProcess = startGeneratedProcess(processor.sourcePath, environment);
      processes.push(commandProcess);
      await waitForGeneratedProcess(async () => (await manager.consumers.info(stream, processor.name)).num_waiting > 0,
        commandProcess);
      const port = await availableGeneratedProcessPort();
      const gatewayProcess = startGeneratedProcess(gateway.sourcePath, {
        ...environment, ARCHIMANCY_HTTP_PORT: String(port),
      });
      processes.push(gatewayProcess);
      const endpoint = `http://127.0.0.1:${port}`;
      await waitForGeneratedHttp(`${endpoint}/ready`, gatewayProcess);
      const frontPort = await availableGeneratedProcessPort();
      const frontGateway = startGeneratedProcess(frontGatewaySource, {
        ...environment,
        ARCHIMANCY_HTTP_PORT: String(frontPort),
        [applicationRuntimeEndpointEnvironmentName(gateway.nodeId)]: endpoint,
      });
      processes.push(frontGateway);
      await waitForGeneratedHttp(`http://127.0.0.1:${frontPort}/ready`, frontGateway);
      const publicEndpoint = `http://127.0.0.1:${frontPort}/__archimancy/v1`;
      const input = { id: 'parent-generated', label: 'generated', revision: '1' };
      await submitGeneratedCommand(publicEndpoint, command.name, input, `create-${suffix}`, commandProcess);
      const snapshot = await postJson(`${publicEndpoint}/queries/${ParentById.operation.id}/snapshot`, {
        input: { id: 'parent-generated' },
      }).catch(error => {
        throw new Error(`${String(error)}\nFront gateway output:\n${frontGateway.output()}\nGenerated gateway output:\n${gatewayProcess.output()}`);
      });
      expect(snapshot).toMatchObject({
        kind: 'snapshot', value: [{ id: 'parent-generated', label: 'generated' }],
      });
      if (scenario === 'duplicate-replay') {
        await submitGeneratedCommand(publicEndpoint, command.name, input, `create-${suffix}`, commandProcess);
      }
      if (scenario === 'transaction-rollback') {
        const rollbackInput = { id: 'parent-rollback', label: 'rollback', revision: '1' };
        const failed = await submitGeneratedCommand(publicEndpoint, command.name, rollbackInput, `rollback-${suffix}`,
          commandProcess, 'failed');
        expect(failed).toMatchObject({ failure: { code: 'processing_failed', attempts: 5 } });
        const failedReplay = await submitGeneratedCommand(publicEndpoint, command.name, rollbackInput, `rollback-${suffix}`,
          commandProcess, 'failed');
        expect(failedReplay).toMatchObject({ failure: { code: 'processing_failed', attempts: 5 } });
        expect(await client`select id from disposable_native_parents where id = 'parent-rollback'`).toEqual([]);
        expect(await client`select parent_id from disposable_native_children where parent_id = 'parent-rollback'`).toEqual([]);
        expect(await postJson(`${publicEndpoint}/queries/${ParentById.operation.id}/snapshot`, {
          input: { id: 'parent-rollback' },
        })).toMatchObject({ kind: 'snapshot', value: [] });
      }
      const childRows = await client`select parent_id, label from disposable_native_children where parent_id = 'parent-generated'`;
      expect(childRows).toMatchObject([{ parent_id: 'parent-generated', label: 'generated' }]);
      expect(childRows).toHaveLength(1);
      const parentRows = await client`select id, label, principal_id, revision from disposable_native_parents where id = 'parent-generated'`;
      expect(parentRows).toHaveLength(1);
      expect(parentRows).toMatchObject([{
        id: 'parent-generated', label: 'generated', principal_id: 'selected-reader', revision: expect.any(String),
      }]);

      if (scenario === 'selected-authenticated-provider-replacement'
        || scenario === 'denied-identity-after-replacement'
        || scenario === 'revoked-authority-after-replacement') {
        if (scenario === 'revoked-authority-after-replacement') {
          const authorityManifest = applicationStaticAuthorityManifest(selected);
          if (!authorityManifest) throw new Error('Selected generated application has no canonical authority manifest.');
          await createApplicationOperationAuthorityRuntime({
            sql: client,
            schemaMode: 'verify',
            application: selected.metadata.name,
            catalog: compileApplicationOperationCatalog(selected),
            authorityManifest,
          }).revokeRoleForIdentity(
            'role:disposable-native-generated:selected-reader',
            {
              id: 'selected:selected-reader',
              kind: 'human',
              issuer: 'selected-test-provider',
              subject: 'selected-reader',
            },
            'Disposable same-principal revocation qualification.',
          );
        }
        // Replace every generated application role while preserving the selected
        // PostgreSQL and JetStream installations. Engine/container restart alone
        // does not prove that a new application process can recover its receipts.
        const previousPids = [commandProcess.child.pid, gatewayProcess.child.pid, frontGateway.child.pid];
        for (const pid of previousPids) expect(pid).toBeDefined();
        for (const handle of [...processes].reverse()) {
          expect(await stopGeneratedProcess(handle.child), 'generated role must drain without forced termination').toBe(true);
          expect(handle.child.exitCode, 'generated role must shut down successfully').toBe(0);
          expect(handle.child.signalCode).toBeNull();
        }
        const resumedCommand = startGeneratedProcess(processor.sourcePath, environment);
        processes.push(resumedCommand);
        expect(resumedCommand.child.pid).toBeDefined();
        expect(previousPids).not.toContain(resumedCommand.child.pid);
        await waitForGeneratedProcess(async () => (await manager.consumers.info(stream, processor.name)).num_waiting > 0,
          resumedCommand);
        const resumedGateway = startGeneratedProcess(gateway.sourcePath, {
          ...environment, ARCHIMANCY_HTTP_PORT: String(port),
        });
        processes.push(resumedGateway);
        expect(resumedGateway.child.pid).toBeDefined();
        expect(previousPids).not.toContain(resumedGateway.child.pid);
        await waitForGeneratedHttp(`${endpoint}/ready`, resumedGateway);
        const resumedFront = startGeneratedProcess(frontGatewaySource, {
          ...environment, ARCHIMANCY_HTTP_PORT: String(frontPort),
          [applicationRuntimeEndpointEnvironmentName(gateway.nodeId)]: endpoint,
        });
        processes.push(resumedFront);
        expect(resumedFront.child.pid).toBeDefined();
        expect(previousPids).not.toContain(resumedFront.child.pid);
        await waitForGeneratedHttp(`http://127.0.0.1:${frontPort}/ready`, resumedFront);
        if (scenario === 'denied-identity-after-replacement') {
          const rejectedQuery = await postJsonResponse(`${publicEndpoint}/queries/${ParentById.operation.id}/snapshot`, {
            input: { id: 'parent-generated' },
          }, 'revoked');
          expect(rejectedQuery.status).toBe(401);
          expect(rejectedQuery.value).toMatchObject({ error: expect.any(String) });
          const rejectedCommand = await postJsonResponse(`${publicEndpoint}/commands/${command.name}/submit`, {
            input: { id: 'parent-revoked', label: 'must-not-write', revision: '1' },
            commandId: `revoked-${suffix}`,
            idempotencyKey: `revoked-${suffix}`,
          }, 'revoked');
          expect(rejectedCommand.status).toBe(401);
          expect(rejectedCommand.value).toMatchObject({ error: expect.any(String) });
          expect(await client`select id from disposable_native_parents where id = 'parent-revoked'`).toEqual([]);
          expect(await client`select parent_id from disposable_native_children where parent_id = 'parent-revoked'`).toEqual([]);
        } else if (scenario === 'revoked-authority-after-replacement') {
          const rejectedQuery = await postJsonResponse(`${publicEndpoint}/queries/${ParentById.operation.id}/snapshot`, {
            input: { id: 'parent-generated' },
          });
          expect(rejectedQuery.status).toBe(403);
          expect(rejectedQuery.value).toMatchObject({ error: expect.any(String) });
          const rejectedCommand = await postJsonResponse(`${publicEndpoint}/commands/${command.name}/submit`, {
            input: { id: 'parent-authority-revoked', label: 'must-not-write', revision: '1' },
            commandId: `authority-revoked-${suffix}`,
            idempotencyKey: `authority-revoked-${suffix}`,
          });
          expect(rejectedCommand.status).toBe(403);
          expect(rejectedCommand.value).toMatchObject({ error: expect.any(String) });
          expect(await client`select id from disposable_native_parents where id = 'parent-authority-revoked'`).toEqual([]);
          expect(await client`select parent_id from disposable_native_children where parent_id = 'parent-authority-revoked'`).toEqual([]);
        } else {
          expect(await postJson(`${publicEndpoint}/queries/${ParentById.operation.id}/snapshot`, {
            input: { id: 'parent-generated' },
          })).toMatchObject({ kind: 'snapshot', value: [{ id: 'parent-generated', label: 'generated' }] });
          await submitGeneratedCommand(publicEndpoint, command.name, input, `create-${suffix}`, resumedCommand);
          expect(await client`select id, label, principal_id, revision from disposable_native_parents where id = 'parent-generated'`)
            .toEqual(parentRows);
          expect(await client`select parent_id, label from disposable_native_children where parent_id = 'parent-generated'`)
            .toEqual(childRows);
          const newInput = { id: 'parent-after-restart', label: 'generated', revision: '1' };
          await submitGeneratedCommand(publicEndpoint, command.name, newInput, `create-after-restart-${suffix}`, resumedCommand);
          expect(await postJson(`${publicEndpoint}/queries/${ParentById.operation.id}/snapshot`, {
            input: { id: 'parent-after-restart' },
          })).toMatchObject({ kind: 'snapshot', value: [{ id: 'parent-after-restart', label: 'generated' }] });
        }
      }
      if (scenario === 'database-restart') {
        await client.end({ timeout: 5 });
        client = undefined;
        await docker(['restart', container], process.cwd());
        const resumedUrl = await publishedPostgresUrl(container, password);
        client = postgres(resumedUrl, { max: 1, connect_timeout: 2, onnotice: () => {} });
        await waitForPostgres(client);
        expect(await client`select id, label, principal_id, revision from disposable_native_parents where id = 'parent-generated'`).toEqual(parentRows);
        expect(await client`select parent_id, label from disposable_native_children where parent_id = 'parent-generated'`).toEqual(childRows);
        expect(await waitForGeneratedSnapshot(
          `${publicEndpoint}/queries/${ParentById.operation.id}/snapshot`,
          { input: { id: 'parent-generated' } },
          [frontGateway, gatewayProcess, commandProcess],
        )).toMatchObject({ kind: 'snapshot', value: [{ id: 'parent-generated', label: 'generated' }] });
      }
      if (scenario === 'in-flight-recovery') {
        lockClient = postgres(connectionUrl, { max: 1, connect_timeout: 2, onnotice: () => {} });
        await lockClient.unsafe('begin');
        await lockClient.unsafe('lock table disposable_native_parents in access exclusive mode');
        const interruptedInput = { id: 'parent-interrupted', label: 'interrupted', revision: '1' };
        const interruptedDeliveryId = `interrupted-${suffix}`;
        const cursor = await submitGeneratedCommandIntent(
          publicEndpoint,
          command.name,
          interruptedInput,
          interruptedDeliveryId,
        );
        await waitForBlockedGeneratedParentInsert(client, commandProcess);

        const interruptedProcess = commandProcess;
        const interruptedIndex = processes.indexOf(interruptedProcess);
        if (interruptedIndex < 0) throw new Error('Interrupted command process is not tracked for cleanup.');
        processes.splice(interruptedIndex, 1);
        interruptedProcess.child.kill('SIGKILL');
        await once(interruptedProcess.child, 'exit');
        expect(interruptedProcess.child.signalCode).toBe('SIGKILL');

        commandProcess = startGeneratedProcess(processor.sourcePath, environment);
        processes.push(commandProcess);
        await lockClient.unsafe('rollback');
        await lockClient.end({ timeout: 5 });
        lockClient = undefined;
        await waitForGeneratedCommand(
          publicEndpoint,
          command.name,
          cursor,
          interruptedDeliveryId,
          commandProcess,
        );
        expect(await client`select id, label from disposable_native_parents where id = 'parent-interrupted'`)
          .toEqual([{ id: 'parent-interrupted', label: 'interrupted' }]);
        expect(await client`select parent_id, label from disposable_native_children where parent_id = 'parent-interrupted'`)
          .toEqual([{ parent_id: 'parent-interrupted', label: 'interrupted' }]);

        await submitGeneratedCommand(
          publicEndpoint,
          command.name,
          interruptedInput,
          interruptedDeliveryId,
          commandProcess,
        );
        expect(await client`select id from disposable_native_parents where id = 'parent-interrupted'`).toHaveLength(1);
        expect(await client`select parent_id from disposable_native_children where parent_id = 'parent-interrupted'`).toHaveLength(1);
      }
    } catch (error) {
      failed = true;
      primaryError = error;
    }
    const cleanupErrors: unknown[] = [];
    for (const process of processes.reverse()) {
      try {
        if (!await stopGeneratedProcess(process.child)) throw new Error('Generated process required forced cleanup.');
        if (process.child.exitCode !== 0 || process.child.signalCode !== null) {
          throw new Error(`Generated process did not exit successfully during cleanup:\n${process.output()}`);
        }
      } catch (error) { cleanupErrors.push(error); }
    }
    try { await nats?.close(); } catch (error) { cleanupErrors.push(error); }
    try { await lockClient?.unsafe('rollback'); } catch (error) { cleanupErrors.push(error); }
    try { await lockClient?.end({ timeout: 5 }); } catch (error) { cleanupErrors.push(error); }
    try { await client?.end({ timeout: 5 }); } catch (error) { cleanupErrors.push(error); }
    try { await docker(['rm', '--force', natsContainer], process.cwd()); } catch (error) {
      if (!(error instanceof Error && /No such container/u.test(error.message))) cleanupErrors.push(error);
    }
    try { await docker(['rm', '--force', container], process.cwd()); } catch (error) {
      if (!(error instanceof Error && /No such container/u.test(error.message))) cleanupErrors.push(error);
    }
    try { await rm(root, { recursive: true, force: true }); } catch (error) { cleanupErrors.push(error); }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(failed ? [primaryError, ...cleanupErrors] : cleanupErrors,
        'Disposable PostgreSQL cleanup failed.');
    }
    if (failed) throw primaryError;
  }, 180_000);
});

async function publishedPostgresUrl(container: string, password: string): Promise<string> {
  const endpoint = await publishedContainerUrl(container, '5432/tcp', 'postgres');
  return `${endpoint.replace('postgres://', `postgres://archimancy:${password}@`)}/disposable-native-external`;
}

async function publishedContainerUrl(container: string, containerPort: string, scheme: string): Promise<string> {
  const published = (await docker(['port', container, containerPort], process.cwd())).stdout;
  const port = /127\.0\.0\.1:(\d+)/u.exec(published)?.[1];
  if (!port) throw new Error(`Disposable ${container} has no loopback port: ${published}`);
  return `${scheme}://127.0.0.1:${port}`;
}

async function postJson(url: string, body: object): Promise<Record<string, unknown>> {
  const response = await postJsonResponse(url, body);
  if (response.status < 200 || response.status >= 300) throw new Error(`${url} returned ${response.status}`);
  return response.value;
}

async function postJsonResponse(
  url: string,
  body: object,
  identity = 'selected-reader',
): Promise<{ readonly status: number; readonly value: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-selected-identity': identity },
    body: JSON.stringify(body),
  });
  const result = await response.text();
  let value: unknown;
  try { value = JSON.parse(result); } catch { throw new Error('Generated gateway returned invalid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Generated gateway returned non-object JSON.');
  }
  return { status: response.status, value: value as Record<string, unknown> };
}

async function submitGeneratedCommand(
  endpoint: string,
  command: string,
  input: object,
  deliveryId: string,
  process: ReturnType<typeof startGeneratedProcess>,
  expectedResult: 'succeeded' | 'failed' = 'succeeded',
): Promise<Record<string, unknown>> {
  const cursor = await submitGeneratedCommandIntent(endpoint, command, input, deliveryId);
  return waitForGeneratedCommand(endpoint, command, cursor, deliveryId, process, expectedResult);
}

async function submitGeneratedCommandIntent(
  endpoint: string,
  command: string,
  input: object,
  deliveryId: string,
): Promise<string> {
  const submitted = await postJson(`${endpoint}/commands/${command}/submit`, {
    input, commandId: deliveryId, idempotencyKey: deliveryId,
  });
  const cursor = Reflect.get(submitted, 'progressCursor');
  if (typeof cursor !== 'string') {
    throw new Error(`Generated command ${deliveryId} has no progress cursor: ${safeCommandStatus(submitted)}`);
  }
  return cursor;
}

async function waitForGeneratedCommand(
  endpoint: string,
  command: string,
  cursor: string,
  deliveryId: string,
  process: ReturnType<typeof startGeneratedProcess>,
  expectedResult: 'succeeded' | 'failed' = 'succeeded',
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (process.child.exitCode !== null || process.child.signalCode !== null) {
      throw new Error(`Generated command ${deliveryId} processor exited: ${process.output()}`);
    }
    const progress = await postJson(`${endpoint}/commands/${command}/progress`, { cursor });
    if (progress.durableResult === expectedResult) return progress;
    if (progress.durableResult === 'succeeded' || progress.durableResult === 'rejected' || progress.durableResult === 'failed') {
      throw new Error(`Generated command ${deliveryId} failed: ${safeCommandStatus(progress)}\n${process.output()}`);
    }
    await sleep(100);
  }
  throw new Error(`Generated command ${deliveryId} did not complete within 30 seconds: ${process.output()}`);
}

async function waitForGeneratedSnapshot(
  url: string,
  body: object,
  processes: readonly ReturnType<typeof startGeneratedProcess>[],
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 10_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const exited = processes.find(process => process.child.exitCode !== null || process.child.signalCode !== null);
    if (exited) throw new Error(`Generated snapshot process exited during database recovery:\n${exited.output()}`);
    try { return await postJson(url, body); } catch (error) { lastError = error; }
    await sleep(200);
  }
  throw new Error(`${String(lastError)}\nGenerated snapshot did not recover:\n${processes.map(process => process.output()).join('\n')}`);
}

async function waitForBlockedGeneratedParentInsert(
  client: ReturnType<typeof postgres>,
  process: ReturnType<typeof startGeneratedProcess>,
): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (process.child.exitCode !== null || process.child.signalCode !== null) {
      throw new Error(`Generated command processor exited before its transaction was blocked: ${process.output()}`);
    }
    const blocked = await client<{ pid: number }[]>`
      select pid
      from pg_stat_activity
      where datname = current_database()
        and pid <> pg_backend_pid()
        and wait_event_type = 'Lock'
        and query ilike '%disposable_native_parents%'
    `;
    if (blocked.length > 0) return;
    await sleep(50);
  }
  throw new Error(`Generated command processor did not block inside the authored transaction:\n${process.output()}`);
}

function safeCommandStatus(value: Record<string, unknown>): string {
  const failure = value.failure;
  const safeFailure = failure && typeof failure === 'object' && !Array.isArray(failure)
    ? {
      code: typeof Reflect.get(failure, 'code') === 'string' ? Reflect.get(failure, 'code') : undefined,
      attempts: typeof Reflect.get(failure, 'attempts') === 'number' ? Reflect.get(failure, 'attempts') : undefined,
    }
    : undefined;
  return JSON.stringify({
    commandId: typeof value.commandId === 'string' ? value.commandId : undefined,
    durableResult: typeof value.durableResult === 'string' ? value.durableResult : undefined,
    failure: safeFailure,
  });
}

async function waitForPostgres(client: ReturnType<typeof postgres>): Promise<void> {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try { await client`select 1`; return; } catch { await sleep(500); }
  }
  throw new Error('Disposable PostgreSQL did not become ready.');
}
