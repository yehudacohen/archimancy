import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor } from '@archimancy/archimancy';
import { afterEach, expect, test, vi } from 'vitest';

// The command must borrow the API controller, never a separately leased plan.
// Every effect boundary is inert, including fetch and daemon socket startup.
const effects = vi.hoisted(() => ({ open: vi.fn(), daemon: vi.fn() }));
vi.mock('@archimancy/server/local-native-operation-api', () => ({ openApiLocalNativeOperationController: effects.open }));
vi.mock('@archimancy/dev/server', () => ({ createDevelopmentDaemon: effects.daemon }));
import { runLocalDevelopmentCommand } from '../src/local-development-command.js';

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

test.each([
  'LOCAL_RUNTIME_SOURCE_CHANGED_DURING_COMPILATION',
  'LOCAL_SECRET_SOURCE_UNRESOLVED',
  'LOCAL_APPLICATION_READINESS_UNCONFIRMED',
])('Local source watcher reports %s, then retries through the same API owner', async code => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-api-plan-reload-'));
  const outDir = join(root, 'retained-output'), directory = join(outDir, 'typekro');
  await mkdir(directory, { recursive: true });
  await writeFile(join(root, 'package.json'), '{"name":"neutral-api-plan-reload","type":"module"}');
  const entrypoint = join(root, 'application.ts');
  await writeFile(entrypoint, 'export const application = {};');
  const graph = applicationGraphFor(app('neutral-api-plan-reload').composition);
  await writeFile(join(directory, 'application-graph.json'), JSON.stringify(graph));
  // No supervisor plan/bundle is supplied. Reading one is a routing regression.
  const ready = { phase: 'ready', applicationState: 'ready' };
  let terminal: (cause: Error) => void = () => { throw new Error('Missing lifetime'); };
  const failed = new Promise<unknown>(resolve => { terminal = resolve; });
  const update = vi.fn().mockRejectedValueOnce(new Error(code)).mockResolvedValueOnce(ready);
  const controller = { failed, startApplication: vi.fn(async () => ready), updateApplication: update,
    close: vi.fn(async () => {}), stopApplication: vi.fn(async () => {}), processManifest: () => undefined };
  effects.open.mockResolvedValue(controller);
  const closeDaemon = vi.fn(async () => {});
  effects.daemon.mockResolvedValue({ origin: 'http://127.0.0.1:12346', sessionToken: 'neutral-token',
    bridgeToken: 'neutral-bridge', start: vi.fn(async () => {}), stop: closeDaemon });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ admission: { phase: 'blocked', revision: 1 } }))));
  const messages: string[] = [];
  const build = vi.fn(async () => 0), forbiddenStart = vi.fn(async () => { throw new Error('SEPARATE_SUPERVISOR_FORBIDDEN'); });
  let deliver: (() => Promise<void>) | undefined;
  let watching: () => void = () => {};
  const watcherReady = new Promise<void>(resolve => { watching = resolve; });
  const closeWatcher = vi.fn(async () => {});
  const running = runLocalDevelopmentCommand(entrypoint, { outDir, portal: false, profile: 'local' },
    { cwd: root, stdout: message => messages.push(message), stderr: message => messages.push(message) }, {
      runBuild: build,
      startWatcher(options) {
        deliver = async () => { try { await options.rebuild([entrypoint]); }
          catch (cause) { if (!(cause instanceof Error)) throw cause; options.onError(cause); } };
        watching(); return { close: closeWatcher };
      },
      supervisor: { driver: { startContainer: forbiddenStart, startProcess: forbiddenStart,
        async waitHealthy() {}, async stop() {}, async remove() {} } },
    });
  const stopped = new Error('NEUTRAL_LIFETIME_FINISHED');
  const completion = expect(running).rejects.toBe(stopped);
  await watcherReady;
  try {
    expect(deliver).toBeDefined();
    await deliver?.();
    expect(messages).toContain(`API-owned source update failed: ${code}`);
    expect(controller.stopApplication).not.toHaveBeenCalled();
    expect(controller.close).not.toHaveBeenCalled();
    await deliver?.();
    expect(update).toHaveBeenCalledTimes(2);
    expect(controller.startApplication).toHaveBeenCalledOnce();
    expect(effects.open).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledOnce();
    expect(forbiddenStart).not.toHaveBeenCalled();
  } finally { terminal(stopped); await completion; }
  expect(closeWatcher).toHaveBeenCalledOnce();
  expect(controller.stopApplication).toHaveBeenCalledOnce();
  expect(controller.close).toHaveBeenCalledOnce();
  expect(closeDaemon).toHaveBeenCalledOnce();
});
