import { app, Database, postgres, TransactionalDatabase, trustedContext, type } from '@archimancy/archimancy';
import {
  type ApplicationDocumentListInput,
  type ApplicationDocumentViewContext,
  applicationDocumentComments as DocumentComment,
  applicationDocumentDetailSchema,
  applicationDocumentRevisions as DocumentRevision,
  applicationDocuments as Document,
  applicationDocumentStateSchema,
  applicationDocumentSummarySchema,
  documents,
  listApplicationDocuments,
  loadApplicationDocument,
} from '@archimancy/documents';

export const application = app('support-inbox', { namespace: 'support-inbox' });

// Every document row carries a principal scope; here it is the support team the article belongs to.
const TeamScope = trustedContext('principalScope', { schema: type('string') });
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase.named('support'), Database.postgres.local());
});
const provider = application.inject(TransactionalDatabase.named('support'));
const database = application.database.bind('support', {
  provider,
  schema: {},
  migrations: '../drizzle',
  access: postgres.rls({ context: TeamScope, column: 'principalScope', default: 'global' }),
});
const teamScope = (context: ApplicationDocumentViewContext) => String(context.trustedContext.principalScope);

// Documents, revisions and comments, with their tables and migrations.
export const Documents = application.include(documents);

// Help-center articles the support team writes from resolved tickets.
export const ArticleList = Document.view(
  {
    input: type({ 'search?': 'string', 'state?': applicationDocumentStateSchema }),
    output: applicationDocumentSummarySchema.array(),
    database,
    authorize: ({ principal }) => principal.id.length > 0,
    budgets: { timeoutMs: 2_000, maxRows: 200 },
  },
  async function listArticles(input: ApplicationDocumentListInput, context: ApplicationDocumentViewContext) {
    return listApplicationDocuments(input, context, { database, scope: teamScope });
  },
);

export const ArticleDetail = Document.view(
  {
    input: type({ id: 'string' }),
    output: applicationDocumentDetailSchema.or('null'),
    database,
    reads: [DocumentRevision, DocumentComment],
    authorize: ({ principal }) => principal.id.length > 0,
    budgets: { timeoutMs: 2_000, maxRows: 100 },
  },
  async function loadArticle(input: { readonly id: string }, context: ApplicationDocumentViewContext) {
    return loadApplicationDocument(input, context, { database, scope: teamScope });
  },
);

// Which state changes each role may make. Content changes only while the article is a draft.
const transitions: Record<string, Record<string, string>> = {
  draft: { 'in-review': 'support-agent' },
  'in-review': { approved: 'support-lead', draft: 'support-lead' },
  approved: { published: 'support-lead' },
  published: { archived: 'support-lead' },
  archived: { draft: 'support-lead' },
};

// A new article is revision 1, recorded in the same transaction.
Document.create.beforeCommit({ history: true }, async function recordFirstRevision(document, _input, context) {
  const { id, title, body, summary, tags, state } = document.value;
  context.send(DocumentRevision.create, { id: `${id}:1`, documentId: id, revision: 1, title, body, summary, tags, state },
    { targetKey: `${id}:1` });
});

// Fields the server owns; a client patch may not set them.
const serverOwned = ['principalScope', 'createdByPrincipalId', 'version', 'revision', 'publishedAt', 'archivedAt', 'createdAt', 'updatedAt'];

// Every committed edit bumps the version and writes an immutable revision in the same transaction.
// The hook runs before the patch is applied: `document.value` is the stored article, `input.patch` the change.
Document.update.beforeCommit({ history: true }, async function recordArticleRevision(document, input, context) {
  if (serverOwned.some(field => field in input.patch)) throw new Error('Versions and publication times are set by the server.');
  const { state: requested, ...patch } = input.patch;
  const editsContent = ['title', 'body', 'summary', 'tags'].some(field => field in patch);
  if (editsContent && document.value.state !== 'draft') throw new Error('Only a draft article can be edited.');
  if (requested !== undefined && requested !== document.value.state) {
    const role = transitions[document.value.state]?.[requested];
    if (!role || !context.principal?.roles?.includes(role)) {
      throw new Error(`Moving an article from ${document.value.state} to ${requested} is not allowed.`);
    }
  }
  const version = document.value.version + 1;
  document.patch({
    spec: {
      version,
      updatedAt: context.now,
      ...(requested === 'published' ? { publishedAt: context.now } : {}),
      ...(requested === 'archived' ? { archivedAt: context.now } : {}),
    },
  });
  context.send(DocumentRevision.create, {
    id: `${document.value.id}:${version}`,
    documentId: document.value.id,
    revision: version,
    title: input.patch.title ?? document.value.title,
    body: input.patch.body ?? document.value.body,
    summary: input.patch.summary ?? document.value.summary,
    tags: input.patch.tags ?? document.value.tags,
    state: input.patch.state ?? document.value.state,
  }, { targetKey: `${document.value.id}:${version}` });
});

// Agents write drafts and send them to review; leads approve, publish and archive.
application.role('support-agent').can(Document.create, Document.update, DocumentComment.create, ArticleList, ArticleDetail);
application.role('support-lead').can(Document.update, DocumentComment.update, ArticleList, ArticleDetail);
