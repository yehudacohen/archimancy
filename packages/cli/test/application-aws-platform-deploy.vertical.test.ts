import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { compileApplicationAwsPlatformPlan } from '../../deployment-compiler/src/aws-platform-plan.js';
import { neutralInClusterPlatformSpec } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import {
  type ApplicationAwsPlatformAccessRunner,
  type ApplicationAwsPlatformApplyRuntime,
  runApplicationAwsPlatformAccess,
  runApplicationAwsPlatformDeploy,
  runApplicationAwsPlatformDestroy,
  runApplicationAwsPlatformPostgresBackups,
  runApplicationAwsPlatformReleaseLease,
  runApplicationAwsPlatformStatus,
} from '../src/application-aws-platform-command.js';
import { runCli } from '../src/cli.js';

// The only way into the cloud apply path. Every refusal must happen before it is reached.
// typecast: the recorded options are compared with matchers only.
const cloudEntry = vi.hoisted(() => ({ calls: 0, options: [] as unknown[] }));
vi.mock('@archimancy/deployment-alchemy', async (original) => ({
  ...await original<typeof import('@archimancy/deployment-alchemy')>(),
  createApplicationAwsPlatformDeployment: (options: unknown) => {
    cloudEntry.calls += 1;
    cloudEntry.options.push(options);
    throw new Error('the cloud apply path must not be reached');
  },
}));
beforeEach(() => { cloudEntry.calls = 0; cloudEntry.options = []; });

const spec = neutralInClusterPlatformSpec();
// The same platform with Postgres backups, as a second profile.
const backedUp = { ...spec, inCluster: spec.inCluster && { ...spec.inCluster, postgres: {
  chartVersion: '0.29.2', imageName: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie', awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1', storageSize: '20Gi',
  backup: { bucket: 'backups', schedule: '0 0 3 * * *', retention: '30d', generation: 1 },
} } };
let project: string;

beforeAll(async () => {
  project = await mkdtemp(join(tmpdir(), 'archimancy-platform-deploy-'));
  await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'neutral-platform', type: 'module', archimancy: { platform: 'platform.mjs' } }));
  await writeFile(join(project, 'platform.mjs'), `export default ${JSON.stringify({ apiVersion: 'archimancy.awsPlatformDefinition/v1alpha1', profiles: { 'aws-platform': spec, 'with-backups': backedUp, approved: { ...backedUp, approvedFirstApply: true, awsProfile: 'example-profile' }, 'approved-no-profile': { ...backedUp, approvedFirstApply: true } } })};\n`);
});
afterAll(async () => {
  await rm(project, { recursive: true, force: true });
});

async function deploy(...args: string[]) {
  return run('deploy', ...args);
}

async function run(command: string, ...args: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let code: number;
  try {
    code = await runCli([command, ...args], { cwd: project, stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) });
  } catch (error) {
    code = -1;
    stderr.push(error instanceof Error ? error.message : String(error));
  }
  return { code, stdout: stdout.join(''), stderr: stderr.join('\n') };
}

describe('archimancy deploy --profile for a platform application', () => {
  it('plan-only prints every resource by tier, the protected names and the cost, and applies nothing', async () => {
    const result = await deploy('--profile', 'aws-platform', '--plan-only');
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    const plan = compileApplicationAwsPlatformPlan(spec);
    const retained = plan.resources.filter(({ lifecycle }) => lifecycle.tier === 'retained');
    const disposable = plan.resources.filter(({ lifecycle }) => lifecycle.tier === 'disposable');
    expect(result.stdout).toContain('Plan only: nothing was applied and no cloud API was called.');
    expect(result.stdout).toContain(`Retained tier (kept on destroy): ${retained.length} resources`);
    expect(result.stdout).toContain(`Disposable tier (deleted on destroy): ${disposable.length} resources`);
    // Every plan resource is listed once.
    for (const { id } of plan.resources) expect(result.stdout.split('\n').filter((line) => line.includes(`  ${id}  `) || line.trimEnd().endsWith(`  ${id}`))).toHaveLength(1);
    expect(result.stdout).toContain('Protected DNS names (no resource or IAM statement may write them): example.test');
    expect(result.stdout).toMatch(/EKS control plane\s+\$73\s+\$17\.33\s+\$0/u);
    expect(result.stdout).toMatch(/Total, platform only\s+\$\d+/u);
  });

  it('refuses to apply without --plan-only, an unknown profile, and the legacy target selector', async () => {
    const apply = await deploy('--profile', 'aws-platform');
    expect(apply.code).toBe(2);
    expect(apply.stderr).toContain('PLATFORM_APPLY_NOT_ENABLED: deploy is not enabled for profile aws-platform.');
    expect(apply.stdout).toContain('Plan only: nothing was applied and no cloud API was called.');
    expect(cloudEntry.calls).toBe(0);
    const unknown = await deploy('--profile', 'staging-account', '--plan-only');
    expect(unknown.stderr).toContain('PROFILE_NOT_SELECTED: the platform definition has no profile staging-account (profiles: approved, approved-no-profile, aws-platform, with-backups).');
    const legacy = await deploy('--target', 'aws', '--plan-only');
    expect(legacy.stderr).toContain('LEGACY_TARGET_SELECTOR_FORBIDDEN');
  });
});

describe('archimancy destroy and status --profile for a platform application', () => {
  it('destroy --plan-only lists what it deletes and keeps, and deletes nothing', async () => {
    const result = await run('destroy', '--profile', 'aws-platform', '--plan-only');
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    const plan = compileApplicationAwsPlatformPlan(spec);
    const count = (tier: 'retained' | 'disposable') => plan.resources.filter(({ lifecycle }) => lifecycle.tier === tier).length;
    expect(result.stdout).toContain('Destroy plan only: nothing was deleted and no cloud API was called.');
    expect(result.stdout).toContain(`Deleted (disposable tier): ${count('disposable')} resources`);
    expect(result.stdout).toContain(`Kept (retained tier; deleting it is a separate approval): ${count('retained')} resources`);
    for (const { id } of plan.resources) expect(result.stdout.split('\n').filter((line) => line.includes(`  ${id}  `) || line.trimEnd().endsWith(`  ${id}`))).toHaveLength(1);
  });

  it('destroy names the kept Postgres backups and the recreate settings', async () => {
    const result = await run('destroy', '--profile', 'with-backups', '--plan-only');
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Postgres: WAL and base backups are in s3://example-platform-backups-123456789012/postgres/platform/platform-g1, which is kept.');
    expect(result.stdout).toContain('Run archimancy postgres-backups to select a verified source.');
    const deploy = await run('deploy', '--profile', 'with-backups', '--plan-only');
    expect(deploy.stdout).toMatch(/Postgres backups in the backups bucket, 30d retention \(about 35 GB[^)]*\)\s+\$0\.85\s+\$0\.82\s+\$0\.81/u);
  });

  it('destroy without --plan-only and status refuse before any cloud call; the legacy target selector is refused', async () => {
    const destroy = await run('destroy', '--profile', 'aws-platform');
    expect(destroy.code).toBe(2);
    expect(destroy.stderr).toContain('PLATFORM_APPLY_NOT_ENABLED');
    const status = await run('status', '--profile', 'aws-platform');
    expect(status.code).toBe(2);
    expect(status.stdout).toMatch(/declares \d+ retained and \d+ disposable resources in account 123456789012, region us-east-1/u);
    expect(status.stderr).toContain('PLATFORM_APPLY_NOT_ENABLED');
    expect(cloudEntry.calls).toBe(0);
    for (const command of ['destroy', 'status']) {
      const legacy = await run(command, '--target', 'aws', '--environment', 'platform');
      expect(legacy.stderr).toContain('LEGACY_TARGET_SELECTOR_FORBIDDEN');
      const missing = await run(command);
      expect(missing.stderr).toContain(`PROFILE_NOT_SELECTED: archimancy ${command} requires --profile`);
    }
  });
});

describe('the platform apply path behind the profile', () => {
  const failIfCalled: ApplicationAwsPlatformApplyRuntime = async () => { throw new Error('the apply runtime must not be loaded'); };
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { cwd: project, stdout: (line: string) => out.push(line), stderr: (line: string) => err.push(line) } };
  };
  const module = () => join(project, 'platform.mjs');

  it('refuses deploy, destroy and status without approvedFirstApply, before loading the apply runtime', async () => {
    for (const [name, run] of [
      ['deploy', (target: ReturnType<typeof io>) => runApplicationAwsPlatformDeploy({ module: module(), profile: 'with-backups', planOnly: false }, target.io, { applyRuntime: failIfCalled })],
      ['destroy', (target: ReturnType<typeof io>) => runApplicationAwsPlatformDestroy({ module: module(), profile: 'with-backups', planOnly: false, skipFinalBackup: false }, target.io, { applyRuntime: failIfCalled })],
      ['status', (target: ReturnType<typeof io>) => runApplicationAwsPlatformStatus({ module: module(), profile: 'with-backups' }, target.io, { applyRuntime: failIfCalled })],
      ['postgres-backups', (target: ReturnType<typeof io>) => runApplicationAwsPlatformPostgresBackups({ module: module(), profile: 'with-backups' }, target.io, { applyRuntime: failIfCalled })],
    ] as const) {
      const target = io();
      expect(await run(target)).toBe(2);
      expect(target.err.join('\n')).toMatch(new RegExp(`^PLATFORM_APPLY_NOT_ENABLED: ${name}.* is not enabled for profile with-backups\\..*no cloud API was called\\.$`, 'u'));
    }
  });

  it('an approved profile without awsProfile is refused before the cloud module loads', async () => {
    const target = io();
    await expect(runApplicationAwsPlatformDeploy({ module: module(), profile: 'approved-no-profile', planOnly: false }, target.io, { environment: {} })).rejects.toThrow(/^PLATFORM_AWS_PROFILE_MISSING: profile approved-no-profile sets no awsProfile/u);
    expect(cloudEntry.calls).toBe(0);
  });

  it('an approved profile hands its AWS CLI profile to the apply path', async () => {
    const target = io();
    await expect(runApplicationAwsPlatformDeploy({ module: module(), profile: 'approved', planOnly: false }, target.io, { environment: {} })).rejects.toThrow('the cloud apply path must not be reached');
    expect(cloudEntry.options).toEqual([expect.objectContaining({ awsProfile: 'example-profile', leaseRoot: join(project, '.archimancy', 'platform', 'approved') })]);
  }, 30_000); // The first approved run loads the whole Alchemy target cold: about 4 s alone, more under parallel workers.

  it('an approved profile applies, destroys after the final backup step and reads status through the runtime', async () => {
    const calls: string[] = [];
    const state = { bucket: 'example-platform-alchemy-state-123456789012-us-east-1-an', prefix: 'archimancy' };
    const runtime: ApplicationAwsPlatformApplyRuntime = async ({ profile, projectDirectory }) => {
      calls.push(`open ${profile} in ${projectDirectory === project ? 'project' : projectDirectory}`);
      return {
        state,
        apply: async () => { calls.push('apply'); return { planDigest: 'sha256:abc', status: 'ready', ownership: 'alchemy-native', ready: true, resources: {}, directOutputs: {} }; },
        postgresBackups: async (generation, report) => {
          expect(generation).toBe(1);
          report?.('Skipping an incomplete backup.');
          return { generations: [1, 2], newest: { generation: 1, backupId: '20261119T083010' } };
        },
        destroy: async ({ skipFinalBackup, report }) => { calls.push(`destroy skipFinalBackup=${skipFinalBackup}`); report?.('Final backup final-1 completed.'); return {}; },
        status: async () => { calls.push('status'); return undefined; },
        releaseExitedLease: async () => { calls.push('release lease'); return { status: 'free' }; },
      };
    };
    const deploy = io();
    expect(await runApplicationAwsPlatformDeploy({ module: module(), profile: 'approved', planOnly: false }, deploy.io, { applyRuntime: runtime })).toBe(0);
    expect(deploy.out.join('')).toContain('Applying this plan through Alchemy.');
    expect(deploy.out.join('')).toContain('Apply: approved (approvedFirstApply: true in profile approved).');
    expect(deploy.out.join('')).toContain(`Applied plan sha256:abc with state in s3://${state.bucket}/archimancy.`);
    const destroy = io();
    expect(await runApplicationAwsPlatformDestroy({ module: module(), profile: 'approved', planOnly: false, skipFinalBackup: false }, destroy.io, { applyRuntime: runtime })).toBe(0);
    expect(destroy.out.join('')).toContain('Step 1, final backup: an on-demand backup of Postgres platform-postgres/platform');
    expect(destroy.out.join('')).toContain('Final backup final-1 completed.');
    const skip = io();
    expect(await runApplicationAwsPlatformDestroy({ module: module(), profile: 'approved', planOnly: false, skipFinalBackup: true }, skip.io, { applyRuntime: runtime })).toBe(0);
    const status = io();
    expect(await runApplicationAwsPlatformStatus({ module: module(), profile: 'approved' }, status.io, { applyRuntime: runtime })).toBe(3);
    expect(status.out.join('')).toContain('Not current: the platform is not applied');
    const catalog = io();
    expect(await runApplicationAwsPlatformPostgresBackups({ module: module(), profile: 'approved', generation: 1 }, catalog.io, { applyRuntime: runtime })).toBe(0);
    expect(JSON.parse(catalog.out.join(''))).toEqual({ generations: [1, 2], newest: { generation: 1, backupId: '20261119T083010' } });
    expect(catalog.err).toEqual(['Skipping an incomplete backup.']);
    expect(calls).toEqual([
      'open approved in project', 'apply',
      'open approved in project', 'destroy skipFinalBackup=false',
      'open approved in project', 'destroy skipFinalBackup=true',
      'open approved in project', 'status', 'open approved in project',
    ]);
  });

  it('release-lease releases an exited apply\'s lease through the runtime and reports the holder', async () => {
    const runtime: ApplicationAwsPlatformApplyRuntime = async () => ({
      state: { bucket: 'unused', prefix: 'archimancy' },
      apply: async () => { throw new Error('not applied'); },
      postgresBackups: async () => { throw new Error('not read'); },
      destroy: async () => { throw new Error('not destroyed'); },
      status: async () => { throw new Error('not read'); },
      releaseExitedLease: async () => ({ status: 'released', owner: 'pid-4242', holder: { host: 'build-host', pid: 4242 }, acquiredAt: '2026-11-20T09:51:13.561Z', record: '/project/.archimancy/leases/stack.releases.jsonl' }),
    });
    const released = io();
    expect(await runApplicationAwsPlatformReleaseLease({ module: module(), profile: 'approved' }, released.io, { applyRuntime: runtime })).toBe(0);
    expect(released.out.join('')).toBe('Released the deployment lease held by pid-4242 (process 4242 on build-host, since 2026-11-20T09:51:13.561Z), which is no longer running. Recorded in /project/.archimancy/leases/stack.releases.jsonl.\n');
    const unapproved = io();
    expect(await runApplicationAwsPlatformReleaseLease({ module: module(), profile: 'with-backups' }, unapproved.io, { applyRuntime: failIfCalled })).toBe(2);
  });

  it('plan-only names the state bucket and the approval, and destroy --plan-only shows the final backup step', async () => {
    const deploy = await run('deploy', '--profile', 'with-backups', '--plan-only');
    expect(deploy.stdout).toContain('Alchemy state: s3://example-platform-alchemy-state-123456789012-us-east-1-an/archimancy (created by the first apply, outside this plan; kept on destroy).');
    expect(deploy.stdout).toContain('  s3/bucket  retained.bucket.backups  (example-platform-backups-123456789012; noncurrent versions expire after 30 days)');
    expect(deploy.stdout.split('\n')[0]).toBe('Platform example-platform, profile with-backups: account 123456789012, region us-east-1, no AWS CLI profile (an apply refuses until awsProfile is set).');
    expect(deploy.stdout).toContain("Apply: not approved. After approving this output, set approvedFirstApply: true in profile with-backups's spec, then run deploy without --plan-only.");
    const destroy = await run('destroy', '--profile', 'with-backups', '--plan-only');
    expect(destroy.code).toBe(0);
    const lines = destroy.stdout.split('\n');
    expect(lines[3]).toBe('Step 1, final backup: an on-demand backup of Postgres platform-postgres/platform to s3://example-platform-backups-123456789012/postgres/platform/platform-g1. Destroy waits for completion and verifies the WAL archive after a switch. --skip-final-backup skips it.');
    expect(lines[4]).toBe('Step 2, delete the disposable tier; keep the retained tier.');
    const skipped = await run('destroy', '--profile', 'with-backups', '--plan-only', '--skip-final-backup');
    expect(skipped.stdout).toContain('Step 1, final backup: skipped (--skip-final-backup). Writes after the last archived WAL segment are lost.');
    const none = await run('destroy', '--profile', 'aws-platform', '--plan-only');
    expect(none.stdout).toContain('Step 1, final backup: none (no Postgres on this platform).');
    expect(cloudEntry.calls).toBe(0);
  });
});

describe('archimancy access --profile for a platform application', () => {
  it('port-forwards the internal Gateway through an IAM-authenticated kubeconfig and prints the hosts line, editing nothing', async () => {
    const commands: { readonly command: readonly string[]; readonly capture: boolean }[] = [];
    const run: ApplicationAwsPlatformAccessRunner = async (command, { capture }) => {
      commands.push({ command, capture });
      return { status: 0, stdout: command.includes('get') ? 'envoy-platform-gateway-internal-1a2b3c4d' : '', stderr: '' };
    };
    const stdout: string[] = [];
    const io = { cwd: project, stdout: (line: string) => stdout.push(line), stderr: (line: string) => stdout.push(line) };
    const code = await runApplicationAwsPlatformAccess({ module: join(project, 'platform.mjs'), profile: 'approved', products: ['alpha', 'beta'] }, io, { run });
    expect(code).toBe(0);
    const printed = stdout.join('');
    expect(printed).toContain('127.0.0.1 alpha.staging.example.test beta.staging.example.test');
    expect(printed).toContain('https://alpha.staging.example.test:8443/');
    expect(printed).toContain('does not edit it');
    const kubeconfig = commands[0]?.command[commands[0].command.indexOf('--kubeconfig') + 1];
    expect(commands.map(({ command }) => command)).toEqual([
      ['aws', 'eks', 'update-kubeconfig', '--name', 'example-platform-cluster', '--kubeconfig', kubeconfig, '--profile', 'example-profile', '--region', 'us-east-1'],
      ['kubectl', '--kubeconfig', kubeconfig, '--namespace', 'platform-gateway', 'get', 'service',
        '--selector', 'gateway.envoyproxy.io/owning-gateway-namespace=platform-gateway,gateway.envoyproxy.io/owning-gateway-name=internal',
        '--output', 'jsonpath={.items[0].metadata.name}'],
      ['kubectl', '--kubeconfig', kubeconfig, '--namespace', 'platform-gateway', 'port-forward', 'service/envoy-platform-gateway-internal-1a2b3c4d', '8443:443'],
    ]);
    // Only the port-forward shares the terminal; the temporary kubeconfig is gone afterwards.
    expect(commands.map(({ capture }) => capture)).toEqual([true, true, false]);
    await expect(access(String(kubeconfig))).rejects.toThrow();
  });

  it('refuses a public environment, an unapproved profile, and a missing Gateway service', async () => {
    const run: ApplicationAwsPlatformAccessRunner = async () => ({ status: 0, stdout: '', stderr: '' });
    const errors: string[] = [];
    const io = { cwd: project, stdout: () => undefined, stderr: (line: string) => errors.push(line) };
    await expect(runApplicationAwsPlatformAccess({ module: join(project, 'platform.mjs'), profile: 'approved', environment: 'prod', products: ['alpha'] }, io, { run }))
      .rejects.toThrow(/PLATFORM_ACCESS_NOT_INTERNAL/u);
    expect(await runApplicationAwsPlatformAccess({ module: join(project, 'platform.mjs'), profile: 'aws-platform', products: ['alpha'] }, io, { run })).toBe(2);
    expect(errors.join('\n')).toMatch(/PLATFORM_APPLY_NOT_ENABLED/u);
    await expect(runApplicationAwsPlatformAccess({ module: join(project, 'platform.mjs'), profile: 'approved', products: ['alpha'] }, io, { run }))
      .rejects.toThrow(/PLATFORM_ACCESS_NO_GATEWAY/u);
    // The local port must be unprivileged.
    await expect(runApplicationAwsPlatformAccess({ module: join(project, 'platform.mjs'), profile: 'approved', products: ['alpha'], localPort: 443 }, io, { run }))
      .rejects.toThrow(/unprivileged port/u);
  });
});
