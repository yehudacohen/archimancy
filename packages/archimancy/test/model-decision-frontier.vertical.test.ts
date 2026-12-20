import { describe, expect, it } from 'vitest';
import { createModelDecisionFrontier, modelDecisionFrontierCheck } from '../src/model-decision-frontier.js';

const fixedTime = '2026-10-23T07:00:00.123Z';
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

describe('private original-attempt decision frontier', () => {
  it('makes an awaited complete mutation settled before the caller resumes', async () => {
    const frame = createModelDecisionFrontier();
    expect(await frame.mutation(async () => {
      await frame.lock('point', async () => 1); frame.beforeMutation(); return 2;
    })).toBe(2);
    frame.assertSettled(); await frame.prepareCommit(); await frame.close();
  });

  it('retains DML after its point wait until retirement actually joins it', async () => {
    const frame = createModelDecisionFrontier(), entered = deferred<void>(), dml = deferred<void>();
    const mutation = frame.mutation(async () => {
      await frame.lock('point', async () => {}); frame.beforeMutation(); entered.resolve(); await dml.promise;
    }).catch(error => error);
    await entered.promise;
    await expect(frame.prepareCommit()).rejects.toThrow('PENDING');
    let closed = false; const close = frame.close().then(() => { closed = true; });
    await Promise.resolve(); expect(closed).toBe(false);
    dml.resolve(); expect(String(await mutation)).toContain('CLOSED');
    await close; expect(closed).toBe(true);
  });

  it('cannot capture time while an accepted mutation has not reached its first DML', async () => {
    const frame = createModelDecisionFrontier(), waiting = deferred<void>();
    const mutation = frame.mutation(async () => { await waiting.promise; frame.beforeMutation(); }).catch(error => error);
    let clockRead = false;
    await expect(frame.time(async () => { clockRead = true; return fixedTime; })).rejects.toThrow('PENDING');
    expect(clockRead).toBe(false); waiting.resolve();
    expect(String(await mutation)).toContain('POISONED'); await frame.close();
  });

  it('preserves the provider error identity and denies a caught failed mutation commit', async () => {
    const frame = createModelDecisionFrontier(), cause = new Error('provider rejected');
    await expect(frame.mutation(async () => { throw cause; })).rejects.toBe(cause);
    await expect(frame.prepareCommit()).rejects.toThrow('POISONED'); await frame.close();
  });

  it('checks current ownership after final DML and before returning success', async () => {
    const frame = createModelDecisionFrontier(), dml = deferred<void>(); let current = true;
    const mutation = frame.mutation(() => dml.promise, () => { if (!current) throw new Error('owner lost'); }).catch(error => error);
    await Promise.resolve(); current = false; dml.resolve();
    expect(String(await mutation)).toContain('owner lost');
    await expect(frame.prepareCommit()).rejects.toThrow('POISONED'); await frame.close();
  });

  it('supports legacy writes beside an unrelated pending lock without granting retroactive time', async () => {
    const frame = createModelDecisionFrontier(), lock = deferred<void>();
    const pending = frame.lock('point', () => lock.promise); frame.beforeMutation();
    lock.resolve(); await pending;
    await expect(frame.time(async () => fixedTime)).rejects.toThrow('MUTATION_BEFORE_TIME'); await frame.close();
  });

  it('permits protected writes only to the points actually held before capture', async () => {
    const frame = createModelDecisionFrontier(); await frame.lock('point', async () => {});
    await frame.time(async () => fixedTime);
    await frame.mutation(async () => { await frame.lock('point', async () => {}); frame.beforeMutation(true); });
    let dispatched = false;
    await expect(frame.mutation(() => frame.lock('new', async () => { dispatched = true; }))).rejects.toThrow('LOCK_ADVANCED');
    expect(dispatched).toBe(false); await frame.close();
  });

  it('keeps a clock captured before the actual savepoint when rolling that savepoint back', async () => {
    const frame = createModelDecisionFrontier(); let reads = 0;
    await frame.lock('point', async () => {}); await frame.time(async () => { reads++; return fixedTime; });
    const checkpoint = frame.checkpoint(); frame.beforeMutation(true); frame.rollback(checkpoint);
    expect(await frame.time(async () => { reads++; return fixedTime; })).toBe(fixedTime);
    expect(reads).toBe(1); await frame.prepareCommit(); await frame.close();
  });

  it('allows only fixed rejection settlement after rollback loses captured-time locks', async () => {
    const frame = createModelDecisionFrontier(), checkpoint = frame.checkpoint();
    await frame.lock('post-savepoint', async () => {}); await frame.time(async () => fixedTime);
    frame.rollback(checkpoint); frame.beforeTerminalWrite(); await frame.prepareCommit(); await frame.close();
  });

  it.each(['lock', 'time', 'mutation'] as const)('refuses %s business work after rollback loses captured-time locks', async operation => {
    const frame = createModelDecisionFrontier(), checkpoint = frame.checkpoint();
    await frame.lock('post-savepoint', async () => {}); await frame.time(async () => fixedTime); frame.rollback(checkpoint);
    const attempt = operation === 'lock' ? frame.lock('post-savepoint', async () => {})
      : operation === 'time' ? frame.time(async () => fixedTime) : frame.mutation(async () => {});
    await expect(attempt).rejects.toThrow('ROLLBACK_LOST_CLOCK_LOCKS');
    await expect(frame.prepareCommit()).rejects.toThrow('POISONED'); await frame.close();
  });

  it('does not allow fixed terminal settlement to bypass poisoned or pending work', async () => {
    const frame = createModelDecisionFrontier(), dml = deferred<void>();
    const work = frame.mutation(() => dml.promise).catch(error => error);
    expect(() => frame.beforeTerminalWrite()).toThrow('PENDING'); dml.resolve(); await work;
    expect(() => frame.beforeTerminalWrite()).toThrow('POISONED'); await frame.close();
  });

  it('requires nominal LIFO savepoints and refuses an open checkpoint at commit', async () => {
    const frame = createModelDecisionFrontier(); frame.checkpoint();
    await expect(frame.prepareCommit()).rejects.toThrow('SAVEPOINT_OPEN'); await frame.close();
    const first = createModelDecisionFrontier(), second = createModelDecisionFrontier();
    const token = first.checkpoint(); expect(() => second.rollback(token)).toThrow('SAVEPOINT_OWNER');
    await first.close(); await second.close();
  });

  it('does not brand application/provider errors that copy a frontier message', async () => {
    const forged = new Error('MODEL_DECISION_FRONTIER_CLOSED');
    expect(modelDecisionFrontierCheck(forged)).toBeUndefined();
    const frame = createModelDecisionFrontier(); await frame.close();
    let actual: unknown; try { frame.assertBusiness(); } catch (error) { actual = error; }
    expect(modelDecisionFrontierCheck(actual)).toBe('CLOSED');
  });
});
