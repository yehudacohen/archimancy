import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LocalSupervisorPlan } from '@archimancy/deployment-contract';
import { expect, test, vi } from 'vitest';
import { resetLocalSupervisor, startLocalSupervisor } from '../src/local-supervisor.js';

test('permission-denied live owner cannot be mistaken for a stale local lease or reset', async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'archimancy-protected-lease-'));
  const leasePath = join(stateRoot, 'lease.json');
  const statePath = join(stateRoot, 'state.json');
  const lease = { apiVersion: 'archimancy.localSupervisorLease/v1alpha1', pid: 909090,
    leaseId: 'protected-owner', acquiredAt: '2026-01-01T00:00:00.000Z' };
  const state = '{"protected":"other-owner"}\n';
  await writeFile(leasePath, JSON.stringify(lease));
  await writeFile(statePath, state);
  const plan: LocalSupervisorPlan = { apiVersion: 'archimancy.localSupervisor/v1alpha1',
    application: 'neutral', target: 'aws-local', profile: 'local', projectDigest: 'sha256:neutral',
    diagnostics: [], resources: [], bindings: [] };
  const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === lease.pid && signal === 0) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    throw new Error('Unexpected process signal');
  });
  try {
    await expect(startLocalSupervisor(plan, { cwd: stateRoot, stdout() {}, stderr() {} }, { stateRoot }))
      .rejects.toThrow('already active under pid');
    await expect(resetLocalSupervisor(stateRoot, { cwd: stateRoot, stdout() {}, stderr() {} }))
      .rejects.toThrow('active lease');
    expect(JSON.parse(await readFile(leasePath, 'utf8'))).toEqual(lease);
    expect(await readFile(statePath, 'utf8')).toBe(state);
  } finally { kill.mockRestore(); await rm(stateRoot, { recursive: true, force: true }); }
});
