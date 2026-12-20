import { app, config, Database, defineApplicationCapabilityImplementation, defineApplicationProvider,
  defineApplicationProviderRuntime, privateProviderOperation, TransactionalDatabase, WorkflowEngine,
  WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';

interface LabelReader {
  readonly kind: 'label-reader';
  read(): Promise<string>;
}

const accepts = (value: unknown): value is LabelReader => value !== null && typeof value === 'object'
  && Reflect.get(value, 'kind') === 'label-reader' && typeof Reflect.get(value, 'read') === 'function';
const application = app('neutral-workflow-configuration');
const LabelReaderProvider = defineApplicationProvider<LabelReader>({ interface: 'LabelReader', version: 'v1', accepts }).named('primary');
const implementation = defineApplicationCapabilityImplementation(LabelReaderProvider, {
  provider: { package: '@neutral/labels', export: 'reader', version: '1.0.0' },
  configuration: { kind: 'label-reader' }, runtimeAdapter: '@neutral/labels',
  readiness: 'neutral.labels.ready', lifecycle: 'external', migration: 'neutral.labels.migration', maturity: 'experimental',
  value: defineApplicationProviderRuntime(LabelReaderProvider, {
    implementation: 'label-reader', validate: accepts,
    configuration: { label: config.env('NEUTRAL_WORKFLOW_LABEL') },
    construct: context => ({ kind: 'label-reader' as const, async read() { return context.configuration.label; } }),
  }),
});
const engine = WorkflowEngine.hatchet({ name: 'neutral-workflows', mode: 'stack' });
const database = Database.postgres.local({ context: 'inert-daemon' });
application.provide(WorkflowEngine, engine);
application.provide(TransactionalDatabase, database);
application.profile('local', profile => {
  profile.provide(WorkflowEngine, engine);
  profile.provide(TransactionalDatabase, database);
  profile.provide(WorkflowGateway, WorkflowGateway.local());
  profile.provide(LabelReaderProvider, implementation);
});
const readLabel = privateProviderOperation<LabelReader, [], Promise<string>>(application.inject(LabelReaderProvider), 'read');
export const ReadLabel = application.workflow('neutral.label.read.v1', {
  input: type({}), output: type({ label: 'string' }),
}, { retries: 1 }, async () => ({ label: await readLabel() }));
export const composition = application.composition;
