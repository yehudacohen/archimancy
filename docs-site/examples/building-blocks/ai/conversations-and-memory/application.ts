import { AI } from '@archimancy/ai';
import {
  app, Database,
  IdentityProvider,
  postgres,
  TransactionalDatabase,
  trustedContext,
  type,
} from '@archimancy/archimancy';
import { conversations } from '@archimancy/conversations';
import { chat } from '@tanstack/ai';
import { and, asc, desc, eq, gt } from 'drizzle-orm';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('support-inbox', { namespace: 'support-inbox' });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
  profile.provide(AI, AI.deterministic({ fixture: { response: 'Here is a draft reply for the customer.' } }));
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
  // Conversations are scoped rows; PostgreSQL row-level security enforces each person's scope.
  access: postgres.rls({
    context: trustedContext('principalScope', { schema: type('string') }),
    column: 'principalScope',
    default: 'global',
  }),
});
export const Ticket = application.model(tickets, { name: 'Ticket', database });

// 1. The conversation models: Conversation, Message, ProtocolRun, RunEvent and Memory.
export const Conversations = application.include(conversations);
const { Conversation, Message, Memory } = Conversations;

// 2. An assistant that helps a support agent answer a customer. Its runs are saved as conversations.
const Assistant = application.serviceIdentity('reply-assistant');
Assistant.can(Ticket.update);
export const ReplyAssistant = application.agent('reply-assistant', {
  identity: Assistant,
  model: AI.model('reply', { capabilities: [AI.chat, AI.tools, AI.streaming] }),
  instructions: 'Help the support agent write a short, accurate reply to the customer.',
  tools: [Ticket.update],
}, async (request, context) => chat({
  adapter: context.tanstack.adapter,
  messages: request.messages,
  threadId: request.threadId,
  runId: context.runId,
  tools: context.tanstack.tools,
  context: context.tanstack.execution,
}));

// 3. The signed-in person's recent conversations, newest first.
export const RecentConversations = Conversation.view({
  input: type({}),
  output: type({ id: 'string', 'title?': 'string | null', updatedAt: 'string' }).array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 50, timeoutMs: 2_000 },
}, async function recentConversations(_input, context) {
  return context.database(database)
    .select({ id: Conversation.id, title: Conversation.title, updatedAt: Conversation.updatedAt })
    .from(Conversation)
    .orderBy(desc(Conversation.updatedAt))
    .limit(50);
});

// 4. One conversation's messages in order. Row-level security hides other people's conversations.
export const ConversationMessages = Message.view({
  input: type({ conversationId: 'string' }),
  output: type({ id: 'string', role: "'system' | 'user' | 'assistant' | 'tool'", content: 'unknown', createdAt: 'string' }).array(),
  database,
  reads: [Conversation],
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 1_000, timeoutMs: 2_000 },
}, async function conversationMessages(input, context) {
  return context.database(database)
    .select({ id: Message.id, role: Message.role, content: Message.content, createdAt: Message.createdAt })
    .from(Message)
    .where(eq(Message.conversationId, input.conversationId))
    .orderBy(asc(Message.revision))
    .limit(1_000);
});

// 5. Memory: notes your code keeps between conversations, each with a namespace and an expiry.
export const CustomerNotes = Memory.view({
  input: type({ namespace: 'string' }),
  output: type({ id: 'string', content: 'unknown' }).array(),
  database,
  authorize: ({ principal }) => principal.id.length > 0,
  budgets: { maxRows: 20, timeoutMs: 1_000 },
}, async function customerNotes(input, context) {
  return context.database(database)
    .select({ id: Memory.id, content: Memory.content })
    .from(Memory)
    .where(and(eq(Memory.namespace, input.namespace), gt(Memory.retentionUntil, new Date().toISOString())))
    .orderBy(desc(Memory.updatedAt))
    .limit(20);
});

application.role('support-agent').can(RecentConversations, ConversationMessages, CustomerNotes, Memory.create);

export const composition = application.composition;
