// Labelled neutral compiler metadata only. No application evaluation,
// worker/engine effect, pause, credential or authority receipt.
// typecast-file-boundary: Minimal serialized graph/contract fixtures exercise only discriminators and explicit graph references read by this metadata planner.
import type { ApplicationGraphNode } from '@archimancy/core';
import type { WorkflowContract } from '../src/application-workflows/contracts.js';
import { workflowWorkerCausalObservationScope } from '../src/application-workflows/execution-unit.js';
import { expect, it } from 'vitest';
function fixture() {
  const provider = { id: 'provider.engine' }, target = { id: 'workflow.edited', kind: 'workflow', name: 'edited.v1', triggers: { crons: [] } };
  const sibling = { id: 'task.sibling', kind: 'task', name: 'sibling.v1' };
  const caller = { id: 'task.caller', kind: 'task', name: 'caller.v1' };
  const parent = { id: 'workflow.parent', kind: 'workflow', name: 'parent.v1' };
  const unrelated = { id: 'workflow.unrelated', kind: 'workflow', name: 'unrelated.v1' };
  const taskHandler = { id: 'handler.caller', kind: 'taskHandler', task: { nodeId: caller.id }, workflowEngine: { nodeId: provider.id },
    childWorkflowBindings: [{ alias: 'Child', workflow: { nodeId: target.id } }] };
  const workflowHandler = { id: 'handler.parent', kind: 'workflowHandler', workflow: { nodeId: parent.id }, workflowEngine: { nodeId: provider.id },
    tasks: [{ nodeId: caller.id }], childWorkflows: [], taskBindings: [], childWorkflowBindings: [] };
  const siblingHandler = { id: 'handler.sibling', kind: 'taskHandler', task: { nodeId: sibling.id }, workflowEngine: { nodeId: provider.id }, childWorkflowBindings: [] };
  const targetHandler = { id: 'handler.edited', kind: 'workflowHandler', workflow: { nodeId: target.id }, workflowEngine: { nodeId: provider.id }, tasks: [], childWorkflows: [], taskBindings: [], childWorkflowBindings: [] };
  const members = [target, sibling, caller, parent, unrelated, taskHandler, workflowHandler, siblingHandler, targetHandler] as unknown as ApplicationGraphNode[];
  const contract = { provider, graph: { nodes: members }, worker: { id: 'worker.edited', name: 'edited-worker', workflowEngine: { nodeId: provider.id } },
    tasks: [{ task: sibling, handler: siblingHandler }], workflows: [{ workflow: target, handler: targetHandler }], sagas: [] } as unknown as WorkflowContract;
  return { contract, nodes: members, target, sibling, caller, parent, unrelated, taskHandler, workflowHandler, siblingHandler, targetHandler };
}
it('observes callers outside the replaced worker and every unrelated hosted sibling', () => {
  const f = fixture(), result = workflowWorkerCausalObservationScope(f.contract);
  expect(result).toEqual({ kind: 'scope-candidate', replacementNodeIds: [f.sibling.id, f.target.id],
    observationNodeIds: [f.caller.id, f.sibling.id, f.target.id, f.parent.id].sort(),
    remainingChecks: ['all-ingress-coverage', 'owned-history-floor', 'accepted-run-materialization', 'accepted-child-materialization', 'engine-fence-and-snapshot', 'genuine-worker-identities', 'actual-callback-settlement', 'selected-currentness'] });
  expect(result).not.toHaveProperty('idle'); expect(result).not.toHaveProperty('authority');
});
it('includes injected bindings when execution lists are empty, and terminates on causal cycles', () => {
  const f = fixture(); f.workflowHandler.tasks = [];
  f.nodes.push({ ...f.workflowHandler, id: 'handler.binding', taskBindings: [{ alias: 'Task', task: { nodeId: f.caller.id } }] } as unknown as ApplicationGraphNode);
  f.nodes.push({ ...f.taskHandler, id: 'handler.cycle', task: { nodeId: f.sibling.id },
    childWorkflowBindings: [{ alias: 'Parent', workflow: { nodeId: f.parent.id } }] } as unknown as ApplicationGraphNode);
  f.nodes.push({ ...f.workflowHandler, id: 'handler.edited-cycle', workflow: { nodeId: f.target.id },
    taskBindings: [{ alias: 'Sibling', task: { nodeId: f.sibling.id } }] } as unknown as ApplicationGraphNode);
  const result = workflowWorkerCausalObservationScope(f.contract);
  expect(result).toMatchObject({ kind: 'scope-candidate', observationNodeIds: [f.caller.id, f.sibling.id, f.target.id, f.parent.id].sort() });
});
it('refuses ambiguous/missing roster members and mixed provider callers instead of shortening the observation scope', () => {
  const duplicate = fixture(), first = duplicate.nodes[0]; if (!first) throw new Error('NEUTRAL_MEMBER'); duplicate.nodes.push(first);
  expect(workflowWorkerCausalObservationScope(duplicate.contract)).toEqual({ kind: 'checkpoint-required', check: 'duplicate-node' });
  const missing = fixture(); missing.nodes.splice(0, 1);
  expect(workflowWorkerCausalObservationScope(missing.contract)).toEqual({ kind: 'checkpoint-required', check: 'member-absent' });
  const foreign = fixture(); foreign.taskHandler.workflowEngine.nodeId = 'provider.other';
  expect(workflowWorkerCausalObservationScope(foreign.contract)).toEqual({ kind: 'checkpoint-required', check: 'caller-provider' });
  const lost = fixture(); lost.taskHandler.task.nodeId = 'task.missing';
  expect(workflowWorkerCausalObservationScope(lost.contract)).toEqual({ kind: 'checkpoint-required', check: 'caller-absent' });
});
it('does not pull unrelated providers or downstream-only work into replacement authority', () => {
  const f = fixture();
  f.nodes.push({ ...f.taskHandler, id: 'handler.unrelated', task: { nodeId: f.unrelated.id },
    workflowEngine: { nodeId: 'provider.other' }, childWorkflowBindings: [{ alias: 'Other', workflow: { nodeId: 'workflow.downstream' } }] } as unknown as ApplicationGraphNode);
  const result = workflowWorkerCausalObservationScope(f.contract);
  expect(result).toMatchObject({ kind: 'scope-candidate', replacementNodeIds: [f.sibling.id, f.target.id],
    observationNodeIds: [f.caller.id, f.sibling.id, f.target.id, f.parent.id].sort() });
});


it('refuses a hosted declaration whose graph member has another execution kind', () => {
  const f = fixture(), index = f.nodes.findIndex(node => node.id === f.sibling.id);
  f.nodes[index] = { ...f.sibling, kind: 'workflow' } as unknown as ApplicationGraphNode;
  expect(workflowWorkerCausalObservationScope(f.contract)).toEqual({ kind: 'checkpoint-required', check: 'member-absent' });
});

it.each(['task', 'workflow'] as const)('refuses a missing or mismatched hosted %s handler instead of omitting its causal edges', kind => {
  const absent = fixture(), handlerId = kind === 'task' ? absent.siblingHandler.id : absent.targetHandler.id;
  absent.nodes.splice(absent.nodes.findIndex(node => node.id === handlerId), 1);
  expect(workflowWorkerCausalObservationScope(absent.contract)).toEqual({ kind: 'checkpoint-required', check: 'member-handler' });
  const mismatch = fixture();
  if (kind === 'task') mismatch.siblingHandler.task.nodeId = 'task.other'; else mismatch.targetHandler.workflow.nodeId = 'workflow.other';
  expect(workflowWorkerCausalObservationScope(mismatch.contract)).toEqual({ kind: 'checkpoint-required', check: 'member-handler' });
});

it.each(['task', 'workflow'] as const)('refuses a hosted %s handler owned by another workflow provider', kind => {
  const f = fixture(); (kind === 'task' ? f.siblingHandler : f.targetHandler).workflowEngine.nodeId = 'provider.other';
  expect(workflowWorkerCausalObservationScope(f.contract)).toEqual({ kind: 'checkpoint-required', check: 'member-provider' });
});

it('keeps the whole hosted saga in scope and refuses a foreign saga provider', () => {
  const f = fixture(), saga = { id: 'saga.hosted', kind: 'saga', name: 'saga.v1', workflowEngine: { nodeId: f.contract.provider.id } };
  f.nodes.push(saga as unknown as ApplicationGraphNode);
  const contract = { ...f.contract, sagas: [saga] } as unknown as WorkflowContract;
  expect(workflowWorkerCausalObservationScope(contract)).toMatchObject({ kind: 'scope-candidate',
    replacementNodeIds: [f.sibling.id, f.target.id, saga.id], observationNodeIds: [f.caller.id, f.sibling.id, f.target.id, f.parent.id, saga.id].sort() });
  saga.workflowEngine.nodeId = 'provider.other';
  expect(workflowWorkerCausalObservationScope(contract)).toEqual({ kind: 'checkpoint-required', check: 'member-provider' });
});


it.each(['task', 'workflow'] as const)('refuses an upstream %s caller occupied by another execution kind', kind => {
  const f = fixture(), member = kind === 'task' ? f.caller : f.parent;
  const index = f.nodes.findIndex(node => node.id === member.id);
  f.nodes[index] = { ...member, kind: kind === 'task' ? 'workflow' : 'task' } as unknown as ApplicationGraphNode;
  expect(workflowWorkerCausalObservationScope(f.contract)).toEqual({ kind: 'checkpoint-required', check: 'caller-absent' });
});
