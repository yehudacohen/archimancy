import { expect, it } from 'vitest';
import { settleCompilerEmissions, withCompilerEmissionConcurrency } from '../src/emission-settlement.js';

it('joins an earlier asynchronous emitter after a later synchronous preflight throws', async () => {
  let started!: () => void;
  const firstStarted = new Promise<void>(resolve => { started = resolve; });
  let release!: () => void;
  const firstReleased = new Promise<void>(resolve => { release = resolve; });
  const completed: string[] = [];
  const emission = settleCompilerEmissions(['first', 'second'], (name) => {
    if (name === 'second') throw new Error('second contract rejected');
    started();
    return firstReleased.then(() => { completed.push(name); return name; });
  });
  const outcome = emission.then(() => 'fulfilled', () => 'rejected');
  await firstStarted;
  try {
    expect(await Promise.race([
      outcome,
      new Promise<'pending'>(resolve => setImmediate(() => resolve('pending'))),
    ])).toBe('pending');
  } finally {
    release();
  }
  await expect(emission).rejects.toThrow('second contract rejected');
  expect(completed).toEqual(['first']);
});

it('joins later successes before reporting the first asynchronous failure', async () => {
  let release!: () => void;
  const secondReleased = new Promise<void>(resolve => { release = resolve; });
  const completed: string[] = [];
  const emission = settleCompilerEmissions(['first', 'second'], async name => {
    if (name === 'first') throw new Error('first bundle rejected');
    await secondReleased;
    completed.push(name);
    return name;
  });
  const outcome = emission.then(() => 'fulfilled', () => 'rejected');
  try {
    expect(await Promise.race([
      outcome,
      new Promise<'pending'>(resolve => setImmediate(() => resolve('pending'))),
    ])).toBe('pending');
  } finally {
    release();
  }
  await expect(emission).rejects.toThrow('first bundle rejected');
  expect(completed).toEqual(['second']);
});

it('keeps declared artifact order rather than completion order', async () => {
  let release!: () => void;
  const firstReleased = new Promise<void>(resolve => { release = resolve; });
  const completed: string[] = [];
  const emission = settleCompilerEmissions(['first', 'second'], async name => {
    if (name === 'first') await firstReleased;
    completed.push(name);
    return `${name}-artifact`;
  });
  await Promise.resolve();
  expect(completed).toEqual(['second']);
  release();
  expect(await emission).toEqual(['first-artifact', 'second-artifact']);
});

it('bounds native per-family preparation and retains declared results without exposing a partial failure', async () => {
  let release: () => void = () => {}; const gate = new Promise<void>(resolve => { release = resolve; });
  const began: number[] = [], finished: number[] = []; let active = 0, maximum = 0;
  const operation = withCompilerEmissionConcurrency(2, () => settleCompilerEmissions([0, 1, 2, 3, 4, 5], async item => {
    began.push(item); active++; maximum = Math.max(maximum, active); await gate;
    active--; finished.push(item); return 'item-' + item;
  }));
  await Promise.resolve(); expect(began).toEqual([0, 1]); release();
  expect(await operation).toEqual(['item-0', 'item-1', 'item-2', 'item-3', 'item-4', 'item-5']);
  expect(maximum).toBe(2); expect(finished).toHaveLength(6);
});

it.each([undefined, false, 0])('joins all bounded queued work and preserves the first declared failure: %s', async primary => {
  let release: () => void = () => {}; const gate = new Promise<void>(resolve => { release = resolve; });
  const finished: number[] = [];
  const operation = withCompilerEmissionConcurrency(1, () => settleCompilerEmissions([0, 1, 2], async item => {
    if (item === 0) throw primary;
    await gate; finished.push(item); if (item === 2) throw new Error('LATER_NEUTRAL_ERROR'); return item;
  }));
  const pending = operation.then(() => 'complete', () => 'failed');
  expect(await Promise.race([pending, new Promise(resolve => setImmediate(() => resolve('pending')))])).toBe('pending');
  release(); await expect(operation).rejects.toBe(primary); expect(finished).toEqual([1, 2]);
});

it('joins an already-started bounded emitter before surfacing a sparse input refusal', async () => {
  let release: () => void = () => {}; const gate = new Promise<void>(resolve => { release = resolve; });
  const items = [0, 1]; delete items[1]; let finished = false;
  const operation = withCompilerEmissionConcurrency(2, () => settleCompilerEmissions(items, async item => { await gate; finished = true; return item; }));
  const outcome = operation.then(() => 'complete', () => 'failed');
  expect(await Promise.race([outcome, new Promise(resolve => setImmediate(() => resolve('pending')))])).toBe('pending');
  release(); await expect(operation).rejects.toThrow('COMPILER_EMISSION_ITEM_MISSING'); expect(finished).toBe(true);
});
