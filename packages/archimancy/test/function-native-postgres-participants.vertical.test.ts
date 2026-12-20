import { expect, it } from 'vitest';
import { runCurrentFunctionNativePostgresParticipant, withFunctionNativePostgresParticipants } from '../src/function-native-postgres-participants.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

function gate() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function transaction(): ApplicationPostgresTransactionSql {
  return { async unsafe() { return []; }, json(value) { return value; } };
}

function untilEntered(entered: { readonly promise: Promise<void> }, owner: Promise<unknown>): Promise<void> {
  return Promise.race([entered.promise, owner.then(() => { throw new Error('NEUTRAL_OWNER_COMPLETED_BEFORE_GATED_BODY'); })]);
}

it('requires the current actual private frame; supplying a SQL-looking DTO cannot create a participant', async () => {
  let called = false;
  await expect(runCurrentFunctionNativePostgresParticipant(async () => { called = true; return 1; }))
    .rejects.toThrow('PARTICIPANT_UNAVAILABLE');
  expect(called).toBe(false);
});
it('passes the exact frame SQL and joins accepted detached work before owner completion', async () => {
  const sql = transaction(), entered = gate(), release = gate(); let completed = false;
  const owner = withFunctionNativePostgresParticipants(sql, async () => {
    void runCurrentFunctionNativePostgresParticipant(async actual => {
      expect(actual).toBe(sql); entered.resolve(); await release.promise;
    });
    return 'provisional';
  }).then(value => { completed = true; return value; });
  await untilEntered(entered, owner); expect(completed).toBe(false); release.resolve();
  await expect(owner).resolves.toBe('provisional');
});
it('retains the first caught participant error and rejects outer completion', async () => {
  const failure = new Error('NEUTRAL_CANONICAL_READ_FAILED');
  await expect(withFunctionNativePostgresParticipants(transaction(), async () => {
    try { await runCurrentFunctionNativePostgresParticipant(async () => { throw failure; }); } catch {}
    return { state: 'not-a-commit' };
  })).rejects.toBe(failure);
});
it('retains ignored asynchronous and synchronous dispatch failures', async () => {
  for (const synchronous of [true, false]) {
    const failure = new Error('NEUTRAL_ACCEPTED_PARTICIPANT_FAILED');
    await expect(withFunctionNativePostgresParticipants(transaction(), async () => {
      void runCurrentFunctionNativePostgresParticipant(() => {
        if (synchronous) throw failure;
        return Promise.reject(failure);
      });
    })).rejects.toBe(failure);
  }
});
it('does not let a captured late scope dispatch after owner completion', async () => {
  const ready = gate(), release = gate(); let called = false; let late: Promise<void> | undefined;
  await withFunctionNativePostgresParticipants(transaction(), async () => {
    late = (async () => { ready.resolve(); await release.promise;
      await expect(runCurrentFunctionNativePostgresParticipant(async () => { called = true; })).rejects.toThrow('PARTICIPANT_UNAVAILABLE');
    })();
    await ready.promise;
  });
  release.resolve(); await late; expect(called).toBe(false);
});
it('borrows the same scope for same-SQL nesting and keeps unrelated SQL entries separate', async () => {
  const first = transaction(), second = transaction();
  await withFunctionNativePostgresParticipants(first, () => withFunctionNativePostgresParticipants(first, async () => {
    expect(await runCurrentFunctionNativePostgresParticipant(async actual => actual)).toBe(first);
    await withFunctionNativePostgresParticipants(second, async () => {
      expect(await runCurrentFunctionNativePostgresParticipant(async actual => actual)).toBe(second);
    });
    expect(await runCurrentFunctionNativePostgresParticipant(async actual => actual)).toBe(first);
  }));
});
it('refuses overflow without dispatch and does not turn it into clean outer completion', async () => {
  const release = gate(); let dispatches = 0;
  const owner = withFunctionNativePostgresParticipants(transaction(), async () => {
    for (let index = 0; index < 256; index++) void runCurrentFunctionNativePostgresParticipant(async () => { dispatches++; await release.promise; });
    await expect(runCurrentFunctionNativePostgresParticipant(async () => { dispatches++; })).rejects.toThrow('PARTICIPANT_UNAVAILABLE');
  });
  release.resolve(); await expect(owner).rejects.toThrow('PARTICIPANT_UNAVAILABLE');
  expect(dispatches).toBeLessThanOrEqual(256);
});


it.each([undefined, null])('retains an actual nullish first rejection cause rather than inventing another error: %s', async cause => {
  const operation = withFunctionNativePostgresParticipants(transaction(), async () => {
    try { await runCurrentFunctionNativePostgresParticipant(async () => { throw cause; }); } catch {}
    try { await runCurrentFunctionNativePostgresParticipant(async () => 'never'); } catch {}
  });
  await expect(operation).rejects.toBe(cause);
});


it('keeps a caught same-SQL borrowed-body failure sticky in its original owner', async () => {
  const sql = transaction(), failure = new Error('NEUTRAL_BORROWED_NATIVE_BODY_FAILED');
  await expect(withFunctionNativePostgresParticipants(sql, async () => {
    try { await withFunctionNativePostgresParticipants(sql, async () => { throw failure; }); } catch {}
    return 'must-not-commit';
  })).rejects.toBe(failure);
});


it('joins an ignored gated same-SQL borrowed body before outbox, clock preparation or outer completion', async () => {
  const sql = transaction(), entered = gate(), release = gate(); const events: string[] = [];
  const outer = (async () => {
    await withFunctionNativePostgresParticipants(sql, () => {
      void withFunctionNativePostgresParticipants(sql, async () => {
        entered.resolve(); await release.promise; events.push('borrowed-settled');
      });
    });
    events.push('outbox', 'prepare-commit', 'outer-completed');
  })();
  try {
    await untilEntered(entered, outer); expect(events).toEqual([]); release.resolve(); await outer;
    expect(events).toEqual(['borrowed-settled', 'outbox', 'prepare-commit', 'outer-completed']);
  } finally { release.resolve(); await Promise.allSettled([outer]); }
});

it.each([new Error('NEUTRAL_IGNORED_BORROW_FAILED'), undefined, null])(
  'joins ignored borrowed rejection before the parent commit boundary and retains its exact cause: %s', async cause => {
    const sql = transaction(), entered = gate(), release = gate(); let committed = false;
    const outer = (async () => {
      await withFunctionNativePostgresParticipants(sql, () => {
        void withFunctionNativePostgresParticipants(sql, async () => { entered.resolve(); await release.promise; throw cause; });
      });
      committed = true;
    })();
    try {
      await untilEntered(entered, outer); expect(committed).toBe(false); release.resolve();
      await expect(outer).rejects.toBe(cause); expect(committed).toBe(false);
    } finally { release.resolve(); await Promise.allSettled([outer]); }
  });

it('uses one pending cap for borrowed bodies and current participants, with no overflow callback dispatch', async () => {
  const sql = transaction(), release = gate(); let overflowCalls = 0;
  const outer = withFunctionNativePostgresParticipants(sql, async () => {
    for (let index = 0; index < 128; index++) {
      void withFunctionNativePostgresParticipants(sql, async () => { await release.promise; });
      void runCurrentFunctionNativePostgresParticipant(async () => { await release.promise; });
    }
    const refused = withFunctionNativePostgresParticipants(sql, async () => { overflowCalls++; });
    release.resolve(); await expect(refused).rejects.toThrow('PARTICIPANT_UNAVAILABLE');
  });
  try { await expect(outer).rejects.toThrow('PARTICIPANT_UNAVAILABLE'); expect(overflowCalls).toBe(0); }
  finally { release.resolve(); await Promise.allSettled([outer]); }
});

it('registers synchronous borrowed reentry in the same owner before work and preserves the first cause', async () => {
  const sql = transaction(), first = new Error('NEUTRAL_REENTRANT_BORROW_FAILED'); let nested = false;
  await expect(withFunctionNativePostgresParticipants(sql, async () => {
    try {
      await withFunctionNativePostgresParticipants(sql, () => withFunctionNativePostgresParticipants(sql, () => {
        nested = true; throw first;
      }));
    } catch {}
    await expect(withFunctionNativePostgresParticipants(sql, () => { throw new Error('MUST_NOT_RUN'); })).rejects.toBe(first);
  })).rejects.toBe(first);
  expect(nested).toBe(true);
});

it('rejects a late borrowed dispatch without running it or reopening a completed owner', async () => {
  const sql = transaction(), release = gate(); let calls = 0; let late: Promise<void> | undefined;
  await withFunctionNativePostgresParticipants(sql, () => {
    late = (async () => {
      await release.promise;
      await expect(withFunctionNativePostgresParticipants(sql, () => { calls++; })).rejects.toThrow('PARTICIPANT_UNAVAILABLE');
    })();
  });
  release.resolve(); await late; expect(calls).toBe(0);
});

it('does not accept new borrowed work while closing over an earlier accepted body', async () => {
  const sql = transaction(), entered = gate(), release = gate(); let lateCalls = 0;
  const outer = withFunctionNativePostgresParticipants(sql, () => {
    void withFunctionNativePostgresParticipants(sql, async () => {
      entered.resolve(); await release.promise;
      await expect(withFunctionNativePostgresParticipants(sql, () => { lateCalls++; })).rejects.toThrow('PARTICIPANT_UNAVAILABLE');
    });
  });
  try {
    await untilEntered(entered, outer); await Promise.resolve(); release.resolve();
    await expect(outer).rejects.toThrow('PARTICIPANT_UNAVAILABLE'); expect(lateCalls).toBe(0);
  } finally { release.resolve(); await Promise.allSettled([outer]); }
});
