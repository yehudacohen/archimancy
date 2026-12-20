import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY,
  type LocalRuntimePreflightHostPolicy,
  resolveLocalRuntimePreflightHostPolicy,
} from '../src/pipeline/local-runtime-preflight-host-policy.js';

const refused = (value: unknown) => expect(() => resolveLocalRuntimePreflightHostPolicy(value))
  .toThrow('LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID');

describe('supplier Local parser host policy', () => {
  it('provides immutable defaults only when the policy is omitted', () => {
    expect(resolveLocalRuntimePreflightHostPolicy()).toBe(DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY);
    expect(DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY).toEqual({ heapMiB: 2048, timeoutMs: 60_000 });
    expect(Object.isFrozen(DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY)).toBe(true);
    refused(null);
    refused({});
  });

  it('captures a generic override without retaining caller mutations', async () => {
    const input = { heapMiB: 1536, timeoutMs: 12_000 } satisfies LocalRuntimePreflightHostPolicy;
    const captured = resolveLocalRuntimePreflightHostPolicy(input);
    expect(captured).not.toBe(input);
    expect(Object.isFrozen(captured)).toBe(true);
    input.heapMiB = 768;
    input.timeoutMs = 24_000;
    await Promise.resolve();
    expect(captured).toEqual({ heapMiB: 1536, timeoutMs: 12_000 });
    expect(Reflect.set(captured, 'heapMiB', 512)).toBe(false);
    expect(Reflect.set(captured, 'timeoutMs', 1000)).toBe(false);
    expect(captured).toEqual({ heapMiB: 1536, timeoutMs: 12_000 });
    expect(resolveLocalRuntimePreflightHostPolicy(input)).toEqual({ heapMiB: 768, timeoutMs: 24_000 });
  });

  it.each([
    { heapMiB: 8, timeoutMs: 1 },
    { heapMiB: 16_384, timeoutMs: 2_147_483_647 },
    { heapMiB: 8, timeoutMs: 2_147_483_647 },
    { heapMiB: 16_384, timeoutMs: 1 },
  ])('accepts inclusive process-policy boundaries $heapMiB/$timeoutMs', input => {
    expect(resolveLocalRuntimePreflightHostPolicy(input)).toEqual(input);
  });

  it.each([7, 16_385, 0, -1, 8.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER, '2048', true, undefined, null])
    ('refuses invalid heapMiB %s', heapMiB => refused({ heapMiB, timeoutMs: 60_000 }));

  it.each([0, -1, 2_147_483_648, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER, '60000', true, undefined, null])
    ('refuses invalid timeoutMs %s', timeoutMs => refused({ heapMiB: 2048, timeoutMs }));

  it('refuses extra, symbol, missing and hidden own fields', () => {
    refused({ heapMiB: 512 });
    refused({ timeoutMs: 5000 });
    refused({ heapMiB: 512, timeoutMs: 5000, extra: false });
    refused({ heapMiB: 512, timeoutMs: 5000, [Symbol('extra')]: 1 });
    refused(Object.defineProperty({ heapMiB: 512 }, 'timeoutMs', { value: 5000, enumerable: false }));
    refused(Object.defineProperty({ heapMiB: 512, timeoutMs: 5000 }, 'hidden', { value: 1 }));
  });

  it('refuses getters without invoking any accessor', () => {
    let reads = 0;
    const getter = () => { reads++; throw new Error('MUST_NOT_READ_POLICY_GETTER'); };
    refused({ get heapMiB() { return getter(); }, timeoutMs: 5000 });
    refused({ heapMiB: 512, get timeoutMs() { return getter(); } });
    refused({ heapMiB: 512, timeoutMs: 5000, get extra() { return getter(); } });
    expect(reads).toBe(0);
  });

  it('refuses arrays and inherited/custom/null prototypes', () => {
    refused([512, 5000]);
    refused(Object.assign([], { heapMiB: 512, timeoutMs: 5000 }));
    refused(Object.create({ heapMiB: 512, timeoutMs: 5000 }));
    refused(Object.assign(Object.create({}), { heapMiB: 512, timeoutMs: 5000 }));
    refused(Object.assign(Object.create(null), { heapMiB: 512, timeoutMs: 5000 }));
    class Policy { heapMiB = 512; timeoutMs = 5000; }
    refused(new Policy());
  });

  it('refuses Proxy values before invoking descriptor or prototype traps', () => {
    let traps = 0;
    const trapped = () => { traps++; throw new Error('MUST_NOT_INVOKE_POLICY_PROXY'); };
    refused(new Proxy({ heapMiB: 512, timeoutMs: 5000 }, {
      get: trapped, ownKeys: trapped, getPrototypeOf: trapped, getOwnPropertyDescriptor: trapped,
    }));
    const revoked = Proxy.revocable({ heapMiB: 512, timeoutMs: 5000 }, {});
    revoked.revoke();
    refused(revoked.proxy);
    expect(traps).toBe(0);
  });

  it.each([false, true, 1, 'policy', () => ({ heapMiB: 512, timeoutMs: 5000 })])
    ('refuses non-record policy %s', refused);
});

it('accepts an optional positive core budget and refuses any other extra field', () => {
  expect(resolveLocalRuntimePreflightHostPolicy({ heapMiB: 64, timeoutMs: 1000, maxParallelism: 4 }))
    .toEqual({ heapMiB: 64, timeoutMs: 1000, maxParallelism: 4 });
  for (const maxParallelism of [0, -1, 1.5, '4', 2000]) {
    expect(() => resolveLocalRuntimePreflightHostPolicy({ heapMiB: 64, timeoutMs: 1000, maxParallelism }))
      .toThrow('LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID');
  }
  expect(() => resolveLocalRuntimePreflightHostPolicy({ heapMiB: 64, timeoutMs: 1000, lanes: 4 }))
    .toThrow('LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID');
});
