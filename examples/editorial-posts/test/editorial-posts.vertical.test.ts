import {
  applicationGraphFor,
  installApplicationWorkflowSignalRuntimeResolver,
  setApplicationWorkflowRuntimeFactory,
} from '@archimancy/archimancy';
import { compileTypeKroComposition, discoverApplicationGraph } from '@archimancy/compiler';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  composition,
  environments,
  HomeTimeline,
  PostHomeTimeline,
  PostPublished,
  PostReview,
  PublishingAnalytics,
  readHomeTimeline,
  ReviewAndPublish,
  ReviewRequests,
  runEditorialReview,
  startReviewForCreatedPost,
  type TimelineEntryValue,
} from '../src/application';

const exampleRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('editorial-posts v0.1.0 example', () => {
  it('composes the full editorial graph and explains local and production environments', () => {
    const graph = applicationGraphFor(composition);
    expect(graph).toBeDefined();

    const nodes = graph?.nodes ?? [];
    expect(nodes.some((node) => node.kind === 'model' && node.name === 'Post')).toBe(true);
    expect(nodes.some((node) => node.kind === 'workflow' && node.name === 'editorial.review-and-publish.v1')).toBe(true);
    expect(nodes.some((node) => node.kind === 'workflow' && node.name === 'editorial.apply-review-decision.v1')).toBe(true);
    expect(nodes.some((node) => node.kind === 'stream' && node.id.includes('post-published'))).toBe(true);
    expect(nodes.some((node) => node.kind === 'query' && node.id.includes('readHomeTimeline'))).toBe(true);
    expect(nodes.some((node) => node.kind === 'gateway' && node.name === 'editorial')).toBe(true);

    expect(Object.keys(environments.environments)).toEqual(['local', 'production']);
    const localExplain = environments.explain('local');
    expect(localExplain.application).toBe('editorial-posts');
    expect(localExplain.databases).toEqual(['main']);
    expect(localExplain.target).toBe('local');
    expect(localExplain.providers.some((entry) => entry.token === 'IndexStore')).toBe(true);
    expect(localExplain.providers.some((entry) => entry.token === 'AnalyticalDatabase')).toBe(true);
  });

  it('passes real compiler discovery and full Kubernetes profile compilation', async () => {
    const entrypoint = join(exampleRoot, 'src/application.ts');
    const discovered = await discoverApplicationGraph(entrypoint, 'composition');
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);

    const outDir = mkdtempSync(join(tmpdir(), 'archimancy-editorial-posts-'));
    try {
      const compiled = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'composition',
        outDir,
        profile: 'custom-k8s',
        runtimeVersionRange: '^0.1.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: true,
          allowedHostImports: [],
          sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false },
        },
      });
      expect(compiled.ok, compiled.ok ? undefined : compiled.error.message).toBe(true);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('starts ReviewAndPublish with a deterministic idempotency key when a post is created', async () => {
    const started: unknown[] = [];
    const unused = async (): Promise<never> => {
      throw new Error('not used in this test');
    };
    const restore = setApplicationWorkflowRuntimeFactory(async () => ({
      async start(contract, input, metadata) {
        started.push({ contract, input, idempotencyKey: metadata?.idempotencyKey });
        return { id: 'wf-run-1', result: unused, cancel: async () => {} };
      },
      run: unused,
      attach: unused,
      schedule: unused,
      reconcileSchedule: unused,
      signal: unused,
    }));

    try {
      await startReviewForCreatedPost({
        operation: 'create',
        identity: 'post-42',
        value: {
          id: 'post-42',
          body: 'Announcing archimancy v0.9',
          state: 'draft',
          publishedAt: null,
        },
        revision: '1',
      });

      expect(started).toEqual([
        {
          contract: ReviewAndPublish.definition.id,
          input: { postId: 'post-42', body: 'Announcing archimancy v0.9' },
          idempotencyKey: 'review:post-42',
        },
      ]);
    } finally {
      restore();
    }
  });

  it('enforces editor-role authorization on ReviewRequests SSE subscription', async () => {
    expect(
      // typecast: a principal fixture with only the fields the subscription authorizer reads.
      await ReviewRequests.authorize({
        id: 'ed-1',
        roles: ['editor'],
      } as Parameters<typeof ReviewRequests.authorize>[0]),
    ).toBe(true);
    expect(
      // typecast: a principal fixture with only the fields the subscription authorizer reads.
      await ReviewRequests.authorize({
        id: 'reader-1',
        roles: ['reader'],
      } as Parameters<typeof ReviewRequests.authorize>[0]),
    ).toBe(false);
  });

  it('drives ReviewAndPublish across approve, reject, and expired branches and projects published posts into HomeTimeline, PublishingAnalytics, and PostHomeTimeline', async () => {
    type SignalDecisionKind = 'approve' | 'reject' | 'expired';

    const runBranch = async (branch: SignalDecisionKind) => {
      const emittedSignals: Array<{
        readonly id: string;
        readonly expiresIn: string;
        readonly authorize: readonly unknown[];
      }> = [];

      const unused = async (): Promise<never> => {
        throw new Error('not used in this test');
      };

      const restoreWorkflow = setApplicationWorkflowRuntimeFactory(async () => ({
        async run<TInput extends object, TOutput extends object>(_contract: string, input: TInput) {
          // typecast: the echo workflow fake returns its input as the declared output for this test.
          return input as unknown as TOutput;
        },
        start: unused,
        attach: unused,
        schedule: unused,
        reconcileSchedule: unused,
        signal: unused,
      }));

      const restoreSignal = installApplicationWorkflowSignalRuntimeResolver(() => ({
        async emit(definition, options) {
          emittedSignals.push({
            id: definition.id,
            expiresIn: String(options.expiresIn),
            authorize: options.authorize ?? [],
          });
          const reference = {
            $type: 'archimancy.signal/v1' as const,
            contract: {
              id: definition.id,
              name: definition.name,
              version: definition.version,
            },
            issuance: { id: `sig-${branch}` },
            expiresAt: '2026-12-18T12:00:00.000Z',
          };
          // typecast: the fake gateway call is the callable shape the runtime expects, assembled with its metadata.
          return Object.assign(
            async () => ({
              value:
                branch === 'expired'
                  ? { status: 'expired' as const, signal: reference, expiredAt: reference.expiresAt }
                  : { status: 'action' as const, action: branch, signal: reference },
              async match(matcher: {
                readonly approve: (payload: { readonly comment?: string }) => Promise<unknown>;
                readonly reject: (payload: { readonly reason: string }) => Promise<unknown>;
                readonly expired: (payload: object) => Promise<unknown>;
              }) {
                if (branch === 'approve') return matcher.approve({ comment: 'Looks good' });
                if (branch === 'reject') return matcher.reject({ reason: 'Needs sources' });
                return matcher.expired({ status: 'expired', signal: reference, expiredAt: reference.expiresAt });
              },
            }),
            reference,
            { issueReceipt: { id: `receipt-${branch}` } },
          ) as never;
        },
      }));

      try {
        const result = await runEditorialReview(
          { postId: `post-${branch}`, body: `Body for ${branch}` },
          { now: async () => new Date('2026-12-17T12:00:00.000Z') },
        );
        return { result, emittedSignals };
      } finally {
        restoreSignal();
        restoreWorkflow();
      }
    };

    const approved = await runBranch('approve');
    expect(approved.emittedSignals).toEqual([
      {
        id: PostReview.signal.id,
        expiresIn: '24h',
        authorize: [{ role: 'editor' }],
      },
    ]);
    expect(approved.result).toEqual({
      postId: 'post-approve',
      state: 'published',
      publishedAt: '2026-12-17T12:00:00.000Z',
    });

    const rejected = await runBranch('reject');
    expect(rejected.result).toEqual({
      postId: 'post-reject',
      state: 'rejected',
      publishedAt: null,
    });

    const expired = await runBranch('expired');
    expect(expired.result).toEqual({
      postId: 'post-expired',
      state: 'expired',
      publishedAt: null,
    });

    // Project the published event into HomeTimeline (online IndexStore projection)
    const publishedEvent = {
      postId: 'post-approve',
      body: 'Body for approve',
      publishedAt: '2026-12-17T12:00:00.000Z',
    };
    const eventMeta = {
      id: 'evt-1',
      sequence: 1,
      recordedAt: '2026-12-17T12:00:00.000Z',
      partitionKey: 'global',
    };
    const mapped = HomeTimeline.map(publishedEvent, eventMeta);
    expect(mapped).toBeDefined();
    expect(Array.isArray(mapped) ? mapped.length : 1).toBe(1);
    // typecast: the map result was asserted defined with exactly one row just above.
    const row = Array.isArray(mapped) ? mapped[0]! : mapped!;
    expect(HomeTimeline.partitionBy(row)).toBe('global');
    expect(HomeTimeline.key(row)).toBe('post-approve');
    expect(HomeTimeline.score(row)).toBe(Date.parse('2026-12-17T12:00:00.000Z'));
    const entry: TimelineEntryValue = HomeTimeline.value(row);
    expect(entry).toEqual({
      id: 'post-approve',
      body: 'Body for approve',
      publishedAt: '2026-12-17T12:00:00.000Z',
    });

    // Project the same stream event into PublishingAnalytics (append-only projection)
    const analyticsRows = PublishingAnalytics.project(publishedEvent, eventMeta);
    expect(analyticsRows).toEqual([
      {
        eventId: 'evt-1',
        hour: '2026-12-17T12',
        posts: 1,
      },
    ]);

    // Read projected entries through the PostHomeTimeline view handler
    const timelineItems = await readHomeTimeline(
      { limit: 10 },
      // typecast: a request context fixture with only the fields the view handler reads.
      {
        principal: { id: 'reader-1' },
        source: {
          async page({ partitions, limit }: { readonly partitions: readonly string[]; readonly limit: number }) {
            expect(partitions).toEqual(['global']);
            expect(limit).toBe(10);
            return { items: [entry] };
          },
        },
      } as never,
    );
    expect(timelineItems).toEqual([entry]);
  });
});
