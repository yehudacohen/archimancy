import { expect, test } from 'vitest';
import { localNativeJetStreamPorts } from '../src/local-native-jetstream-ports.js';

const identity = (offset: number, suffix = '0') => offset.toString(16).padStart(4, '0') + suffix.repeat(60);

test('preserves preferred ports without a matching host exclusion', () => {
  const member = identity(151);
  expect(localNativeJetStreamPorts([member], []).get(member)).toBe(24_151);
  expect(localNativeJetStreamPorts([member], [8080]).get(member)).toBe(24_151);
});

test('places excluded JetStream siblings deterministically without displacing another selected port', () => {
  const first = identity(151, '1'), second = identity(151, '2'), peer = identity(152);
  const unavailable = [24_151, 24_153, 24_154];
  const forward = localNativeJetStreamPorts([first, second, peer], unavailable);
  const reversed = localNativeJetStreamPorts([peer, second, first], unavailable);
  expect(forward).toEqual(reversed);
  expect(forward.get(first)).toBe(24_155);
  expect(forward.get(second)).toBe(24_156);
  expect(forward.get(peer)).toBe(24_152);
});

test('two available hash preferences that coincide still yield distinct ports', () => {
  const first = identity(151, '1'), second = identity(151, '2');
  const peer = identity(152);
  expect([...localNativeJetStreamPorts([second, peer, first], []).values()]).toEqual([24_151, 24_152, 24_153]);
});

test('a recorded JetStream port survives a reissue and new peers use available fresh slots', () => {
  const existing = identity(150), pinned = identity(151, '1'), added = identity(151);
  const recorded = new Map([[existing, 51_123], [pinned, 24_151]]);
  const selected = localNativeJetStreamPorts([existing, added, pinned], [], recorded);
  expect(selected.get(existing)).toBe(51_123);
  expect(selected.get(pinned)).toBe(24_151);
  expect(selected.get(added)).toBe(24_152);
});

test('wraps within the JetStream range and refuses when no candidate remains', () => {
  const member = identity(1_999);
  expect(localNativeJetStreamPorts([member], [25_999, 24_000]).get(member)).toBe(24_001);
  const occupied = Array.from({ length: 2_000 }, (_, index) => 24_000 + index);
  expect(() => localNativeJetStreamPorts([member], occupied))
    .toThrow('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID');
});
