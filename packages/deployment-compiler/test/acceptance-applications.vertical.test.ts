// typecast-file-boundary: Parameterized acceptance fixtures retain literal application identities and installation profile discriminants.
import { resolve } from 'node:path';
import { discoverApplicationGraph } from '@archimancy/compiler';
import type { ApplicationGraph } from '@archimancy/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { compileApplicationAwsDeploymentPlan } from '../src/index.js';

type AwsDisposition = 'compatible' | 'diagnostic' | 'throw';

describe.each([
  ['GuestBook', 'examples/guestbook-start/src/application.ts', 'app', 'diagnostic' as AwsDisposition],
  ['Chirp', 'examples/chirp-start/src/application.ts', 'app', 'diagnostic' as AwsDisposition],
  ['Agentic Start', 'examples/identity-start/src/application.ts', 'application', 'throw' as AwsDisposition],
] as const)('v0.8 %s target compatibility', (_name, entrypoint, compositionExport, awsDisposition) => {
  let graph: ApplicationGraph;
  const installationSpec = { name: 'starter', profile: 'starter' } as const;

  beforeAll(async () => {
    const result = await discoverApplicationGraph(resolve(entrypoint), compositionExport);
    if (!result.ok) throw result.error;
    graph = result.value;
  }, 120_000);

  it('either lowers to AWS with one lifecycle authority or rejects a known semantic incompatibility', () => {
    const compile = () => compileApplicationAwsDeploymentPlan({
      graph,
      target: 'aws',
      environment: 'starter',
      profile: 'starter',
      region: 'us-east-1',
      accountId: '123456789012',
      installationSpec,
      workspaceRoot: process.cwd(),
    });
    if (awsDisposition === 'throw') {
      expect(compile).toThrow(/SCHEDULE_PRECISION_UNSUPPORTED/u);
      return;
    }
    if (awsDisposition === 'diagnostic') {
      expect(compile().diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'AWS_PROVIDER_INCOMPATIBLE', severity: 'error' }),
      ]));
      return;
    }
    const plan = compile();
    expect(plan.lifecycleAuthority).toBe('alchemy');
    expect(plan.diagnostics.filter(({ severity }) => severity === 'error')).toEqual([]);
    expect(plan.resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ resourceType: 'fargate-service' }),
    ]));
  });
});
