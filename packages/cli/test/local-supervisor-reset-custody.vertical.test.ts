import { createHash } from 'node:crypto';
import * as filesystem from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LocalSupervisorPlan, LocalSupervisorProcess } from '@archimancy/deployment-contract';
import { afterEach, expect, it, vi } from 'vitest';
import { runLocalDevelopmentCommand } from '../src/local-development-command.js';
import { assertLocalSupervisorResetCustody, type LocalSupervisorDriver, readLocalSupervisorStatus, resetLocalSupervisor, startLocalSupervisor } from '../src/local-supervisor.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, lstat: vi.fn(actual.lstat), readFile: vi.fn(actual.readFile), rmdir: vi.fn(actual.rmdir) };
});
const actualFilesystem = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(filesystem.lstat).mockReset().mockImplementation(actualFilesystem.lstat);
  vi.mocked(filesystem.readFile).mockReset().mockImplementation(actualFilesystem.readFile);
  vi.mocked(filesystem.rmdir).mockReset().mockImplementation(actualFilesystem.rmdir);
  for (const root of roots.splice(0)) await filesystem.rm(root, { recursive: true, force: true });
});

async function temporaryRoot() {
  const root = await filesystem.mkdtemp(join(tmpdir(), 'archimancy-reset-custody-'));
  roots.push(root);
  return root;
}

const io = { cwd: '/', stdout() {}, stderr() {} };
function inertDriver() {
  return {
    startProcess: vi.fn<LocalSupervisorDriver['startProcess']>(async (resource: LocalSupervisorProcess) => ({ resourceId: resource.id, runtimeId: 'inert-process', kind: 'process' })),
    startContainer: vi.fn(async () => { throw new Error('unexpected container'); }),
    waitHealthy: vi.fn(async () => {}), stop: vi.fn(async () => {}), remove: vi.fn(async () => {}),
  } satisfies LocalSupervisorDriver;
}

function inertPlan(root: string): LocalSupervisorPlan {
  return { apiVersion: 'archimancy.localSupervisor/v1alpha1', application: 'reset-fixture',
    target: 'aws-local', profile: 'local', projectDigest: 'sha256:reset-fixture', diagnostics: [], bindings: [],
    resources: [{ id: 'web', kind: 'process', command: 'inert', args: [], cwd: root, environment: [],
      watch: [], reloadGroup: 'web', dependsOn: [], lifecycle: { ownership: 'application', retention: 'ephemeral' },
      health: { kind: 'process', timeoutMs: 100 }, provenance: { graphNodeId: 'web' } }] };
}

// These bytes are dummy custody markers, never credentials or real operation state.
async function nativeMarker(root: string, name: string, phase: string) {
  const path = join(root, name);
  await filesystem.mkdir(path, { recursive: true });
  const marker = join(path, 'dummy-custody');
  await filesystem.writeFile(marker, phase);
  return marker;
}

it.each(['pending', 'ready', 'unknown', 'restarted'])('standalone reset preserves %s native custody without invoking a driver', async phase => {
  const root = await temporaryRoot(), driver = inertDriver();
  const marker = await nativeMarker(root, 'native-operation-authority', phase);
  await expect(resetLocalSupervisor(root, io, driver)).rejects.toThrow('API-owned native operation');
  // The refusal names the supported recovery for a start that never reached Ready.
  await expect(resetLocalSupervisor(root, io, driver)).rejects.toThrow(/archimancy dev --discard-failed-start \(add --confirm-discard-retained/u);
  expect(await filesystem.readFile(marker, 'utf8')).toBe(phase);
  expect(driver.stop).not.toHaveBeenCalled(); expect(driver.remove).not.toHaveBeenCalled();
});

it.each(['native-operation-artifacts', 'released-v071-snapshot'])('refuses reset of isolated %s custody without reading its bytes', async name => {
  const root = await temporaryRoot(), marker = await nativeMarker(root, name, 'dummy-unread-content');
  const reads = vi.spyOn(filesystem, 'readFile');
  await expect(resetLocalSupervisor(root, io, inertDriver())).rejects.toThrow(name);
  expect(reads).not.toHaveBeenCalled();
  reads.mockRestore();
  expect(await filesystem.readFile(marker, 'utf8')).toBe('dummy-unread-content');
});

it.each(['symlink', 'file'])('refuses non-directory native custody (%s)', async shape => {
  const root = await temporaryRoot(), external = await temporaryRoot();
  const marker = await nativeMarker(external, 'data', 'outside-custody');
  if (shape === 'symlink') await filesystem.symlink(external, join(root, 'native-operation-artifacts'));
  else await filesystem.writeFile(join(root, 'native-operation-artifacts'), 'dummy-file');
  await expect(resetLocalSupervisor(root, io, inertDriver())).rejects.toThrow('native-operation-artifacts');
  expect(await filesystem.readFile(marker, 'utf8')).toBe('outside-custody');
});

it('refuses a symlinked state root', async () => {
  const root = await temporaryRoot(), external = await temporaryRoot();
  await filesystem.writeFile(join(external, 'state.json'), 'dummy-outside-record');
  await filesystem.symlink(external, join(root, 'linked-state'));
  await expect(resetLocalSupervisor(join(root, 'linked-state'), io, inertDriver())).rejects.toThrow('real directory');
  expect(await filesystem.readFile(join(external, 'state.json'), 'utf8')).toBe('dummy-outside-record');
});

it.each(['symlink', 'directory'])('refuses an unsafe legacy record before reading or deleting it (%s)', async shape => {
  const root = await temporaryRoot(), external = await temporaryRoot();
  const record = join(root, 'credentials.json');
  if (shape === 'symlink') {
    await filesystem.writeFile(join(external, 'dummy-record'), 'outside');
    await filesystem.symlink(join(external, 'dummy-record'), record);
  } else await filesystem.mkdir(record);
  await expect(resetLocalSupervisor(root, io, inertDriver())).rejects.toThrow('not a regular supervisor record');
  expect((await filesystem.lstat(record)).isSymbolicLink()).toBe(shape === 'symlink');
});

it.each(['EACCES', 'EIO'])('fails closed when native custody metadata is uncertain (%s)', async code => {
  const root = await temporaryRoot(), driver = inertDriver(), original = actualFilesystem.lstat;
  vi.spyOn(filesystem, 'lstat').mockImplementation(async path => {
    if (String(path) === join(root, 'native-operation-authority')) throw Object.assign(new Error('inert metadata failure'), { code });
    return original(path);
  });
  await expect(resetLocalSupervisor(root, io, driver)).rejects.toThrow('custody of native-operation-authority');
  expect(driver.stop).not.toHaveBeenCalled(); expect(driver.remove).not.toHaveBeenCalled();
});

it('active reset refuses custody before lifecycle hooks, stop, or removal; stopped reset also refuses', async () => {
  const root = await temporaryRoot(), driver = inertDriver(), beforeReset = vi.fn(async () => {});
  const session = await startLocalSupervisor(inertPlan(root), io, { stateRoot: root, driver, lifecycle: { beforeReset } });
  const marker = await nativeMarker(root, 'native-operation-authority', 'pending');
  try {
    await expect(session.reset()).rejects.toThrow('API-owned native operation');
    expect(beforeReset).not.toHaveBeenCalled(); expect(driver.stop).not.toHaveBeenCalled(); expect(driver.remove).not.toHaveBeenCalled();
  } finally { await session.stop(); }
  driver.stop.mockClear();
  await expect(resetLocalSupervisor(root, io, driver)).rejects.toThrow('API-owned native operation');
  expect(driver.stop).not.toHaveBeenCalled(); expect(driver.remove).not.toHaveBeenCalled();
  expect(await filesystem.readFile(marker, 'utf8')).toBe('pending');
});

it('preserves native custody created by a reset hook before any supervisor teardown', async () => {
  const root = await temporaryRoot(), driver = inertDriver();
  const session = await startLocalSupervisor(inertPlan(root), io, { stateRoot: root, driver,
    lifecycle: { async beforeReset() { await nativeMarker(root, 'native-operation-artifacts', 'late-hook'); } } });
  try {
    await expect(session.reset()).rejects.toThrow('API-owned native operation');
    expect(driver.stop).not.toHaveBeenCalled(); expect(driver.remove).not.toHaveBeenCalled();
    expect(await filesystem.readFile(join(root, 'native-operation-artifacts', 'dummy-custody'), 'utf8')).toBe('late-hook');
  } finally { await session.stop(); }
});

it('preserves native custody appearing during the final nonrecursive directory removal', async () => {
  const root = await temporaryRoot(), original = actualFilesystem.rmdir;
  await filesystem.writeFile(join(root, 'credentials.json'), '{}');
  vi.spyOn(filesystem, 'rmdir').mockImplementation(async path => {
    if (String(path) === root) await nativeMarker(root, 'native-operation-authority', 'late-race');
    return original(path);
  });
  await resetLocalSupervisor(root, io, inertDriver());
  expect(await filesystem.readFile(join(root, 'native-operation-authority', 'dummy-custody'), 'utf8')).toBe('late-race');
});

it('ordinary legacy reset stops/removes its resources, removes known records, and preserves unknown children', async () => {
  const root = await temporaryRoot(), driver = inertDriver();
  const session = await startLocalSupervisor(inertPlan(root), io, { stateRoot: root, driver });
  await session.stop(); driver.stop.mockClear();
  await filesystem.writeFile(join(root, 'user-custody'), 'preserve');
  await resetLocalSupervisor(root, io, driver);
  expect(driver.stop).toHaveBeenCalledOnce(); expect(driver.remove).toHaveBeenCalledOnce();
  expect(await filesystem.readFile(join(root, 'user-custody'), 'utf8')).toBe('preserve');
  await expect(filesystem.lstat(join(root, 'state.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('ordinary active reset still removes an empty legacy state root', async () => {
  const parent = await temporaryRoot(), root = join(parent, 'state'), driver = inertDriver();
  const session = await startLocalSupervisor(inertPlan(parent), io, { stateRoot: root, driver });
  await session.reset();
  expect(driver.stop).toHaveBeenCalledOnce(); expect(driver.remove).toHaveBeenCalledOnce();
  await expect(filesystem.lstat(root)).rejects.toMatchObject({ code: 'ENOENT' });
});

const resetTargets: readonly ('local' | 'aws-local')[] = ['local', 'aws-local'];
it.each(resetTargets)('public %s reset refuses before build or AWS target resumption', async target => {
  const root = await temporaryRoot(), entrypoint = join(root, 'application.ts');
  await filesystem.writeFile(join(root, 'package.json'), JSON.stringify({ name: 'reset-fixture', type: 'module' }));
  await filesystem.writeFile(entrypoint, 'export const application = {};');
  const projectDigest = `sha256:${createHash('sha256').update(root).digest('hex')}`;
  const digest = createHash('sha256').update(projectDigest).digest('hex').slice(0, 24);
  const state = join(root, '.archimancy', 'local', target, digest);
  const marker = await nativeMarker(state, 'native-operation-authority', 'ready');
  const runBuild = vi.fn(async () => 0), resumeAwsLocalTarget = vi.fn(async () => {});
  await expect(runLocalDevelopmentCommand(entrypoint, { reset: true, target }, { ...io, cwd: root },
    { runBuild, resumeAwsLocalTarget })).rejects.toThrow('API-owned native operation');
  expect(runBuild).not.toHaveBeenCalled(); expect(resumeAwsLocalTarget).not.toHaveBeenCalled();
  expect(await filesystem.readFile(marker, 'utf8')).toBe('ready');
});

it('absent state remains a harmless no-op', async () => {
  const root = join(await temporaryRoot(), 'absent');
  await assertLocalSupervisorResetCustody(root);
  await resetLocalSupervisor(root, io, inertDriver());
  await expect(filesystem.lstat(root)).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each(['native-operation-authority', 'native-operation-artifacts', 'released-v071-snapshot'])('legacy status refuses API-owned %s before reading a supervisor record', async name => {
  const root = await temporaryRoot();
  await nativeMarker(root, name, 'dummy-status-custody');
  const reads = vi.spyOn(filesystem, 'readFile');
  await expect(readLocalSupervisorStatus(root)).rejects.toThrow('read live status in the active Builder session');
  expect(reads).not.toHaveBeenCalled();
});

it.each(['EACCES', 'EIO'])('legacy status refuses uncertain API-owned metadata (%s)', async code => {
  const root = await temporaryRoot(), original = actualFilesystem.lstat;
  vi.spyOn(filesystem, 'lstat').mockImplementation(async path => {
    if (String(path) === join(root, 'native-operation-authority')) throw Object.assign(new Error('inert status metadata failure'), { code });
    return original(path);
  });
  await expect(readLocalSupervisorStatus(root)).rejects.toThrow('Local status refused: custody of native-operation-authority');
});

it('legacy status preserves absent-state compatibility without creating files', async () => {
  const root = join(await temporaryRoot(), 'absent-status');
  await expect(readLocalSupervisorStatus(root)).resolves.toBeUndefined();
  await expect(filesystem.lstat(root)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('legacy status refuses a regular-file state root before reading through it', async () => {
  const root = join(await temporaryRoot(), 'file-status');
  await filesystem.writeFile(root, 'dummy-owned-file');
  await expect(readLocalSupervisorStatus(root)).rejects.toThrow('Local status refused: state directory must be a real directory');
  expect(await filesystem.readFile(root, 'utf8')).toBe('dummy-owned-file');
});

it('legacy status rechecks API-owned custody after a legacy record read', async () => {
  const root = await temporaryRoot(), original = actualFilesystem.readFile;
  await filesystem.writeFile(join(root, 'state.json'), JSON.stringify({ apiVersion: 'archimancy.localSupervisorState/v1alpha1' }));
  vi.spyOn(filesystem, 'readFile').mockImplementation(async path => {
    if (String(path) === join(root, 'state.json')) {
      await nativeMarker(root, 'native-operation-authority', 'late-status-custody');
    }
    return original(path, 'utf8');
  });
  await expect(readLocalSupervisorStatus(root)).rejects.toThrow('read live status in the active Builder session');
});

it('legacy status preserves the existing supervisor snapshot without writes or driver actions', async () => {
  const root = await temporaryRoot(), driver = inertDriver();
  const session = await startLocalSupervisor(inertPlan(root), io, { stateRoot: root, driver });
  try {
    const before = await filesystem.readFile(join(root, 'state.json'), 'utf8');
    const observed = await readLocalSupervisorStatus(root);
    expect(observed?.application).toBe('reset-fixture');
    expect(await filesystem.readFile(join(root, 'state.json'), 'utf8')).toBe(before);
    expect(driver.stop).not.toHaveBeenCalled(); expect(driver.remove).not.toHaveBeenCalled();
  } finally { await session.stop(); }
});

it('public Local status does not print stopped for API-owned state or start another lifetime', async () => {
  const root = await temporaryRoot(), entrypoint = join(root, 'application.ts');
  await filesystem.writeFile(join(root, 'package.json'), JSON.stringify({ name: 'neutral-status-fixture', type: 'module' }));
  await filesystem.writeFile(entrypoint, 'export const application = {};');
  const projectDigest = `sha256:${createHash('sha256').update(root).digest('hex')}`;
  const digest = createHash('sha256').update(projectDigest).digest('hex').slice(0, 24);
  await nativeMarker(join(root, '.archimancy/local/local', digest), 'native-operation-authority', 'dummy-api-ready');
  const stdout = vi.fn(), runBuild = vi.fn(async () => 0);
  await expect(runLocalDevelopmentCommand(entrypoint, { status: true, json: true },
    { ...io, cwd: root, stdout }, { runBuild })).rejects.toThrow('API-owned native operation');
  expect(stdout).not.toHaveBeenCalled(); expect(runBuild).not.toHaveBeenCalled();
});
