import { postgres, TransactionalDatabase, trustedContext, type } from '@archimancy/archimancy';
import { applicationArtifactDetailSchema, artifacts, loadApplicationArtifact } from '@archimancy/artifacts';
import { application, AttachmentStorage } from './app.js';
import { environments } from './environments.js';
import { customers, messages, messagesRelations, teams, tickets, ticketsRelations } from './schema.js';

// The artifacts module keeps its rows per scope, so the database declares which admitted value scopes them.
const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
const provider = application.inject(TransactionalDatabase.named('support'));
const database = application.database.bind('support', {
  provider,
  schema: { teams, customers, tickets, messages, ticketsRelations, messagesRelations },
  migrations: '../drizzle',
  access: postgres.rls({ context: PrincipalScope, column: 'principalScope', default: 'global' }),
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });
export const Message = application.model(messages, { name: 'Message', database });
export const { Artifact } = application.include(artifacts);

// Ticket files: immutable objects that browsers upload and download through short-lived signed URLs.
export const Attachments = application.objectStore('attachments', {
  provider: application.inject(AttachmentStorage),
  maxObjectBytes: 10_000_000,
  contentTypes: ['image/png', 'image/jpeg', 'application/pdf', 'text/markdown'],
  mode: 'immutable',
  browser: { upload: 'signed', download: { mode: 'signed', access: 'authenticated' }, ttlSeconds: 300 },
  deletion: 'explicit',
  retention: { expireAfterDays: 365 },
});

// When a ticket closes, store its transcript once and record it as an artifact.
Ticket.on.update(async function archiveTranscript(updated, context) {
  if (updated.current.status !== 'closed' || updated.previous.status === 'closed') return;
  const principalScope = context.trustedContext[PrincipalScope.name];
  if (typeof principalScope !== 'string') throw new Error('A transcript needs an admitted principal scope.');

  const thread = await Message.find({ where: { ticketId: updated.current.id }, limit: 100 });
  const body = thread.map(({ value }) => `**${value.author}**: ${value.body}`).join('\n\n');
  const key = `tickets/${updated.current.id}/transcript.md`;
  // An immutable store writes each key once. Storing the same bytes again returns the existing object,
  // so a retried delivery is safe; different bytes under the same key fail.
  const stored = await Attachments.put({ key, body, contentType: 'text/markdown' });

  await Artifact.create({
    id: `${updated.current.id}:transcript`,
    principalScope,
    kind: 'ticket-transcript',
    mediaType: stored.contentType,
    state: 'available',
    store: stored.store,
    objectKey: stored.key,
    sha256: stored.sha256,
    size: stored.size,
    provenance: { ticketId: updated.current.id },
  });
});

// Read one artifact's metadata in the caller's scope.
export const TranscriptDetail = Artifact.view({
  input: type({ id: 'string' }),
  output: applicationArtifactDetailSchema,
  database,
  authorize: ({ principal }) => principal.id.length > 0,
}, async function transcriptDetail(input, context) {
  return loadApplicationArtifact(input, context, {
    database,
    scope: (view) => String(view.trustedContext[PrincipalScope.name]),
  });
});

// Agents may attach files to tickets and download them.
application.role('support-agent').can(Attachments.createUpload, Attachments.completeUpload, Attachments.createDownload, TranscriptDetail);

export { application, environments };
