import { type ApplicationProviderOperationCallOptions, app, defineApplicationProvider, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { event } from '@archimancy/archimancy/dsl';

const counters = model('neutral_counters', {
  id: field.text('id').primaryKey(),
  generation: field.integer('generation').notNull().default(0),
  value: field.integer('value').notNull(),
}, { name: 'Counter' });
const changes = model('neutral_counter_changes', {
  id: field.text('id').primaryKey(),
  request: field.jsonb('request').notNull(),
  requestDigest: field.text('request_digest').notNull().default(''),
  generation: field.integer('generation').notNull().default(0),
  outcome: field.text('outcome').notNull().default('rejected'),
  rejectionCode: field.text('rejection_code').notNull().default(''),
  operatedByPrincipalId: field.text('operated_by_principal_id').notNull().default(''),
  operatedAt: field.timestamp('operated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  previousValue: field.integer('previous_value'),
}, { name: 'CounterChange' });
const notes = model('neutral_counter_notes', {
  id: field.text('id').primaryKey(),
  counterId: field.text('counter_id').notNull(),
  value: field.integer('value').notNull(),
}, { name: 'CounterNote' });

export const CounterNoted = event('neutral.counter.noted.v1', { payload: type({ counterId: 'string', value: 'number.integer' }) });

export const application = app('neutral-satellite-ledger');
const database = application.database.postgres('ledger', { schema: { counters, changes, notes } });
export const Counter = application.model(counters, { name: 'Counter', database });
export const CounterChange = application.model(changes, { name: 'CounterChange', database });
export const CounterNote = application.model(notes, { name: 'CounterNote', database });

/**
 * A neutral provider whose operation takes its call first: a satellite runs
 * it in-process, keyed by the calling execution and call site.
 */
export const LedgerAudit = defineApplicationProvider<{ readonly kind: 'neutral-audit' }, {
  note(input: { readonly counterId: string }, options?: ApplicationProviderOperationCallOptions): Promise<unknown>;
}>({
  interface: 'LedgerAudit',
  version: 'v1alpha1',
  runtime: { operations: { note: { module: 'neutral-audit/runtime', export: 'note', receivesCall: true, access: 'none' } } },
  accepts: (value): value is { readonly kind: 'neutral-audit' } => typeof value === 'object' && value !== null && Reflect.get(value, 'kind') === 'neutral-audit',
});

const request = type({
  request: { counterId: 'string > 0', value: 'number.integer', 'rejectAfterWrite?': 'boolean', 'audit?': 'boolean' },
  '+': 'reject',
});

/**
 * Sets a counter, writes a participant note and emits an event. With
 * `rejectAfterWrite` it rejects after both, which is the G1 case.
 */
export const SetCounter = Counter.operation('set', {
  input: request,
  record: CounterChange,
  rejections: ['unchanged', 'refused-after-write'],
  events: [CounterNoted],
  transaction: { models: [CounterNote] },
}, async ({ request }, context) => {
  const counter = await context.target(request.counterId, current => ({ previousValue: current?.value ?? null }));
  if (counter.value?.value === request.value) context.reject('unchanged');
  counter.update({ value: request.value });
  const noteId = `${request.counterId}:${request.value}`;
  await context.models.CounterNote?.create({ id: noteId, spec: { id: noteId, counterId: request.counterId, value: request.value } });
  context.emit(CounterNoted, { counterId: request.counterId, value: request.value });
  if (request.audit) await LedgerAudit.named('ledger').note({ counterId: request.counterId });
  if (request.rejectAfterWrite) context.reject('refused-after-write');
  return { outcome: 'set' };
});

/** Every committed `CounterNoted`, as a stream a local processor reads. */
export const NotedEvents = application.events.of(CounterNoted);
