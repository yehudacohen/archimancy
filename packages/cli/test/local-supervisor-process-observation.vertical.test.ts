import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LocalSupervisorPlan, LocalSupervisorProcess } from '@archimancy/deployment-contract';
import { afterEach, expect, it, vi } from 'vitest';
import { type LocalSupervisorDriver, resetLocalSupervisor, startLocalSupervisor } from '../src/local-supervisor.js';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture(pid: unknown = 4_242) {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-process-observation-'));
  roots.push(root);
  const lease = JSON.stringify({ apiVersion: 'archimancy.localSupervisorLease/v1alpha1',
    pid, leaseId: 'inert-owner', acquiredAt: '2026-01-01T00:00:00Z' });
  await writeFile(join(root, 'lease.json'), lease, { mode: 0o600 });
  return { root, lease, path: join(root, 'lease.json') };
}
function driver() {
  return {
    startProcess: vi.fn<LocalSupervisorDriver['startProcess']>(async (resource: LocalSupervisorProcess) =>
      ({ resourceId: resource.id, runtimeId: 'inert-process', kind: 'process' })),
    startContainer: vi.fn(async () => { throw new Error('unexpected container'); }),
    waitHealthy: vi.fn(async () => {}), stop: vi.fn(async () => {}), remove: vi.fn(async () => {}),
  } satisfies LocalSupervisorDriver;
}
const io = { cwd: '/', stdout() {}, stderr() {} };
const absentFromFilesystem = (path: string) => access(path).then(() => false, () => true);

it.each(['EACCES', 'EIO', 'EINVAL', 'unknown'])('reset preserves the lease when signal-0 observation is %s', async code => {
  const f = await fixture(), d = driver();
  const probe = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
    expect(signal).toBe(0);
    throw Object.assign(new Error('inert private diagnostic'), code === 'unknown' ? {} : { code });
  });
  await expect(resetLocalSupervisor(f.root, io, d)).rejects.toThrow('process observation is unavailable');
  expect(await readFile(f.path, 'utf8')).toBe(f.lease);
  expect(probe).toHaveBeenCalledExactlyOnceWith(4_242, 0);
  expect(d.stop).not.toHaveBeenCalled(); expect(d.remove).not.toHaveBeenCalled();
});

it.each(['EACCES', 'EIO'])('start cannot reclaim an uncertain existing lease (%s)', async code => {
  const f = await fixture(), d = driver();
  vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
    expect(signal).toBe(0); throw Object.assign(new Error('inert'), { code });
  });
  const plan: LocalSupervisorPlan = {
    apiVersion: 'archimancy.localSupervisor/v1alpha1', application: 'observation-fixture', target: 'aws-local',
    profile: 'local', projectDigest: 'sha256:observation-fixture', diagnostics: [], bindings: [],
    resources: [{ id: 'worker', kind: 'process', command: 'inert', args: [], cwd: f.root, environment: [],
      watch: [], reloadGroup: 'worker', dependsOn: [], lifecycle: { ownership: 'application', retention: 'ephemeral' },
      health: { kind: 'process', timeoutMs: 100 }, provenance: { graphNodeId: 'worker' } }],
  };
  await expect(startLocalSupervisor(plan, io, { stateRoot: f.root, driver: d })).rejects.toThrow('process observation is unavailable');
  expect(await readFile(f.path, 'utf8')).toBe(f.lease);
  expect(d.startProcess).not.toHaveBeenCalled();
});

it('explicit ESRCH permits only the existing stale-lease reset path', async () => {
  const f = await fixture(), d = driver();
  vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
    expect(signal).toBe(0); throw Object.assign(new Error('inert'), { code: 'ESRCH' });
  });
  await resetLocalSupervisor(f.root, io, d);
  expect(await absentFromFilesystem(f.path)).toBe(true);
  expect(d.stop).not.toHaveBeenCalled(); expect(d.remove).not.toHaveBeenCalled();
});

it('EPERM retains its existing conservative active-lease behavior', async () => {
  const f = await fixture(), d = driver();
  vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
    expect(signal).toBe(0); throw Object.assign(new Error('inert'), { code: 'EPERM' });
  });
  await expect(resetLocalSupervisor(f.root, io, d)).rejects.toThrow('active lease');
  expect(await readFile(f.path, 'utf8')).toBe(f.lease);
});

it('accessor or inherited error codes do not establish absence', async () => {
  const f = await fixture(), d = driver();
  let reads = 0;
  const accessor = Object.defineProperty(new Error('inert'), 'code', { get() { reads += 1; return 'ESRCH'; } });
  const probe = vi.spyOn(process, 'kill').mockImplementation(() => { throw accessor; });
  await expect(resetLocalSupervisor(f.root, io, d)).rejects.toThrow('process observation is unavailable');
  expect(reads).toBe(0);
  probe.mockImplementation(() => { throw Object.create({ code: 'ESRCH' }); });
  await expect(resetLocalSupervisor(f.root, io, d)).rejects.toThrow('process observation is unavailable');
  expect(await readFile(f.path, 'utf8')).toBe(f.lease);
});

it.each([0, 1, -4_242, 1.5, 2_147_483_648, '4242'])('invalid persisted identity %s is refused before signal-0', async pid => {
  const f = await fixture(pid), d = driver();
  const probe = vi.spyOn(process, 'kill');
  await expect(resetLocalSupervisor(f.root, io, d)).rejects.toThrow('process identity is invalid');
  expect(probe).not.toHaveBeenCalled();
  expect(await readFile(f.path, 'utf8')).toBe(f.lease);
});

const leaseOwnerPid = 4_242;
const resourcePid = 5_252;
function lifecyclePlan(root: string, ids = ['alpha']): LocalSupervisorPlan {
  return {
    apiVersion: 'archimancy.localSupervisor/v1alpha1', application: 'retirement-fixture',
    target: 'aws-local', profile: 'local', projectDigest: 'sha256:retirement-fixture', diagnostics: [], bindings: [],
    resources: ids.map((id): LocalSupervisorProcess => ({
      id, kind: 'process', command: 'inert', args: [], cwd: root, environment: [], watch: [], reloadGroup: id,
      dependsOn: [], lifecycle: { ownership: 'application', retention: 'ephemeral' },
      health: { kind: 'process', timeoutMs: 100 }, provenance: { graphNodeId: id },
    })),
  };
}
function controlledDriver() {
  const starts = new Map<string, number>();
  return {
    ...driver(),
    startProcess: vi.fn<LocalSupervisorDriver['startProcess']>(async resource => {
      const generation = (starts.get(resource.id) ?? 0) + 1;
      starts.set(resource.id, generation);
      return { resourceId: resource.id, runtimeId: 'owned:' + resource.id + ':' + generation,
        kind: 'process', pid: resource.id === 'alpha' ? resourcePid : resourcePid + 1 };
    }),
    stop: vi.fn<LocalSupervisorDriver['stop']>(async resource => {
      if (!resource.pid) throw new Error('inert missing identity');
      try { process.kill(resource.pid, 0); } catch (cause) {
        if (cause instanceof Error && Object.getOwnPropertyDescriptor(cause, 'code')?.value === 'ESRCH') return;
        throw cause;
      }
    }),
  };
}
function installInertObservations() {
  return vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    expect(signal).toBe(0);
    if (pid === leaseOwnerPid) throw Object.assign(new Error('inert old owner'), { code: 'ESRCH' });
    if (pid === resourcePid) throw Object.assign(new Error('inert resource'), { code: 'EIO' });
    return true;
  });
}
async function recordedState(root: string) {
  const state = {
    apiVersion: 'archimancy.localSupervisorState/v1alpha1', application: 'retirement-fixture',
    target: 'aws-local', profile: 'local', projectDigest: 'sha256:retirement-fixture',
    planDigest: 'sha256:inert-prior', leaseId: 'inert-owner', startedAt: '2026-01-01T00:00:00Z', bindings: {},
    resources: [{ resourceId: 'alpha', runtimeId: 'owned:alpha:prior', kind: 'process', pid: resourcePid }],
  };
  const body = JSON.stringify(state);
  await writeFile(join(root, 'state.json'), body, { mode: 0o600 });
  return body;
}
async function startInertSession(root: string, d: ReturnType<typeof controlledDriver>, ids = ['alpha']) {
  return startLocalSupervisor(lifecyclePlan(root, ids), io, { stateRoot: root, driver: d, allocatePort: async () => 31_337 });
}

it('stale lease-owner absence cannot discard an uncertain different resource and start replacements', async () => {
  const f = await fixture(leaseOwnerPid), d = controlledDriver(), prior = await recordedState(f.root);
  installInertObservations();
  await expect(startInertSession(f.root, d)).rejects.toThrow('retirement is incomplete');
  expect(d.startProcess).not.toHaveBeenCalled(); expect(d.remove).not.toHaveBeenCalled();
  expect(await readFile(join(f.root, 'state.json'), 'utf8')).toBe(prior);
  const held = JSON.parse(await readFile(f.path, 'utf8'));
  expect(held.pid).toBe(process.pid); expect(held.leaseId).not.toBe('inert-owner');
});

it('standalone reset preserves state and lease when recorded-resource retirement is unknown', async () => {
  const f = await fixture(leaseOwnerPid), d = controlledDriver(), prior = await recordedState(f.root);
  installInertObservations();
  await expect(resetLocalSupervisor(f.root, io, d)).rejects.toThrow('retirement is incomplete');
  expect(await readFile(f.path, 'utf8')).toBe(f.lease);
  expect(await readFile(join(f.root, 'state.json'), 'utf8')).toBe(prior);
  expect(d.remove).not.toHaveBeenCalled();
});

it('failed session stop remains failed on another stop and does not re-stop a proved sibling', async () => {
  const f = await fixture(leaseOwnerPid), d = controlledDriver();
  installInertObservations();
  const session = await startInertSession(f.root, d, ['alpha', 'beta']);
  const prior = await readFile(join(f.root, 'state.json'), 'utf8'), lease = await readFile(f.path, 'utf8');
  await expect(session.stop()).rejects.toThrow('retirement is incomplete');
  await expect(session.stop()).rejects.toThrow('retirement is incomplete');
  expect(await readFile(f.path, 'utf8')).toBe(lease);
  expect(await readFile(join(f.root, 'state.json'), 'utf8')).toBe(prior);
  expect(d.stop.mock.calls.filter(([r]) => r.resourceId === 'beta')).toHaveLength(1);
  expect(d.stop.mock.calls.filter(([r]) => r.resourceId === 'alpha')).toHaveLength(2);
  await expect(session.reload()).rejects.toThrow('stopped');
});

it('session reset cannot remove ownership records or resources after incomplete stop', async () => {
  const f = await fixture(leaseOwnerPid), d = controlledDriver();
  installInertObservations();
  const session = await startInertSession(f.root, d);
  const prior = await readFile(join(f.root, 'state.json'), 'utf8'), lease = await readFile(f.path, 'utf8');
  await expect(session.reset()).rejects.toThrow('retirement is incomplete');
  expect(await readFile(f.path, 'utf8')).toBe(lease);
  expect(await readFile(join(f.root, 'state.json'), 'utf8')).toBe(prior);
  expect(d.remove).not.toHaveBeenCalled();
});

it('failed readiness retains the returned resource identity and lease without automatic stop retry', async () => {
  const f = await fixture(leaseOwnerPid), d = controlledDriver();
  installInertObservations();
  d.waitHealthy.mockRejectedValue(new Error('inert readiness failure'));
  await expect(startInertSession(f.root, d)).rejects.toThrow('retirement is incomplete');
  expect(d.startProcess).toHaveBeenCalledOnce(); expect(d.stop).toHaveBeenCalledOnce();
  expect(d.remove).not.toHaveBeenCalled();
  const state = JSON.parse(await readFile(join(f.root, 'state.json'), 'utf8'));
  expect(state.resources).toEqual([{ resourceId: 'alpha', runtimeId: 'owned:alpha:1', kind: 'process', pid: resourcePid }]);
  expect(JSON.parse(await readFile(f.path, 'utf8')).pid).toBe(process.pid);
});

it('independent cleanup completes but a diagnostic callback cannot erase incomplete custody', async () => {
  const f = await fixture(leaseOwnerPid), d = controlledDriver();
  installInertObservations();
  const session = await startLocalSupervisor(lifecyclePlan(f.root, ['alpha', 'beta']),
    { ...io, stderr() { throw new Error('inert observer failure'); } },
    { stateRoot: f.root, driver: d, allocatePort: async () => 31_337 });
  await expect(session.stop()).rejects.toThrow('retirement is incomplete');
  expect(d.stop.mock.calls.map(([r]) => r.resourceId)).toEqual(['beta', 'alpha']);
  expect(JSON.parse(await readFile(f.path, 'utf8')).pid).toBe(process.pid);
});

it('concurrent stop callers share the failed retirement rather than treating the request as completed', async () => {
  const f = await fixture(leaseOwnerPid), d = controlledDriver();
  installInertObservations();
  const session = await startInertSession(f.root, d);
  const outcomes = await Promise.allSettled([session.stop(), session.stop()]);
  expect(outcomes.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
  expect(d.stop).toHaveBeenCalledOnce();
  expect(await absentFromFilesystem(f.path)).toBe(false);
});

it('proved cleanup still releases the lease after an ordinary failed readiness', async () => {
  const f = await fixture(leaseOwnerPid), d = controlledDriver();
  const probe = installInertObservations();
  probe.mockImplementation((_pid, signal) => { expect(signal).toBe(0); throw Object.assign(new Error('inert absent'), { code: 'ESRCH' }); });
  d.waitHealthy.mockRejectedValue(new Error('inert readiness failure'));
  await expect(startInertSession(f.root, d)).rejects.toThrow('inert readiness failure');
  expect(d.stop).toHaveBeenCalledOnce();
  expect(await absentFromFilesystem(f.path)).toBe(true);
});

it('reconcile does not roll back over a newly started writer whose failed-start retirement is unknown', async () => {
  const f = await fixture(leaseOwnerPid), d = controlledDriver();
  installInertObservations();
  d.stop.mockImplementation(async resource => {
    if (resource.runtimeId.endsWith(':1')) return;
    throw Object.assign(new Error('inert unknown new writer'), { code: 'EIO' });
  });
  const session = await startInertSession(f.root, d);
  d.waitHealthy.mockRejectedValue(new Error('inert target readiness'));
  const plan = lifecyclePlan(f.root);
  const changed: LocalSupervisorPlan = { ...plan,
    resources: plan.resources.map(resource => resource.kind === 'process' ? { ...resource, args: ['changed'] } : resource) };
  await expect(session.reconcile(changed)).rejects.toThrow('retirement is incomplete');
  expect(d.startProcess).toHaveBeenCalledTimes(2); // original + target; no rollback replacement
  expect(d.stop.mock.calls.filter(([r]) => r.runtimeId.endsWith(':2'))).toHaveLength(1);
  expect(session.state.resources.some(r => r.runtimeId === 'owned:alpha:2')).toBe(true);
  expect(await absentFromFilesystem(f.path)).toBe(false);
});

it('a late independently proved exit completes a failed stop without signalling the old numeric identity again', async () => {
  const f = await fixture(leaseOwnerPid);
  let resolveExit: (() => void) | undefined;
  const d = { ...controlledDriver(), waitForExit: vi.fn<NonNullable<LocalSupervisorDriver['waitForExit']>>(
    async () => new Promise<void>(resolve => { resolveExit = resolve; }),
  ) };
  installInertObservations();
  const session = await startInertSession(f.root, d);
  await expect(session.stop()).rejects.toThrow('retirement is incomplete');
  expect(resolveExit).toBeDefined();
  resolveExit?.();
  await Promise.resolve();
  await Promise.resolve();
  d.stop.mockClear();
  await session.stop();
  expect(d.stop).not.toHaveBeenCalled();
  expect(await absentFromFilesystem(f.path)).toBe(true);
});
