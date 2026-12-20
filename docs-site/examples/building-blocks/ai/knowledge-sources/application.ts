import { AI } from '@archimancy/ai';
import {
  app,
  Database,
  IdentityProvider,
  postgres,
  Search,
  search,
  TransactionalDatabase,
  trustedContext,
  type,
} from '@archimancy/archimancy';
import { assembleApplicationKnowledgeContext, knowledge } from '@archimancy/knowledge';
import { chat } from '@tanstack/ai';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
const workflow = application.workflow;
application.profile('local', (profile) => {
  const supportDb = Database.postgres.local();
  profile.provide(TransactionalDatabase.named('support'), supportDb);
  // Search on the same PostgreSQL database.
  profile.provide(Search, Search.postgres({ database: supportDb }));
  profile.provide(AI, AI.deterministic({ fixture: { response: 'You can download invoices from Billing > History.' } }));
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

const tickets = pgTable('tickets', {
  id: text('id').primaryKey(),
  subject: text('subject').notNull(),
  status: text('status').notNull().default('open'),
});
const database = application.database.bind('support', {
  provider,
  schema: { tickets },
  migrations: { path: './migrations' },
  access: postgres.rls({
    context: trustedContext('principalScope', { schema: type('string') }),
    column: 'principalScope',
    default: 'global',
  }),
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// 1. The knowledge source model: one row per help-center article, with its ingestion state.
export const { KnowledgeSource } = application.include(knowledge);

// 2. The index: ready articles, searchable by title and body.
export const HelpCenterSearch = KnowledgeSource.index(
  'help-center-search',
  search.filter(KnowledgeSource.id).as('id'),
  search.text(KnowledgeSource.title, { boost: 3 }).as('title'),
  search.text(KnowledgeSource.content).as('content'),
  search.filter(KnowledgeSource.sourceUrl).as('sourceUrl'),
  search.filter(KnowledgeSource.state).as('state'),
);

// 3. Ingestion: a step stores one article's text and marks it ready. It runs again if it fails.
const KnowledgeWorker = application.serviceIdentity('knowledge-worker');
KnowledgeWorker.can(KnowledgeSource.create);
export const importArticle = workflow(
  'help-center.import-article.v1',
  {
    input: type({ id: 'string', title: 'string', url: 'string', body: 'string' }),
    output: type({ chunkCount: 'number' }),
  },
  { identity: KnowledgeWorker, authority: [KnowledgeSource.create.all()], retries: 3, idempotencyKey: input => input.id },
  async (article) => {
    const content = article.body.trim().slice(0, 1_000_000);
    const chunkCount = Math.max(1, Math.ceil(content.length / 4_000));
    await KnowledgeSource.create({
      id: article.id,
      title: article.title,
      kind: 'article',
      sourceUrl: article.url,
      content,
      state: 'ready',
      processingStage: 'indexed',
      indexedAt: new Date().toISOString(),
      chunkCount,
    });
    return { chunkCount };
  },
);

// 4. The agent searches the index and answers from the articles it found, citing each by title.
const Drafter = application.serviceIdentity('reply-drafter');
Drafter.can(HelpCenterSearch.search, Ticket.update);
export const ReplyDrafter = application.agent('reply-drafter', {
  identity: Drafter,
  model: AI.model('reply', { capabilities: [AI.chat, AI.tools, AI.streaming] }),
  instructions: 'Answer from the help-center articles you are given. Cite each one as [Source: title].',
  tools: [Ticket.update],
}, async (request, context) => {
  const question = request.messages.flatMap(message =>
    'parts' in message ? message.parts.flatMap(part => (part.type === 'text' ? [part.content] : [])) : []).at(-1);
  const found = question
    ? await HelpCenterSearch.search({ text: question, where: { state: 'ready' }, limit: 5 })
    : undefined;
  const articles = assembleApplicationKnowledgeContext(
    (found?.hits ?? []).map(hit => ({ id: hit.document.id, title: hit.document.title, content: hit.document.content })),
    { maximumBytes: 24_000, maximumSourceBytes: 6_000 },
  );
  return chat({
    adapter: context.tanstack.adapter,
    systemPrompts: articles ? [`Help-center articles:\n\n${articles}`] : [],
    messages: request.messages,
    threadId: request.threadId,
    runId: context.runId,
    tools: context.tanstack.tools,
    context: context.tanstack.execution,
  });
});

application.role('support-agent').can(HelpCenterSearch.search);

export const composition = application.composition;
