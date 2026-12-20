import { describe, expect, it } from 'vitest';
import {
  applicationProcessRestartReleased,
  assertApplicationProcessRestartReplacement,
  closeApplicationProcessRestartOwner,
  createApplicationProcessRestartOwner,
  applicationProcessMemberHandle,
  prepareApplicationProcessRestartHandle,
  retireSelectedApplicationProcess,
  selectApplicationProcessRestart,
} from '../src/application-process-restart-owner.js';

const binding = Object.freeze({ nodeId: 'neutral.host', pid: 100, configurationDigest: 'neutral-configuration' });
const registerApplicationProcessRestartHandle = (...args: Parameters<typeof prepareApplicationProcessRestartHandle>) =>
  prepareApplicationProcessRestartHandle(...args)();
const deferred = () => {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
};

describe('source-owned process restart selection', () => {
  it('keeps the incumbent registered until the prepared successor is committed', async () => {
    const owner = createApplicationProcessRestartOwner(async () => {});
    const operations = { retire: async () => {}, invalidate: async () => {} };
    const release = registerApplicationProcessRestartHandle(owner, binding, operations);
    const next = { ...binding, pid: 101 };
    const publish = prepareApplicationProcessRestartHandle(owner, next, operations, binding);
    expect(() => selectApplicationProcessRestart(owner, binding)).not.toThrow();
    expect(() => selectApplicationProcessRestart(owner, next)).toThrow('check=generation');
    publish();
    release();
    expect(() => selectApplicationProcessRestart(owner, next)).not.toThrow();
    expect(() => selectApplicationProcessRestart(owner, binding)).toThrow('check=generation');
    await closeApplicationProcessRestartOwner(owner);
  });
  it('reports a host whose child already exited and released its handle as released, and a live or replaced one exactly', async () => {
    const owner = createApplicationProcessRestartOwner(async () => {});
    const release = registerApplicationProcessRestartHandle(owner, binding, { retire: async () => {}, invalidate: async () => {} });
    expect(applicationProcessRestartReleased(owner, binding)).toBe(false);
    release();
    expect(applicationProcessRestartReleased(owner, binding)).toBe(true);
    expect(() => selectApplicationProcessRestart(owner, binding)).toThrow('check=generation');
    registerApplicationProcessRestartHandle(owner, { ...binding, pid: 101 }, { retire: async () => {}, invalidate: async () => {} });
    expect(applicationProcessRestartReleased(owner, binding)).toBe(true);
    expect(applicationProcessRestartReleased(owner, { ...binding, pid: 101 })).toBe(false);
    await closeApplicationProcessRestartOwner(owner);
    expect(() => applicationProcessRestartReleased(owner, binding)).toThrow('check=closed');
  });
  it('ordinary process registration exposes no member-update handle', async () => {
    const owner = createApplicationProcessRestartOwner(async () => {});
    registerApplicationProcessRestartHandle(owner, binding, { retire: async () => {}, invalidate: async () => {} });
    expect(applicationProcessMemberHandle(owner, binding.nodeId)).toBeUndefined();
    await closeApplicationProcessRestartOwner(owner);
  });

  it('joins the actual registered retirement before the same resource invalidation', async () => {
    const order: string[] = [];
    const owner = createApplicationProcessRestartOwner(async () => { order.push('current'); });
    registerApplicationProcessRestartHandle(owner, binding, {
      retire: async () => { order.push('retired'); },
      invalidate: async () => { order.push('invalidated'); },
    });
    const selection = selectApplicationProcessRestart(owner, binding);
    const accepted = retireSelectedApplicationProcess(owner, selection);
    expect(retireSelectedApplicationProcess(owner, selection)).toBe(accepted);
    await accepted;
    expect(order).toEqual(['current', 'retired', 'current', 'invalidated']);
    await closeApplicationProcessRestartOwner(owner);
  });

  it('rejects copied and foreign selections without invoking a child operation', async () => {
    let effects = 0;
    const owner = createApplicationProcessRestartOwner(async () => {});
    const foreign = createApplicationProcessRestartOwner(async () => {});
    registerApplicationProcessRestartHandle(owner, binding, {
      retire: async () => { effects++; }, invalidate: async () => { effects++; },
    });
    const selection = selectApplicationProcessRestart(owner, binding);
    await expect(retireSelectedApplicationProcess(owner, { ...selection })).rejects.toThrow('check=selection');
    await expect(retireSelectedApplicationProcess(foreign, selection)).rejects.toThrow('check=selection');
    expect(effects).toBe(0);
    await closeApplicationProcessRestartOwner(owner);
    await closeApplicationProcessRestartOwner(foreign);
  });

  it('refuses changed Ready incarnation and configuration bindings before retirement', () => {
    const owner = createApplicationProcessRestartOwner(async () => {});
    registerApplicationProcessRestartHandle(owner, binding, { retire: async () => {}, invalidate: async () => {} });
    expect(() => selectApplicationProcessRestart(owner, { ...binding, pid: 101 })).toThrow('check=generation');
    expect(() => selectApplicationProcessRestart(owner, { ...binding, configurationDigest: 'other' })).toThrow('check=generation');
    expect(() => selectApplicationProcessRestart(owner, { ...binding, nodeId: 'foreign.host' })).toThrow('check=generation');
  });

  it('does not let an old finalizer remove the replacement registration', async () => {
    const owner = createApplicationProcessRestartOwner(async () => {});
    const releaseOld = registerApplicationProcessRestartHandle(owner, binding, { retire: async () => {}, invalidate: async () => {} });
    const old = selectApplicationProcessRestart(owner, binding);
    releaseOld();
    const next = { ...binding, pid: 101 };
    let retired = 0;
    registerApplicationProcessRestartHandle(owner, next, { retire: async () => { retired++; }, invalidate: async () => {} });
    releaseOld();
    await expect(retireSelectedApplicationProcess(owner, old)).rejects.toThrow('check=generation');
    await retireSelectedApplicationProcess(owner, selectApplicationProcessRestart(owner, next));
    expect(retired).toBe(1);
    await closeApplicationProcessRestartOwner(owner);
  });

  it('reserves the accepted promise before synchronous currentness reentry', async () => {
    let reentered: Promise<void> | undefined;
    let read = () => {};
    const owner = createApplicationProcessRestartOwner(async () => { read(); });
    registerApplicationProcessRestartHandle(owner, binding, { retire: async () => {}, invalidate: async () => {} });
    const selection = selectApplicationProcessRestart(owner, binding);
    read = () => { reentered = retireSelectedApplicationProcess(owner, selection); };
    const accepted = retireSelectedApplicationProcess(owner, selection);
    await accepted;
    expect(reentered).toBe(accepted);
    await closeApplicationProcessRestartOwner(owner);
  });

  it('keeps close pending until an already accepted owned retirement has joined', async () => {
    const entered = deferred(), gate = deferred();
    const owner = createApplicationProcessRestartOwner(async () => {});
    registerApplicationProcessRestartHandle(owner, binding, {
      retire: async () => { entered.release(); await gate.promise; }, invalidate: async () => {},
    });
    const accepted = retireSelectedApplicationProcess(owner, selectApplicationProcessRestart(owner, binding));
    await entered.promise;
    let closed = false;
    const closing = closeApplicationProcessRestartOwner(owner).then(() => { closed = true; });
    await Promise.resolve();
    expect(closed).toBe(false);
    expect(() => selectApplicationProcessRestart(owner, binding)).toThrow('check=closed');
    gate.release();
    await accepted; await closing;
    expect(closed).toBe(true);
  });

  it('retains a completed retirement failure and never retries its child operation', async () => {
    const cause = new Error('neutral retirement uncertainty');
    let calls = 0;
    const owner = createApplicationProcessRestartOwner(async () => {});
    registerApplicationProcessRestartHandle(owner, binding, {
      retire: async () => { calls++; throw cause; }, invalidate: async () => { throw new Error('must not invalidate'); },
    });
    const selection = selectApplicationProcessRestart(owner, binding);
    await expect(retireSelectedApplicationProcess(owner, selection)).rejects.toBe(cause);
    await expect(retireSelectedApplicationProcess(owner, selection)).rejects.toBe(cause);
    await expect(closeApplicationProcessRestartOwner(owner)).rejects.toBe(cause);
    expect(calls).toBe(1);
  });

  it('requires an actual distinct new provider registration before accepting replacement', async () => {
    const owner = createApplicationProcessRestartOwner(async () => {});
    let release = () => {};
    release = registerApplicationProcessRestartHandle(owner, binding, { retire: async () => { release(); }, invalidate: async () => {} });
    const selected = selectApplicationProcessRestart(owner, binding);
    expect(() => assertApplicationProcessRestartReplacement(owner, selected, binding)).toThrow('check=replacement');
    await retireSelectedApplicationProcess(owner, selected);
    expect(() => assertApplicationProcessRestartReplacement(owner, selected, { ...binding, pid: 101 })).toThrow('check=replacement');
    const next = { ...binding, pid: 101 };
    registerApplicationProcessRestartHandle(owner, next, { retire: async () => {}, invalidate: async () => {} });
    expect(() => assertApplicationProcessRestartReplacement(owner, selected, binding)).toThrow('check=replacement');
    expect(() => assertApplicationProcessRestartReplacement(owner, selected, { ...next, configurationDigest: 'changed' })).toThrow('check=replacement');
    expect(() => assertApplicationProcessRestartReplacement(owner, selected, next)).not.toThrow();
    await closeApplicationProcessRestartOwner(owner);
  });
  it('uses the provider incarnation instead of assuming a host PID can never be reused', async () => {
    const owner = createApplicationProcessRestartOwner(async () => {});
    let release = () => {};
    release = registerApplicationProcessRestartHandle(owner, binding, { retire: async () => { release(); }, invalidate: async () => {} });
    const selected = selectApplicationProcessRestart(owner, binding);
    await retireSelectedApplicationProcess(owner, selected);
    registerApplicationProcessRestartHandle(owner, binding, { retire: async () => {}, invalidate: async () => {} });
    expect(() => assertApplicationProcessRestartReplacement(owner, selected, binding)).not.toThrow();
    await closeApplicationProcessRestartOwner(owner);
  });
  it('withholds invalidation when the owning lease is lost after retirement', async () => {
    const cause = new Error('neutral lease no longer current');
    let current = true, invalidated = false;
    const owner = createApplicationProcessRestartOwner(async () => { if (!current) throw cause; });
    registerApplicationProcessRestartHandle(owner, binding, {
      retire: async () => { current = false; }, invalidate: async () => { invalidated = true; },
    });
    await expect(retireSelectedApplicationProcess(owner, selectApplicationProcessRestart(owner, binding))).rejects.toBe(cause);
    expect(invalidated).toBe(false);
    await expect(closeApplicationProcessRestartOwner(owner)).rejects.toBe(cause);
  });
});
