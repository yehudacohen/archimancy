import { rehydrateDurableWorkflowSchedules, createMemoryWorkflowScheduleStore } from '@archimancy/archimancy/workflow-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';

const snapshotCalls: string[][] = [];
const reconcileCalls: { contract: string; id: string; enabled: boolean; fencingRevision?: number }[] = [];
const actorSnapshots = new Map<string, {
  readonly contract: string;
  readonly scheduleId: string;
  readonly revision: string;
  readonly fencingRevision?: number;
  readonly enabled: boolean;
} | undefined>();

vi.mock('../src/host.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host.js')>();
  const mockClient = {
    applicationWorkflowSchedule: {
      get(key: string[]) {
        return {
          async snapshot() {
            snapshotCalls.push([...key]);
            return actorSnapshots.get(JSON.stringify(key));
          },
        };
      },
      getOrCreate(key: string[]) {
        return {
          async reconcile(request: {
            contract: string;
            schedule: { id: string; revision: string; enabled: boolean; fencingRevision?: number };
          }) {
            reconcileCalls.push({
              contract: request.contract,
              id: request.schedule.id,
              enabled: request.schedule.enabled,
              ...(request.schedule.fencingRevision !== undefined ? { fencingRevision: request.schedule.fencingRevision } : {}),
            });
            actorSnapshots.delete(JSON.stringify(key));
            return {
              id: request.schedule.id,
              revision: request.schedule.revision,
              ...(request.schedule.fencingRevision !== undefined ? { fencingRevision: request.schedule.fencingRevision } : {}),
              state: request.schedule.enabled ? 'unchanged' : 'removed',
            };
          },
        };
      },
    },
  };
  return {
    ...actual,
    acquireRivetClient: () => ({
      client: mockClient,
      async release() {},
    }),
  };
});

// static-import-exception: must import workflow-runtime after vi.mock('../src/host.js') registers the mock client.
const { createRivetWorkflowRuntime, deserializeRivetActorKey } = await import('../src/workflow-runtime.js');

describe('Rivet workflow schedule listing and orphan pruning', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    snapshotCalls.length = 0;
    reconcileCalls.length = 0;
    actorSnapshots.clear();
  });

  it('decodes serialized Rivet actor keys accurately including escapes and empty markers', () => {
    expect(deserializeRivetActorKey('/')).toEqual([]);
    expect(deserializeRivetActorKey(null)).toEqual([]);
    expect(deserializeRivetActorKey('neutral.alpha.v1/sched-1')).toEqual(['neutral.alpha.v1', 'sched-1']);
    expect(deserializeRivetActorKey('a\\/b/c\\\\d/\\0')).toEqual(['a/b', 'c\\d', '']);
  });

  it('paginates /actors, sends Bearer auth, skips destroyed and unrelated actors, and prunes orphans', async () => {
    const requestedUrls: string[] = [];
    const authHeaders: (string | null)[] = [];
    // typecast: stubs global fetch with minimal Rivet Engine /actors JSON responses.
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input));
      requestedUrls.push(url.toString());
      authHeaders.push(new Headers(init?.headers).get('authorization'));
      if (!url.searchParams.get('cursor')) {
        return new Response(JSON.stringify({
          actors: [
            { key: 'neutral.alpha.v1/active-sched', destroy_ts: null },
            { key: 'neutral.alpha.v1/destroyed-sched', destroy_ts: 1700000000000 },
            { key: 'neutral.unrelated.v1/sleeping-sched', destroy_ts: null },
          ],
          pagination: { cursor: 'page-2' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        actors: [
          { key: 'neutral.alpha.v1/orphan-sched', destroy_ts: null },
          { key: '~k/0123456789abcdef', destroy_ts: null },
        ],
        pagination: {},
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    // typecast: stubs global fetch with minimal Rivet Engine /actors JSON responses.
    }) as typeof globalThis.fetch;

    actorSnapshots.set(JSON.stringify(['neutral.alpha.v1', 'active-sched']), {
      contract: 'neutral.alpha.v1',
      scheduleId: 'active-sched',
      revision: 'rev-active',
      fencingRevision: 2,
      enabled: true,
    });
    actorSnapshots.set(JSON.stringify(['neutral.alpha.v1', 'orphan-sched']), {
      contract: 'neutral.alpha.v1',
      scheduleId: 'orphan-sched',
      revision: 'rev-orphan',
      fencingRevision: 5,
      enabled: true,
    });
    actorSnapshots.set(JSON.stringify(['~k', '0123456789abcdef']), {
      contract: 'neutral.alpha.v1',
      scheduleId: 'hashed-orphan',
      revision: 'rev-hash',
      fencingRevision: 9,
      enabled: true,
    });

    const runtime = createRivetWorkflowRuntime({
      endpoint: 'http://rivet.example.test:6420/',
      namespace: 'sample-ns',
      token: 'secret-token',
      pool: 'workflows',
    });

    const store = createMemoryWorkflowScheduleStore('sample-app');
    await store.record({
      applicationId: 'sample-app',
      contract: 'neutral.alpha.v1',
      scheduleId: 'active-sched',
      expression: '*/5 * * * *',
      revision: 'rev-active',
      fencingRevision: 2,
      enabled: true,
      input: {},
      metadata: {},
    });

    const summary = await rehydrateDurableWorkflowSchedules({
      runtime,
      store,
      contracts: ['neutral.alpha.v1'],
      pruneOrphans: true,
    });

    expect(requestedUrls).toEqual([
      'http://rivet.example.test:6420/actors?name=applicationWorkflowSchedule&namespace=sample-ns',
      'http://rivet.example.test:6420/actors?name=applicationWorkflowSchedule&namespace=sample-ns&cursor=page-2',
    ]);
    expect(authHeaders).toEqual(['Bearer secret-token', 'Bearer secret-token']);
    // Must NEVER wake sleeping actors belonging to unrelated contracts.
    expect(snapshotCalls).toEqual([
      ['neutral.alpha.v1', 'active-sched'],
      ['neutral.alpha.v1', 'orphan-sched'],
      ['~k', '0123456789abcdef'],
    ]);
    expect(summary).toEqual({
      total: 1,
      rehydrated: 0,
      unchanged: 1,
      stale: 0,
      pruned: 2,
    });
    expect(reconcileCalls).toEqual([
      { contract: 'neutral.alpha.v1', id: 'active-sched', enabled: true, fencingRevision: 2 },
      { contract: 'neutral.alpha.v1', id: 'orphan-sched', enabled: false, fencingRevision: 5 },
      { contract: 'neutral.alpha.v1', id: 'hashed-orphan', enabled: false, fencingRevision: 9 },
    ]);

    await runtime.close();
  });
});
