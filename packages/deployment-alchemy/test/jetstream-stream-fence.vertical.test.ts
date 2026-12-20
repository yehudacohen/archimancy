import { expect, it, vi } from 'vitest';
import { fencedApplicationJetStreamManager } from '../src/jetstream-stream.js';

it('checks the same borrowed claim before and after every supported stream API call', async () => {
  const sequence: string[] = [];
  const manager = { streams: {
    owner: 'exact-stream-api',
    async info(name: string) { sequence.push(`info:${name}:${this.owner}`); return name; },
    async add(name: string) { sequence.push(`add:${name}:${this.owner}`); return name; },
    async delete(name: string) { sequence.push(`delete:${name}:${this.owner}`); return true; },
  } };
  const fenced = fencedApplicationJetStreamManager(manager, async () => { sequence.push('current'); });
  expect(await fenced.streams.info('EVENTS')).toBe('EVENTS');
  expect(await fenced.streams.add('EVENTS')).toBe('EVENTS');
  expect(await fenced.streams.delete('EVENTS')).toBe(true);
  expect(sequence).toEqual(['current', 'info:EVENTS:exact-stream-api', 'current',
    'current', 'add:EVENTS:exact-stream-api', 'current', 'current', 'delete:EVENTS:exact-stream-api', 'current']);
});

it('refuses a lost claim before the effect and preserves loss after an effect', async () => {
  const add = vi.fn(async () => 'created');
  const lost = new Error('borrowed claim retired');
  const before = fencedApplicationJetStreamManager({ streams: { add } }, async () => { throw lost; });
  await expect(before.streams.add()).rejects.toBe(lost);
  expect(add).not.toHaveBeenCalled();
  let checks = 0;
  const after = fencedApplicationJetStreamManager({ streams: { add } }, async () => { if (++checks === 2) throw lost; });
  await expect(after.streams.add()).rejects.toBe(lost);
  expect(add).toHaveBeenCalledTimes(1);
});

it('fails closed for unsupported synchronous iterator APIs without invoking them', () => {
  const list = vi.fn(() => ({ next: () => ({ done: true }) }));
  const manager = fencedApplicationJetStreamManager({ streams: { list } }, async () => {});
  expect(() => manager.streams.list()).toThrow('BORROWED_SCOPE_API_UNSUPPORTED');
  expect(list).not.toHaveBeenCalled();
});

it('keeps the exact failed request when its diagnostic observer also throws', async () => {
  const original = new Error('neutral request failure');
  const info = vi.fn(async () => { throw original; });
  const observer = vi.fn(() => { throw new Error('neutral observer failure'); });
  const manager = fencedApplicationJetStreamManager({ streams: { info } }, async () => {}, observer);
  await expect(manager.streams.info()).rejects.toBe(original);
  expect(info).toHaveBeenCalledOnce();
  expect(observer).toHaveBeenCalledWith(original, { step: 'stream-info', elapsedMs: expect.any(Number) });
});
