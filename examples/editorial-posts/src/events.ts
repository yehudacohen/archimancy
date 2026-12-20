import { event, type } from '@archimancy/archimancy/dsl';

export const PostPublished = event('editorial.post-published.v1', {
  payload: type({
    postId: 'string',
    body: 'string',
    publishedAt: 'string',
  }),
});

export const TimelineEntry = type({
  id: 'string',
  body: 'string',
  publishedAt: 'string',
});

export type TimelineEntryValue = typeof TimelineEntry.infer;
