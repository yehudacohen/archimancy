import { describe, expect, it } from 'vitest';
import { createRivetWorkflowTaskSlots } from '../src/task-slots.js';

describe('Rivet workflow task slots', () => {
  it('hands a released slot to the next waiter in arrival order', async () => {
    const slots = createRivetWorkflowTaskSlots(1);
    const signal = new AbortController().signal;
    const order: string[] = [];
    const releaseFirst = await slots.acquire(signal);
    const second = slots.acquire(signal).then((release) => { order.push('second'); return release; });
    const third = slots.acquire(signal).then((release) => { order.push('third'); return release; });
    await Promise.resolve();
    expect(order).toEqual([]);
    releaseFirst();
    releaseFirst();
    (await second)();
    (await third)();
    expect(order).toEqual(['second', 'third']);
    // Every slot is free again: two releases of one slot freed it once.
    const release = await slots.acquire(signal);
    release();
  });

  it('stops waiting when the signal aborts, without taking or leaking a slot', async () => {
    const slots = createRivetWorkflowTaskSlots(1);
    const held = await slots.acquire(new AbortController().signal);
    const controller = new AbortController();
    const waiting = slots.acquire(controller.signal);
    controller.abort(new Error('evicted'));
    await expect(waiting).rejects.toThrow('evicted');
    held();
    const next = await slots.acquire(new AbortController().signal);
    next();
  });

  it('refuses a bound that is not a positive integer', () => {
    expect(() => createRivetWorkflowTaskSlots(0)).toThrow(/positive integer/u);
  });
});
