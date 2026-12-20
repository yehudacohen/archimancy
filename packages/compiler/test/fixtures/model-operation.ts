import { app, Database, EventLog, TransactionalDatabase, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';

/** A neutral fenced counter: each operation sets its value from a declared limit model. */
export const application = app('model-operation-fixture');
application.provide(EventLog, EventLog.jetStream({ name: 'model-operation-events', namespace: 'counters-system' }));
const provider = application.provide(TransactionalDatabase.named('counters'), Database.postgres({
  name: 'primary', clusterName: 'counters-db', namespace: 'counters-system',
  database: 'counters', instances: 1, storage: { size: '2Gi' },
}));
const counters = model('model_operation_counters', {
  id: field.text('id').primaryKey(),
  generation: field.integer('generation').notNull(),
  value: field.integer('value').notNull(),
}, { name: 'Counter' });
const limits = model('model_operation_limits', {
  id: field.text('id').primaryKey(),
  maximum: field.integer('maximum').notNull(),
}, { name: 'Limit' });
const changes = model('model_operation_changes', {
  id: field.text('id').primaryKey(),
  request: field.jsonb('request').$type<{ counterId: string; expectedGeneration: number; value: number }>().notNull(),
  requestDigest: field.text('request_digest').notNull().default(''),
  generation: field.integer('generation').notNull().default(0),
  outcome: field.text('outcome').notNull().default('rejected'),
  rejectionCode: field.text('rejection_code').notNull().default(''),
  operatedByPrincipalId: field.text('operated_by_principal_id').notNull().default(''),
  operatedAt: field.text('operated_at').notNull().default(''),
  previousValue: field.integer('previous_value'),
}, { name: 'CounterChange' });
const tallies = model('model_operation_tallies', {
  id: field.text('id').primaryKey(),
  count: field.integer('count').notNull(),
}, { name: 'Tally' });
const reservations = model('model_operation_reservations', {
  id: field.text('id').primaryKey(),
  units: field.integer('units').notNull(),
}, { name: 'Reservation' });
const sources = model('model_operation_sources', {
  id: field.text('id').primaryKey(),
  counterId: field.text('counter_id').notNull(),
  expectedGeneration: field.integer('expected_generation').notNull(),
  value: field.integer('value').notNull(),
}, { name: 'ChangeSource' });
const database = application.database.bind('counters', { provider, schema: { counters, limits, changes, sources, tallies, reservations } });
export const Counter = application.model(counters, { name: 'Counter', database });
export const Limit = application.model(limits, { name: 'Limit', database });
export const CounterChange = application.model(changes, { name: 'CounterChange', database });
export const Tally = application.model(tallies, { name: 'Tally', database });
export const Reservation = application.model(reservations, { name: 'Reservation', database });
const ChangeSource = application.model(sources, { name: 'ChangeSource', database });

export const SetCounter = Counter.operation('set', {
  input: type({ request: { counterId: 'string > 0', expectedGeneration: 'number.integer >= 0', value: 'number.integer' }, '+': 'reject' }),
  record: CounterChange,
  rejections: ['over-limit', 'unchanged'],
  fence: 'request.expectedGeneration',
  transaction: { models: [Reservation] },
}, async ({ request }, context) => {
  const counter = await context.target(request.counterId, current => ({ previousValue: current?.value ?? null }));
  const limit = await Limit.get('default');
  if (limit && request.value > limit.value.maximum) context.reject('over-limit');
  if (counter.value?.value === request.value) context.reject('unchanged');
  counter.update({ value: request.value });
  // A read of a row the operation then edits: the handler may write Tally, so the read is for edit.
  const tally = await Tally.get('total');
  if (tally) await Tally.edit('total', row => row.update({ count: tally.value.count + 1 }));
  // A participant read, then a create or patch of the same key, through the context: Reservation is read for edit.
  const reservation = await context.models.Reservation?.get({ id: request.counterId });
  if (reservation) {
    await context.models.Reservation?.patch({ id: request.counterId }, { spec: { units: Number(Reflect.get(reservation.spec, 'units')) + 1 } });
  } else {
    await context.models.Reservation?.create({ id: request.counterId, spec: { id: request.counterId, units: 1 } });
  }
  return { outcome: 'set' };
});

ChangeSource.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function applyChange(created) {
  await SetCounter({ id: created.value.id, request: { counterId: created.value.counterId, expectedGeneration: created.value.expectedGeneration, value: created.value.value } });
});

export const composition = application.composition;
