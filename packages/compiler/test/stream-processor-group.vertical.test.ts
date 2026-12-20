// typecast-file-boundary: the compiled group artifact is narrowed to the runtime artifact the Local lowering reads.
// Stream processor groups through the real compiler: two lifecycle handlers in one named group compile to one
// process artifact, the Local lowering gives each handler its own scoped connection and login role, and (opt-in,
// with Docker) the generated artifact runs both handlers in one process over PostgreSQL.
import { applicationLocalWorkloadDatabaseConnections } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { type ApplicationRuntimeArtifact, applicationLocalConnectionEnvironmentName, applicationLocalConnectionRoleWorkload,
  applicationScopedEnvironmentName } from '@archimancy/deployment-contract';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationReactive, type GeneratedApplicationReactiveArtifact, resolveEffectiveStreamProcessorGroups, shouldUseDefaultGroupResources } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { runtimeArtifactPreflightInputs } from '../src/pipeline/runtime-artifact-preflight-inputs.js';
import { assertLocalRuntimeEntrypoints } from '../src/pipeline/local-runtime-entrypoint-validation.js';
import { applicationPostgresWorkloadGrantStatements, applicationPostgresWorkloadRoleName, applicationPostgresWorkloadRoleSetupStatements,
  applicationPostgresWorkloadRoleStatements } from '../../operations/src/postgres-workload-roles.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from '../../archimancy/src/relational-runtime.js';
import type postgres from 'postgres';
import { withDisposablePostgres } from './compiled-feed-worker-postgres.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import { installNativeFixture, nativeFixtureName, nativeFixtureValue } from './fixtures/native-package.js';

const fixture = new URL('./fixtures/stream-processor-group/app.ts', import.meta.url);

async function compileGroup(root: string) {
  const applicationRoot = join(root, 'application');
  const entrypoint = join(applicationRoot, 'app.ts');
  await installNativeFixture(applicationRoot);
  const authored = await readFile(fixture, 'utf8');
  await writeFile(entrypoint, `import { value as platformValue } from ${JSON.stringify(nativeFixtureName)};\n`
    + authored.replace('await LeftMark.insert(', `
  if (platformValue !== ${JSON.stringify(nativeFixtureValue)}) throw new Error('NEUTRAL_NATIVE_PAYLOAD_MISMATCH');
  await LeftMark.insert(`));
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph, selectedImplementationPlan: plan } = discovered.value;
  if (!plan) throw new Error('The local profile selected no implementation plan.');
  const artifacts = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: join(root, 'runtime'), executionTarget: 'local' });
  const group = artifacts.find(artifact => artifact.nodeId === 'streamProcessorGroup.neutral-pair');
  if (!group) throw new Error('The group artifact was not emitted.');
  return { graph, plan, artifacts, group, entrypoint };
}

/** The runtime artifact the compiler's bundle manifest hands the Local lowering for this group. */
function runtimeArtifact(group: GeneratedApplicationReactiveArtifact): ApplicationRuntimeArtifact {
  return { name: group.name, nodeId: group.nodeId, role: 'reactive', source: group.sourcePath, digest: group.digest as `sha256:${string}`,
    readiness: { path: '/ready', port: 8080 }, executionNodeIds: group.executionNodeIds ?? [], databaseConsumerNodeIds: group.databaseConsumerNodeIds ?? [],
    ...(group.processGroupMembers ? { processGroupMembers: group.processGroupMembers } : {}),
    frameworkCredentials: group.frameworkCredentials, container: { ...group.container } as NonNullable<ApplicationRuntimeArtifact['container']> };
}

describe('stream processor groups', () => {
  it('compile two handlers into one process artifact whose members keep their own connection and role', async () => {
    const root = await mkdtemp(join(await workspaceScratchRoot(), 'archimancy-stream-group-'));
    try {
      const { graph, plan, artifacts, group, entrypoint } = await compileGroup(root);
      // One artifact for the group; no separate handler artifacts.
      expect(artifacts.filter(artifact => artifact.kind === 'streamProcessorWorker')).toEqual([group]);
      const members = group.processGroupMembers ?? [];
      expect(members.map(member => member.nodeId).sort()).toEqual(graph.nodes.filter(node => node.kind === 'streamProcessor').map(node => node.id).sort());
      const artifact = runtimeArtifact(group);
      // The Local parser accepts every module of the group: the host entry and each member's runtime.
      const preflight = runtimeArtifactPreflightInputs(artifact, entrypoint);
      await assertLocalRuntimeEntrypoints(preflight);
      await expect(assertLocalRuntimeEntrypoints(runtimeArtifactPreflightInputs(artifact)))
        .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED');

      const connections = applicationLocalWorkloadDatabaseConnections({ graph, plan, artifacts: [artifact] });
      expect(connections).toHaveLength(2);
      expect(new Set(connections.map(connection => connection.workloadIdentity))).toEqual(new Set([`runtime:reactive:${group.nodeId}`]));
      expect(connections.map(connection => connection.environmentScopeIdentity).sort()).toEqual(members.map(member => member.scope).sort());
      // Each member's variable is its own, and its role is named for the member, not the shared process.
      expect(new Set(connections.map(applicationLocalConnectionEnvironmentName)).size).toBe(2);
      expect(new Set(connections.map(applicationLocalConnectionRoleWorkload)).size).toBe(2);
      for (const connection of connections) {
        const member = members.find(candidate => candidate.scope === connection.environmentScopeIdentity);
        expect(applicationLocalConnectionEnvironmentName(connection)).toBe(applicationScopedEnvironmentName(connection.environmentScopeIdentity, connection.connectionEnvName));
        expect(member?.requiredNativeEnvironment?.environmentNames).toContain(connection.connectionEnvName);
      }
      // Authority stays per handler: the left handler's role writes only the left marks, the right one's only the right marks.
      const writes = (scope: string) => (connections.find(connection => connection.environmentScopeIdentity === scope)?.tables ?? [])
        .filter(table => table.access === 'write' && table.table.startsWith('group_')).map(table => table.table).sort();
      const left = members.find(member => member.nodeId.includes('mark-left'));
      const right = members.find(member => member.nodeId.includes('mark-right'));
      if (!left || !right) throw new Error('Expected the two handlers.');
      expect(writes(left.scope)).toContain('group_left_marks');
      expect(writes(left.scope)).not.toContain('group_right_marks');
      expect(writes(right.scope)).toContain('group_right_marks');
      expect(writes(right.scope)).not.toContain('group_left_marks');

      const host = await readFile(group.sourcePath, 'utf8');
      expect(host).toContain('./members/');
      const generated = await readFile(join(dirname(group.sourcePath), 'members', 'mark-left-create', 'stream-processor.generated.ts'), 'utf8');
      expect(generated).toContain('serveApplicationStreamProcessorHealth');
      expect(generated).toContain('const processorLeaseTtlMs = 30_000;');
      expect(generated).toContain('releaseLease');
      expect(generated).toContain('waitingOn');
      expect(generated.indexOf('serveApplicationStreamProcessorHealth('))
        .toBeLessThan(generated.indexOf('subscribePostgresNotifyWakeup('));
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 180_000);

  // This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
  it.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('run both handlers in one process, each committing as its own role, and keep one handler\'s progress when the other fails', async () => {
    const root = await mkdtemp(join(await workspaceScratchRoot(), 'archimancy-stream-group-live-'));
    let child: ReturnType<typeof spawn> | undefined;
    try {
      const { graph, plan, group } = await compileGroup(root);
      const connections = applicationLocalWorkloadDatabaseConnections({ graph, plan, artifacts: [runtimeArtifact(group)] });
      const application = graph.metadata.name;
      // The roles the Local environment gives each member: named for the member within its workload, with exactly its tables.
      const roles = connections.map(connection => ({ connection, role: { role: applicationPostgresWorkloadRoleName(application, 'local',
        applicationLocalConnectionRoleWorkload(connection), connection.implementationId), password: 'neutral-password-of-at-least-32-bytes!', tables: connection.tables, functions: connection.functions } }));
      await withDisposablePostgres(setupSql, async ({ sql, url }) => {
        for (const statement of [...applicationPostgresWorkloadRoleSetupStatements('archimancy'),
          ...applicationPostgresWorkloadRoleStatements({ application, ownerRole: 'archimancy', roles: roles.map(entry => entry.role) }),
          ...applicationPostgresWorkloadGrantStatements({ application, ownerRole: 'archimancy', roles: roles.map(entry => entry.role) })]) await sql.unsafe(statement);
        const listen = 20_000 + Math.floor(Math.random() * 20_000);
        const environment: Record<string, string> = { PATH: process.env.PATH ?? '', ARCHIMANCY_HEALTH_PORT: String(listen) };
        for (const { connection, role } of roles) {
          const roleUrl = new URL(url);
          roleUrl.username = role.role;
          environment[applicationLocalConnectionEnvironmentName(connection)] = roleUrl.toString();
        }
        for (const credential of group.frameworkCredentials) environment[credential.environmentName] = 'neutral-framework-secret-of-at-least-32-bytes';
        let output = '';
        child = spawn(process.execPath, [group.sourcePath], { stdio: ['ignore', 'pipe', 'pipe'], env: environment });
        child.stdout?.on('data', chunk => { output += String(chunk); });
        child.stderr?.on('data', chunk => { output += String(chunk); });
        const status = async () => fetch(`http://127.0.0.1:${listen}/ready`).then(async response => ({ ok: response.ok, body: await response.json() as GroupStatus }), () => undefined);
        const until = async (condition: () => Promise<boolean>, what: string) => {
          for (const deadline = Date.now() + 60_000; !await condition();) {
            if (Date.now() >= deadline || child?.exitCode !== null) throw new Error(`Timed out waiting for ${what}: ${JSON.stringify((await status())?.body)}\n${output}`);
            await new Promise(resolve => setTimeout(resolve, 250));
          }
        };
        const marks = async (table: string) => (await sql.unsafe(`SELECT id FROM ${table} ORDER BY id`)).map(row => String(row.id));
        const writers = async (table: string) => (await sql.unsafe(`SELECT DISTINCT written_by FROM ${table}`)).map(row => String(row.written_by));
        await until(async () => (await status())?.ok === true, 'the group to become ready');

        // Both handlers consume the same events in one process and commit them as their own roles.
        await publish(sql, ['r1', 'r2']);
        await until(async () => (await marks('group_left_marks')).length === 2 && (await marks('group_right_marks')).length === 2, 'both handlers to commit');
        const left = roles.find(entry => entry.connection.environmentScopeIdentity === memberScope(group, 'mark-left'))?.role.role;
        const right = roles.find(entry => entry.connection.environmentScopeIdentity === memberScope(group, 'mark-right'))?.role.role;
        expect(await writers('group_left_marks')).toEqual([left]);
        expect(await writers('group_right_marks')).toEqual([right]);
        expect(left).not.toBe(right);
        const pid = child.pid;

        // The right handler's thread fails on r3 until a time a few seconds away; the left handler keeps consuming and committing.
        await publish(sql, ['r3', 'r4'], new Date(Date.now() + 8_000).toISOString());
        await until(async () => (await marks('group_left_marks')).length === 4, 'the left handler to continue');
        await until(async () => Number((await status())?.body.members['mark-right-create']?.restarts ?? 0) >= 1, 'the right handler to restart');
        expect(await marks('group_right_marks')).toEqual(['r1', 'r2']);
        expect(output).toContain('neutral-right-crash');
        // Once the failure clears, the restarted handler resumes from its own checkpoint; nothing is lost or repeated.
        await until(async () => (await marks('group_right_marks')).length === 4, 'the right handler to recover');
        expect(await marks('group_left_marks')).toEqual(['r1', 'r2', 'r3', 'r4']);
        expect(await marks('group_right_marks')).toEqual(['r1', 'r2', 'r3', 'r4']);
        expect(child.pid).toBe(pid);
        expect(child.exitCode).toBeNull();
        const checkpoints = await sql.unsafe('SELECT DISTINCT processor FROM archimancy_stream_processor_checkpoints ORDER BY processor');
        expect(checkpoints.map(row => String(row.processor))).toEqual(['mark-left-create', 'mark-right-create']);

        // A stop signal drains both members and ends the one process.
        const exited = new Promise<number | null>(resolve => { child?.once('exit', code => resolve(code)); });
        child.kill('SIGTERM');
        expect(await exited).toBe(0);
      });
    } finally {
      if (child && child.exitCode === null) child.kill('SIGKILL');
      await rm(root, { recursive: true, force: true });
    }
  }, 300_000);
});

describe('default stream processor grouping', () => {
  function streamNode(overrides: Record<string, unknown> & { readonly id: string; readonly name: string }) {
    return {
      kind: 'streamProcessor' as const,
      database: { secretNamespace: 'app-ns' },
      deployment: { replicas: 1, concurrency: 2, maxAckPending: 64 },
      ...overrides,
    };
  }

  function graphWith(nodes: readonly unknown[]) {
    return {
      metadata: { name: 'neutral-app', namespace: 'app-ns' },
      nodes,
    } as Parameters<typeof resolveEffectiveStreamProcessorGroups>[0];
  }

  it('groups compatible ungrouped handlers into reactions on Local and Kubernetes, and leaves AWS isolated', () => {
    const first = streamNode({ id: 'streamProcessor.alpha', name: 'alpha' });
    const second = streamNode({ id: 'streamProcessor.beta', name: 'beta', deployment: { replicas: 1, concurrency: 8, maxAckPending: 256 } });
    const graph = graphWith([first, second]);
    const processors = [first, second] as unknown as Parameters<typeof resolveEffectiveStreamProcessorGroups>[1];

    expect(Object.fromEntries(resolveEffectiveStreamProcessorGroups(graph, processors, 'local'))).toEqual({
      'streamProcessor.alpha': 'reactions',
      'streamProcessor.beta': 'reactions',
    });
    expect(Object.fromEntries(resolveEffectiveStreamProcessorGroups(graph, processors, 'kubernetes'))).toEqual({
      'streamProcessor.alpha': 'reactions',
      'streamProcessor.beta': 'reactions',
    });
    expect(Object.fromEntries(resolveEffectiveStreamProcessorGroups(graph, processors, 'aws'))).toEqual({});
  });

  it('preserves explicit processor.group splits and avoids colliding with an explicit reactions group', () => {
    const explicit = streamNode({ id: 'streamProcessor.explicit', name: 'explicit', processorGroup: 'reactions' });
    const isolated = streamNode({ id: 'streamProcessor.isolated', name: 'isolated', processorGroup: 'isolated' });
    const first = streamNode({ id: 'streamProcessor.alpha', name: 'alpha' });
    const second = streamNode({ id: 'streamProcessor.beta', name: 'beta' });
    const graph = graphWith([explicit, isolated, first, second]);
    const processors = [explicit, isolated, first, second] as unknown as Parameters<typeof resolveEffectiveStreamProcessorGroups>[1];

    expect(Object.fromEntries(resolveEffectiveStreamProcessorGroups(graph, processors, 'kubernetes'))).toEqual({
      'streamProcessor.explicit': 'reactions',
      'streamProcessor.isolated': 'isolated',
      'streamProcessor.alpha': 'reactions-default',
      'streamProcessor.beta': 'reactions-default',
    });
  });

  it('keeps incompatible ungrouped handlers separated instead of causing spurious group conflicts', () => {
    const engineA = { id: 'provider.wf-a', kind: 'provider', name: 'wf-a', implementation: 'hatchet', config: { name: 'engine-a', workerTokenSecret: { name: 'secret-a' } } };
    const engineB = { id: 'provider.wf-b', kind: 'provider', name: 'wf-b', implementation: 'hatchet', config: { name: 'engine-b', workerTokenSecret: { name: 'secret-b' } } };
    const first = streamNode({ id: 'streamProcessor.a', name: 'a', workflowEngine: { nodeId: 'provider.wf-a' } });
    const second = streamNode({ id: 'streamProcessor.b', name: 'b', workflowEngine: { nodeId: 'provider.wf-b' } });
    const customResources = streamNode({
      id: 'streamProcessor.heavy',
      name: 'heavy',
      deployment: { replicas: 1, concurrency: 1, maxAckPending: 16, resources: { limits: { memory: '1Gi' } } },
    });
    const graph = graphWith([engineA, engineB, first, second, customResources]);
    const processors = [first, second, customResources] as unknown as Parameters<typeof resolveEffectiveStreamProcessorGroups>[1];

    const resolved = resolveEffectiveStreamProcessorGroups(graph, processors, 'kubernetes');
    expect(resolved.get('streamProcessor.heavy')).toBeUndefined();
    expect(resolved.get('streamProcessor.a')).toBeUndefined();
    expect(resolved.get('streamProcessor.b')).toBeUndefined();

    // A tokenless handler may share the primary token bucket without conflicting with the second engine.
    const tokenless = streamNode({ id: 'streamProcessor.c', name: 'c' });
    const resolvedWithTokenless = resolveEffectiveStreamProcessorGroups(
      graphWith([engineA, engineB, first, second, tokenless, customResources]),
      [first, second, tokenless, customResources] as unknown as Parameters<typeof resolveEffectiveStreamProcessorGroups>[1],
      'kubernetes',
    );
    expect(resolvedWithTokenless.get('streamProcessor.a')).toBe('reactions');
    expect(resolvedWithTokenless.get('streamProcessor.c')).toBe('reactions');
    expect(resolvedWithTokenless.get('streamProcessor.b')).toBeUndefined();
    expect(resolvedWithTokenless.get('streamProcessor.heavy')).toBeUndefined();
  });

  it('uses isolate-count group resources only when an implicitly grouped stream processor carries single-handler defaults', () => {
    const defaultDeployment = {
      replicas: 1,
      concurrency: 8,
      maxAckPending: 8,
      resources: { requests: { cpu: '15m', memory: '512Mi' }, limits: { cpu: '1', memory: '1024Mi' } },
      disruption: { disabled: true as const },
    };
    expect(shouldUseDefaultGroupResources(defaultDeployment, true)).toBe(true);
    expect(shouldUseDefaultGroupResources(defaultDeployment, false)).toBe(false);
    const explicitCap = {
      ...defaultDeployment,
      resources: { requests: { cpu: '15m', memory: '512Mi' }, limits: { cpu: '1', memory: '1536Mi' } },
    };
    expect(shouldUseDefaultGroupResources(explicitCap, true)).toBe(false);
  });
});

interface GroupStatus { readonly members: Readonly<Record<string, { readonly restarts?: number; readonly ready?: boolean }>> }

// The fixture's tables, as its drizzle schema declares them, each recording the role that wrote a row.
const setupSql = `CREATE TABLE group_requests (id text PRIMARY KEY, note text NOT NULL);
CREATE TABLE group_left_marks (id text PRIMARY KEY, written_by text NOT NULL DEFAULT current_user);
CREATE TABLE group_right_marks (id text PRIMARY KEY, written_by text NOT NULL DEFAULT current_user);`;

function memberScope(group: GeneratedApplicationReactiveArtifact, handler: string): string | undefined {
  return group.processGroupMembers?.find(member => member.nodeId.includes(handler))?.scope;
}

/** Records GroupRequest created events, as a committed create writes them to the public stream. */
async function publish(sql: ReturnType<typeof postgres>, ids: readonly string[], note = 'neutral'): Promise<void> {
  const admitted = { values: {}, digestSecret: 'neutral-stream-group-context' };
  const digest = applicationAdmittedContextDigest(admitted);
  const changeScopes = applicationRelationalChangeScopes(admitted);
  for (const id of ids) {
    const recordedAt = new Date().toISOString();
    const payload = { identity: id, operation: 'create', value: { id, note } };
    await sql.unsafe(`INSERT INTO archimancy_public_stream_events (id, contract_name, contract_version, partition_key, envelope, payload, context_digest, recorded_at)
      VALUES ($1, 'models.GroupRequest.created', 'v1', $2, $3::jsonb, $4::jsonb, $5, $6::timestamptz)`, [`event-${id}`, id,
      JSON.stringify({ id: `event-${id}`, contract: { name: 'models.GroupRequest.created', version: 'v1' }, payload, partitionKey: id, recordedAt,
        trustedContext: { values: {}, digest, changeScopes } }), JSON.stringify(payload), digest, recordedAt]);
  }
}
