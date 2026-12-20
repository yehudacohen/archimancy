// The generated bundle's startup-failure reporter stays attached until the
// entry module finishes evaluating. A workflow worker that awaited its run
// loop at top level never finished, so every fatal error for the life of the
// process was reported as "startup failed". Startup ends when the worker is
// ready; the run loop's own failure must still fail the process.
import { ActorRuntime, WorkflowEngine, app, applicationGraphFor, type } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import { applicationWorkflowCompilationEntries } from '../src/application-workflows/index.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

function workerSource(): string {
  const actors = ActorRuntime.rivet({
    endpoint: 'http://rivet.example.svc.cluster.local:6420',
    namespace: 'sample-staging',
    pool: 'actors',
    token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-platform-rivet' }, key: 'token' },
  });
  const application = app('sample-startup-phase');
  application.provide(ActorRuntime, actors);
  application.provide(WorkflowEngine, WorkflowEngine.rivet({ pool: 'workflows', namespace: 'sample-staging', actorRuntime: actors }));
  application.workflow(
    'sample.startup-phase.v1',
    { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
    async () => ({ ok: true }),
  );
  const graph = applicationGraphFor(application);
  if (!graph) throw new Error('Expected application graph.');
  const [entry] = applicationWorkflowCompilationEntries({ graph });
  if (!entry) throw new Error('Expected a workflow compilation entry.');
  return generatedWorkerSource(entry.contract);
}

describe('generated workflow worker startup phase', () => {
  it('finishes module evaluation once the worker is ready instead of awaiting its run loop', () => {
    const source = workerSource();
    const readyAt = source.indexOf('\nready = true;\n');
    expect(readyAt).toBeGreaterThan(0);
    const afterReady = source.slice(readyAt).split('\n');
    // Only the readiness observation itself may still be awaited at top level.
    expect(afterReady.filter((line) => /^await\b/u.test(line))).toEqual(["await observeWorkflowRuntime('ready');"]);
    expect(source).toContain('running.then(undefined, (error) => { throw error; });');
  });
});
