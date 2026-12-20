// Neutral authored task-query branch, emitted without running a workflow or SQL.
import { WorkflowEngine, workflow } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application, EntryById } from './http-query-profile-application.js';
import './local-native-query-admission-readers.js';
application.provide(WorkflowEngine, WorkflowEngine.hatchet());
const Inspect = workflow('reader.inspect.v1', {
  input: type({ id: 'string' }), output: type({ found: 'boolean' }),
});
application.workflow(Inspect, { queries: { entry: EntryById },
  principal: () => ({ id: 'neutral-reader', claims: {}, authorizationVersion: 'fixture-v1' }),
}, async (input, context) => ({ found: (await context.queries.entry(input)).length > 0 }));
export { ReadEntry } from './http-query-profile-application.js';
export const readApplication = application.composition;
