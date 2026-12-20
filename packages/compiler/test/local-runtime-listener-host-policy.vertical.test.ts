import { expect, it } from 'vitest';
import { resolveLocalRuntimeListenerHostPolicy } from '../src/pipeline/local-runtime-listener-host-policy.js';

it('captures a canonical bounded negative policy without retaining caller aliases', () => {
  const excludedPorts = [27036, 8080];
  const captured = resolveLocalRuntimeListenerHostPolicy({ excludedPorts });
  excludedPorts[0] = 12345;
  expect(captured).toEqual({ excludedPorts: [8080, 27036] });
  expect(Object.isFrozen(captured)).toBe(true);
  expect(Object.isFrozen(captured.excludedPorts)).toBe(true);
  expect(resolveLocalRuntimeListenerHostPolicy()).toEqual({ excludedPorts: [] });
  expect(resolveLocalRuntimeListenerHostPolicy({ excludedPorts: [] })).toEqual({ excludedPorts: [] });
});

it('refuses malformed/duplicate/over-capacity values without invoking accessors or proxy traps', () => {
  let touched = 0;
  const accessor = Object.defineProperty({}, 'excludedPorts', { enumerable: true, get() { touched++; return []; } });
  const item = Object.defineProperty([0], '0', { enumerable: true, get() { touched++; return 8080; } });
  const proxy = new Proxy({}, { getPrototypeOf() { touched++; throw new Error('must not read'); } });
  const bad: unknown[] = [null, [], {}, accessor, proxy, { excludedPorts: item },
    { excludedPorts: [0] }, { excludedPorts: [65536] }, { excludedPorts: [-1] },
    { excludedPorts: [1.5] }, { excludedPorts: [NaN] }, { excludedPorts: ['8080'] },
    { excludedPorts: [8080, 8080] }, { excludedPorts: new Array(1) },
    { excludedPorts: Array.from({ length: 257 }, (_, index) => index + 1) },
    { excludedPorts: [], authority: true }];
  for (const value of bad) {
    expect(() => Reflect.apply(resolveLocalRuntimeListenerHostPolicy, undefined, [value])).toThrow('LOCAL_RUNTIME_LISTENER_HOST_POLICY_INVALID');
  }
  expect(touched).toBe(0);
  expect(resolveLocalRuntimeListenerHostPolicy({ excludedPorts: Array.from({ length: 256 }, (_, index) => index + 1) }).excludedPorts).toHaveLength(256);
});
