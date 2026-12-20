import { expect, it } from 'vitest';
import { assertNeutralCompilerChildrenJoined, type NeutralCompilerChildCustody } from './fixtures/local-runtime-compiler-fixture-custody.js';

const parentPid = 100;
const error = 'NEUTRAL_COMPILER_FIXTURE_CUSTODY_UNCONFIRMED';
function cleanup(children: readonly NeutralCompilerChildCustody[], absent: (pid: number) => boolean) {
  let removed = false;
  const run = () => {
    assertNeutralCompilerChildrenJoined(children, parentPid, absent);
    removed = true;
  };
  return { run, removed: () => removed };
}

it('permits cleanup only after each original child close and positive PID/group absence', () => {
  const probes: number[] = [];
  const owned = cleanup([{ pid: 200, closed: true }, { pid: 300, closed: true }], pid => { probes.push(pid); return true; });
  owned.run(); expect(owned.removed()).toBe(true); expect(probes).toEqual([200, -200, 300, -300]);
});

it('permits a fixture with no spawn attempt without manufacturing a process probe', () => {
  const probes: number[] = [];
  const owned = cleanup([], pid => { probes.push(pid); return true; });
  owned.run(); expect(owned.removed()).toBe(true); expect(probes).toEqual([]);
});

it('retains the fixture when an original child has not closed even if probes would say absent', () => {
  const probes: number[] = [];
  const owned = cleanup([{ pid: 200, closed: false }], pid => { probes.push(pid); return true; });
  expect(owned.run).toThrow(error); expect(owned.removed()).toBe(false); expect(probes).toEqual([]);
});

it('retains the fixture for a missing or unsafe created identity', () => {
  for (const pid of [undefined, 0, 1, -200, 1.5, NaN, Infinity, parentPid]) {
    const owned = cleanup([{ pid, closed: true }], () => true);
    expect(owned.run).toThrow(error); expect(owned.removed()).toBe(false);
  }
});

it('retains the fixture when the original PID is still present', () => {
  const probes: number[] = [];
  const owned = cleanup([{ pid: 200, closed: true }], pid => { probes.push(pid); return pid !== 200; });
  expect(owned.run).toThrow(error); expect(owned.removed()).toBe(false); expect(probes).toEqual([200]);
});

it('retains the fixture when the original group remains after the leader is absent', () => {
  const probes: number[] = [];
  const owned = cleanup([{ pid: 200, closed: true }], pid => { probes.push(pid); return pid > 0; });
  expect(owned.run).toThrow(error); expect(owned.removed()).toBe(false); expect(probes).toEqual([200, -200]);
});

it('retains the fixture when either known-identity probe is unavailable', () => {
  for (const failureAt of [200, -200]) {
    const owned = cleanup([{ pid: 200, closed: true }], pid => { if (pid === failureAt) throw new Error('unavailable'); return true; });
    expect(owned.run).toThrow(error); expect(owned.removed()).toBe(false);
  }
});

it('retains all fixture evidence if a later original child remains uncertain', () => {
  const owned = cleanup([{ pid: 200, closed: true }, { pid: 300, closed: false }], () => true);
  expect(owned.run).toThrow(error); expect(owned.removed()).toBe(false);
});
