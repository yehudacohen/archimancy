// typecast-file-boundary: Neutral admission and SQL test doubles isolate the feed worker HTTP single-flight poll guard.
import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { type } from 'arktype';
import { describe, expect, it, vi } from 'vitest';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

function createInMemoryFeedSql(): ApplicationPostgresSql {
  let cursorRow: Record<string, unknown> | undefined;
  let txChain: Promise<unknown> = Promise.resolve();
  const runQuery = async (query: string, params: readonly unknown[] = []): Promise<readonly Record<string, unknown>[]> => {
    const sql = query.trim();
    if (sql.includes('to_regclass')) {
      return [{ present: Array.isArray(params[0]) ? params[0].length : 5 }];
    }
    if (sql.startsWith('INSERT INTO archimancy_feed_cursors')) {
      if (!cursorRow) {
        cursorRow = {
          feed: params[0],
          generation: 1,
          serving_generation: 1,
          phase: 'polling',
          cursor: null,
          resync_cursor: null,
          resync_since: null,
          resync_deltas_dropped: false,
          reset_reason: null,
          retire_generation: null,
          retire_cursor: null,
          automatic_resync: null,
          paused: false,
          updated_at: new Date().toISOString(),
        };
        return [{ generation: 1 }];
      }
      return [];
    }
    if (sql.includes('FROM archimancy_feed_cursors') || sql.includes('LEFT JOIN archimancy_feed_cursors')) {
      return cursorRow ? [{ ...cursorRow }] : [];
    }
    if (sql.startsWith('UPDATE archimancy_feed_cursors')) {
      if (cursorRow) {
        cursorRow = {
          ...cursorRow,
          generation: params[1],
          cursor: params[2],
          phase: params[3],
          resync_cursor: params[4],
          reset_reason: params[5],
          retire_generation: params[6],
          retire_cursor: params[7],
          automatic_resync: params[8] ? JSON.parse(String(params[8])) : null,
          resync_since: params[9],
          resync_deltas_dropped: params[10] === true,
          updated_at: new Date().toISOString(),
        };
      }
      return [];
    }
    return [];
  };
  const tx: ApplicationPostgresTransactionSql = {
    json: (value: unknown) => JSON.stringify(value),
    unsafe: (query, params) => runQuery(query, params),
  };
  return {
    json: (value: unknown) => JSON.stringify(value),
    unsafe: (query, params) => runQuery(query, params),
    begin: <T>(work: (transaction: ApplicationPostgresTransactionSql) => Promise<T>) => {
      const next = txChain.then(() => work(tx));
      txChain = next.catch(() => undefined);
      return next;
    },
    end: async () => undefined,
  };
}

vi.mock('../src/postgres-runtime-loader.js', () => ({
  createApplicationPostgresSql: async () => createInMemoryFeedSql(),
}));

import { feed } from '../src/application-feed-declaration.js';
import { applicationFeedInternalAdmission, createApplicationFeedWorker } from '../src/feed-runtime.js';

describe('feed worker HTTP overlapping poll single-flight guard', () => {
  it('returns immediately with pages: 0 for overlapping poll ticks while still serving webhooks and subsequent polls', async () => {
    const internalSecret = 'neutral-feed-worker-secret-of-32-bytes';
    const admission: ApplicationAdmissionInvocationContextV1 = {
      apiVersion: 'archimancy.admission/v1',
      principal: {
        id: 'poller',
        kind: 'service',
        identity: { id: 'poller', kind: 'service', issuer: 'test', subject: 'poller' },
        authenticationMethod: 'test',
        audience: ['items'],
        trustedContextDigest: 'sha256:poller',
        catalogRevision: 'v1',
        authorityRevision: 'v1',
        admittedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
      authorityRevision: 'v1',
      trustedContext: { values: {}, digest: 'sha256:poller' },
      operation: { id: 'archimancy://feeds/example.overlap.v1/operations/poll', transport: 'schedule' },
      correlationId: 'poll-overlap',
    };
    const signedAdmission = await applicationFeedInternalAdmission(internalSecret).sign(admission);

    let fetchCalls = 0;
    const handled: string[] = [];
    let releaseFirstFetch!: () => void;
    const firstFetchGate = new Promise<void>((resolve) => { releaseFirstFetch = resolve; });
    let firstFetchEntered!: () => void;
    const enteredFirstFetch = new Promise<void>((resolve) => { firstFetchEntered = resolve; });

    const definition = feed('example.overlap.v1', {
      item: type({ id: 'string' }),
      key: (item) => item.id,
      poll: {
        async fetch({ cursor }) {
          fetchCalls += 1;
          if (fetchCalls === 1) {
            firstFetchEntered();
            await firstFetchGate;
            return { items: [{ id: 'poll-1' }], cursor: '1', more: false };
          }
          return { items: [{ id: 'poll-2' }], cursor: cursor === '1' ? '2' : '1', more: false };
        },
      },
      resync: { async page() { return { items: [], cursor: '0', done: true }; } },
      handle(item) { handled.push(item.id); },
    }).definition;

    const worker = createApplicationFeedWorker({
      definition,
      databaseUrl: 'postgres://unused',
      internalSecret,
    });
    const post = (action: 'poll' | 'deliver', items?: readonly unknown[]) =>
      worker.handle(new Request('http://127.0.0.1/v1/feed', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${internalSecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          apiVersion: 'archimancy.feedRequest/v1alpha1',
          feed: 'example.overlap.v1',
          action,
          ...(items ? { items } : {}),
          admission: signedAdmission,
        }),
      }));

    try {
      const firstPoll = post('poll');
      await enteredFirstFetch;

      // Overlapping poll tick returns immediately without calling fetch() a second time.
      const overlappingPollResponse = await post('poll');
      expect(overlappingPollResponse.status).toBe(200);
      expect(await overlappingPollResponse.json()).toMatchObject({
        ok: true,
        result: { pages: 0, handled: 0, duplicates: 0 },
      });
      expect(fetchCalls).toBe(1);

      // Webhook deliver is NOT skipped while a poll is in flight.
      const webhookResponse = await post('deliver', [{ id: 'webhook-1' }]);
      expect(webhookResponse.status).toBe(200);
      expect(await webhookResponse.json()).toMatchObject({
        ok: true,
        result: { handled: 1, duplicates: 0 },
      });

      releaseFirstFetch();
      const firstPollResponse = await firstPoll;
      expect(firstPollResponse.status).toBe(200);
      expect(await firstPollResponse.json()).toMatchObject({
        ok: true,
        result: { pages: 1, handled: 1, cursor: '1' },
      });

      // After the first poll finishes, the next poll runs normally.
      const nextPollResponse = await post('poll');
      expect(nextPollResponse.status).toBe(200);
      expect(await nextPollResponse.json()).toMatchObject({
        ok: true,
        result: { pages: 1, handled: 1, cursor: '2' },
      });
      expect(fetchCalls).toBe(2);
      expect(handled).toEqual(['webhook-1', 'poll-1', 'poll-2']);
    } finally {
      await worker.close();
    }
  });
});
