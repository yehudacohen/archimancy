import type { ApplicationModelCreateEvent } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { application, workflow } from './app';
import { Post } from './domain';

type PostRow = typeof Post.$inferSelect;

/**
 * Durable workflow signal paused for a human editor's decision.
 */
export const PostReview = workflow.signal('editorial.post-review.v1', {
  input: type({
    postId: 'string',
    body: 'string',
  }),
  actions: {
    approve: type({ 'comment?': 'string' }),
    reject: type({ reason: 'string' }),
  },
});

/**
 * Resumable SSE subscription delivering pending review signals to editors.
 */
export const ReviewRequests = PostReview.subscribe('editorial-review-requests', {
  delivery: 'sse',
  authorize: ({ principal }) => principal.roles?.includes('editor') === true,
});

application.role('editor').can(PostReview.read, PostReview.approve, PostReview.reject);

/**
 * Dedicated service identity granted only `Post.update` so workflow steps
 * mutate posts through explicit authority rather than ambient database access.
 */
export const EditorialWorker = application.serviceIdentity('editorial-worker');
EditorialWorker.can(Post.update);

const ReviewOutcome = type({
  postId: 'string',
  state: "'published' | 'rejected' | 'expired'",
  publishedAt: 'string | null',
});

export const applyReviewDecision = workflow(
  'editorial.apply-review-decision.v1',
  {
    input: type({
      postId: 'string',
      state: "'published' | 'rejected' | 'expired'",
      publishedAt: 'string | null',
    }),
    output: ReviewOutcome,
  },
  {
    identity: EditorialWorker,
    authority: [Post.update.all()],
    retries: 3,
  },
  async ({ postId, state, publishedAt }) => {
    await Post.update({
      identity: postId,
      patch: { state, publishedAt },
    });
    return { postId, state, publishedAt };
  },
);

/**
 * Durable editorial review coordinator: emits a 24-hour review signal to
 * editors, awaits their decision across restarts/redeploys, and commits the
 * resulting post transition (`published`, `rejected`, or `expired`).
 * Approving updates `Post` to `published`, which atomically emits
 * `PostPublished` from `Post.update.beforeCommit`.
 */
export async function runEditorialReview(
  input: { readonly postId: string; readonly body: string },
  context: { now(): Promise<Date> },
) {
  const review = await workflow.emitSignal(PostReview, {
    input: { postId: input.postId, body: input.body },
    target: { postId: input.postId },
    expiresIn: '24h',
    authorize: [{ role: 'editor' }],
  });
  const decision = await review();
  return decision.match({
    approve: async () => {
      const publishedAt = (await context.now()).toISOString();
      return applyReviewDecision(
        { postId: input.postId, state: 'published', publishedAt },
        { idempotencyKey: `${input.postId}:approve` },
      );
    },
    reject: async () =>
      applyReviewDecision(
        { postId: input.postId, state: 'rejected', publishedAt: null },
        { idempotencyKey: `${input.postId}:reject` },
      ),
    expired: async () =>
      applyReviewDecision(
        { postId: input.postId, state: 'expired', publishedAt: null },
        { idempotencyKey: `${input.postId}:expired` },
      ),
  });
}

export const ReviewAndPublish = workflow(
  'editorial.review-and-publish.v1',
  {
    input: type({
      postId: 'string',
      body: 'string',
    }),
    output: ReviewOutcome,
  },
  async (input, context) => runEditorialReview(input, context),
);

export async function startReviewForCreatedPost(created: ApplicationModelCreateEvent<PostRow>) {
  await ReviewAndPublish.start(
    { postId: created.value.id, body: created.value.body },
    { idempotencyKey: `review:${created.value.id}` },
  );
}

export const StartReviewOnCreate = Post.on.create(
  {
    retry: {
      maxAttempts: 3,
      initialDelayMs: 100,
      maxDelayMs: 2_000,
      deadLetter: true,
    },
  },
  startReviewForCreatedPost,
);
