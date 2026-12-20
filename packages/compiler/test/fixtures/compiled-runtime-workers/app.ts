// Neutral fixture: each generated worker kind (HTTP servers, a command processor with a beforeCommit, a stream
// processor, a feed worker with its schedule control, and workflow workers), with three workloads in the HTTP,
// reactive and workflow families. Every handler calls the helper in ./application.ts, so each runtime bundle
// evaluates that module.
import { feed } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application, database, label, notes } from './application.js';

const Note = application.model(notes, { name: 'CompiledNote', database });
// Command processor.
Note.create.beforeCommit({}, async function labelledNote(note) {
  if (!label(note.value.body)) throw new Error('neutral-compiled-empty');
});
// Stream processor.
Note.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function noteCreated(created) {
  if (!label(created.value.body)) throw new Error('neutral-compiled-empty');
});
// HTTP routes on three servers.
const write = (server: string) => application.http(server).post('write', `/${server}/write`, {
  input: type({ id: 'string', body: 'string' }), output: type({ id: 'string' }),
  authorize: () => true,
}, async request => {
  await Note.insert({ id: request.input.id, body: label(request.input.body) });
  return { id: request.input.id };
});
export const Write = write('api');
export const WriteSecond = write('api-second');
export const WriteThird = write('api-third');
// Feed worker and its poll schedule.
export const Notes = feed('neutral.compiled-notes.v1', {
  item: type({ id: 'string', body: 'string' }),
  key: item => item.id,
  poll: { every: '1m', fetch: async () => ({ items: [] }) },
  resync: { page: async () => ({ items: [], done: true }) },
  handle: async item => { await Note.edit(item.id, target => target.update({ body: label(item.body) })); },
});
// Workflow workers in three groups.
const relabel = (version: string, group: string) => application.workflow(`neutral.compiled.relabel-${version}.v1`,
  { input: type({ id: 'string' }), output: type({ id: 'string' }) },
  { worker: { group, replicas: 1, taskSlots: 1, durableSlots: 1 }, retries: 1 }, async input => ({ id: label(input.id) }));
export const Relabel = relabel('first', 'relabel');
export const RelabelSecond = relabel('second', 'relabel-second');
export const RelabelThird = relabel('third', 'relabel-third');
export const composition = application.composition;
