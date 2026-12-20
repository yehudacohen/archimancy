import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
const volumeExists = (name: string) => { try { docker(['volume', 'inspect', name]); return true; } catch { return false; } };

type Frontier = 'failed-before-ready' | 'stopped-after-ready';

/** One neutral application with an owned database and an owned actor runtime, each with a data volume. */
async function neutralApplication() {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-failed-start-recovery-'));
  const application = `neutral-recovery-${randomUUID().slice(0, 8)}`, context = docker(['context', 'show']);
  const database = { implementationId: 'database', physical: { dockerContext: context,
    containerName: `archimancy-${application}-postgres`, volumeName: `archimancy-${application}-data` } };
  const actors = { implementationId: 'actors', physical: { dockerContext: context,
    containerName: `archimancy-${application}-actors`, volumeName: `archimancy-${application}-actors-data` } };
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: application, type: 'module' }));
  const entrypoint = join(root, 'application.ts'), outDir = join(root, 'output');
  await writeFile(entrypoint, 'export const application = {};');
  const authored = app(application);
  authored.profile('local', profile => profile.provide(TransactionalDatabase, Database.postgres.local({ context,
    image: `registry.example/postgres@sha256:${'a'.repeat(64)}`,
    physical: { port: 25447, containerName: database.physical.containerName, volumeName: database.physical.volumeName } })));
  const source = applicationGraphFor(authored.composition);
  if (!source) throw new Error('Expected authored provider graph.');
  const plan = authored.implementationPlan('local');
  const graph = applicationDeploymentGraphForImplementationPlan(source, plan, { configuration: {} });
  // The command's own state directory for this project root (see runLocalDevelopmentCommand).
  const projectDigest = `sha256:${createHash('sha256').update(root).digest('hex')}`;
  const stateDirectory = join(root, '.archimancy', 'local', 'local', createHash('sha256').update(projectDigest).digest('hex').slice(0, 24));
  const authorityRoot = join(stateDirectory, 'native-operation-authority');
  const identity = applicationAlchemyOperationalIdentity({ application, name: 'development' });
  const volumes = [database.physical.volumeName, actors.physical.volumeName];
  return {
    root, application, entrypoint, outDir, authorityRoot, volumes,
    /** Record a start at `frontier` the way the authority does, and create its volumes under its own claims. */
    async recordStart(frontier: Frontier) {
      const store = await openApplicationAtomicLeaseStore(join(authorityRoot, 'operational-leases-v1'));
      const nonce = randomBytes(32).toString('hex');
      try {
        const claim = await store.acquire({ ...identity, owner: 'neutral-start', token: randomUUID(), now: Date.now(), ttlMs: 30_000 });
        if (!claim) throw new Error('fixture claim unavailable');
        for (const [key, value] of [
          ['local-native-operation/v1alpha1', { apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1', revision: 1, operationId: 'development',
            selection: { application, members: [database], managedActorRuntimes: [{ implementationId: actors.implementationId,
              allocation: { implementationId: actors.implementationId, context, containerName: actors.physical.containerName,
                volumeName: actors.physical.volumeName, port: 26421, artifactDirectory: join(stateDirectory, 'native-operation-artifacts', 'actors') } }] },
            migration: { state: 'fresh-activated' },
            applicationExecution: { state: frontier === 'failed-before-ready' ? 'starting' : 'stopped', processes: [] } }],
          ['native-postgres/execution-v1', { apiVersion: 'archimancy.nativePostgresExecution/v1alpha1', volumeClaimToken: nonce, phase: 'effect-pending', retained: [] }],
        ] as const) await store.commitRecord(claim, { key, expectedRevision: 0, value, now: Date.now() });
        await store.release(claim);
      } finally { store.close(); }
      const claims = applicationLocalOwnedDockerClaims({ nonce, postgres: [database], actorRuntimes: [actors] });
      for (const claim of claims.volumes) {
        docker(['volume', 'create', '--label', `alchemy::stack=${identity.key}`, '--label', `alchemy::archimancy-volume-claim=${claim.token}`, claim.name]);
      }
    },
    /** One `archimancy dev` invocation with the given start; it ends with `ending` once the start returns. */
    async run(startApplication: () => Promise<unknown>, ending: Error) {
      const out: string[] = [], err: string[] = [];
      daemonBoundary.create.mockResolvedValue({ origin: 'http://127.0.0.1:12348', sessionToken: 'neutral-capability',
        bridgeToken: 'neutral-bridge', start: vi.fn(async () => {}), stop: vi.fn(async () => {}) });
      vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
      let end: (cause: unknown) => void = () => {};
      const failed = new Promise<unknown>(resolve => { end = resolve; });
      const outcome = runLocalDevelopmentCommand(entrypoint, { profile: 'local', portal: false, outDir, compositionName: 'application' },
        { cwd: root, stdout: line => out.push(line), stderr: line => err.push(line) }, {
          async runBuild() {
            const directory = join(outDir, 'typekro'); await mkdir(directory, { recursive: true });
            await writeFile(join(directory, 'application-graph.json'), JSON.stringify(graph));
            await writeFile(join(directory, 'application-implementation-plans.json'), JSON.stringify({
              apiVersion: 'archimancy.implementationPlanSet/v1alpha1', application: graph.metadata.name, plans: [plan] }));
            return 0;
          },
          startWatcher: () => ({ async close() {} }),
          // typecast: the controller fixture implements only what a start reaches.
          openNativeOperationController: (async () => ({ failed, async close() {}, async stopApplication() { return undefined; },
            async startApplication() {
              const application = await startApplication();
              end(ending);
              return application;
            } })) as never,
        }).then(() => undefined, cause => cause);
      return { cause: await outcome, out: out.join('\n'), err: err.join('\n') };
    },
    async cleanup() {
      for (const volume of volumes) { try { docker(['volume', 'rm', volume]); } catch { /* already removed */ } }
      await rm(root, { recursive: true, force: true });
    },
  };
}

const ready = { phase: 'ready', applicationState: 'ready', endpoints: [] };

// Explicit owned-volume opt-in; every Docker object is created and removed by this test.
describe.runIf(process.env.ARCHIMANCY_LOCAL_DOCKER_TEST === '1')('the next Local start after one that never reached Ready', () => {
  it('a failed start removes everything it created, including its actor runtime volume, so the next start needs no discard', async () => {
    const fixture = await neutralApplication();
    try {
      const failure = new Error('LOCAL_RIVET_ENGINE_UNREADY');
      const first = await fixture.run(async () => { await fixture.recordStart('failed-before-ready'); throw failure; }, new Error('unused'));
      expect(first.cause).toBe(failure);
      expect(first.err).not.toContain('could not be cleaned up');
      expect(first.out).toContain(`Discarded the Local start of ${fixture.application}`);
      for (const volume of fixture.volumes) expect(volumeExists(volume)).toBe(false);
      const ending = new Error('neutral session ended');
      const second = await fixture.run(async () => ready, ending);
      expect(second.cause).toBe(ending);
      expect(second.out).toContain('Local application ready');
      expect(second.err).not.toContain('LOCAL_DISCARD');
    } finally { await fixture.cleanup(); }
  }, 120_000);

  it('a start whose teardown was interrupted is removed by the next start, by its own claims', async () => {
    const fixture = await neutralApplication();
    try {
      // The earlier process ended after it created its volumes and before its teardown removed them.
      await fixture.recordStart('failed-before-ready');
      let presentAtStart: boolean[] = [];
      const ending = new Error('neutral session ended');
      const next = await fixture.run(async () => { presentAtStart = fixture.volumes.map(volumeExists); return ready; }, ending);
      expect(next.cause).toBe(ending);
      expect(presentAtStart).toEqual([false, false]);
      const removal = next.out.split('\n').find(line => line.startsWith(`Removed the earlier Local start of ${fixture.application} that never reached Ready: `));
      for (const volume of fixture.volumes) expect(removal).toContain(`volume ${volume}`);
      expect(next.out).toContain('Local application ready');
    } finally { await fixture.cleanup(); }
  }, 120_000);

  it('keeps the data of a run that reached Ready', async () => {
    const fixture = await neutralApplication();
    try {
      await fixture.recordStart('stopped-after-ready');
      let presentAtStart: boolean[] = [];
      const ending = new Error('neutral session ended');
      const next = await fixture.run(async () => { presentAtStart = fixture.volumes.map(volumeExists); return ready; }, ending);
      expect(next.cause).toBe(ending);
      expect(presentAtStart).toEqual([true, true]);
      expect(next.out).not.toContain('Removed the earlier Local start');
      for (const volume of fixture.volumes) expect(volumeExists(volume)).toBe(true);
    } finally { await fixture.cleanup(); }
  }, 120_000);
});
