// typecast-file-boundary: one minimal serialized graph fixture challenges only selected Secret-source traversal.

import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { ApplicationPlan } from '@archimancy/core';
import { createDevelopmentDaemon, type DevelopmentDaemon } from '@archimancy/dev/server';
import { expect, test, vi } from 'vitest';
import { localApplicationPlanErrors, localSelectedProviderSecretErrors, runLocalDevelopmentCommand } from '../src/local-development-command.js';
import { assertClaimedLiveTest } from '../../server/test/fixtures/claimed-live-test.js';

// Historical real-build/native fixtures are opt-in and require the injected
// current canonical claim before each child/native boundary. These checks
// prevent default test discovery from selecting a real compiler/API lifetime;
// they do not replace a focused run review, bounded supervisor or joined proof.
const live = test.skipIf(process.env.ARCHIMANCY_CLI_NATIVE_ADMISSION_LIVE !== '1');
async function assertAdmissionClaim(): Promise<void> {
  await assertClaimedLiveTest({ enabled: process.env.ARCHIMANCY_CLI_NATIVE_ADMISSION_LIVE,
    claimFile: process.env.ARCHIMANCY_CLI_NATIVE_ADMISSION_CLAIM_FILE,
    claimId: process.env.ARCHIMANCY_CLI_NATIVE_ADMISSION_CLAIM_ID,
    owner: process.env.ARCHIMANCY_CLI_NATIVE_ADMISSION_CLAIM_OWNER });
}


live('public selected local development refuses a canonical plan error before starting an empty supervisor', async () => {
  await assertAdmissionClaim();
  const cwd = process.cwd();
  const entrypoint = resolve(cwd, 'packages/compiler/test/fixtures/local-incompatible-aws-database-app.ts');
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-local-plan-admission-'));
  await assertAdmissionClaim();
  const built = spawnSync(process.env.BUN_EXECUTABLE ?? 'bun', [
    'run', 'archimancy', 'build', entrypoint, '--typekro', '--composition-name', 'composition',
    '--out-dir', outDir, '--profile', 'starter',
  ], { cwd, encoding: 'utf8', timeout: 120_000 });
  expect(built.status, built.stderr).toBe(0);
  const stdout: string[] = [];
  const stderr: string[] = [];
  try {
    await assertAdmissionClaim();
    const result = await runLocalDevelopmentCommand(entrypoint, {
      profile: 'starter', portal: false, outDir, compositionName: 'composition',
    }, { cwd, stdout: message => stdout.push(message), stderr: message => stderr.push(message) }, {
      async runBuild() { return 0; },
      supervisor: { driver: {
        async startContainer() { throw new Error('invalid-plan-must-not-start-container'); },
        async startProcess() { throw new Error('invalid-plan-must-not-start-process'); },
        async stop() {},
        async remove() {},
        async waitHealthy() {},
      } },
    });
    expect(result).toBe(1);
    expect(stderr.join('\n')).toContain('PLAN_PROVIDER_TARGET_INCOMPATIBLE');
    expect(stdout.join('\n')).not.toContain('Local application ready');
    const plan = JSON.parse(await readFile(join(outDir, 'application-plan.json'), 'utf8')) as ApplicationPlan;
    expect(plan.diagnostics.filter(diagnostic => diagnostic.severity === 'error')).toHaveLength(2);
    expect(plan.physical.nodes).toHaveLength(0);
    const sibling = { ...plan, diagnostics: [
      ...plan.diagnostics,
      { severity: 'error' as const, code: 'PLAN_SECRET_SOURCE_UNRESOLVED', message: 'Neutral missing provider Secret.', provenance: [] },
      { severity: 'warning' as const, code: 'PLAN_OPTIONAL_WARNING', message: 'Optional warning.', provenance: [] },
    ] };
    expect(localApplicationPlanErrors(sibling).map(diagnostic => diagnostic.code)).toEqual([
      'PLAN_PROVIDER_TARGET_INCOMPATIBLE', 'PLAN_PROVIDER_TARGET_INCOMPATIBLE', 'PLAN_SECRET_SOURCE_UNRESOLVED',
    ]);
    expect(localApplicationPlanErrors({ ...plan, diagnostics: sibling.diagnostics.filter(diagnostic =>
      diagnostic.severity === 'warning') })).toEqual([]);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 150_000);

live('public selected provider refuses unresolved required environment Secrets before supervision', async () => {
  await assertAdmissionClaim();
  const cwd = process.cwd();
  const entrypoint = resolve(cwd, 'packages/compiler/test/fixtures/local-unresolved-secret-app.ts');
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-unresolved-secret-admission-'));
  try {
    await assertAdmissionClaim();
    const run = spawnSync(process.env.BUN_EXECUTABLE ?? 'bun', [
      'run', 'archimancy', 'dev', entrypoint, '--profile', 'local', '--no-portal',
      '--composition-name', 'composition', '--out-dir', outDir,
    ], { cwd, encoding: 'utf8', timeout: 90_000, env: {
      ...process.env, C1499_UNSET_POSTGRES_USER: '', C1499_UNSET_POSTGRES_PASSWORD: '',
    } });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(1);
    expect(run.stdout + run.stderr).toContain('LOCAL_SECRET_SOURCE_UNRESOLVED');
    expect(run.stdout + run.stderr).not.toContain('Local application ready');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 100_000);

test('required environment Secret admission ignores inactive branches and admits present selected sources', () => {
  const provider = { id: 'provider.selected', kind: 'provider' as const, name: 'selected', stability: 'stable' as const,
    interface: 'TransactionalDatabase', implementation: 'postgres', config: {
      externalConnection: { password: { apiVersion: 'archimancy.configurationBinding/v1alpha1', kind: 'secret',
        source: 'environment', required: true, reference: 'SELECTED_PASSWORD' } },
      profile: { branches: [{ config: { password: { apiVersion: 'archimancy.configurationBinding/v1alpha1', kind: 'secret',
        source: 'environment', required: true, reference: 'INACTIVE_PASSWORD' } } }] },
    } };
  const unconsumed = { ...provider, id: 'provider.optional', config: { externalConnection: {
    password: { apiVersion: 'archimancy.configurationBinding/v1alpha1', kind: 'secret', source: 'environment',
      required: true, reference: 'OPTIONAL_PASSWORD' },
  } } };
  const graph = { nodes: [provider, unconsumed], providerRequirements: [{ id: 'required', required: true,
    provider: { nodeId: provider.id } }], providerBindings: [] };
  expect(localSelectedProviderSecretErrors(graph as unknown as Parameters<typeof localSelectedProviderSecretErrors>[0], {
    SELECTED_PASSWORD: 'present',
  })).toEqual([]);
});

live('real Builder stays failed and not-ready without provider start until bounded abort', async () => {
  await assertAdmissionClaim();
  const cwd = process.cwd();
  const entrypoint = resolve(cwd, 'packages/compiler/test/fixtures/local-incompatible-aws-database-app.ts');
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-failed-builder-'));
  let daemon: DevelopmentDaemon | undefined;
  const stderr: string[] = [];
  try {
    await assertAdmissionClaim();
    const built = spawnSync(process.env.BUN_EXECUTABLE ?? 'bun', [
      'run', 'archimancy', 'build', entrypoint, '--typekro', '--composition-name', 'composition',
      '--out-dir', outDir, '--profile', 'starter',
    ], { cwd, encoding: 'utf8', timeout: 120_000 });
    expect(built.status, built.stderr).toBe(0);
    await assertAdmissionClaim();
    const running = runLocalDevelopmentCommand(entrypoint, { profile: 'starter', portalPort: 0,
      outDir, compositionName: 'composition' }, {
      cwd, stdout() {}, stderr: message => stderr.push(message),
    }, {
      async runBuild() { return 0; },
      async createDaemon(options) { daemon = await createDevelopmentDaemon(options); return daemon; },
      supervisor: { driver: {
        async startContainer() { throw new Error('failed-builder-must-not-start-container'); },
        async startProcess() { throw new Error('failed-builder-must-not-start-process'); },
        async stop() {}, async remove() {}, async waitHealthy() {},
      } },
    });
    try {
      await vi.waitFor(() => expect(stderr.join('\n')).toContain('PLAN_PROVIDER_TARGET_INCOMPATIBLE'), { timeout: 10_000 });
      if (!daemon) throw new Error('Builder daemon was not created.');
      const response = await fetch(`${daemon.origin}/v1/state`, {
        headers: { authorization: `Bearer ${daemon.sessionToken}` },
      });
      expect(response.status).toBe(200);
      const state = await response.json();
      expect(state.application.state).toBe('failed');
      expect(state.runtime.state).not.toBe('ready');
      expect(stderr.join('\n')).not.toContain('failed-builder-must-not-start');
    } finally {
      process.emit('SIGINT');
      expect(await running).toBe(1);
    }
    if (daemon) await expect(fetch(`${daemon.origin}/v1/state`)).rejects.toThrow();
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 150_000);
