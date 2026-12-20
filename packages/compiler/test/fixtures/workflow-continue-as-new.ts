// Neutral public authoring fixture: a workflow that chains bounded runs of itself
// through context.continueAsNew instead of capturing its own handle.
import { app, type ApplicationTaskContext, Scheduler, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

const application = app('continue-as-new-application');
const engine = WorkflowEngine.hatchet({ name: 'continue-hatchet', namespace: 'default', provision: true, mode: 'stack',
  worker: { replicas: 1, taskSlots: 1, durableSlots: 1, healthPort: 8081, gracefulShutdownSeconds: 10, scaling: { mode: 'fixed' } } });
const gateway = WorkflowGateway.local();
const scheduler = Scheduler.hatchet();
application.provide(WorkflowEngine, engine);
application.provide(Scheduler, scheduler);
application.profile('local', profile => {
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, gateway);
  profile.provide(Scheduler, scheduler);
});
export const Drain = application.workflow('continue.drain.v1', {
  input: type({ remaining: 'number' }), output: type({ remaining: 'number' }),
}, { worker: { group: 'continue-worker' } }, async (input, context) => {
  if (input.remaining > 1) context.continueAsNew({ remaining: input.remaining - 1 });
  return { remaining: input.remaining };
});
type DrainStepContext = ApplicationTaskContext<Readonly<Record<never, never>>, Readonly<Record<never, never>>,
  Readonly<Record<never, never>>, Readonly<Record<never, never>>, Readonly<Record<never, never>>, Readonly<Record<never, never>>,
  { remaining: number }>;
// A task-boundary option lowers the callback to a single step; it continues the same way.
export const DrainStep = application.workflow('continue.drain-step.v1', {
  input: type({ remaining: 'number' }), output: type({ remaining: 'number' }),
}, { worker: { group: 'continue-worker' }, retries: 1 }, async (input, context: DrainStepContext) => {
  if (input.remaining > 1) context.continueAsNew({ remaining: input.remaining - 1 });
  return { remaining: input.remaining };
});
export const StartDrain = application.http('api').post('start-drain', '/drain', {
  input: type({ remaining: 'number' }), output: type({ remaining: 'number' }),
}, async ({ input }) => Drain(input)).public();
export const composition = application.composition;
