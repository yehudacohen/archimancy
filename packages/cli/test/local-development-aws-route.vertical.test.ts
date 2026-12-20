// Route compatibility only: no compiler, daemon socket, provider lifecycle,
// native operation, child, or watcher is allowed to start in this fixture.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor } from '@archimancy/archimancy';
import { afterEach, expect, it, vi } from 'vitest';

const boundaries = vi.hoisted(() => ({ native: vi.fn(), daemon: vi.fn(), supervisor: vi.fn(),
  artifacts: vi.fn(), credentials: vi.fn(), aws: vi.fn(), spawn: vi.fn() }));
vi.mock('@archimancy/server/local-native-operation-api', () => ({ openApiLocalNativeOperationController: boundaries.native }));
vi.mock('@archimancy/dev/server', () => ({ createDevelopmentDaemon: boundaries.daemon }));
vi.mock('@archimancy/deployment-alchemy', async original => ({
  ...await original<typeof import('@archimancy/deployment-alchemy')>(), createApplicationAwsDeployment: boundaries.aws,
}));
vi.mock('@archimancy/compiler', async original => ({ ...await original<typeof import('@archimancy/compiler')>(),
  readLocalRuntimeArtifacts: boundaries.artifacts, readLocalApplicationHostFrameworkCredentials: boundaries.credentials,
}));
vi.mock('../src/local-supervisor.js', async original => ({ ...await original<typeof import('../src/local-supervisor.js')>(),
  startLocalSupervisor: boundaries.supervisor,
}));
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), spawn: boundaries.spawn }));
import { runLocalDevelopmentCommand } from '../src/local-development-command.js';

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('preserves the existing AWS-local route without opening the Local native API', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cli-aws-route-'));
  const outDir = join(root, 'retained-output'), directory = join(outDir, 'typekro');
  const terminal = new Error('NEUTRAL_SUPERVISOR_ROUTE_REACHED');
  const forbidden = () => { throw new Error('UNEXPECTED_EFFECT_BOUNDARY'); };
  boundaries.native.mockImplementation(forbidden); boundaries.aws.mockImplementation(forbidden);
  boundaries.spawn.mockImplementation(forbidden);
  boundaries.artifacts.mockResolvedValue([]); boundaries.credentials.mockResolvedValue([]);
  boundaries.supervisor.mockRejectedValue(terminal);
  const stop = vi.fn(async () => {}), startWatcher = vi.fn(forbidden);
  boundaries.daemon.mockResolvedValue({ origin: 'http://127.0.0.1:12346', sessionToken: 'neutral-session',
    bridgeToken: 'neutral-bridge', start: vi.fn(async () => {}), stop });
  const fetch = vi.fn(forbidden); vi.stubGlobal('fetch', fetch);
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(join(root, 'package.json'), '{"name":"neutral-cli-aws-route","type":"module"}');
    const graph = applicationGraphFor(app('neutral-cli-aws-route').composition);
    if (!graph) throw new Error('Expected authored graph');
    await writeFile(join(directory, 'application-graph.json'), JSON.stringify(graph));
    const runBuild = vi.fn(async () => 0);
    await expect(runLocalDevelopmentCommand(join(root, 'application.ts'),
      { target: 'aws-local', outDir, portal: false, profile: 'local' },
      { cwd: root, stdout() {}, stderr() {} }, { runBuild, startWatcher,
        supervisor: { hostEnvironment: {} } })).rejects.toBe(terminal);
    expect(runBuild).toHaveBeenCalledExactlyOnceWith(join(root, 'application.ts'), expect.objectContaining({
      executionTarget: 'aws-local', outputRetention: 'retained', localDevelopment: true,
    }), expect.any(Object));
    expect(boundaries.supervisor).toHaveBeenCalledOnce();
    expect(boundaries.supervisor.mock.calls[0]?.[0]).toMatchObject({ target: 'aws-local' });
    expect(boundaries.supervisor.mock.calls[0]?.[2]).toMatchObject({ lifecycle: {
      resourceReady: expect.any(Function), beforeReset: expect.any(Function),
    } });
    const awsPlan = JSON.parse(await readFile(join(outDir, 'aws-local-plan.json'), 'utf8'));
    expect(awsPlan).toMatchObject({ apiVersion: 'archimancy.awsPlan/v1alpha1',
      lifecycleAuthority: 'alchemy', environment: 'local' });
    expect(boundaries.native).not.toHaveBeenCalled(); expect(boundaries.aws).not.toHaveBeenCalled();
    expect(boundaries.spawn).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
    expect(startWatcher).not.toHaveBeenCalled(); expect(stop).toHaveBeenCalledOnce();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses a legacy AWS-local retain-only transition before build or lifecycle selection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-cli-aws-transition-'));
  const runBuild = vi.fn(async () => 0);
  try {
    await writeFile(join(root, 'package.json'), '{"name":"neutral-cli-aws-transition"}');
    await expect(runLocalDevelopmentCommand(join(root, 'application.ts'),
      { target: 'aws-local', portal: false, retainOnlyTransition: 'legacy.json' },
      { cwd: root, stdout() {}, stderr() {} }, { runBuild }))
      .rejects.toThrow('LOCAL_DEVELOPMENT_API_TRANSITION_UNSUPPORTED');
    expect(runBuild).not.toHaveBeenCalled(); expect(boundaries.daemon).not.toHaveBeenCalled();
    expect(boundaries.native).not.toHaveBeenCalled(); expect(boundaries.supervisor).not.toHaveBeenCalled();
    expect(boundaries.aws).not.toHaveBeenCalled(); expect(boundaries.spawn).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});
