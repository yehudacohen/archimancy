import { createServer, type Server } from 'node:net';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { localNativeHatchetPorts } from '../src/local-native-hatchet-ports.js';
import { localNativeJetStreamPorts } from '../src/local-native-jetstream-ports.js';
import { createLocalNativeListenerPreferenceObserver, type LocalNativeListenerPreferenceIo } from '../src/local-native-listener-preference.js';
import { localNativeObjectStoragePort, localNativeOryPorts, localNativeRivetEnginePort, placeObservedPorts } from '../src/local-native-observed-port-placement.js';

const identity = (offset: number, suffix = '0') => offset.toString(16).padStart(4, '0') + suffix.repeat(60);
// typecast: the member is always in the one-member map, so `get` never returns undefined; the test only needs the port number.
const jetStream = (member: string) => (excluded: readonly number[]) => localNativeJetStreamPorts([member], excluded).get(member) as number;
const servers: Server[] = [];
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

/** A real host probe: a port is held when something on this machine is listening on it. */
const bind = async (port = 0): Promise<number> => {
  const server = createServer();
  servers.push(server);
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  // typecast: a server listening on a TCP port reports an AddressInfo, not a pipe string; the test reads its port.
  return (server.address() as { port: number }).port;
};
const isHeld = (port: number) => new Promise<boolean>(resolve => {
  const probe = createServer();
  probe.once('error', () => resolve(true));
  probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(false)));
});
const observer = async (pid = process.pid) => {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-port-claims-'));
  directories.push(directory);
  const io: LocalNativeListenerPreferenceIo = {
    holders: async port => await isHeld(port) ? [1] : [],
    workingDirectory: async () => undefined, claimDirectory: async () => directory, alive: () => true, pid,
  };
  return { directory, observe: createLocalNativeListenerPreferenceObserver({ privateArtifactRoot: join(directory, 'root') }, io).observe };
};

/** Bind the first free port at or after `from`, so a test can make a chosen hash slot really occupied. */
const bindFrom = async (from: number): Promise<number> => {
  for (let port = from; port < from + 200; port++) {
    try { return await bind(port); } catch { /* taken by something else: try the next */ }
  }
  throw new Error('no free port to bind');
};

test('a hash candidate really bound on the machine is skipped and a free port is chosen', async () => {
  const bound = await bindFrom(24_500);
  const member = identity(bound - 24_000);
  const { observe } = await observer();
  const placed = await placeObservedPorts({ compute: jetStream(member), portsOf: port => [port], observe });
  expect(placed).not.toBe(bound);
  expect(await isHeld(placed)).toBe(false);
  expect(placed).toBeGreaterThan(bound);
});

test('an unheld hash candidate is kept, and the run keeps it after its own container binds it', async () => {
  const member = identity(1_001, 'a');
  const { observe } = await observer();
  const once = await placeObservedPorts({ compute: jetStream(member), portsOf: port => [port], observe });
  expect(once).toBeGreaterThanOrEqual(24_000);
  expect(once).toBeLessThan(26_000);
  // The run's own container now binds it: the observer's first decision stands, so a restart or re-issue keeps the port.
  await bind(once);
  expect(await isHeld(once)).toBe(true);
  expect(await placeObservedPorts({ compute: jetStream(member), portsOf: port => [port], observe })).toBe(once);
});

test('two runs with different identities never share a port, even when their hash slots coincide', async () => {
  const shared = await observer();
  const first = identity(1_600, '1'), second = identity(1_600, '2');
  const secondRunObserve = createLocalNativeListenerPreferenceObserver({ privateArtifactRoot: join(shared.directory, 'other-root') }, {
    holders: async port => await isHeld(port) ? [1] : [], workingDirectory: async () => undefined, claimDirectory: async () => shared.directory, alive: () => true, pid: process.pid + 1,
  }).observe;
  const one = await placeObservedPorts({ compute: jetStream(first), portsOf: port => [port], observe: shared.observe });
  const two = await placeObservedPorts({ compute: jetStream(second), portsOf: port => [port], observe: secondRunObserve });
  expect(two).toBeGreaterThan(one);
  expect(two).toBeLessThan(26_000);
  expect((await readdir(shared.directory)).sort()).toEqual([`${one}.json`, `${two}.json`]);
});

test('hatchet and object storage move forward past an unavailable slot', () => {
  const hatchet = identity(100), object = identity(200);
  expect(localNativeHatchetPorts(hatchet, {}, [12_100])).toEqual({ databasePort: 12_101, apiPort: 16_101, grpcPort: 20_101 });
  expect(localNativeHatchetPorts(hatchet, {}, [])).toEqual({ databasePort: 12_100, apiPort: 16_100, grpcPort: 20_100 });
  expect(localNativeObjectStoragePort(object, [])).toBe(30_200);
  expect(localNativeObjectStoragePort(object, [30_200, 30_201])).toBe(30_202);
  expect(localNativeObjectStoragePort(identity(2_767), [])).toBe(32_767);
  expect(localNativeObjectStoragePort(identity(2_767), [32_767])).toBe(30_000);
});

test('fresh Ory chooses four consecutive ports below the ephemeral range and skips a taken block', () => {
  const identityAtEnd = identity(749);
  expect(localNativeOryPorts(identityAtEnd, [])).toEqual([11_996, 11_997, 11_998, 11_999]);
  expect(localNativeOryPorts(identityAtEnd, [11_999, 9_000])).toEqual([9_004, 9_005, 9_006, 9_007]);
});

test('a recorded S3 and Ory tuple keeps its ports or refuses when a port is held', async () => {
  const oldOry = [62_408, 62_409, 62_410, 62_411] as const;
  const oldObject = 56_123;
  const placement = {
    compute: (excluded: readonly number[]) => [
      localNativeObjectStoragePort(identity(120), excluded, oldObject),
      ...localNativeOryPorts(identity(121), excluded, oldOry).filter((port): port is number => port !== undefined),
    ],
    portsOf: (ports: readonly number[]) => ports,
    excluded: [oldObject, ...oldOry],
  };
  await expect(placeObservedPorts({ ...placement, observe: async () => [] })).resolves.toEqual([oldObject, ...oldOry]);
  await expect(placeObservedPorts({ ...placement, observe: async () => [oldOry[0]] })).rejects.toThrow('port 62408 is held');
});

test('an owned actor engine takes its hash slot, moves past a held one and keeps a recorded port', async () => {
  expect(localNativeRivetEnginePort(identity(300), [])).toBe(46_300);
  expect(localNativeRivetEnginePort(identity(1_999), [47_999])).toBe(46_000);
  const bound = await bindFrom(46_700);
  const { observe } = await observer();
  const placed = await placeObservedPorts({ compute: excluded => localNativeRivetEnginePort(identity(bound - 46_000), excluded),
    portsOf: port => [port], observe });
  expect(placed).toBeGreaterThan(bound);
  expect(await isHeld(placed)).toBe(false);
  await expect(placeObservedPorts({ compute: excluded => localNativeRivetEnginePort(identity(5), excluded, 46_900),
    portsOf: port => [port], excluded: [46_900], observe: async () => [46_900] })).rejects.toThrow('port 46900 is held');
});

test('a held port that cannot move is refused by name, and a recorded hatchet selection is never moved', async () => {
  const physical = { databasePort: 25_441, apiPort: 25_442, grpcPort: 25_443 };
  const recorded = { physical };
  await expect(placeObservedPorts({
    compute: excluded => localNativeHatchetPorts(identity(1), recorded, excluded),
    portsOf: ({ databasePort, apiPort, grpcPort }) => [databasePort, apiPort, grpcPort],
    observe: async ports => ports.filter(port => port === 25_442),
  })).rejects.toThrow('port 25442 is held on the host and cannot be moved');
});
