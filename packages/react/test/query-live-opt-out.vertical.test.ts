import {
  type ApplicationOperationContract,
  ApplicationQueryClient,
  type ApplicationQuerySnapshot,
  type ApplicationQuerySubscriptionOptions,
  type ApplicationQueryTransport,
  createApplicationQueryOperation,
  queryInputKey,
} from '@archimancy/client';
import {
  ApplicationQueryClientProvider,
  useApplicationQuery,
  useApplicationQueryOperation,
  useApplicationSuspenseQueryOperation,
} from '@archimancy/react';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const SNAPSHOT_GENERATED_AT = '2026-07-15T12:00:00.000Z';

function makeSnapshot<TValue>(query: string, input: unknown, value: TValue): ApplicationQuerySnapshot<TValue> {
  return {
    kind: 'snapshot',
    protocol: 'archimancy.query/v1alpha1',
    query,
    inputKey: queryInputKey(input),
    value,
    cursor: 'cursor-1',
    capability: 'resumableInvalidation',
    generatedAt: SNAPSHOT_GENERATED_AT,
  };
}

describe('React query live opt-out and per-query staleTimeMs', () => {
  const contract: ApplicationOperationContract = {
    apiVersion: 'archimancy.operation/v1alpha1',
    kind: 'applicationOperation',
    id: 'catalog.items.list.v1',
    model: 'CatalogItem',
    name: 'list',
    operation: 'query',
    transport: 'query',
    version: '1',
    publicRoute: 'catalog.items.list.v1',
  };

  it('forwards { live: false, staleTimeMs } through bound useQuery without snapshot or subscription calls', async () => {
    vi.useFakeTimers({ now: Date.parse(SNAPSHOT_GENERATED_AT) + 200 });
    try {
      const snapshotCalls: string[] = [];
      const subscribeCalls: string[] = [];
      const transport: ApplicationQueryTransport = {
        async snapshot(query) {
          snapshotCalls.push(query);
          throw new Error('Hydrated snapshot-only query must not refetch within staleTimeMs.');
        },
        subscribe(query) {
          subscribeCalls.push(query);
        },
      };
      const client = new ApplicationQueryClient(transport, { staleTimeMs: 0 });
      client.hydrate([makeSnapshot('catalog.items.list.v1', { category: 'books' }, ['Item A'])]);
      const querySpy = vi.spyOn(client, 'query');
      const itemsQuery = createApplicationQueryOperation<{ readonly category: string }, readonly string[]>(contract);

      function BoundView() {
        const result = itemsQuery({ category: 'books' }).useQuery({ live: false, staleTimeMs: 30_000 });
        return createElement('span', undefined, (result.data ?? []).join(','));
      }

      const html = renderToString(
        createElement(ApplicationQueryClientProvider, { client }, createElement(BoundView)),
      );
      expect(html).toContain('Item A');
      expect(querySpy).toHaveBeenCalledTimes(1);
      expect(querySpy).toHaveBeenCalledWith(
        'catalog.items.list.v1',
        { category: 'books' },
        { live: false, staleTimeMs: 30_000 },
      );

      // Subscribing to the returned store directly confirms 0 fetches and 0 live subscriptions.
      const store = querySpy.mock.results[0]?.value;
      const unmount = store?.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(snapshotCalls).toHaveLength(0);
      expect(subscribeCalls).toHaveLength(0);
      unmount?.();
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards { live: false, staleTimeMs } across useApplicationQuery, useApplicationQueryOperation, and useApplicationSuspenseQueryOperation', () => {
    const transport: ApplicationQueryTransport = {
      async snapshot() {
        throw new Error('Hydrated query must not fetch on SSR.');
      },
      subscribe() {
        throw new Error('live: false query must not subscribe.');
      },
    };
    const client = new ApplicationQueryClient(transport);
    client.hydrate([makeSnapshot('catalog.items.list.v1', { category: 'music' }, ['Track 1'])]);
    const querySpy = vi.spyOn(client, 'query');
    const options: ApplicationQuerySubscriptionOptions = { live: false, staleTimeMs: 30_000 };

    function AllHooks() {
      const a = useApplicationQuery<{ readonly category: string }, readonly string[]>('catalog.items.list.v1', { category: 'music' }, options);
      const b = useApplicationQueryOperation<{ readonly category: string }, readonly string[]>(contract, { category: 'music' }, options);
      const c = useApplicationSuspenseQueryOperation<{ readonly category: string }, readonly string[]>(contract, { category: 'music' }, options);
      return createElement('div', undefined, `${a.value?.[0]}|${b.data?.[0]}|${c.data[0]}`);
    }

    const html = renderToString(
      createElement(ApplicationQueryClientProvider, { client }, createElement(AllHooks)),
    );
    expect(html).toContain('Track 1|Track 1|Track 1');
    expect(querySpy).toHaveBeenCalledTimes(3);
    for (const call of querySpy.mock.calls) {
      expect(call).toEqual(['catalog.items.list.v1', { category: 'music' }, { live: false, staleTimeMs: 30_000 }]);
    }
  });

  it('keeps omitted options undefined when callers do not pass live or staleTimeMs', () => {
    const transport: ApplicationQueryTransport = {
      async snapshot() {
        throw new Error('Unexpected fetch');
      },
      subscribe() {},
    };
    const client = new ApplicationQueryClient(transport);
    client.hydrate([makeSnapshot('catalog.items.list.v1', { category: 'art' }, ['Print 1'])]);
    const querySpy = vi.spyOn(client, 'query');
    const itemsQuery = createApplicationQueryOperation<{ readonly category: string }, readonly string[]>(contract);

    function DefaultView() {
      const result = itemsQuery({ category: 'art' }).useQuery();
      return createElement('span', undefined, (result.data ?? []).join(','));
    }

    const html = renderToString(
      createElement(ApplicationQueryClientProvider, { client }, createElement(DefaultView)),
    );
    expect(html).toContain('Print 1');
    expect(querySpy).toHaveBeenCalledWith('catalog.items.list.v1', { category: 'art' }, undefined);
  });
});
