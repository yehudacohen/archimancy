// continueAsNew(input, { after }) lowers to a delayed start on the Rivet engine's durable timer, and is refused by name
// on the Hatchet engine, which starts a continued run at once. The Rivet behaviour itself (no early start, a worker
// restart mid-delay) is qualified in packages/runtime-rivet/test/delayed-run-start.vertical.test.ts.
import { ActorRuntime, WorkflowEngine, app, applicationGraphFor, type } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import { applicationWorkflowCompilationEntries } from '../src/application-workflows/index.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

function workerSource(engine: 'rivet' | 'hatchet'): string {
  const application = app('neutral-paced-chain', { namespace: 'neutral-system' });
  if (engine === 'rivet') {
    const actors = ActorRuntime.rivet({
      endpoint: 'http://rivet.neutral-platform.svc:6420', namespace: 'neutral-engine', pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-rivet-token' }, key: 'token' },
    });
    application.provide(ActorRuntime, actors);
    application.provide(WorkflowEngine, WorkflowEngine.rivet({ pool: 'workflows', namespace: 'neutral-engine', actorRuntime: actors }));
  } else {
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({ name: 'neutral-hatchet', namespace: 'neutral-system', provision: true, mode: 'stack',
      worker: { replicas: 1, taskSlots: 1, durableSlots: 1, healthPort: 8081, gracefulShutdownSeconds: 10, scaling: { mode: 'fixed' } } }));
  }
  application.workflow('neutral.paced.v1', { input: type({ remaining: 'number' }), output: type({ remaining: 'number' }) },
    async (input, context) => {
      if (input.remaining > 1) context.continueAsNew({ remaining: input.remaining - 1 }, { after: '30s' });
      return { remaining: input.remaining };
    });
  const graph = applicationGraphFor(application);
  if (!graph) throw new Error('Expected the application graph.');
  const [entry] = applicationWorkflowCompilationEntries({ graph, executionTarget: 'kubernetes' });
  if (!entry) throw new Error('Expected one workflow worker.');
  return generatedWorkerSource(entry.contract);
}

describe('continueAsNew after a delay', () => {
  it('starts the next run on the Rivet engine\'s timer, validating the delay where it is asked for', () => {
    const source = workerSource('rivet');
    expect(source).toContain('const afterMs = options?.after === undefined ? undefined : workflowSleepDurationMs(options.after);');
    expect(source).toContain('startAfterMs: afterMs');
    expect(source).toContain('execution.invocationId, continuation.afterMs)');
  });

  it('is refused by name on the Hatchet engine', () => {
    expect(workerSource('hatchet')).toContain('archimancy-workflow-continue-as-new-after-unsupported');
  });
});
