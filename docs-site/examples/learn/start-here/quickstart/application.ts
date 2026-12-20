import { TransactionalDatabase, type } from '@archimancy/archimancy';
import { application } from './app';
import { environments } from './environments';
import { notes } from './schema';

// The program asks for a transactional database named `main`; each environment's profile supplies the real one.
const provider = application.inject(TransactionalDatabase.named('main'));
const database = application.database.bind('main', { provider, schema: { notes }, migrations: '../drizzle' });
export const Note = application.model(notes, { name: 'Note', database });

export const AllNotes = Note.view({
  input: type({}),
  output: Note.schema.select.array(),
  database,
  authorize: () => true,
  budgets: { maxRows: 50 },
}, function allNotes(_input, context) {
  return context.select(Note).orderBy(note => note.id.asc());
});
AllNotes.public({ anonymous: true });

const http = application.http('api', { namespace: 'my-app-system' });
export const listNotes = http.get('list-notes', '/notes', AllNotes);
export const addNote = http.post('add-note', '/notes', {
  input: type({ body: 'string > 0' }),
  output: type({ id: 'string' }),
  authorize: () => true,
}, async request => {
  const note = await Note.create({ id: crypto.randomUUID(), body: request.input.body });
  return { id: note.value.id };
});

export { application, environments };
export const composition = application.composition;
