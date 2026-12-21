// typecast-file-boundary: the test fakes the Alchemy lifecycle and the Kubernetes API behind their injected seams.
import type { ApplicationAwsDeploymentPlan } from '@archimancy/deployment-contract';
import { describe, expect, test } from 'vitest';
import { applicationAwsPlatformFinalBackup } from '../../deployment-compiler/src/aws-platform-apply.js';
import { compileApplicationAwsPlatformPlan, type ApplicationAwsPlatformPostgresBackup, type ApplicationAwsPlatformSpec } from '../../deployment-compiler/src/aws-platform-plan.js';
import { neutralInClusterPlatformSpec, neutralPlatformSpec } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import type { ApplicationAwsDeploymentOptions, ApplicationAwsDeploymentState } from '../src/aws-deployment.js';
import { createApplicationAwsPlatformDeployment, type ApplicationAwsPlatformFinalBackupRunner } from '../src/aws-platform-deployment.js';
import { type ApplicationKubernetesApiTransport, retireApplicationAcmeChallenges, runApplicationCnpgFinalBackup } from '../src/aws-platform-final-backup.js';
import type { ApplicationBarmanArchive } from '../src/aws-platform-postgres-backups.js';

const backup = { bucket: 'backups', schedule: '0 0 3 * * *', retention: '30d', generation: 1 };
const backupId = '20261119T083010';
const destinationPath = 's3://example-platform-backups-123456789012/postgres/platform';
const beginWal = '000000010000000000000001';
const endWal = '000000010000000000000002';
const switchedWal = '000000010000000000000003';
const postgres = { chartVersion: '0.29.2', imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1', storageSize: '20Gi' };

// The AWS side only (no in-cluster compositions), with the in-cluster Postgres settings the final backup reads.
function platform(withBackup: boolean | 'none' = true, issuesCertificates = false, settings: ApplicationAwsPlatformPostgresBackup = backup): { readonly plan: ApplicationAwsDeploymentPlan; readonly spec: ApplicationAwsPlatformSpec } {
  const base = neutralPlatformSpec();
  // With cert-manager in the plan, the destroy retires its ACME challenges first.
  const plan = compileApplicationAwsPlatformPlan(issuesCertificates ? neutralInClusterPlatformSpec() : base);
  if (withBackup === 'none') return { plan, spec: base };
  const inCluster = neutralInClusterPlatformSpec().inCluster;
  if (!inCluster) throw new Error('fixture in-cluster block missing');
  return { plan, spec: { ...base, inCluster: { ...inCluster, postgres: { ...postgres, ...(withBackup ? { backup: settings } : {}) } } } };
}

const appliedState = (cluster?: Record<string, string>): ApplicationAwsDeploymentState => ({
  planDigest: 'sha256:applied', status: 'ready', ownership: 'alchemy-native', ready: true, resources: {},
  directOutputs: cluster ? { cluster } : {},
});
const clusterOutputs = { clusterName: 'example-platform-cluster', endpoint: 'https://example.eks.invalid', certificateAuthorityData: Buffer.from('ca').toString('base64') };

function harness(input: {
  readonly withBackup?: boolean | 'none';
  readonly state?: ApplicationAwsDeploymentState;
  readonly backupFails?: boolean;
  /** The account STS reports for the profile, or an error when it has no usable credentials. */
  readonly callerAccount?: string | Error;
  readonly issuesCertificates?: boolean;
  readonly acmeFails?: boolean;
  /** What the Alchemy destroy throws. */
  readonly destroyFails?: Error;
  /** The cluster AWS reports when the state records none. */
  readonly liveCluster?: { readonly endpoint: string; readonly certificateAuthorityData: string };
  readonly postgresBackup?: ApplicationAwsPlatformPostgresBackup;
  readonly archive?: ApplicationBarmanArchive;
  readonly transport?: ApplicationKubernetesApiTransport;
} = {}) {
  const calls: string[] = [];
  const received: ApplicationAwsDeploymentOptions[] = [];
  const { plan, spec } = platform(input.withBackup ?? true, input.issuesCertificates, input.postgresBackup);
  const finalBackup: ApplicationAwsPlatformFinalBackupRunner = async (request) => {
    calls.push(`backup ${request.namespace}/${request.cluster} ${request.name} via ${request.connection.endpoint}`);
    if (input.backupFails) throw new Error('FINAL_BACKUP_FAILED: injected');
    return { name: request.name, phase: 'completed', backupId };
  };
  const { archive, transport, postgresBackup } = input;
  const deployment = createApplicationAwsPlatformDeployment({
    plan, finalBackup: applicationAwsPlatformFinalBackup(plan, spec), leaseRoot: '/nonexistent/lease', environment: {}, awsProfile: 'example-profile',
    ...(postgresBackup ? { postgresBackup } : {}),
  }, {
    now: () => new Date('2026-11-19T08:30:05Z'),
    credentials: (profile) => {
      calls.push(`credentials ${profile}`);
      return async () => ({ accessKeyId: 'fake-access', secretAccessKey: 'fake-secret' });
    },
    callerAccount: async (authority) => {
      calls.push(`identity ${authority.region}`);
      const account = input.callerAccount ?? '123456789012';
      if (account instanceof Error) throw account;
      return account;
    },
    ...(archive ? { archive: () => archive } : { finalBackup }),
    ...(transport ? { kubernetes: () => transport } : {}),
    switchWal: async (_connection, _namespace, primary) => { calls.push(`switch WAL on ${primary}`); return switchedWal; },
    eksCluster: async (_authority, clusterName) => {
      calls.push(`describe ${clusterName}`);
      return input.liveCluster;
    },
    acmeRetirement: async ({ connection }) => {
      calls.push(`retire ACME via ${connection.endpoint}`);
      if (input.acmeFails) throw new Error('ACME_CHALLENGES_NOT_RETIRED: injected');
      return { certificates: 1 };
    },
    lifecycle: (options) => {
      received.push(options);
      return {
        apply: async (beforeApply) => { await beforeApply?.(); calls.push('apply'); return { aws: appliedState() } as never; },
        status: async () => { calls.push('status'); return undefined; },
        readState: async () => { calls.push('readState'); return input.state; },
        destroyDisposable: async (beforeDestroy) => { await beforeDestroy?.(); calls.push('destroy'); if (input.destroyFails) throw input.destroyFails; return {} as never; },
        releaseExitedLease: async () => { calls.push('release lease'); return { status: 'free' }; },
      };
    },
  });
  return { calls, received, deployment };
}

describe('the AWS platform apply path', () => {
  test('state is in the platform\'s S3 state bucket; the lease stays local; constructing it calls nothing', () => {
    const { calls, received, deployment } = harness();
    expect(deployment.state).toEqual({ bucket: 'example-platform-alchemy-state-123456789012-us-east-1-an', prefix: 'archimancy' });
    expect(received).toHaveLength(1);
    expect(received[0]?.stateRoot).toBe('/nonexistent/lease');
    expect(received[0]?.stateStore).toBeDefined();
    expect(received[0]?.awsProfile).toBe('example-profile');
    expect(received[0]?.credentials).toBeTypeOf('function');
    // Only the profile's provider is built; nothing is resolved or called yet.
    expect(calls).toEqual(['credentials example-profile']);
  });

  test('apply, destroy and status first check the profile\'s account through STS, once', async () => {
    const { calls, deployment } = harness({ state: appliedState() });
    await deployment.apply();
    await deployment.status();
    expect(calls).toEqual(['credentials example-profile', 'identity us-east-1', 'describe example-platform-cluster', 'apply', 'status']);
  });

  test('a profile signed in to another account is refused before any create, delete or state read', async () => {
    for (const action of ['apply', 'destroy', 'status'] as const) {
      const { calls, deployment } = harness({ callerAccount: '999999999999', state: appliedState(clusterOutputs) });
      const run = action === 'destroy' ? deployment.destroy({ skipFinalBackup: false }) : deployment[action]();
      await expect(run).rejects.toThrow('PLATFORM_AWS_ACCOUNT_MISMATCH: AWS CLI profile example-profile is signed in to account 999999999999, but this platform is for account 123456789012. Nothing was changed.');
      expect(calls).toEqual(['credentials example-profile', 'identity us-east-1']);
    }
  });

  test('a profile with no usable credentials is refused before anything else', async () => {
    const { calls, deployment } = harness({ callerAccount: new Error('Token is expired') });
    await expect(deployment.apply()).rejects.toThrow(/^PLATFORM_AWS_CREDENTIALS_MISSING: AWS CLI profile example-profile has no usable credentials \(Token is expired\)\. Sign in with `aws login --profile example-profile`/u);
    expect(calls).toEqual(['credentials example-profile', 'identity us-east-1']);
  });

  test('without a profile the deployment is not constructed', () => {
    const { plan } = platform('none');
    expect(() => createApplicationAwsPlatformDeployment({ plan, finalBackup: { kind: 'none' }, leaseRoot: '/nonexistent/lease', environment: {}, awsProfile: '' }, { lifecycle: () => { throw new Error('must not be created'); } }))
      .toThrow(/^PLATFORM_AWS_PROFILE_MISSING/u);
  });

  test('destroy takes the final backup and waits for it before deleting anything', async () => {
    const { calls, deployment } = harness({ state: appliedState(clusterOutputs) });
    const reported: string[] = [];
    const result = await deployment.destroy({ skipFinalBackup: false, report: (line) => reported.push(line) });
    expect(calls).toEqual(['credentials example-profile', 'identity us-east-1', 'readState', 'backup platform-postgres/platform final-20261119083005 via https://example.eks.invalid', 'destroy']);
    expect(result.finalBackup).toEqual({ name: 'final-20261119083005', phase: 'completed', backupId });
    expect(reported).toContain(`Final backup ${backupId} verified to ${destinationPath}/platform-g1.`);
  });

  test('checks the real archive ranges before either deleting or restoring', async () => {
    const { transport } = fakeBackupApi(['completed']);
    const base = `postgres/platform/platform-g1/base/${backupId}/`;
    const wal = 'postgres/platform/platform-g1/wals/0000000100000000/';
    const checked: string[] = [];
    const archive: ApplicationBarmanArchive = {
      list: async (prefix) => {
        checked.push(prefix);
        const objects = [`${base}backup.info`, `${base}data.tar.gz`, ...[beginWal, endWal, switchedWal].map((segment) => `${wal}${segment}.gz`)]
          .filter((key) => key.startsWith(prefix)).map((key) => ({ key, size: 1 }));
        const prefixes = ['postgres/platform/platform-g1/', base].filter((key) => key.startsWith(prefix) && key !== prefix);
        return { objects, prefixes };
      },
      readMetadata: async () => `status=DONE\nbegin_wal=${beginWal}\nend_wal=${endWal}\nxlog_segment_size=16777216\n`,
    };
    const down = harness({ archive, transport, state: appliedState(clusterOutputs) });
    const result = await down.deployment.destroy({ skipFinalBackup: false });
    expect(down.calls.slice(-2)).toEqual(['switch WAL on platform-1', 'destroy']);
    expect(result.finalBackup).toEqual({ name: 'final-20261119083005', phase: 'completed', backupId });
    expect(checked).toEqual([base, wal]);

    const restore = { ...backup, generation: 2, restoreFromGeneration: 1, restoreFromBackupId: backupId };
    const up = harness({ archive, postgresBackup: restore });
    expect(await up.deployment.postgresBackups()).toEqual({ generations: [1], newest: { generation: 1, backupId } });
    await up.deployment.apply();
    expect(up.calls.at(-1)).toBe('apply');
    const broken = harness({
      postgresBackup: restore,
      archive: { ...archive, list: async (prefix) => prefix === wal ? { objects: [], prefixes: [] } : archive.list(prefix) },
    });
    await expect(broken.deployment.apply()).rejects.toThrow(/^POSTGRES_RESTORE_UNVERIFIED/u);
    expect(broken.calls).not.toContain('apply');
  });

  test('unmodified legacy recovery settings can reapply a healthy generation but cannot bootstrap an unpinned one', async () => {
    const postgresBackup = { ...backup, generation: 2, restoreFromGeneration: 1 };
    const ready = (serverName: string): ApplicationKubernetesApiTransport => async () => ({
      status: 200,
      body: {
        spec: { backup: { barmanObjectStore: { destinationPath, serverName } } },
        status: { conditions: [{ type: 'Ready', status: 'True' }] },
      },
    });
    const existing = harness({ postgresBackup, liveCluster: clusterOutputs, transport: ready('platform-g2') });
    await existing.deployment.apply();
    expect(existing.calls.at(-1)).toBe('apply');
    const mismatched = harness({ postgresBackup, liveCluster: clusterOutputs, transport: ready('platform-g1') });
    await expect(mismatched.deployment.apply()).rejects.toThrow(/^POSTGRES_ARCHIVE_GENERATION_MISMATCH/u);
    const fresh = harness({ postgresBackup });
    await expect(fresh.deployment.apply()).rejects.toThrow(/^POSTGRES_RESTORE_ID_REQUIRED/u);
    expect(fresh.calls).not.toContain('apply');
  });

  test('a degraded live CNPG cluster archiving to the same generation allows recovery apply, while missing or unbootstrapped clusters still fail closed', async () => {
    const postgresBackup = { ...backup, generation: 2, restoreFromGeneration: 1 };
    const clusterResponse = (status: number, body: unknown): ApplicationKubernetesApiTransport => async () => ({ status, body });

    const degradedLive = harness({
      postgresBackup,
      liveCluster: clusterOutputs,
      transport: clusterResponse(200, {
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g2' } } },
        status: {
          readyInstances: 1,
          currentPrimary: 'platform-1',
          conditions: [
            { type: 'Ready', status: 'False', reason: 'ClusterIsNotReady' },
            { type: 'ContinuousArchiving', status: 'True' },
          ],
        },
      }),
    });
    await degradedLive.deployment.apply();
    expect(degradedLive.calls.at(-1)).toBe('apply');

    const degradedMismatch = harness({
      postgresBackup,
      liveCluster: clusterOutputs,
      transport: clusterResponse(200, {
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g1' } } },
        status: {
          readyInstances: 1,
          currentPrimary: 'platform-1',
          conditions: [
            { type: 'Ready', status: 'False' },
            { type: 'ContinuousArchiving', status: 'True' },
          ],
        },
      }),
    });
    await expect(degradedMismatch.deployment.apply()).rejects.toThrow(/^POSTGRES_ARCHIVE_GENERATION_MISMATCH/u);
    expect(degradedMismatch.calls).not.toContain('apply');

    const missing = harness({
      postgresBackup,
      liveCluster: clusterOutputs,
      transport: clusterResponse(404, { message: 'not found' }),
    });
    await expect(missing.deployment.apply()).rejects.toThrow(/^POSTGRES_RESTORE_ID_REQUIRED/u);
    expect(missing.calls).not.toContain('apply');

    const unbootstrapped = harness({
      postgresBackup,
      liveCluster: clusterOutputs,
      transport: clusterResponse(200, {
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g2' } } },
        status: {
          readyInstances: 0,
          conditions: [
            { type: 'Ready', status: 'False' },
            { type: 'ContinuousArchiving', status: 'False' },
          ],
        },
      }),
    });
    await expect(unbootstrapped.deployment.apply()).rejects.toThrow(/^POSTGRES_RESTORE_ID_REQUIRED/u);
    expect(unbootstrapped.calls).not.toContain('apply');

    const zeroReadyEvenWithArchiving = harness({
      postgresBackup,
      liveCluster: clusterOutputs,
      transport: clusterResponse(200, {
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g2' } } },
        status: {
          readyInstances: 0,
          currentPrimary: 'platform-1',
          conditions: [
            { type: 'Ready', status: 'False' },
            { type: 'ContinuousArchiving', status: 'True' },
          ],
        },
      }),
    });
    await expect(zeroReadyEvenWithArchiving.deployment.apply()).rejects.toThrow(/^POSTGRES_RESTORE_ID_REQUIRED/u);
    expect(zeroReadyEvenWithArchiving.calls).not.toContain('apply');

    const withoutArchiving = harness({
      postgresBackup,
      liveCluster: clusterOutputs,
      transport: clusterResponse(200, {
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g2' } } },
        status: {
          readyInstances: 1,
          currentPrimary: 'platform-1',
          conditions: [
            { type: 'Ready', status: 'False' },
            { type: 'ContinuousArchiving', status: 'False' },
          ],
        },
      }),
    });
    await expect(withoutArchiving.deployment.apply()).rejects.toThrow(/^POSTGRES_RESTORE_ID_REQUIRED/u);
    expect(withoutArchiving.calls).not.toContain('apply');

    const deleting = harness({
      postgresBackup,
      liveCluster: clusterOutputs,
      transport: clusterResponse(200, {
        metadata: { deletionTimestamp: '2026-12-06T03:45:00Z' },
        spec: { backup: { barmanObjectStore: { destinationPath, serverName: 'platform-g2' } } },
        status: {
          readyInstances: 1,
          currentPrimary: 'platform-1',
          conditions: [
            { type: 'Ready', status: 'False' },
            { type: 'ContinuousArchiving', status: 'True' },
          ],
        },
      }),
    });
    await expect(deleting.deployment.apply()).rejects.toThrow(/^POSTGRES_RESTORE_ID_REQUIRED/u);
    expect(deleting.calls).not.toContain('apply');
  });

  test('teardown stall: a NodeClass whose finalizer never finishes fails the destroy with what happened and what to do, and an unrelated failure is not rewritten', async () => {
    const stalled = harness({ state: appliedState(clusterOutputs), destroyFails: new Error('Timeout waiting for resource EC2NodeClass/karpenter to be deleted') });
    await expect(stalled.deployment.destroy({ skipFinalBackup: true })).rejects.toThrow(/^PLATFORM_NODECLASS_FINALIZER_STUCK: .*still billed.*down --resume.*Original error: Timeout waiting for resource EC2NodeClass\/karpenter to be deleted/su);
    const other = harness({ state: appliedState(clusterOutputs), destroyFails: new Error('Timeout waiting for resource Gateway/internal to be deleted') });
    await expect(other.deployment.destroy({ skipFinalBackup: true })).rejects.toThrow('Timeout waiting for resource Gateway/internal to be deleted');
  });

  test('with cert-manager, destroy retires its ACME challenges after the backup and before deleting anything', async () => {
    const { calls, deployment } = harness({ state: appliedState(clusterOutputs), issuesCertificates: true });
    await deployment.destroy({ skipFinalBackup: false });
    expect(calls).toEqual(['credentials example-profile', 'identity us-east-1', 'readState', 'backup platform-postgres/platform final-20261119083005 via https://example.eks.invalid', 'retire ACME via https://example.eks.invalid', 'destroy']);
    const skipped = harness({ state: appliedState(clusterOutputs), issuesCertificates: true });
    await skipped.deployment.destroy({ skipFinalBackup: true });
    expect(skipped.calls).toEqual(['credentials example-profile', 'identity us-east-1', 'readState', 'retire ACME via https://example.eks.invalid', 'destroy']);
    const failing = harness({ state: appliedState(clusterOutputs), issuesCertificates: true, acmeFails: true });
    await expect(failing.deployment.destroy({ skipFinalBackup: true })).rejects.toThrow(/^ACME_CHALLENGES_NOT_RETIRED/u);
    expect(failing.calls).not.toContain('destroy');
  });

  test('releasing an exited apply\'s lease is local: no account check, no cloud call', async () => {
    const { calls, deployment } = harness();
    expect(await deployment.releaseExitedLease()).toEqual({ status: 'free' });
    expect(calls).toEqual(['credentials example-profile', 'release lease']);
  });

  test('a failed final backup stops the destroy', async () => {
    const { calls, deployment } = harness({ state: appliedState(clusterOutputs), backupFails: true });
    await expect(deployment.destroy({ skipFinalBackup: false })).rejects.toThrow(/FINAL_BACKUP_FAILED/u);
    expect(calls).not.toContain('destroy');
  });

  test('--skip-final-backup destroys without a backup; no Postgres needs none; no recorded cluster has nothing to back up', async () => {
    const skipped = harness({ state: appliedState(clusterOutputs) });
    await skipped.deployment.destroy({ skipFinalBackup: true });
    expect(skipped.calls).toEqual(['credentials example-profile', 'identity us-east-1', 'destroy']);
    const none = harness({ withBackup: 'none', state: appliedState(clusterOutputs) });
    await none.deployment.destroy({ skipFinalBackup: false });
    expect(none.calls).toEqual(['credentials example-profile', 'identity us-east-1', 'destroy']);
    const absent = harness({});
    const reported: string[] = [];
    await absent.deployment.destroy({ skipFinalBackup: false, report: (line) => reported.push(line) });
    expect(absent.calls).toEqual(['credentials example-profile', 'identity us-east-1', 'readState', 'describe example-platform-cluster', 'destroy']);
    expect(reported).toEqual(['Final backup: no EKS cluster exists, so there is no Postgres to back up.']);
  });

  test('after a failed apply the state records no cluster, but a running cluster is still backed up first', async () => {
    const failed = harness({ liveCluster: { endpoint: 'https://live.eks.invalid', certificateAuthorityData: 'Y2E=' } });
    await failed.deployment.destroy({ skipFinalBackup: false });
    expect(failed.calls).toEqual(['credentials example-profile', 'identity us-east-1', 'readState', 'describe example-platform-cluster',
      'backup platform-postgres/platform final-20261119083005 via https://live.eks.invalid', 'destroy']);
  });

  test('Postgres without backups refuses a destroy unless the skip is stated', async () => {
    const unconfigured = harness({ withBackup: false, state: appliedState(clusterOutputs) });
    await expect(unconfigured.deployment.destroy({ skipFinalBackup: false })).rejects.toThrow(/^FINAL_BACKUP_UNAVAILABLE/u);
    expect(unconfigured.calls).toEqual(['credentials example-profile']);
    await unconfigured.deployment.destroy({ skipFinalBackup: true });
    expect(unconfigured.calls).toEqual(['credentials example-profile', 'identity us-east-1', 'destroy']);
  });

  test('a plan naming an unregistered in-cluster composition is refused before the lifecycle is created', () => {
    const compiled = compileApplicationAwsPlatformPlan(neutralInClusterPlatformSpec());
    const plan = { ...compiled, resources: compiled.resources.map((resource) => resource.id === 'incluster.flux'
      ? { ...resource, configuration: { ...resource.configuration, composition: 'not-registered' } }
      : resource) };
    let created = false;
    expect(() => createApplicationAwsPlatformDeployment(
      { plan, finalBackup: { kind: 'none' }, leaseRoot: '/nonexistent/lease', environment: {}, awsProfile: 'example-profile' },
      { lifecycle: () => { created = true; throw new Error('must not be created'); } },
    )).toThrow(/^PLATFORM_COMPOSITION_UNREGISTERED: .*incluster\.flux \(not-registered\)/u);
    expect(created).toBe(false);
  });
});

function fakeBackupApi(phases: readonly string[], options: { readonly createStatus?: number; readonly error?: string; readonly clusterStatus?: number } = {}) {
    const requests: { method: string; path: string; body?: unknown }[] = [];
    let polls = 0;
    const transport: ApplicationKubernetesApiTransport = async (request) => {
      requests.push(request);
      if (request.path.includes('/clusters/')) return { status: options.clusterStatus ?? 200, body: { status: { currentPrimary: 'platform-1' } } };
      if (request.method === 'POST') return { status: options.createStatus ?? 201, body: request.body };
      const phase = phases[Math.min(polls, phases.length - 1)];
      polls += 1;
      return { status: 200, body: { status: { phase, ...(phase === 'completed' ? { backupId, beginWal, endWal, destinationPath, serverName: 'platform-g1' } : {}), ...(options.error ? { error: options.error } : {}) } } };
    };
    return { requests, transport };
}
describe('the CloudNativePG final backup', () => {
  const request = {
    namespace: 'platform-postgres', cluster: 'platform', name: 'final-20261119083005', sleep: async () => undefined,
    destination: `${destinationPath}/platform-g1`,
    switchWal: async () => switchedWal,
    verifyArchive: async () => ({ ok: true as const }),
  };

  test('creates one Backup and waits for the closing WAL after CNPG reports completed', async () => {
    const api = fakeBackupApi(['', 'started', 'running', 'completed']);
    let archiveReads = 0;
    const result = await runApplicationCnpgFinalBackup({
      ...request, transport: api.transport,
      switchWal: async (primary) => { expect(primary).toBe('platform-1'); return switchedWal; },
      verifyArchive: async (input) => {
        expect(input).toEqual({ backupId, beginWal, endWal, switchedWal });
        archiveReads += 1;
        return archiveReads === 1 ? { ok: false, reason: `WAL segment ${endWal} is missing from the archive` } : { ok: true };
      },
    });
    expect(archiveReads).toBe(2);
    expect(result).toEqual({ name: 'final-20261119083005', phase: 'completed', backupId });
    expect(api.requests[0]).toEqual({ method: 'GET', path: '/apis/postgresql.cnpg.io/v1/namespaces/platform-postgres/clusters/platform' });
    expect(api.requests[1]).toEqual({
      method: 'POST',
      path: '/apis/postgresql.cnpg.io/v1/namespaces/platform-postgres/backups',
      body: {
        apiVersion: 'postgresql.cnpg.io/v1', kind: 'Backup',
        metadata: { name: 'final-20261119083005', namespace: 'platform-postgres', labels: { 'app.kubernetes.io/managed-by': 'archimancy' } },
        spec: { cluster: { name: 'platform' }, method: 'barmanObjectStore', target: 'primary' },
      },
    });
    expect(api.requests.slice(2, -1).map(({ method, path }) => `${method} ${path}`)).toEqual(Array(4).fill('GET /apis/postgresql.cnpg.io/v1/namespaces/platform-postgres/backups/final-20261119083005'));
    expect(api.requests.at(-1)).toEqual(api.requests[0]);
  });

  test('a completed backup with permanently missing WAL fails the destroy preflight', async () => {
    let clock = 0;
    await expect(runApplicationCnpgFinalBackup({
      ...request, transport: fakeBackupApi(['completed']).transport,
      timeoutMs: 10, pollIntervalMs: 5, now: () => clock, sleep: async (ms) => { clock += ms; },
      verifyArchive: async () => ({ ok: false, reason: `WAL segment ${endWal} is missing from the archive` }),
    })).rejects.toThrow(/^FINAL_BACKUP_WAL_TIMEOUT: .*Nothing was deleted\./u);
  });

  test('a cluster that is not installed has nothing to back up; an unreadable one stops the destroy', async () => {
    const absent = fakeBackupApi(['completed'], { clusterStatus: 404 });
    expect(await runApplicationCnpgFinalBackup({ ...request, transport: absent.transport })).toEqual({ name: 'final-20261119083005', phase: 'no-cluster' });
    expect(absent.requests.map(({ method }) => method)).toEqual(['GET']);
    await expect(runApplicationCnpgFinalBackup({ ...request, transport: fakeBackupApi(['completed'], { clusterStatus: 403 }).transport }))
      .rejects.toThrow(/^FINAL_BACKUP_FAILED: reading Postgres cluster platform-postgres\/platform returned HTTP 403/u);
  });

  test('a failed backup, a refused create and a timeout all throw', async () => {
    await expect(runApplicationCnpgFinalBackup({ ...request, transport: fakeBackupApi(['running', 'failed'], { error: 'no object store' }).transport }))
      .rejects.toThrow('FINAL_BACKUP_FAILED: Backup platform-postgres/final-20261119083005 failed: no object store. Nothing was deleted.');
    await expect(runApplicationCnpgFinalBackup({ ...request, transport: fakeBackupApi(['completed'], { createStatus: 403 }).transport }))
      .rejects.toThrow(/^FINAL_BACKUP_FAILED: creating Backup platform-postgres\/final-20261119083005 returned HTTP 403/u);
    let clock = 0;
    await expect(runApplicationCnpgFinalBackup({ ...request, transport: fakeBackupApi(['running']).transport, timeoutMs: 60_000, pollIntervalMs: 10_000, now: () => clock, sleep: async (ms) => { clock += ms; } }))
      .rejects.toThrow(/^FINAL_BACKUP_TIMEOUT: .*last phase running/u);
  });
});

describe('retiring cert-manager\'s ACME challenges before teardown', () => {
  function fakeApi(challengeCounts: readonly number[], options: { readonly certificates?: number | 'absent'; readonly deleteStatus?: number } = {}) {
    const requests: string[] = [];
    let polls = 0;
    const transport: ApplicationKubernetesApiTransport = async ({ method, path }) => {
      requests.push(`${method} ${path}`);
      if (path === '/apis/cert-manager.io/v1/certificates') {
        if (options.certificates === 'absent') return { status: 404, body: { message: 'the server could not find the requested resource' } };
        return { status: 200, body: { items: Array.from({ length: options.certificates ?? 1 }, (_, index) => ({ metadata: { namespace: 'platform-gateway', name: `wildcard-${index}` } })) } };
      }
      if (method === 'DELETE') return { status: options.deleteStatus ?? 200, body: {} };
      const count = challengeCounts[Math.min(polls, challengeCounts.length - 1)] ?? 0;
      polls += 1;
      return { status: 200, body: { items: Array.from({ length: count }, (_, index) => ({ metadata: { namespace: 'platform-gateway', name: `wildcard-${index}-challenge` }, status: { state: 'pending', reason: 'Waiting for DNS-01 propagation' } })) } };
    };
    return { requests, transport };
  }
  const options = { sleep: async () => undefined } as const;

  test('deletes each Certificate in the foreground and waits until cert-manager has retired every challenge', async () => {
    const api = fakeApi([2, 1, 0], { certificates: 2 });
    expect(await retireApplicationAcmeChallenges({ ...options, transport: api.transport })).toEqual({ certificates: 2 });
    expect(api.requests).toEqual([
      'GET /apis/cert-manager.io/v1/certificates',
      'DELETE /apis/cert-manager.io/v1/namespaces/platform-gateway/certificates/wildcard-0?propagationPolicy=Foreground',
      'DELETE /apis/cert-manager.io/v1/namespaces/platform-gateway/certificates/wildcard-1?propagationPolicy=Foreground',
      ...Array(3).fill('GET /apis/acme.cert-manager.io/v1/challenges'),
    ]);
  });

  test('without cert-manager there is nothing to retire', async () => {
    const api = fakeApi([0], { certificates: 'absent' });
    expect(await retireApplicationAcmeChallenges({ ...options, transport: api.transport })).toEqual({ certificates: 0 });
    expect(api.requests).toEqual(['GET /apis/cert-manager.io/v1/certificates']);
  });

  test('a challenge left at the timeout stops the teardown with its state; no finalizer is touched', async () => {
    let clock = 0;
    const api = fakeApi([1]);
    await expect(retireApplicationAcmeChallenges({ ...options, transport: api.transport, timeoutMs: 10, now: () => (clock += 6) }))
      .rejects.toThrow('ACME_CHALLENGES_NOT_RETIRED: cert-manager did not retire platform-gateway/wildcard-0-challenge (pending: Waiting for DNS-01 propagation) in time. Nothing else was deleted; cert-manager is still running.');
    expect(api.requests.every((request) => request.startsWith('GET ') || request.startsWith('DELETE /apis/cert-manager.io/v1/namespaces/'))).toBe(true);
    await expect(retireApplicationAcmeChallenges({ ...options, transport: fakeApi([0], { deleteStatus: 403 }).transport }))
      .rejects.toThrow(/^ACME_RETIREMENT_FAILED: deleting Certificate platform-gateway\/wildcard-0 returned HTTP 403/u);
  });
});
