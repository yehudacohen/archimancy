import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCompilerOutputRun } from '@archimancy/compiler';
import {
  type ApplicationDeploymentGraph,
  applicationRuntimeAccessPlanDigest,
} from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { runApplicationDeploy } from '../src/application-deployment-command.js';
import { recordApplicationPlanEvidence } from '../src/application-deployment-evidence.js';
import { resolveDeployCommand } from '../src/cli-implementation.js';

it('retains the compiled Kubernetes composition consumed by the next plan phase', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'archimancy-retained-plan-'));
  try {
    let outputRetention: string | undefined;
    await expect(runApplicationDeploy('src/application.ts', {
      context: 'fixture',
      outDir: '.archimancy/plan',
      skipAppBuild: true,
      planOnly: true,
    }, {
      cwd,
      stdout() {},
      stderr() {},
    }, {
      async runChild() { throw new Error('Plan compilation must not build the application package'); },
      async runBuild(_entrypoint, options) {
        outputRetention = options.outputRetention;
        return 1;
      },
    })).rejects.toThrow('composition-compile');
    expect(outputRetention).toBe('retained');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it('isolates each default plan from failed retained output without changing the deployed root', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'archimancy-retained-plan-runs-'));
  try {
    await writeFile(join(cwd, 'package.json'), '{"name":"retained-plan-fixture","private":true}\n');
    const deployedRoot = join(cwd, '.archimancy/deploy');
    await mkdir(deployedRoot, { recursive: true });
    await writeFile(join(deployedRoot, 'prior.txt'), 'retained source');
    const outputs: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(runApplicationDeploy('src/application.ts', {
        context: 'fixture', priorOutDir: '.archimancy/deploy', skipAppBuild: true, planOnly: true,
      }, { cwd, stdout() {}, stderr() {} }, {
        async runChild() { throw new Error('Plan compilation must not build the application package'); },
        async runBuild(_entrypoint, options) {
          if (!options.outDir) throw new Error('Expected a retained output run');
          outputs.push(options.outDir);
          if (attempt === 0) await writeFile(join(options.outDir, 'stale.bin'), 'partial failure');
          else await expect(access(join(options.outDir, 'stale.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
          return 1;
        },
      })).rejects.toThrow('composition-compile');
    }
    expect(outputs).toHaveLength(2);
    expect(outputs[0]).not.toBe(outputs[1]);
    for (const path of outputs) {
      expect(path).toContain(join(cwd, '.archimancy/plan-runs'));
      expect(JSON.parse(await readFile(join(path, '.archimancy-output-lock.json'), 'utf8'))).toMatchObject({ path, retention: 'retained' });
    }
    expect(await readFile(join(deployedRoot, 'prior.txt'), 'utf8')).toBe('retained source');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it('keeps a configured deployed output as migration input while default plans get fresh output', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'archimancy-configured-plan-'));
  try {
    await writeFile(join(cwd, 'package.json'), JSON.stringify({
      name: 'configured-plan-fixture', private: true,
      archimancy: { entrypoint: 'src/application.ts', outDir: '.archimancy/deploy' },
    }));
    const selected = await resolveDeployCommand(undefined, {
      context: 'fixture', planOnly: true,
    }, { cwd, stdout() {}, stderr() {} });
    expect(selected.options.outDir).toBeUndefined();
    expect(selected.options.priorOutDir).toBe('.archimancy/deploy');
    const explicit = await resolveDeployCommand(undefined, {
      context: 'fixture', planOnly: true, outDir: '.archimancy/requested',
    }, { cwd, stdout() {}, stderr() {} });
    expect(explicit.options.outDir).toBe('.archimancy/requested');
    expect(explicit.options.priorOutDir).toBe('.archimancy/requested');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it('writes successful plan evidence inside an absolute owned output run', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'archimancy-plan-evidence-'));
  try {
    const run = await createCompilerOutputRun({ root: join(cwd, '.archimancy/plan-runs'), retention: 'retained' });
    const sourceGraphDigest: `sha256:${string}` = 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const runtimeAccess = {
      apiVersion: 'archimancy.runtimeAccessPlan/v1alpha1' as const,
      application: 'fixture', target: 'kubernetes' as const, sourceGraphDigest,
      executions: [], workloads: [], diagnostics: [],
    };
    const graph: ApplicationDeploymentGraph = {
      apiVersion: 'archimancy.deploymentGraph/v1alpha1',
      kind: 'ApplicationDeploymentGraph',
      metadata: {
        identity: {
          connection: { provider: 'kubernetes', cluster: 'fixture', digest: sourceGraphDigest },
          application: 'fixture', controlPlaneNamespace: 'fixture', instance: 'fixture', profile: 'developer',
        },
        mode: 'fresh', strategy: 'kro', sourceGraphDigest, compilerVersion: '0.1.0',
      },
      runtimeAccess: { ...runtimeAccess, digest: applicationRuntimeAccessPlanDigest(runtimeAccess) },
      nodes: [], edges: [],
    };
    const messages: string[] = [];
    const receipt = await recordApplicationPlanEvidence({
      graph, resourceCount: 0, pendingChangeCount: 0, declarationCount: 0,
      outDir: run.path, cwd, stdout(message) { messages.push(message); },
    });
    expect(JSON.parse(await readFile(join(run.path, 'typekro/evidence/plan.json'), 'utf8')))
      .toEqual(receipt);
    expect(messages.join('\n')).toContain(join(run.path, 'typekro/evidence/plan.json'));
    const duplicatedRoot = join(cwd, run.path, 'typekro/evidence/plan.json');
    if (duplicatedRoot !== join(run.path, 'typekro/evidence/plan.json')) {
      await expect(access(duplicatedRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
