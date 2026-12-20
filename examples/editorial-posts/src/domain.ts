import type { ApplicationOnlineQuerySource, ApplicationRelationalContext } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application } from './app';
import { mainDatabaseProvider } from './environments';
import { PostPublished, TimelineEntry, type TimelineEntryValue } from './events';
import { posts } from './schema';

export const database = application.database.bind('main', {
  provider: mainDatabaseProvider,
  schema: { posts },
  migrations: '../drizzle',
});

export const Post = application.model(posts, {
  name: 'Post',
  database,
});

/**
 * Transactional outbox boundary: `PostPublished` is emitted inside the same
 * PostgreSQL transaction that transitions a post into the `published` state.
 * In v0.9, domain events can only be emitted inside a managed model transaction.
 */
Post.update.beforeCommit({ history: true }, async function emitWhenPublished(post, input, context) {
  if (input.patch.state !== 'published') return;
  const publishedAt = input.patch.publishedAt ?? post.value.publishedAt ?? context.now;
  post.patch({ spec: { publishedAt } });
  PostPublished.emit({
    postId: post.id,
    body: post.value.body,
    publishedAt,
  });
});

export const PublishedPosts = application.stream(PostPublished, {
  database,
  retention: {
    maxAgeSeconds: 30 * 24 * 60 * 60,
    maxMessages: 1_000_000,
  },
  partitionBy: () => 'global',
  authorize: ({ principal }) => principal.id.length > 0,
});

/**
 * Generation-scoped online projection: keeps the newest published posts in the
 * bound IndexStore with declarative rebuild and retention policies.
 */
export const HomeTimeline = PublishedPosts.project(
  TimelineEntry,
  function homeTimeline(event, output) {
    return output.upsert({
      partition: 'global',
      key: event.postId,
      score: Date.parse(event.publishedAt),
      value: {
        id: event.postId,
        body: event.body,
        publishedAt: event.publishedAt,
      },
    });
  },
)
  .rebuildFrom(Post, (post, rebuild) =>
    post.state === 'published' && post.publishedAt !== null
      ? rebuild.source({
          postId: post.id,
          body: post.body,
          publishedAt: post.publishedAt,
        })
      : rebuild.skip(),
  )
  .retain({
    maxItemsPerPartition: 500,
    maxPartitions: 1,
    maxAge: '30d',
  });

/**
 * Append-only analytical projection derived from the same `PublishedPosts` stream.
 */
export const PublishingAnalytics = PublishedPosts.project(
  type({
    eventId: 'string',
    hour: 'string',
    posts: 'number',
  }),
  function publishingAnalytics(event, output) {
    return output.append({
      eventId: output.sourceId,
      hour: event.publishedAt.slice(0, 13),
      posts: 1,
    });
  },
);

export async function readHomeTimeline(
  input: { readonly limit?: number },
  context: ApplicationRelationalContext & {
    readonly principal: { readonly id: string };
    readonly source: ApplicationOnlineQuerySource<TimelineEntryValue>;
  },
) {
  const page = await context.source.page({
    partitions: ['global'],
    limit: Math.min(input.limit ?? 20, 50),
  });
  return page.items;
}

export const PostHomeTimeline = Post.view(
  {
    input: type({ 'limit?': 'number.integer >= 1' }),
    output: TimelineEntry.array(),
    source: HomeTimeline,
    authorize: ({ principal }) => principal.id.length > 0,
    budgets: {
      maxRows: 50,
      maxResultBytes: 128_000,
      timeoutMs: 2_000,
    },
  },
  readHomeTimeline,
);
