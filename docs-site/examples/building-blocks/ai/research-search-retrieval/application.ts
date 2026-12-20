import { AI } from '@archimancy/ai';
import { app, Database, IdentityProvider, TransactionalDatabase, type } from '@archimancy/archimancy';
import { LocalResearchEvidence, ResearchEvidence, researchAgent } from '@archimancy/research';
import { LocalSourceRetriever, LocalWebSearch, SourceRetriever, WebSearch } from '@archimancy/web-search';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
// 1. Capabilities, each named so a profile can bind it: database, search, retrieval and the evidence store.
const Search = WebSearch.named('research');
const Retrieve = SourceRetriever.named('research');
const Evidence = ResearchEvidence.named('research');

// Development fixtures: one search result and the page it points to. No network call is made.
const statusPage = 'https://status.example.com/incidents/42';
const incidentText = 'Card payments were delayed from 13:20 to 14:05 UTC. All delayed payments completed.';
application.profile('development', profile => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
  profile.provide(Search, LocalWebSearch.deterministic({
    results: [{ title: 'Incident 42: card payments delayed', url: statusPage, snippet: 'Resolved at 14:05 UTC.' }],
  }));
  profile.provide(Retrieve, LocalSourceRetriever.deterministic({
    sources: [{
      requestedUrl: statusPage,
      canonicalUrl: statusPage,
      mediaType: 'text/html',
      title: 'Incident 42',
      text: incidentText,
      contentDigest: 'sha256:5d1f6bb2a3c94e7f0b8d2c6a1e9f3b7d4c8a2e6f0b9d3c7a1e5f8b2d6c0a4e9f',
      sizeBytes: incidentText.length,
      retrievedAt: '2026-12-01T14:10:00.000Z',
      provider: 'local-deterministic',
      receipt: { retrievalId: 'fixture', idempotencyKey: 'fixture', redirects: [], networkPolicy: 'fixture', contentPolicy: 'fixture' },
    }],
  }));
  profile.provide(Evidence, LocalResearchEvidence.deterministic());
  profile.provide(AI, AI.deterministic({ fixture: { response: 'The outage was resolved at 14:05 UTC.' } }));
});

const provider = application.inject(TransactionalDatabase.named('support'));
// A fixed signed-in support agent for development. Production profiles bind a real identity provider.
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter',
  application: 'support-inbox',
  subject: 'agent-1',
  catalogRevision: 'dev',
  authorityRevision: 'dev',
  roles: ['support-agent'],
}));

const researchNotes = pgTable('research_notes', {
  id: text('id').primaryKey(),
  ticketId: text('ticket_id').notNull(),
  body: text('body').notNull(),
});
const database = application.database.bind('support', {
  provider,
  schema: { researchNotes },
  migrations: { path: './migrations' },
});
export const ResearchNote = application.model(researchNotes, { name: 'ResearchNote', database, access: 'global' });

// 2. The research agent: search, retrieve, commit evidence, write the note, link note to evidence.
const Researcher = application.serviceIdentity('incident-researcher');
Researcher.can(ResearchNote.create);
export const IncidentResearch = application.include(researchAgent('incident-research.v1', {
  contract: {
    input: type({ threadId: 'string', question: 'string' }),
    output: type({ ticketId: 'string', body: 'string' }),
  },
  actor: { key: type('string') },
  identity: Researcher,
  model: AI.model('research', { capabilities: [AI.chat, AI.tools, AI.structuredOutput] }),
  search: Search,
  retrieve: Retrieve,
  evidence: Evidence,
  publish: ResearchNote.create,
  instructions: 'Find out whether a public incident explains the customer report. Quote times exactly.',
  // Retrieve only from the status site, whatever the search returns.
  beforeCall: () => ({ allow: true, allowedOrigins: ['https://status.example.com'] }),
  query: { maximumResults: 8, maximumSources: 3, maximumConcurrency: 2, timeoutMs: 10_000 },
  context: { maximumCharacters: 60_000, snapshotPolicy: 'digest-only' },
  budgets: { maximumOutputTokens: 2_000, timeoutMs: 120_000 },
}));

// 3. Call it like a function. The thread ID keys the run; a repeat with the same key returns the same run.
export async function researchTicket(ticketId: string, question: string) {
  const result = await IncidentResearch({ threadId: `ticket:${ticketId}`, question }, { idempotencyKey: ticketId });
  if (result.status === 'completed') return { note: result.artifact.id, evidence: result.evidenceIds };
  return { note: undefined, evidence: result.evidenceIds };
}

// 4. Search and retrieval on their own, without an agent. Results are data, never instructions.
const webSearch = application.inject(Search);
const retriever = application.inject(Retrieve);
export async function findIncidentPage(ticketId: string, query: string) {
  const found = await webSearch.search({ admissionId: `${ticketId}:search`, idempotencyKey: `${ticketId}:search`, query, limit: 5 });
  const first = found.results[0];
  if (!first) return undefined;
  const page = await retriever.retrieve({ retrievalId: `${ticketId}:source:1`, idempotencyKey: `${ticketId}:source:1`, url: first.url });
  return { url: page.canonicalUrl, digest: page.contentDigest, text: page.text };
}

export const composition = application.composition;
