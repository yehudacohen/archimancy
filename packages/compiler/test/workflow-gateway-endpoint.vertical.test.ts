import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { emitGeneratedApplicationWorkflows } from '../src/application-workflows/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

// A schedule starts its workflow through the worker's private gateway, which admits callers by one endpoint identity.
it('starts a cron workflow through the endpoint its worker gateway admits', async () => {
  const entrypoint = new URL('./fixtures/native-local-cron-workflow.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-cron-gateway-'));
  try {
    const workers = await emitGeneratedApplicationWorkflows({ graph, entrypoint, outDir, executionTarget: 'local' });
    const admitted = workers.flatMap(worker => worker.workflowGateway ? [worker.workflowGateway] : []);
    expect(admitted).toHaveLength(1);
    const authority = admitted[0];
    if (!authority) throw new Error('Missing the worker gateway authority');
    expect(authority.callers.map(caller => caller.nodeId)).toEqual([expect.stringContaining('schedule-control')]);
    const schedules = generatedApplicationFetchGatewayModules(graph, { surface: 'schedules', executionTarget: 'local' });
    const source = Object.values(schedules?.files ?? {}).join('\n');
    const targets = [...source.matchAll(/endpoint"?:\s*"(http:\/\/[^"]+)"/gu)].map(match => match[1]);
    // The Local issuer keys the schedule-control's gateway table by the admitted endpoint.
    expect([...new Set(targets)]).toEqual([authority.endpoint]);
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 120_000);
