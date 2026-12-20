// typecast-file-boundary: Fixed campaign declarations retain literal test names for deterministic reporting.
const campaigns = [
  {
    name: 'selected-providers',
    files: [
      'packages/compiler/test/selected-agent-configuration.vertical.test.ts',
      'packages/compiler/test/ai-profile-binding.vertical.test.ts',
      'packages/compiler/test/ai-profile-entrypoint.vertical.test.ts',
    ],
  },
  {
    name: 'profile-authority',
    files: [
      'packages/compiler/test/workflow-profile-provenance.vertical.test.ts',
      'packages/compiler/test/workflow-profile-physical-projection.vertical.test.ts',
    ],
  },
  {
    name: 'workflow-gateway-consumers',
    files: [
      'packages/compiler/test/application-workflow-gateway-provider.vertical.test.ts',
      'packages/compiler/test/application-workflows.vertical.test.ts',
      'packages/compiler/test/application-schedules.vertical.test.ts',
    ],
    title: 'WorkflowGateway|schedule-control|transparent workflow callback',
  },
] as const;

const results: Array<{ readonly name: string; readonly exitCode: number }> = [];
for (const campaign of campaigns) {
  const child = Bun.spawn(
    ['bunx', 'vitest', 'run', ...campaign.files, ...('title' in campaign ? ['-t', campaign.title] : [])],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=16384',
      },
      stdout: 'inherit',
      stderr: 'inherit',
    },
  );
  results.push({ name: campaign.name, exitCode: await child.exited });
}

console.log(JSON.stringify({ campaign: 'C305', results }, null, 2));
if (results.some(result => result.exitCode !== 0)) process.exit(1);

export {};
