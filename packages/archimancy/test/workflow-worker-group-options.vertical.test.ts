// Members of one worker group share one worker: conflicting options are refused, undeclared options inherit.
import { app, applicationGraphFor } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { describe, expect, it } from 'vitest';

const io = { input: type({ id: 'string' }), output: type({ id: 'string' }) };

function workerNode(application: { readonly composition: Parameters<typeof applicationGraphFor>[0] }, group: string) {
  const graph = applicationGraphFor(application.composition);
  const node = graph?.nodes.find(candidate => candidate.kind === 'workflowWorker' && candidate.name === group);
  if (node?.kind !== 'workflowWorker') throw new Error(`Expected worker group ${group}.`);
  return node;
}

describe('workflow worker group options', () => {
  it('refuses two members that declare different values for one option, naming both workflows and the option', () => {
    const application = app('worker-group-conflict');
    application.workflow('neutral.group.first.v1', io, { worker: { group: 'shared', taskSlots: 4 } }, async input => ({ id: input.id }));
    expect(() => application.workflow('neutral.group.second.v1', io, { worker: { group: 'shared', taskSlots: 8 } }, async input => ({ id: input.id }))).toThrow(
      /WORKFLOW_WORKER_OPTIONS_CONFLICT: .*shared.*taskSlots.*neutral\.group\.first\.v1.*neutral\.group\.second\.v1/su,
    );
  });

  it('merges agreeing and complementary options, and a member without options inherits the group', () => {
    const application = app('worker-group-merge');
    application.workflow('neutral.group.a.v1', io, { worker: { group: 'shared', taskSlots: 4, workingSetMiB: 512 } }, async input => ({ id: input.id }));
    application.workflow('neutral.group.b.v1', io, { worker: { group: 'shared', taskSlots: 4, replicas: 2 } }, async input => ({ id: input.id }));
    application.workflow('neutral.group.c.v1', io, { worker: { group: 'shared' } }, async input => ({ id: input.id }));
    expect(workerNode(application, 'shared').deployment).toMatchObject({ taskSlots: 4, replicas: 2, workingSetMiB: 512 });
  });

  it('does not treat the same group named explicitly and by default as a conflict', () => {
    const application = app('worker-group-default');
    application.workflow('neutral.group.d.v1', io, { worker: { replicas: 2 } }, async input => ({ id: input.id }));
    application.workflow('neutral.group.e.v1', io, async input => ({ id: input.id }));
    const graph = applicationGraphFor(application.composition);
    expect(graph?.nodes.filter(node => node.kind === 'workflowWorker')).toHaveLength(1);
  });
});
