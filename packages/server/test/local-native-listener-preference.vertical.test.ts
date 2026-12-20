import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parseLocalNativeHostPortHolders } from '../src/local-native-host-port-observation.js';
import { createLocalNativeListenerPreferenceObserver, type LocalNativeListenerPreferenceIo } from '../src/local-native-listener-preference.js';

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'neutral-listener-preference-'));
  const claims = join(base, 'claims');
  await mkdir(claims);
  const listeners = new Map<number, number[]>();
  const directories = new Map<number, string>();
  const running = new Set<number>([100, 200]);
  const io = (pid: number): LocalNativeListenerPreferenceIo => ({
    holders: async port => listeners.get(port) ?? [],
    workingDirectory: async holder => directories.get(holder),
    claimDirectory: async () => claims,
    alive: holder => running.has(holder),
    pid,
  });
  return { base, claims, listeners, directories, running, io };
}

it('keeps a free preferred port, returns one another process holds, and refuses the application\'s own earlier instance', async () => {
  const { base, listeners, directories, io } = await fixture();
  try {
    const root = join(base, 'first', 'artifacts');
    listeners.set(8080, [4242]);
    directories.set(4242, join(base, 'another-application'));
    const observer = createLocalNativeListenerPreferenceObserver({ privateArtifactRoot: root }, io(100));
    expect(await observer.observe([3000, 8080])).toEqual([8080]);
    // The first decision stands for the issuer's lifetime: an update keeps the start's placement.
    listeners.delete(8080);
    expect(await observer.observe([8080, 3000])).toEqual([8080]);

    listeners.set(3000, [5151]);
    directories.set(5151, join(root, 'generation', 'server'));
    const restarted = createLocalNativeListenerPreferenceObserver({ privateArtifactRoot: root }, io(300));
    await expect(restarted.observe([3000])).rejects.toThrow(
      'LOCAL_NATIVE_OPERATION_HOST_PORT_HELD_BY_OWN_INSTANCE: port=3000; an earlier instance of this application still holds it; recover with archimancy dev --discard-failed-start');
    await observer.release();
  } finally { await rm(base, { recursive: true, force: true }); }
});

it('claims a kept port so a second application starting at once takes its own placement, until release or exit', async () => {
  const { base, claims, running, io } = await fixture();
  try {
    const first = createLocalNativeListenerPreferenceObserver({ privateArtifactRoot: join(base, 'first') }, io(100));
    const second = createLocalNativeListenerPreferenceObserver({ privateArtifactRoot: join(base, 'second') }, io(200));
    const [kept, moved] = await Promise.all([first.observe([8080]), second.observe([8080])]);
    expect([kept, moved].map(value => value.length).sort()).toEqual([0, 1]);
    await first.release(); await second.release();
    expect(await readdir(claims)).toEqual([]);

    // A claim whose application exited is stale; a running one of the same application is its own instance.
    await writeFile(join(claims, '8080.json'), JSON.stringify({ pid: 999, root: join(base, 'gone') }));
    const third = createLocalNativeListenerPreferenceObserver({ privateArtifactRoot: join(base, 'third') }, io(100));
    expect(await third.observe([8080])).toEqual([]);
    running.add(300);
    const duplicate = createLocalNativeListenerPreferenceObserver({ privateArtifactRoot: join(base, 'third') }, io(300));
    await expect(duplicate.observe([8080])).rejects.toThrow('LOCAL_NATIVE_OPERATION_HOST_PORT_HELD_BY_OWN_INSTANCE: port=8080');
    await third.release();
    expect(await readdir(claims)).toEqual([]);
  } finally { await rm(base, { recursive: true, force: true }); }
});

it('names the processes whose sockets occupy the port', () => {
  const output = ['p4242', 'f12', 'PTCP', 'n*:8080', 'TST=LISTEN', 'p5151', 'f9', 'PTCP', 'n127.0.0.1:50000->127.0.0.1:8080', 'TST=ESTABLISHED', ''].join('\n');
  expect(parseLocalNativeHostPortHolders(8080, output)).toEqual([4242]);
});
