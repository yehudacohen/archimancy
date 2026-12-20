import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../src/cli.js';

const calls = vi.hoisted(() => ({
  discover: vi.fn(),
  deploy: vi.fn(),
  awsPlan: vi.fn(),
  awsDeploy: vi.fn(),
  spawn: vi.fn(() => { throw new Error('Family discovery must not compile operators.'); }),
}));
vi.mock('@archimancy/compiler', async original => ({
  ...await original<typeof import('@archimancy/compiler')>(),
  discoverApplicationGraphWithExports: calls.discover,
}));
vi.mock('node:child_process', async original => ({
  ...await original<typeof import('node:child_process')>(), spawn: () => calls.spawn(),
}));
vi.mock('../src/application-deployment-command.js', () => ({ runApplicationDeploy: calls.deploy }));
vi.mock('../src/application-target-plan-command.js', () => ({ runApplicationTargetPlan: calls.awsPlan }));
vi.mock('../src/application-aws-command.js', () => ({ runApplicationAwsDeploy: calls.awsDeploy }));

const directories: string[] = [];
const commands: readonly ('plan' | 'deploy')[] = ['plan', 'deploy'];
beforeEach(() => {
  vi.clearAllMocks();
  calls.deploy.mockResolvedValue(0);
  calls.awsPlan.mockResolvedValue(0);
  calls.awsDeploy.mockResolvedValue(0);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

function discovery(host?: 'aws' | 'kubernetes' | 'managed', families: readonly string[] = [], profile = 'developer', hostConfiguration: Record<string, unknown> = {}) {
  return { ok: true, value: { selectedImplementationPlan: {
    profile: { id: profile },
    bindings: host ? [{ capability: { interface: 'ApplicationHost@v1alpha1' }, implementation: 'host' }] : [],
    implementations: [
      ...(host ? [{ id: 'host', identity: { provider: { export: `ApplicationHost.${host}` } }, configuration: { kind: `${host}-application-host`, ...hostConfiguration } }] : []),
      ...families.map((deploymentFamily, index) => ({ id: `provider-${index}`, deploymentFamily })),
    ],
  } } };
}

async function invoke(command: 'plan' | 'deploy', extra: readonly string[] = []) {
  const cwd = await mkdtemp(join(tmpdir(), 'archimancy-profile-discovery-'));
  directories.push(cwd);
  await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'profile-discovery', archimancy: {
    entrypoint: 'application.ts', compositionName: 'application', instance: 'instance.yaml',
  } }));
  await writeFile(join(cwd, 'application.ts'), [
    "import { app, ApplicationHost, config } from '@archimancy/archimancy';",
    "const example = app('profile-discovery');",
    "example.profile('developer', profile => profile.provide(ApplicationHost, ApplicationHost.kubernetes({ namespace: config.env('PROFILE_DISCOVERY_VALUE') })));",
    'export const application = example.composition;',
  ].join('\n'));
  await writeFile(join(cwd, 'instance.yaml'), 'apiVersion: example.test/v1\nkind: Application\nmetadata:\n  name: example\nspec:\n  name: selected-instance\n');
  const output: string[] = [];
  const previous = process.cwd();
  process.chdir(cwd);
  try {
    const code = await runCli([command, '--profile', 'developer', '--context', 'explicit-context',
      '--skip-app-build', ...extra], { cwd, stdout: line => output.push(line), stderr: line => output.push(line) });
    return { cwd, code, output: output.join('\n') };
  } finally {
    process.chdir(previous);
  }
}

describe('CLI trusted profile discovery', () => {
  it.each(commands)('routes %s from the selected host without a preliminary compilation', async command => {
    calls.discover.mockResolvedValue(discovery('kubernetes'));
    vi.stubEnv('PROFILE_DISCOVERY_VALUE', 'explicit-configuration');
    const result = await invoke(command, ['--connection-bindings', 'connections.json']);
    expect(result.code).toBe(0);
    expect(calls.spawn).not.toHaveBeenCalled();
    expect(calls.discover).toHaveBeenCalledOnce();
    const [entrypoint, composition, options] = calls.discover.mock.calls[0] ?? [];
    expect(entrypoint).toBe(join(result.cwd, 'application.ts'));
    expect(composition).toBe('application');
    expect(options?.profile).toBe('developer');
    expect(options?.isolation).toBe('worker');
    expect(options?.installationSpec).toEqual({ name: 'selected-instance' });
    expect(Object.getPrototypeOf(options?.configuration) === Object.prototype).toBe(true);
    vi.stubEnv('PROFILE_DISCOVERY_VALUE', 'changed-after-discovery');
    expect(options?.configuration?.PROFILE_DISCOVERY_VALUE).toBe('explicit-configuration');
    expect(calls.deploy).toHaveBeenCalledOnce();
    expect(calls.deploy.mock.calls[0]?.[1]).toMatchObject({
      profile: 'developer', context: 'explicit-context', connectionBindings: 'connections.json',
      instance: 'instance.yaml', ...(command === 'plan' ? { planOnly: true } : {}),
    });
    expect(typeof calls.deploy.mock.calls[0]?.[3].runBuild).toBe('function');
    expect(calls.awsPlan).not.toHaveBeenCalled();
    expect(calls.awsDeploy).not.toHaveBeenCalled();
  });

  it.each(commands)('routes AWS %s through the existing selected lifecycle', async command => {
    calls.discover.mockResolvedValue(discovery('aws'));
    const result = await invoke(command, ['--environment', 'development', '--region', 'us-east-1', '--account-id', '123456789012']);
    expect(result.code).toBe(0);
    expect(calls.spawn).not.toHaveBeenCalled();
    expect(command === 'plan' ? calls.awsPlan : calls.awsDeploy).toHaveBeenCalledOnce();
    expect(calls.deploy).not.toHaveBeenCalled();
  });

  it('routes a headless profile from its sole concrete family without inventing a host', async () => {
    calls.discover.mockResolvedValue(discovery(undefined, ['kubernetes', 'kubernetes']));
    expect((await invoke('plan')).code).toBe(0);
    expect(calls.deploy).toHaveBeenCalledOnce();
  });

  it('retains selected-host precedence for a mixed-provider profile', async () => {
    calls.discover.mockResolvedValue(discovery('kubernetes', ['aws', 'kubernetes']));
    expect((await invoke('plan')).code).toBe(0);
    expect(calls.deploy).toHaveBeenCalledOnce();
  });

  it('does not invent a host or family for the existing authored headless fixture', async () => {
    const compiler = await vi.importActual<typeof import('@archimancy/compiler')>('@archimancy/compiler');
    calls.discover.mockImplementation(compiler.discoverApplicationGraphWithExports);
    const result = await invoke('plan', [
      resolve('packages/compiler/test/fixtures/v09-profile-selected-celld-app.ts'),
      '--profile', 'starter', '--composition-name', 'profileSelectedCelldProof',
    ]);
    expect(result.code).toBe(1);
    expect(result.output).toContain('PROFILE_DEPLOYMENT_CONNECTION_AMBIGUOUS');
    expect(calls.deploy).not.toHaveBeenCalled();
    expect(calls.spawn).not.toHaveBeenCalled();
  }, 120_000);

  it.each([true, false])('materializes required authored host configuration through the real worker (supplied=%s)', async supplied => {
    const compiler = await vi.importActual<typeof import('@archimancy/compiler')>('@archimancy/compiler');
    calls.discover.mockImplementation(compiler.discoverApplicationGraphWithExports);
    vi.stubEnv('PROFILE_DISCOVERY_VALUE', supplied ? 'configured-namespace' : undefined);
    const result = await invoke('plan');
    expect(result.code, result.output).toBe(supplied ? 0 : 1);
    if (supplied) expect(calls.deploy).toHaveBeenCalledOnce();
    else {
      expect(result.output).toContain('Required application configuration PROFILE_DISCOVERY_VALUE is not set');
      expect(calls.deploy).not.toHaveBeenCalled();
    }
    expect(calls.spawn).not.toHaveBeenCalled();
  }, 120_000);

  it('routes deploy --plan-only with the real discovery worker and a plain configuration snapshot', async () => {
    const compiler = await vi.importActual<typeof import('@archimancy/compiler')>('@archimancy/compiler');
    calls.discover.mockImplementation(compiler.discoverApplicationGraphWithExports);
    vi.stubEnv('PROFILE_DISCOVERY_VALUE', 'configured-namespace');
    const result = await invoke('deploy', ['--plan-only']);
    expect(result.code, result.output).toBe(0);
    expect(calls.deploy).toHaveBeenCalledOnce();
    expect(calls.deploy.mock.calls[0]?.[1]).toMatchObject({ profile: 'developer', planOnly: true });
    expect(calls.spawn).not.toHaveBeenCalled();
    expect(result.output).not.toContain('configured-namespace');
  }, 120_000);

  it('preserves the missing-profile diagnostic from trusted discovery', async () => {
    calls.discover.mockResolvedValue({ ok: false, error: {
      message: 'Application example has no assembly profile developer. Available profiles: starter.',
    } });
    const result = await invoke('plan');
    expect(result.code).toBe(1);
    expect(result.output).toContain('PROFILE_NOT_SELECTED');
    expect(result.output).toContain('Available profiles: starter.');
    expect(calls.deploy).not.toHaveBeenCalled();
  });

  it.each(['plan', 'deploy'] as const)('points a Local profile to archimancy dev instead of reporting an ambiguous family (%s)', async command => {
    calls.discover.mockResolvedValue(discovery('managed'));
    const result = await invoke(command);
    expect(result.code).toBe(1);
    expect(result.output).toContain('PROFILE_DEPLOYMENT_TARGET_LOCAL');
    expect(result.output).toContain('archimancy dev --profile developer');
    expect(calls.deploy).not.toHaveBeenCalled();
    expect(calls.awsPlan).not.toHaveBeenCalled();
  });

  it('routes a managed-host profile with an AWS implementation family to AWS, not to the Local runtime', async () => {
    calls.discover.mockResolvedValue(discovery('managed', ['aws']));
    const result = await invoke('plan', ['--environment', 'development', '--region', 'us-east-1', '--account-id', '123456789012']);
    expect(result.output).not.toContain('PROFILE_DEPLOYMENT_TARGET_LOCAL');
    expect(result.code).toBe(0);
    expect(calls.awsPlan).toHaveBeenCalledOnce();
  });

  it('does not send a managed host in a cluster namespace to the Local runtime', async () => {
    // The AWS EKS runtime selects ApplicationHost.managed with a namespace on the shared platform.
    calls.discover.mockResolvedValue(discovery('managed', [], 'production', { name: 'support-inbox-app', namespace: 'support-inbox-production' }));
    const result = await invoke('plan', ['--profile', 'production']);
    expect(result.code).toBe(1);
    expect(result.output).not.toContain('PROFILE_DEPLOYMENT_TARGET_LOCAL');
    expect(result.output).not.toContain('archimancy dev');
    expect(result.output).toContain('PROFILE_DEPLOYMENT_PRODUCT_DEFINITION_REQUIRED');
    expect(calls.deploy).not.toHaveBeenCalled();
    expect(calls.awsPlan).not.toHaveBeenCalled();
  });

  it.each([{ families: [] }, { families: ['aws', 'kubernetes'] }])('rejects a hostless ambiguous family before lifecycle dispatch ($families)', async ({ families }) => {
    calls.discover.mockResolvedValue(discovery(undefined, families));
    const result = await invoke('plan');
    expect(result.code).toBe(1);
    expect(result.output).toContain('PROFILE_DEPLOYMENT_CONNECTION_AMBIGUOUS');
    expect(calls.deploy).not.toHaveBeenCalled();
    expect(calls.awsPlan).not.toHaveBeenCalled();
  });

  it.each([
    { ok: false, error: { message: 'Required application configuration REGISTRY_HOST is not set.' } },
    { ok: false, error: { message: 'Isolated application discovery exceeded 120000ms.' } },
    { ok: true, value: {} },
    discovery('kubernetes', [], 'another-profile'),
  ])('fails closed on failed or mismatched trusted discovery', async result => {
    calls.discover.mockResolvedValue(result);
    expect((await invoke('deploy')).code).toBe(1);
    expect(calls.deploy).not.toHaveBeenCalled();
    expect(calls.awsDeploy).not.toHaveBeenCalled();
    expect(calls.spawn).not.toHaveBeenCalled();
  });
});
