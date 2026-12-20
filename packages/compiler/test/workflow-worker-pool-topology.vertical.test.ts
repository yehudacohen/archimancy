import { app, applicationGraphFor, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { type ApplicationGraph } from '@archimancy/core';
import { applicationGraphWithLayout } from '@archimancy/core/layout';
import { describe, expect, it } from 'vitest';
import {
  diagnoseApplicationWorkflowWorkerPoolCycles,
  findApplicationWorkflowWorkerPoolCycles,
} from '../src/application-workflows/index.js';

function graphFor(application: Parameters<typeof applicationGraphFor>[0]): ApplicationGraph {
  const graph = applicationGraphFor(application);
  if (!graph) throw new Error('Expected an application graph.');
  return graph;
}

describe('workflow worker-pool cycle detection', () => {
  it('detects a same-group parent -> child workflow cycle that can exhaust durableSlots', () => {
    const application = app('neutral-same-pool-cycle', { namespace: 'neutral-same-pool-cycle' });
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({
      name: 'neutral-engine',
      namespace: 'neutral-same-pool-cycle',
      mode: 'stack',
    }));
    const io = { input: type({ id: 'string' }), output: type({ id: 'string' }) };

    const Child = application.workflow(
      'neutral.cycle.child.v1',
      io,
      { worker: { group: 'shared-pool', replicas: 1, taskSlots: 8, durableSlots: 4 } },
      async (input) => ({ id: input.id }),
    );
    application.workflow(
      'neutral.cycle.parent.v1',
      io,
      {
        workflows: { child: Child },
        worker: { group: 'shared-pool', replicas: 1, taskSlots: 8, durableSlots: 4 },
      },
      async (input, context) => context.child('child', input),
    );

    const graph = graphFor(application);
    const cycles = findApplicationWorkflowWorkerPoolCycles(graph);
    expect(cycles).toEqual([
      expect.objectContaining({
        kind: 'self-loop',
        workerGroups: ['shared-pool', 'shared-pool'],
        witnesses: ['neutral.cycle.parent.v1 -> neutral.cycle.child.v1'],
        minimumDurableSlots: 4,
      }),
    ]);

    const diagnostics = diagnoseApplicationWorkflowWorkerPoolCycles(graph);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.severity).toBe('warning');
    expect(diagnostics[0]?.message).toContain('APPLICATION_WORKFLOW_WORKER_POOL_CYCLE');
    expect(diagnostics[0]?.message).toContain('shared-pool');
    expect(diagnostics[0]?.message).toContain('neutral.cycle.parent.v1 -> neutral.cycle.child.v1');
    expect(diagnostics[0]?.message).toContain('durableSlots=4');
  });

  it('detects a multi-group A -> B -> A child-workflow cycle across worker pools', () => {
    const application = app('neutral-two-pool-cycle', { namespace: 'neutral-two-pool-cycle' });
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({
      name: 'neutral-engine',
      namespace: 'neutral-two-pool-cycle',
      mode: 'stack',
    }));
    const io = { input: type({ id: 'string' }), output: type({ id: 'string' }) };

    const LeafA = application.workflow(
      'neutral.twopool.leaf-a.v1',
      io,
      { worker: { group: 'group-a', replicas: 1, taskSlots: 4, durableSlots: 6 } },
      async (input) => ({ id: input.id }),
    );
    const MiddleB = application.workflow(
      'neutral.twopool.middle-b.v1',
      io,
      {
        workflows: { leafA: LeafA },
        worker: { group: 'group-b', replicas: 1, taskSlots: 4, durableSlots: 8 },
      },
      async (input, context) => context.child('leafA', input),
    );
    application.workflow(
      'neutral.twopool.root-a.v1',
      io,
      {
        workflows: { middleB: MiddleB },
        worker: { group: 'group-a', replicas: 1, taskSlots: 4, durableSlots: 6 },
      },
      async (input, context) => context.child('middleB', input),
    );

    const graph = graphFor(application);
    const cycles = findApplicationWorkflowWorkerPoolCycles(graph);
    expect(cycles).toEqual([
      expect.objectContaining({
        kind: 'multi-group',
        workerGroups: ['group-a', 'group-b', 'group-a'],
        witnesses: [
          'neutral.twopool.middle-b.v1 -> neutral.twopool.leaf-a.v1',
          'neutral.twopool.root-a.v1 -> neutral.twopool.middle-b.v1',
        ],
        minimumDurableSlots: 6,
      }),
    ]);

    const diagnostics = diagnoseApplicationWorkflowWorkerPoolCycles(graph);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toContain('APPLICATION_WORKFLOW_WORKER_POOL_CYCLE');
    expect(diagnostics[0]?.message).toContain('group-a -> group-b -> group-a');
  });

  it('passes cleanly for an acyclic two-tier parent -> child topology', () => {
    const application = app('neutral-acyclic-tiers', { namespace: 'neutral-acyclic-tiers' });
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({
      name: 'neutral-engine',
      namespace: 'neutral-acyclic-tiers',
      mode: 'stack',
    }));
    const io = { input: type({ id: 'string' }), output: type({ id: 'string' }) };

    const Child = application.workflow(
      'neutral.acyclic.child.v1',
      io,
      { worker: { group: 'child-group', replicas: 1, taskSlots: 8, durableSlots: 8 } },
      async (input) => ({ id: input.id }),
    );
    application.workflow(
      'neutral.acyclic.parent.v1',
      io,
      {
        workflows: { child: Child },
        worker: { group: 'parent-group', replicas: 1, taskSlots: 8, durableSlots: 8 },
      },
      async (input, context) => context.child('child', input),
    );

    const graph = graphFor(application);
    expect(findApplicationWorkflowWorkerPoolCycles(graph)).toEqual([]);
    expect(diagnoseApplicationWorkflowWorkerPoolCycles(graph)).toEqual([]);

    // Keeping the two tiers in separate layout groups also succeeds cleanly.
    const safeLayout = applicationGraphWithLayout(graph, {
      workers: [
        { name: 'tier-parent', members: ['parent-group'] },
        { name: 'tier-child', members: ['child-group'], reason: 'failureDomain', note: 'isolate child durableSlots from parent pool' },
      ],
    });
    expect(diagnoseApplicationWorkflowWorkerPoolCycles(safeLayout)).toEqual([]);
  });

  it('catches layout.workers merging two acyclic tiers into a same-pool or multi-group cycle', () => {
    const application = app('neutral-layout-cycle', { namespace: 'neutral-layout-cycle' });
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({
      name: 'neutral-engine',
      namespace: 'neutral-layout-cycle',
      mode: 'stack',
    }));
    const io = { input: type({ id: 'string' }), output: type({ id: 'string' }) };

    const LeafA = application.workflow(
      'neutral.layoutcycle.leaf-a.v1',
      io,
      { worker: { group: 'tier-3-a', replicas: 1, taskSlots: 4, durableSlots: 4 } },
      async (input) => ({ id: input.id }),
    );
    const MiddleB = application.workflow(
      'neutral.layoutcycle.middle-b.v1',
      io,
      {
        workflows: { leafA: LeafA },
        worker: { group: 'tier-2-b', replicas: 1, taskSlots: 4, durableSlots: 4 },
      },
      async (input, context) => context.child('leafA', input),
    );
    application.workflow(
      'neutral.layoutcycle.root-a.v1',
      io,
      {
        workflows: { middleB: MiddleB },
        worker: { group: 'tier-1-a', replicas: 1, taskSlots: 4, durableSlots: 4 },
      },
      async (input, context) => context.child('middleB', input),
    );

    const graph = graphFor(application);
    expect(diagnoseApplicationWorkflowWorkerPoolCycles(graph)).toEqual([]);

    // Merging all tiers into one group (via explicit members or { remaining: true }) introduces a same-pool cycle.
    expect(() => applicationGraphWithLayout(graph, {
      workers: [{ name: 'combined', members: [{ remaining: true }] }],
    })).toThrow(/^LAYOUT_WORKER_POOL_CYCLE: workers group combined merges parent and awaited child workflow\(s\)/u);

    // Merging tier-1-a and tier-3-a into group-a while tier-2-b stays in group-b creates a 2-group cycle.
    expect(() => applicationGraphWithLayout(graph, {
      workers: [
        { name: 'group-a', members: ['tier-1-a', 'tier-3-a'] },
        { name: 'group-b', members: ['tier-2-b'], reason: 'load', note: 'separate middle tier' },
      ],
    })).toThrow(/^LAYOUT_WORKER_POOL_CYCLE: layout\.workers creates a child-workflow cycle \(group-a -> group-b -> group-a\)/u);
  });
});
