// typecast-file-boundary: The neutral admission fixture stands in for a runtime-issued admission; the broken adapters
// return shapes their declared types forbid, as an untyped source would.
import { createServer } from 'node:http';
import {
  ApplicationFeedShapeError,
  checkApplicationFeedSourceConformance,
  createApplicationFeedRuntime,
  createDeterministicApplicationFeedStore,
  feed,
  type,
} from '@archimancy/archimancy';
import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';
import { type ApplicationAdmissionInvocationContextV1, createApplicationAdmissionContextV1 } from '@archimancy/core';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createApplicationFeedRuntimeClient } from '../src/feed-runtime.js';

const admission = Object.freeze({ kind: 'test-admission' }) as unknown as ApplicationAdmissionInvocationContextV1;
const disposers: (() => void)[] = [];
beforeEach(() => { disposers.push(installApplicationInvocationAdmissionResolver(() => admission)); });
afterEach(() => { for (const dispose of disposers.splice(0)) dispose(); });

const Item = type({ id: 'string', value: 'number' });
const neutralFeed = (id: string, fetch: () => Promise<unknown>, page: () => Promise<unknown> = async () => ({ items: [], done: true })) => feed(id, {
  item: Item, key: item => item.id,
  poll: { fetch: fetch as never }, resync: { page: page as never },
  async handle() {},
});
const refusal = (feedId: string, action: string, rule: string) =>
  expect.objectContaining({ code: 'APPLICATION_FEED_SHAPE_REFUSED', refusal: { feed: feedId, action, rule } });
const run = (handle: ReturnType<typeof neutralFeed>) => createApplicationFeedRuntime({ definition: handle.definition, store: createDeterministicApplicationFeedStore() });

it('refuses a source page that breaks a shape rule with the feed, the action and the rule, and no data', async () => {
  const pageShape = neutralFeed('neutral.shape.page.v1', async () => ({ entries: [{ id: 'secret-value' }] }));
  const error = await run(pageShape).poll().catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(ApplicationFeedShapeError);
  expect(error).toEqual(refusal('neutral.shape.page.v1', 'poll', 'poll.fetch returns { items, cursor?, more? } or { reset }'));
  expect(String(error)).not.toContain('secret-value');
  await expect(run(neutralFeed('neutral.shape.cursor.v1', async () => ({ items: [], cursor: 7 }))).poll())
    .rejects.toEqual(refusal('neutral.shape.cursor.v1', 'poll', 'cursor is a string'));
  await expect(run(neutralFeed('neutral.shape.reset.v1', async () => ({ reset: {} }))).poll())
    .rejects.toEqual(refusal('neutral.shape.reset.v1', 'poll', 'poll.fetch reset names a non-empty reason'));
  const item = run(neutralFeed('neutral.shape.item.v1', async () => ({ items: [{ id: 'secret-value', value: 'not-a-number' }] })));
  const itemError = await item.poll().catch((cause: unknown) => cause);
  expect(itemError).toEqual(refusal('neutral.shape.item.v1', 'poll', 'item matches the feed item schema'));
  expect(String(itemError)).not.toContain('secret-value');
  await expect(run(neutralFeed('neutral.shape.resync.v1', async () => ({ items: [] }), async () => ({ items: [] }))).resync())
    .rejects.toEqual(refusal('neutral.shape.resync.v1', 'resync', 'resync.page returns { items, cursor?, done }'));
  await expect(run(neutralFeed('neutral.shape.deliver.v1', async () => ({ items: [] }))).deliver([{ id: '', value: 1 }]))
    .rejects.toEqual(refusal('neutral.shape.deliver.v1', 'deliver', 'key returns a non-empty string'));
});

it('re-raises a feed worker\'s shape refusal as the typed error through the feed client', async () => {
  const body = { ok: false, error: 'APPLICATION_FEED_SHAPE_REFUSED',
    refusal: { feed: 'neutral.shape.remote.v1', action: 'poll', rule: 'resync.page returns { items, cursor?, done }' } };
  const server = createServer((_request, response) => { response.writeHead(502, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No fixture address');
    const client = createApplicationFeedRuntimeClient({ feed: 'neutral.shape.remote.v1', endpoint: () => `http://127.0.0.1:${address.port}`,
      internalSecret: () => 'neutral-internal-secret-of-at-least-32-bytes', admission: () => createApplicationAdmissionContextV1({
        admission: { principal: { id: 'principal:service:neutral', kind: 'service', identity: { id: 'neutral', kind: 'service', issuer: 'neutral', subject: 'neutral' },
          authenticationMethod: 'neutral', audience: ['archimancy://feeds/neutral.shape.remote.v1/poll'], trustedContextDigest: 'sha256:neutral',
          catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1', admittedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 600_000).toISOString() }, trustedContext: {} },
        operation: { id: 'archimancy://feeds/neutral.shape.remote.v1/poll', transport: 'schedule' }, correlationId: 'neutral-shape',
      }) });
    const error = await client.poll().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApplicationFeedShapeError);
    expect(error).toEqual(refusal('neutral.shape.remote.v1', 'poll', 'resync.page returns { items, cursor?, done }'));
  } finally { await new Promise(resolve => server.close(resolve)); }
});

it('checks a source adapter\'s conformance with the runtime\'s own shape rules', async () => {
  const pages = [{ items: [{ id: 'a', value: 1 }], cursor: '1', more: true }, { items: [{ id: 'b', value: 2 }], cursor: '2' }];
  const conforming = neutralFeed('neutral.conformance.ok.v1', async () => pages.shift() ?? { items: [] },
    async () => ({ items: [{ id: 'a', value: 1 }], cursor: '2', done: true }));
  expect(await checkApplicationFeedSourceConformance(conforming)).toEqual({ poll: { pages: 2, items: 2 }, resync: { pages: 1, items: 1, cursor: '2' } });
  const broken = neutralFeed('neutral.conformance.broken.v1', async () => ({ items: [{ id: 'a' }] }));
  await expect(checkApplicationFeedSourceConformance(broken))
    .rejects.toEqual(refusal('neutral.conformance.broken.v1', 'poll', 'item matches the feed item schema'));
});

// PostgreSQL text cannot hold NUL: a store that persists the value would fail with SQLSTATE 22021 while an in-memory
// store accepted it. Every store refuses it the same way, where the runtime computes the value.
it('refuses a NUL character in a key, entity, cursor, reset reason or since that a feed store would persist', async () => {
  await expect(run(neutralFeed('neutral.nul.key.v1', async () => ({ items: [] }))).deliver([{ id: 'part\u0000part', value: 1 }]))
    .rejects.toEqual(refusal('neutral.nul.key.v1', 'deliver', 'key contains no NUL character'));
  const Versioned = type({ id: 'string', entity: 'string', value: 'number' });
  const versioned = feed('neutral.nul.entity.v1', {
    item: Versioned, key: item => item.id, entity: item => item.entity, version: item => item.value,
    poll: { fetch: async () => ({ items: [] }) }, resync: { page: async () => ({ items: [], done: true }) },
    async handle() {},
  });
  const store = createDeterministicApplicationFeedStore();
  const entityError = await createApplicationFeedRuntime({ definition: versioned.definition, store })
    .deliver([{ id: 'item', entity: 'part\u0000secret', value: 1 }]).catch((cause: unknown) => cause);
  expect(entityError).toEqual(refusal('neutral.nul.entity.v1', 'deliver', 'entity contains no NUL character'));
  expect(String(entityError)).not.toContain('secret');
  expect(store.snapshot().versions).toEqual([]);
  await expect(run(neutralFeed('neutral.nul.cursor.v1', async () => ({ items: [], cursor: 'a\u0000b' }))).poll())
    .rejects.toEqual(refusal('neutral.nul.cursor.v1', 'poll', 'cursor contains no NUL character'));
  await expect(run(neutralFeed('neutral.nul.reset.v1', async () => ({ reset: { reason: 'a\u0000b' } }))).poll())
    .rejects.toEqual(refusal('neutral.nul.reset.v1', 'poll', 'reset reason contains no NUL character'));
  const since = feed('neutral.nul.since.v1', {
    item: Versioned, key: item => item.id, entity: item => item.entity, version: item => item.value,
    poll: { fetch: async () => ({ items: [] }) }, resync: { page: async () => ({ items: [], done: true, since: 'a\u0000b' }) },
    async handle() {},
  });
  await expect(createApplicationFeedRuntime({ definition: since.definition, store: createDeterministicApplicationFeedStore() }).resync())
    .rejects.toEqual(refusal('neutral.nul.since.v1', 'resync', 'since contains no NUL character'));
});
