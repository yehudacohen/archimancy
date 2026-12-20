import { publicNativeChildFixture } from './public-invocation-native-child-fixture.js';
import { publicPolicyContractFixture } from './public-invocation-policy-fixture.js';
import { describe, expect, it } from 'vitest';
import { decodeApplicationPublicCommandCarrierDataV2 } from '@archimancy/core/admission';
import { type IssuedPublicInvocation, PublicInvocationOwner, type PublicInvocationPolicy,
  type PublicInvocationRepository, type PublicInvocationTransaction } from '../src/public-invocation-owner.js';

const inputDigest = `sha256:${'1'.repeat(64)}`;
const request = { operationId: 'archimancy://http/public/operations/write', origin: 'https://public.example.test',
  inputDigest, idempotencyKey: 'original-request', deadlineUnixMs: 60_000 };
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture() {
  const state: {
    now: number;
    policy: PublicInvocationPolicy;
    records: Map<string, string>;
    commits: number;
    rollbacks: number;
    commitError: Error | undefined;
    beforePolicy: (() => Promise<void>) | undefined;
    beforeOriginal: (() => Promise<void>) | undefined;
    transformOriginal: ((encoded: string | undefined) => string | undefined) | undefined;
  } = {
    now: 1_000,
    policy: { ...publicPolicyContractFixture(), application: 'neutral', operationId: request.operationId, operationVersion: 'operation-1', catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1', policyRevision: 'policy-1', origin: request.origin, allowLoopbackHttp: false, enabled: true, maximumLifetimeMs: 50_000 },
    records: new Map<string, string>(), commits: 0, rollbacks: 0,
    commitError: undefined,
    beforePolicy: undefined,
    beforeOriginal: undefined,
    transformOriginal: undefined,
  };
  // Inert transaction seam only, not actual canonical SQL/current-policy locks
  // or a demonstration of cross-process/restart/physical commit behavior.
  const repository: PublicInvocationRepository = {
    async transaction<T>(use: (transaction: PublicInvocationTransaction) => Promise<T>): Promise<T> {
      const staged = new Map(state.records);
      const transaction: PublicInvocationTransaction = {
        async currentPolicy() { await state.beforePolicy?.(); return JSON.stringify(state.policy); },
        async original(key) { await state.beforeOriginal?.(); const value = staged.get(key); return state.transformOriginal ? state.transformOriginal(value) : value; },
        async insertOriginal(key, encoded) {
          if (staged.has(key)) throw new Error('ORIGINAL_ALREADY_EXISTS');
          staged.set(key, encoded);
        },
      };
      try {
        const value = await use(transaction);
        if (state.commitError) throw state.commitError;
        state.records = staged; state.commits++;
        return value;
      } catch (cause) { state.rollbacks++; throw cause; }
    },
  };
  return { state, repository, owner: new PublicInvocationOwner(repository, 'neutral', () => state.now) };
}

describe('private versioned public invocation owner with inert transaction seam', () => {
  it('issues only an active owner handle and awaits its backing transaction', async () => {
    const { owner, state } = fixture();
    const entered = deferred(), release = deferred();
    let issued: IssuedPublicInvocation | undefined;
    const operation = owner.withInvocation(JSON.stringify(request), async value => {
      issued = value;
      expect(state.commits).toBe(0);
      expect(value.data.subject).toBe('public-invocation');
      expect('principal' in value.data).toBe(false);
      entered.resolve(); await release.promise;
      await owner.assertCurrent(value);
      return 'bounded-result';
    });
    await entered.promise;
    expect(state.records.size).toBe(0);
    release.resolve();
    expect(await operation).toBe('bounded-result');
    expect(state.commits).toBe(1);
    expect(state.records.size).toBe(1);
    if (!issued) throw new Error('ISSUED_FIXTURE_MISSING');
    await expect(owner.assertCurrent(issued)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  });
  it('rejects copied and foreign-owner handles even inside a live invocation', async () => {
    const { owner, repository } = fixture();
    const other = new PublicInvocationOwner(repository, 'neutral', () => 1_000);
    await owner.withInvocation(JSON.stringify(request), async issued => {
      await expect(owner.assertCurrent({ data: issued.data })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      await expect(other.assertCurrent(issued)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    });
  });
  it('restores only from its original store and preserves original receipt/time', async () => {
    const { owner, state, repository } = fixture();
    const first = await owner.withInvocation(JSON.stringify(request), async issued => issued.data);
    const second = new PublicInvocationOwner(repository, 'neutral', () => state.now);
    const restored = await second.withInvocation(JSON.stringify(request), async issued => {
      await second.assertCurrent(issued);
      expect(issued.data).not.toBe(first);
      return issued.data;
    });
    expect(restored).toEqual(first);
    expect(state.records.size).toBe(1);
  });
  const revisions: readonly ('operationVersion' | 'catalogRevision' | 'authorityRevision' | 'policyRevision')[] =
    ['operationVersion', 'catalogRevision', 'authorityRevision', 'policyRevision'];
  it.each(revisions)(
    'does not fork or overwrite the original when %s changes', async field => {
      const { owner, state } = fixture();
      await owner.withInvocation(JSON.stringify(request), async () => {});
      const original = [...state.records]; state.policy = { ...state.policy, [field]: 'changed' };
      let calls = 0;
      await expect(owner.withInvocation(JSON.stringify(request), async () => { calls++; })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      expect(calls).toBe(0); expect([...state.records]).toEqual(original);
    });
  it('refuses same-key changed input without overwriting or entering work', async () => {
    const { owner, state } = fixture();
    await owner.withInvocation(JSON.stringify(request), async () => {});
    const original = [...state.records];
    await expect(owner.withInvocation(JSON.stringify({ ...request, inputDigest: `sha256:${'2'.repeat(64)}` }), async () => {
      throw new Error('MUST_NOT_REDISPATCH');
    })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect([...state.records]).toEqual(original);
  });
  it('refuses an expired original instead of issuing another receipt', async () => {
    const { owner, state } = fixture();
    await owner.withInvocation(JSON.stringify(request), async () => {});
    const original = [...state.records]; state.now = 51_000;
    await expect(owner.withInvocation(JSON.stringify(request), async () => {})).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect([...state.records]).toEqual(original);
  });
  it('does not make a changed request deadline a new original', async () => {
    const { owner, state } = fixture();
    await owner.withInvocation(JSON.stringify(request), async () => {});
    const original = [...state.records];
    await expect(owner.withInvocation(JSON.stringify({ ...request, deadlineUnixMs: 59_000 }), async () => {})).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect([...state.records]).toEqual(original);
  });
  it('refuses a disabled or unavailable policy before entering work', async () => {
    const { owner, state } = fixture();
    state.policy = { ...state.policy, enabled: false };
    await expect(owner.withInvocation(JSON.stringify(request), async () => {
      throw new Error('MUST_NOT_ENTER');
    })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.records.size).toBe(0);
  });
  it('refuses insecure nonloopback policy even when it is marked enabled', async () => {
    const { owner, state } = fixture();
    state.policy = { ...state.policy, origin: 'http://public.example.test', allowLoopbackHttp: true };
    await expect(owner.withInvocation(JSON.stringify({ ...request, origin: state.policy.origin }), async () => {}))
      .rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  });
  it('requires explicit loopback policy for HTTP and does not rebaseline a refused original', async () => {
    const { owner, state } = fixture();
    state.policy = { ...state.policy, origin: 'http://127.0.0.1:1234' };
    const selected = JSON.stringify({ ...request, origin: state.policy.origin });
    await expect(owner.withInvocation(selected, async () => {})).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.records.size).toBe(0);
    state.policy = { ...state.policy, allowLoopbackHttp: true };
    await owner.withInvocation(selected, async value => { expect(value.data.origin).toBe(state.policy.origin); });
  });
  it('rejects a clock rollback while retaining the original receipt', async () => {
    const { owner, state } = fixture();
    await owner.withInvocation(JSON.stringify(request), async () => {});
    const original = [...state.records]; state.now = 999;
    await expect(owner.withInvocation(JSON.stringify(request), async () => {})).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect([...state.records]).toEqual(original);
  });
  it('permanently retires a frame after caught original-record loss, even if restored', async () => {
    const { owner, state } = fixture();
    await expect(owner.withInvocation(JSON.stringify(request), async issued => {
      state.transformOriginal = () => undefined;
      await expect(owner.assertCurrent(issued)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      state.transformOriginal = undefined;
      await expect(owner.assertCurrent(issued)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      return 'MUST_NOT_COMMIT';
    })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.records.size).toBe(0); expect(state.commits).toBe(0);
  });
  it('refuses policy revocation after a callback before reporting success', async () => {
    const { owner, state } = fixture();
    await expect(owner.withInvocation(JSON.stringify(request), async () => {
      state.policy = { ...state.policy, enabled: false };
      return 'MUST_NOT_COMMIT';
    })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.commits).toBe(0); expect(state.records.size).toBe(0);
  });
  it('retires the actual frame on same-revision budget changes, even if restored', async () => {
    const { owner, state } = fixture();
    await expect(owner.withInvocation(JSON.stringify(request), async issued => {
      const previous = state.policy;
      state.policy = { ...previous, budgets: { ...previous.budgets,
        operation: { ...previous.budgets.operation, maximumRequests: previous.budgets.operation.maximumRequests + 1 } } };
      await expect(owner.assertCurrent(issued)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      state.policy = previous;
      await expect(owner.assertCurrent(issued)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      return 'MUST_NOT_COMMIT';
    })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.commits).toBe(0); expect(state.records.size).toBe(0);
  });
  it('refuses a lifetime-only legacy policy before inserting an original', async () => {
    const { owner, state } = fixture();
    expect(Reflect.deleteProperty(state.policy, 'budgets')).toBe(true);
    await expect(owner.withInvocation(JSON.stringify(request), async () => 'MUST_NOT_RUN')).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.commits).toBe(0); expect(state.records.size).toBe(0);
  });
  it('preserves actual callback failure and rolls back staged issuance', async () => {
    const { owner, state } = fixture(), cause = new Error('NEUTRAL_CALLBACK_FAILED');
    await expect(owner.withInvocation(JSON.stringify(request), async () => { throw cause; })).rejects.toBe(cause);
    expect(state.records.size).toBe(0); expect(state.rollbacks).toBe(1);
  });
  it('never reports success when the backing commit fails', async () => {
    const { owner, state } = fixture(), cause = new Error('NEUTRAL_COMMIT_UNKNOWN');
    state.commitError = cause;
    await expect(owner.withInvocation(JSON.stringify(request), async () => 'staged')).rejects.toBe(cause);
    expect(state.records.size).toBe(0); expect(state.commits).toBe(0);
  });
  it('refuses expiry at the final reproof and rolls back staged issuance', async () => {
    const { owner, state } = fixture();
    const originalRead = deferred();
    state.beforeOriginal = async () => { await originalRead.promise; };
    const pending = owner.withInvocation(JSON.stringify(request), async issued => {
      state.now = issued.data.expiresAtUnixMs;
      return 'staged';
    });
    originalRead.resolve();
    await expect(pending).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.records.size).toBe(0);
  });
  it('invalidates reproof while waiting for a repository await after close', async () => {
    const { owner, state } = fixture(), entered = deferred(), release = deferred();
    let reads = 0;
    state.beforePolicy = async () => { if (++reads === 2) { entered.resolve(); await release.promise; } };
    const operation = owner.withInvocation(JSON.stringify(request), async () => {});
    const observed = operation.catch(error => error);
    await entered.promise;
    let joined = false;
    const closing = owner.close().then(() => { joined = true; }, error => { joined = true; return error; });
    await Promise.resolve(); expect(joined).toBe(false);
    release.resolve();
    expect(await observed).toBeInstanceOf(Error);
    expect(await closing).toBeInstanceOf(AggregateError);
    await expect(owner.withInvocation(JSON.stringify(request), async () => {})).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  });
  it('joins a transaction when its synchronous repository dispatch reenters close', async () => {
    const { repository, state } = fixture(), entered = deferred(), release = deferred();
    let owner: PublicInvocationOwner;
    let closing: Promise<void> | undefined;
    let closeSettled = false;
    const reentrant: PublicInvocationRepository = {
      async transaction<T>(use: (transaction: PublicInvocationTransaction) => Promise<T>): Promise<T> {
        // Real repository call shape: callback starts before transaction()
        // returns its promise. Retirement can reenter through currentPolicy.
        return repository.transaction(async transaction => use({
          ...transaction,
          async currentPolicy(operationId) {
            closing = owner.close();
            void closing.then(() => { closeSettled = true; }, () => { closeSettled = true; });
            entered.resolve(); await release.promise;
            return transaction.currentPolicy(operationId);
          },
        }));
      },
    };
    owner = new PublicInvocationOwner(reentrant, 'neutral', () => state.now);
    let callbackCalls = 0;
    const operation = owner.withInvocation(JSON.stringify(request), async () => { callbackCalls++; });
    const observed = operation.catch(error => error);
    await entered.promise;
    // Flush enough turns for an empty allSettled snapshot to resolve; the
    // previous ordering incorrectly completed close while this gate held.
    for (let turn = 0; turn < 4; turn++) await Promise.resolve();
    expect(closeSettled).toBe(false);
    expect(state.rollbacks).toBe(0);
    release.resolve();
    expect(await observed).toBeInstanceOf(Error);
    if (!closing) throw new Error('CLOSE_FIXTURE_MISSING');
    await expect(closing).rejects.toBeInstanceOf(AggregateError);
    expect(closeSettled).toBe(true);
    expect(state.rollbacks).toBe(1);
    expect(state.commits).toBe(0); expect(callbackCalls).toBe(0);
  });
  it('retains synchronous repository dispatch failure in both invocation and joined close', async () => {
    const cause = new Error('NEUTRAL_SYNCHRONOUS_REPOSITORY_FAILURE');
    let owner: PublicInvocationOwner;
    let closing: Promise<void> | undefined;
    const repository: PublicInvocationRepository = {
      transaction() { closing = owner.close(); throw cause; },
    };
    owner = new PublicInvocationOwner(repository, 'neutral', () => 1_000);
    await expect(owner.withInvocation(JSON.stringify(request), async () => {})).rejects.toBe(cause);
    if (!closing) throw new Error('CLOSE_FIXTURE_MISSING');
    await expect(closing).rejects.toMatchObject({ errors: [cause] });
    expect(owner.close()).toBe(closing);
  });
  it('settles an accepted operation closed before queued dispatch without entering the repository', async () => {
    let dispatches = 0;
    const repository: PublicInvocationRepository = {
      transaction() { dispatches++; throw new Error('MUST_NOT_DISPATCH'); },
    };
    const owner = new PublicInvocationOwner(repository, 'neutral', () => 1_000);
    const operation = owner.withInvocation(JSON.stringify(request), async () => {});
    const observed = operation.catch(error => error);
    const closing = owner.close();
    expect(await observed).toBeInstanceOf(Error);
    await expect(closing).rejects.toBeInstanceOf(AggregateError);
    expect(dispatches).toBe(0);
  });
  it('propagates only an explicitly declared child DATA carrier after owning current reproof, never execution permission', async () => {
    const { owner, state } = fixture(); const child = publicNativeChildFixture();
    state.policy = { ...state.policy, nativeChildren: [child] };
    await owner.withInvocation(JSON.stringify(request), async issued => {
      const encoded = await owner.commandCarrier(issued, child.operationId, inputDigest);
      const value = decodeApplicationPublicCommandCarrierDataV2(encoded);
      expect(value.invocation).toEqual(issued.data);
      expect(value.commandOperationId).toBe(child.operationId);
      expect('principal' in value).toBe(false);
    });
  });
});

it('refuses carrier propagation to an undeclared child even after valid current root reproof', async () => {
  const { owner } = fixture();
  try {
    await owner.withInvocation(JSON.stringify(request), async issued => {
      await expect(owner.commandCarrier(issued, publicNativeChildFixture().operationId, inputDigest)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    });
  } finally { await owner.close(); }
});
it('does not propagate changed child purpose after nominal issuance', async () => {
  const { owner, state } = fixture(), child = publicNativeChildFixture(); state.policy = { ...state.policy, nativeChildren: [child] };
  try {
    await expect(owner.withInvocation(JSON.stringify(request), async issued => {
      state.policy = { ...state.policy, nativeChildren: [{ ...child, operationVersion: 'changed-child' }] };
      await owner.commandCarrier(issued, child.operationId, inputDigest);
    })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  } finally { await owner.close(); }
});
