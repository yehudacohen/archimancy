import { spawn } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import {
  applicationJobControllerDiagnostics,
  createLiveNamespaceLease,
  LivePortForwardStartupError,
  startOwnedPortForward,
} from './live-e2e-helpers.js';

describe('live E2E namespace ownership', () => {
  test('does not create or delete a Namespace when context admission rejects', async () => {
    const effects: string[] = [];
    const lease = createLiveNamespaceLease('unadmitted-namespace', {
      admitClient: async () => {
        throw new Error('Expected kubectl context orbstack, got another-context.');
      },
      sleep: async () => { effects.push('sleep'); },
    });

    await expect(lease.acquire()).rejects.toThrow(/Expected kubectl context orbstack/u);
    await expect(lease.release()).resolves.toEqual({
      status: 'notOwned',
      name: 'unadmitted-namespace',
    });
    expect(effects).toEqual([]);
  });

  test('retains the admitted client and created UID across ambient context drift', async () => {
    const operations: string[] = [];
    let currentUid: string | undefined = 'uid-original';
    const admittedClient = {
      identity: 'orbstack\0https://orbstack.invalid',
      async create(name: string) {
        operations.push(`orbstack:create:${name}`);
        return { uid: 'uid-original' };
      },
      async read(name: string) {
        operations.push(`orbstack:read:${name}`);
        return currentUid ? { uid: currentUid } : undefined;
      },
      async delete(name: string, uid: string) {
        operations.push(`orbstack:delete:${name}:${uid}`);
        currentUid = undefined;
      },
    };
    let ambientClient = admittedClient;
    const lease = createLiveNamespaceLease('leased-namespace', {
      admitClient: async () => ambientClient,
      sleep: async () => undefined,
    });

    await lease.acquire();
    expect(lease.ownership()).toEqual({
      name: 'leased-namespace',
      uid: 'uid-original',
      admittedClientIdentity: 'orbstack\0https://orbstack.invalid',
    });
    ambientClient = {
      identity: 'foreign\0https://foreign.invalid',
      async create() { return { uid: 'uid-foreign' }; },
      async read() { return { uid: 'uid-foreign' }; },
      async delete(name, uid) { operations.push(`foreign:delete:${name}:${uid}`); },
    };
    await expect(lease.release()).resolves.toEqual({
      status: 'deleted',
      name: 'leased-namespace',
      uid: 'uid-original',
      admittedClientIdentity: 'orbstack\0https://orbstack.invalid',
    });

    expect(operations).toEqual([
      'orbstack:create:leased-namespace',
      'orbstack:read:leased-namespace',
      'orbstack:delete:leased-namespace:uid-original',
      'orbstack:read:leased-namespace',
    ]);
  });

  test('does not delete a same-named replacement Namespace', async () => {
    const operations: string[] = [];
    let currentUid = 'uid-original';
    const lease = createLiveNamespaceLease('leased-namespace', {
      admitClient: async () => ({
        identity: 'orbstack\0https://orbstack.invalid',
        async create(name) {
          operations.push(`create:${name}`);
          return { uid: 'uid-original' };
        },
        async read(name) {
          operations.push(`read:${name}:${currentUid}`);
          return { uid: currentUid };
        },
        async delete(name, uid) {
          operations.push(`delete:${name}:${uid}`);
        },
      }),
      sleep: async () => undefined,
    });

    await lease.acquire();
    currentUid = 'uid-replacement';
    await expect(lease.release()).resolves.toEqual({
      status: 'replacementObserved',
      name: 'leased-namespace',
      uid: 'uid-original',
      admittedClientIdentity: 'orbstack\0https://orbstack.invalid',
      replacementUid: 'uid-replacement',
    });

    expect(operations).toEqual([
      'create:leased-namespace',
      'read:leased-namespace:uid-replacement',
    ]);
  });

  test('does not release when Namespace creation fails', async () => {
    const operations: string[] = [];
    const lease = createLiveNamespaceLease('failed-namespace', {
      admitClient: async () => ({
        identity: 'orbstack\0https://orbstack.invalid',
        async create(name) {
          operations.push(`create:${name}`);
          throw new Error('create failed');
        },
        async read(name) {
          operations.push(`read:${name}`);
          return undefined;
        },
        async delete(name, uid) {
          operations.push(`delete:${name}:${uid}`);
        },
      }),
    });

    await expect(lease.acquire()).rejects.toThrow('create failed');
    await expect(lease.release()).resolves.toEqual({
      status: 'notOwned',
      name: 'failed-namespace',
    });
    expect(operations).toEqual(['create:failed-namespace']);
  });

  test('UID-deletes a Pod only through the admitted Namespace client', async () => {
    const operations: string[] = [];
    let podUid: string | undefined = 'pod-owned';
    const lease = createLiveNamespaceLease('leased-namespace', {
      admitClient: async () => ({
        identity: 'orbstack\0https://orbstack.invalid',
        async create() { return { uid: 'namespace-owned' }; },
        async read() { return { uid: 'namespace-owned' }; },
        async delete() { throw new Error('Namespace deletion was not expected.'); },
        async listPods(namespace, selector) {
          operations.push(`list:${namespace}:${selector}`);
          return podUid ? [{ name: 'worker', uid: podUid, ready: true, terminating: false }] : [];
        },
        async readPod(namespace, name) {
          operations.push(`read-pod:${namespace}:${name}:${podUid ?? 'absent'}`);
          return podUid ? { name, uid: podUid, ready: true, terminating: false } : undefined;
        },
        async deletePod(namespace, name, uid) {
          operations.push(`delete-pod:${namespace}:${name}:${uid}`);
          podUid = undefined;
        },
      }),
      sleep: async () => undefined,
    });

    await lease.acquire();
    const [pod] = await lease.pods('job-name=owned-job');
    if (!pod) throw new Error('Expected the admitted client to return the owned Pod.');
    await expect(lease.deletePod(pod)).resolves.toEqual({
      status: 'deleted',
      name: 'worker',
      uid: 'pod-owned',
    });
    expect(operations).toEqual([
      'list:leased-namespace:job-name=owned-job',
      'read-pod:leased-namespace:worker:pod-owned',
      'delete-pod:leased-namespace:worker:pod-owned',
      'read-pod:leased-namespace:worker:absent',
    ]);
  });

  test('refuses Pod deletion after same-name Namespace replacement', async () => {
    const operations: string[] = [];
    let namespaceUid = 'namespace-owned';
    const lease = createLiveNamespaceLease('leased-namespace', {
      admitClient: async () => ({
        identity: 'orbstack\0https://orbstack.invalid',
        async create() { return { uid: 'namespace-owned' }; },
        async read() { return { uid: namespaceUid }; },
        async delete() { throw new Error('Namespace deletion was not expected.'); },
        async listPods() { return []; },
        async readPod() {
          operations.push('read-pod');
          return { name: 'worker', uid: 'pod-owned', ready: true, terminating: false };
        },
        async deletePod() { operations.push('delete-pod'); },
      }),
    });

    await lease.acquire();
    namespaceUid = 'namespace-replacement';
    await expect(lease.deletePod({ name: 'worker', uid: 'pod-owned' }))
      .rejects.toThrow(/was replaced by UID namespace-replacement/u);
    expect(operations).toEqual([]);
  });

  test('does not delete a same-named replacement Pod', async () => {
    const operations: string[] = [];
    const lease = createLiveNamespaceLease('leased-namespace', {
      admitClient: async () => ({
        identity: 'orbstack\0https://orbstack.invalid',
        async create() { return { uid: 'namespace-owned' }; },
        async read() { return { uid: 'namespace-owned' }; },
        async delete() { throw new Error('Namespace deletion was not expected.'); },
        async listPods() { return []; },
        async readPod() {
          operations.push('read-pod');
          return { name: 'worker', uid: 'pod-replacement', ready: true, terminating: false };
        },
        async deletePod() { operations.push('delete-pod'); },
      }),
    });

    await lease.acquire();
    await expect(lease.deletePod({ name: 'worker', uid: 'pod-owned' })).resolves.toEqual({
      status: 'replacementObserved',
      name: 'worker',
      uid: 'pod-owned',
      replacementUid: 'pod-replacement',
    });
    expect(operations).toEqual(['read-pod']);
  });

  test.each([
    {
      name: 'early exit',
      timeout: 1_000,
      process: () => spawn(process.execPath, ['-e', 'process.exit(12)']),
    },
    {
      name: 'startup timeout',
      timeout: 20,
      process: () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']),
    },
  ])('retains and retires the real port-forward PID after $name', async ({ timeout, process: processFactory }) => {
    let captured: LivePortForwardStartupError | undefined;
    try {
      await startOwnedPortForward('owned', 'service/controller', 8091, {
        spawnProcess: processFactory,
        startupTimeoutMs: timeout,
      });
    } catch (cause) {
      if (cause instanceof LivePortForwardStartupError) captured = cause;
      else throw cause;
    }
    if (!captured) throw new Error('Expected port-forward startup to fail with owned-process custody.');
    expect(captured.custody).toMatchObject({ pid: expect.any(Number), remotePort: 8091 });
    expect(captured.cleanup).toBe('deleted');
    expect(() => process.kill(captured.custody.pid, 0)).toThrow();
  });

  test('reconstructs only allowlisted structured Job-controller diagnostics', () => {
    const logs = [
      JSON.stringify({
        event: 'archimancy.jobController.requestFailed',
        code: 'request_failed',
        causeName: 'KubernetesApplicationJobDispatchError',
        causeCode: 'JOB_KUBERNETES_DISPATCH_FAILED',
        credential: 'postgresql://operator:secret-password@database/application',
      }),
      'prefix archimancy.jobController.requestFailed credential=secret-password',
      JSON.stringify({
        event: 'archimancy.jobController.requestFailed',
        code: 'request_failed',
        causeName: 'Error secret-password',
      }),
    ].join('\n');

    expect(applicationJobControllerDiagnostics(logs)).toEqual([JSON.stringify({
      event: 'archimancy.jobController.requestFailed',
      code: 'request_failed',
      causeName: 'KubernetesApplicationJobDispatchError',
      causeCode: 'JOB_KUBERNETES_DISPATCH_FAILED',
    })]);
    expect(applicationJobControllerDiagnostics(logs).join('\n')).not.toContain('secret-password');
  });
});
