import { application } from './app';
import {
  database,
  HomeTimeline,
  Post,
  PostHomeTimeline,
  PublishedPosts,
  PublishingAnalytics,
  readHomeTimeline,
} from './domain';
import { customKubernetesProfile, environments, MainDatabase } from './environments';
import { PostPublished, TimelineEntry, type TimelineEntryValue } from './events';
import {
  applyReviewDecision,
  EditorialWorker,
  PostReview,
  ReviewAndPublish,
  ReviewRequests,
  runEditorialReview,
  StartReviewOnCreate,
  startReviewForCreatedPost,
} from './workflow';

export const editorialGateway = application.gateway('editorial', {
  queries: [PostHomeTimeline],
  commands: [Post.create, Post.update],
  subscriptions: [ReviewRequests],
  authorizeCommand: ({ principal }) => principal.id.length > 0,
});

export {
  application,
  applyReviewDecision,
  customKubernetesProfile,
  database,
  EditorialWorker,
  environments,
  HomeTimeline,
  MainDatabase,
  Post,
  PostHomeTimeline,
  PostPublished,
  PostReview,
  PublishedPosts,
  PublishingAnalytics,
  readHomeTimeline,
  ReviewAndPublish,
  ReviewRequests,
  runEditorialReview,
  StartReviewOnCreate,
  startReviewForCreatedPost,
  TimelineEntry,
  type TimelineEntryValue,
};

export const composition = application.composition;
