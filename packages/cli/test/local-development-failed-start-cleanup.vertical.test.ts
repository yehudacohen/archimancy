import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { openApplicationAtomicLeaseStore } from '@archimancy/deployment-alchemy/atomic-lease-store';
import { applicationLocalOwnedDockerClaims } from '@archimancy/deployment-alchemy/local-postgres';
import { applicationAlchemyOperationalIdentity } from '@archimancy/deployment-alchemy/operational-identity';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { afterEach, describe, expect, it, vi } from 'vitest';

const daemonBoundary = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('@archimancy/dev/server', () => ({ createDevelopmentDaemon: daemonBoundary.create }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
import { runLocalDevelopmentCommand } from '../src/local-development-command.js';

const docker = (args: readonly string[]) => execFileSync('docker', [...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const present = async (path: string) => { try { await lstat(path); return true; } catch { return false; } };

/** Record a fresh activation and a native nonce the way a start does before it applies Docker objects. */
async function recordActivatedStart(authorityRoot: string, application: string, volume: { context: string; name: string; container: string }) {
  const identity = applicationAlchemyOperationalIdentity({ application, name: 'development' });
  const store = await openApplicationAtomicLeaseStore(join(authorityRoot, 'operational-leases-v1'));
  const nonce = randomBytes(32).toString('hex');
  const member = { implementationId: 'database', physical: { dockerContext: volume.context, containerName: volume.container, volumeName: volume.name } };
  try {
    const claim = await store.acquire({ ...identity, owner: 'neutral-start', token: randomUUID(), now: Date.now(), ttlMs: 30_000 });
    if (!claim) throw new Error('fixture claim unavailable');
    for (const [key, value] of [
      ['local-native-operation/v1alpha1', { apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1', revision: 1, operationId: 'development',
        selection: { application, members: [member] }, migration: { state: 'fresh-activated' },
        applicationExecution: { state: 'starting', processes: [] } }],
      ['native-postgres/execution-v1', { apiVersion: 'archimancy.nativePostgresExecution/v1alpha1', volumeClaimToken: nonce, phase: 'effect-pending', retained: [] }],
    ] as const) await store.commitRecord(claim, { key, expectedRevision: 0, value, now: Date.now() });
    await store.release(claim);
  } finally { store.close(); }
  return { identity, claims: applicationLocalOwnedDockerClaims({ nonce, postgres: [member] }) };
}

// Explicit owned-container opt-in; the start's only Docker object is created and removed by this test.
describe.runIf(process.env.ARCHIMANCY_LOCAL_DOCKER_TEST === '1')('a Local start that fails before Ready', () => {
  it('removes the volume it created and its operation state before reporting the failure, so the next start is fresh', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-failed-start-cleanup-'));
    const application = `neutral-failed-start-${randomUUID().slice(0, 8)}`;
    const volume = { context: docker(['context', 'show']), name: `archimancy-${application}-data`, container: `archimancy-${application}-postgres` };
    const out: string[] = [], err: string[] = [];
    let authorityRoot = '';
    daemonBoundary.create.mockResolvedValue({ origin: 'http://127.0.0.1:12347', sessionToken: 'neutral-capability',
      bridgeToken: 'neutral-bridge', start: vi.fn(async () => {}), stop: vi.fn(async () => {}) });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    try {
      await writeFile(join(root, 'package.json'), JSON.stringify({ name: application, type: 'module' }));
      const entrypoint = join(root, 'application.ts'), outDir = join(root, 'output');
      await writeFile(entrypoint, 'export const application = {};');
      const authored = app(application);
      authored.profile('local', profile => profile.provide(TransactionalDatabase, Database.postgres.local({ context: volume.context,
        image: `registry.example/postgres@sha256:${'a'.repeat(64)}`,
        physical: { port: 25439, containerName: volume.container, volumeName: volume.name } })));
      const source = applicationGraphFor(authored.composition);
      if (!source) throw new Error('Expected authored provider graph.');
      const plan = authored.implementationPlan('local');
      const graph = applicationDeploymentGraphForImplementationPlan(source, plan, { configuration: {} });
      const failure = new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
      await expect(runLocalDevelopmentCommand(entrypoint, { profile: 'local', portal: false, outDir, compositionName: 'application' },
        { cwd: root, stdout: line => out.push(line), stderr: line => err.push(line) }, {
          async runBuild() {
            const directory = join(outDir, 'typekro'); await mkdir(directory, { recursive: true });
            await writeFile(join(directory, 'application-graph.json'), JSON.stringify(graph));
            await writeFile(join(directory, 'application-implementation-plans.json'), JSON.stringify({
              apiVersion: 'archimancy.implementationPlanSet/v1alpha1', application: graph.metadata.name, plans: [plan] }));
            return 0;
          },
          // typecast: the controller fixture implements only what a failed first start reaches.
          openNativeOperationController: (async (options: { readonly stateRoot: string }) => {
            authorityRoot = options.stateRoot;
            return { failed: new Promise<unknown>(() => {}), async close() {},
              async startApplication() {
                // The start activated, applied its volume under its own claim, then failed readiness.
                const { identity, claims } = await recordActivatedStart(options.stateRoot, application, volume);
                docker(['volume', 'create', '--label', `alchemy::stack=${identity.key}`,
                  '--label', `alchemy::archimancy-volume-claim=${claims.volumes[0]?.token}`, volume.name]);
                await mkdir(join(dirname(options.stateRoot), 'native-operation-artifacts', 'runtime'), { recursive: true });
                throw failure;
              } };
          }) as never,
        })).rejects.toBe(failure);
      expect(() => docker(['volume', 'inspect', volume.name])).toThrow();
      expect(await present(authorityRoot)).toBe(false);
      expect(await present(join(dirname(authorityRoot), 'native-operation-artifacts'))).toBe(false);
      expect(await present(dirname(authorityRoot))).toBe(false);
      expect(out.join('\n')).toContain(`Discarded the Local start of ${application}: removed volume ${volume.name}`);
      expect(err.join('\n')).toContain('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 60_000);
});
