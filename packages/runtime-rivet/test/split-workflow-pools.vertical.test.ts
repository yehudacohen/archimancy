// typecast-file-boundary: test fixture erases schedule handle generics at the runtime registry boundary.
import {
  type ApplicationScheduleHandle,
  createDeterministicApplicationScheduleStateAuthority,
  schedule,
  type,
} from '@archimancy/archimancy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRivetApplicationScheduleRuntime } from '../src/scheduler.js';
import {
  createRivetWorkflowRuntime,
  createRivetWorkflowRuntimeFromEnvironment,
  parseRivetWorkflowContractPools,
  startRivetWorkflowWorker,
} from '../src/workflow-runtime.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

describe('Rivet split workflow worker pools and cross-pool routing', () => {
  let engine: LocalRivetEngine;

  beforeAll(async () => {
    // Only pre-configure the base 'workflows' pool to verify that split worker pools
    // ('workflows-alpha', 'workflows-beta') and 'schedules' are auto-ensured on startup.
    engine = await startLocalRivetEngine({ pool: 'workflows' });
  }, 60_000);

  afterAll(async () => {
    await engine?.stop();
  }, 30_000);

  it('routes external calls, cross-pool child workflows, and Scheduler.rivet() triggers deterministically across split worker pools', async () => {
    const contractPools: Readonly<Record<string, string>> = {
      'alpha.parent.v1': 'workflows-alpha',
      'alpha.solo.v1': 'workflows-alpha',
      'beta.child.v1': 'workflows-beta',
      'beta.scheduled.v1': 'workflows-beta',
    };

    expect(parseRivetWorkflowContractPools(JSON.stringify(contractPools))).toEqual(contractPools);
    expect(parseRivetWorkflowContractPools(undefined)).toBeUndefined();
    expect(() => parseRivetWorkflowContractPools('{"bad.v1":"INVALID_POOL"}')).toThrow();

    const workerAlpha = await startRivetWorkflowWorker({
      ...engine.connection,
      pool: 'workflows-alpha',
      hostId: 'split-worker-alpha',
      contractPools,
      workflows: {
        'alpha.solo.v1': async (ctx) => {
          const index = Number(Reflect.get(ctx.input, 'index'));
          return ctx.step('compute-alpha', () => ({ worker: 'alpha', doubled: index * 2 }));
        },
        'alpha.parent.v1': async (ctx) => {
          const seed = Number(Reflect.get(ctx.input, 'seed'));
          const child = await ctx.child<{ readonly value: number }, { readonly worker: string; readonly tripled: number }>(
            'beta.child.v1',
            { value: seed + 1 },
            { key: `child-${seed}` },
          );
          return { parent: 'alpha', childWorker: child.worker, tripled: child.tripled };
        },
      },
    });

    const workerBeta = await startRivetWorkflowWorker({
      ...engine.connection,
      pool: 'workflows-beta',
      hostId: 'split-worker-beta',
      contractPools,
      workflows: {
        'beta.child.v1': async (ctx) => {
          const value = Number(Reflect.get(ctx.input, 'value'));
          return ctx.step('compute-beta', () => ({ worker: 'beta', tripled: value * 3 }));
        },
        'beta.scheduled.v1': async (ctx) => {
          const tag = String(Reflect.get(ctx.input, 'tag'));
          return ctx.step('run-scheduled-beta', () => ({ worker: 'beta', tag }));
        },
      },
    });

    const envClient = createRivetWorkflowRuntimeFromEnvironment(
      { kind: 'rivet-workflows', pool: 'workflows' },
      {
        ARCHIMANCY_RIVET_ENDPOINT: engine.connection.endpoint,
        ARCHIMANCY_RIVET_NAMESPACE: engine.connection.namespace,
        ARCHIMANCY_RIVET_TOKEN: engine.connection.token,
        ARCHIMANCY_RIVET_WORKFLOW_POOL: 'workflows-alpha',
        ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS: JSON.stringify(contractPools),
      },
    );

    const directClient = createRivetWorkflowRuntime({
      ...engine.connection,
      pool: 'workflows-alpha',
      contractPools,
    });

    const scheduledResults: Array<{ readonly worker: string; readonly tag: string }> = [];
    const scheduledTrigger = schedule(
      {
        id: 'beta.trigger.v1',
        input: type({ tag: 'string' }),
        requirements: { precision: 'second', cardinality: 'high' },
      },
      async (input) => {
        const result = await directClient.run<{ readonly tag: string }, { readonly worker: string; readonly tag: string }>(
          'beta.scheduled.v1',
          { tag: input.tag },
          undefined,
          { timeoutMs: 15_000 },
        );
        scheduledResults.push(result);
        return result;
      },
    );

    const scheduler = await createRivetApplicationScheduleRuntime(
      {
        applicationId: 'split-wf-test',
        environmentId: 'test',
        schedulerNodeId: 'provider.scheduler',
        connection: { ...engine.connection, pool: 'schedules' },
        host: { hostId: 'split-sched-host', sleepTimeoutMs: 5_000 },
        stateAuthority: createDeterministicApplicationScheduleStateAuthority(),
      },
      [scheduledTrigger as unknown as ApplicationScheduleHandle<object, unknown>],
    );

    try {
      // 1. 10 consecutive external invocations targeting BOTH Group A and Group B: 100% success, 0 handler mismatches.
      for (let i = 0; i < 10; i += 1) {
        const [alphaResult, betaResult] = await Promise.all([
          envClient.run<{ readonly index: number }, { readonly worker: string; readonly doubled: number }>(
            'alpha.solo.v1',
            { index: i },
            undefined,
            { timeoutMs: 15_000 },
          ),
          envClient.run<{ readonly value: number }, { readonly worker: string; readonly tripled: number }>(
            'beta.child.v1',
            { value: i + 10 },
            undefined,
            { timeoutMs: 15_000 },
          ),
        ]);
        expect(alphaResult).toEqual({ worker: 'alpha', doubled: i * 2 });
        expect(betaResult).toEqual({ worker: 'beta', tripled: (i + 10) * 3 });
      }

      // 2. Cross-pool parent (Group A) -> child (Group B) workflows: 5 consecutive runs, 100% success.
      for (let seed = 1; seed <= 5; seed += 1) {
        const parentResult = await directClient.run<
          { readonly seed: number },
          { readonly parent: string; readonly childWorker: string; readonly tripled: number }
        >('alpha.parent.v1', { seed }, undefined, { timeoutMs: 15_000 });
        expect(parentResult).toEqual({
          parent: 'alpha',
          childWorker: 'beta',
          tripled: (seed + 1) * 3,
        });
      }

      // 3. Scheduler.rivet() firing a real alarm -> triggers Group B workflow cleanly.
      const fireAt = new Date(Date.now() + 1_100).toISOString();
      const reconciled = await scheduler.reconcile({
        definition: scheduledTrigger.definition,
        instance: {
          id: 'beta-job-1',
          revision: '1',
          fencingRevision: 1,
          at: fireAt,
          input: { tag: 'from-rivet-scheduler' },
          enabled: true,
        },
        handler: async () => undefined,
      });
      expect(reconciled.state).toBe('created');

      const deadline = Date.now() + 15_000;
      while (scheduledResults.length < 1 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(scheduledResults).toEqual([{ worker: 'beta', tag: 'from-rivet-scheduler' }]);
    } finally {
      await scheduler.close();
      await directClient.close();
      await envClient.close();
      await workerBeta.stop();
      await workerAlpha.stop();
    }
  }, 60_000);
});
