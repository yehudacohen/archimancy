// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Source-only fixed-launch/slot/retirement tests. ChildProcess and every group
// probe/signal are inert. Actual fixed entry/Workers/orphans require CP1 gates.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { localRuntimeCompilerGenerationCompletion, snapshotLocalRuntimeCompilerEmissionResult, startOwnedLocalDevQueryCompiler } from '../src/pipeline/local-runtime-compiler-process.js';

interface Child { readonly pid: number; closed: boolean; close(): void; packet(value: unknown): void; fail(): void; }
const state = vi.hoisted(() => ({ children: [] as Child[], args: [] as (readonly string[])[], env: [] as unknown[], stdio: [] as unknown[],
  holdClose: false, holdSend: false, sends: [] as unknown[] })); // typecast: inert process records only.
vi.mock('node:child_process', () => ({ spawn: (_command: string, args: readonly string[], options: { env: unknown; stdio: unknown; detached: boolean }) => {
  const child = new EventEmitter(), pid = 8_000_000 + state.children.length;
  const record: Child = { pid, closed: false, close() { if (!record.closed) { record.closed = true; queueMicrotask(() => child.emit('close', 0, null)); } },
    packet(value) { child.emit('message', value); }, fail() { child.emit('error', new Error('NEUTRAL_PRIVATE_PROCESS_ERROR')); } };
  Object.assign(child, { pid, send(value: unknown, callback: (cause: Error | null) => void) {
    state.sends.push(value); if (!state.holdSend) queueMicrotask(() => callback(null)); return true;
  } });
  if (!options.detached) throw new Error('NEUTRAL_NOT_DETACHED');
  state.children.push(record); state.args.push(args); state.env.push(options.env); state.stdio.push(options.stdio);
  queueMicrotask(() => child.emit('spawn')); return child;
} }));
beforeEach(() => {
  state.children.length = 0; state.args.length = 0; state.env.length = 0; state.stdio.length = 0; state.sends.length = 0;
  state.holdClose = false; state.holdSend = false;
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    const child = state.children.find(value => value.pid === -pid);
    if (!child) throw new Error('NEUTRAL_FOREIGN_GROUP');
    if (signal === 0) { if (child.closed) throw Object.assign(new Error('absent'), { code: 'ESRCH' }); return true; }
    if (signal !== 'SIGTERM' && signal !== 'SIGKILL') throw new Error('NEUTRAL_UNEXPECTED_SIGNAL');
    if (!state.holdClose) child.close(); return true;
  });
});
afterEach(() => { for (const child of state.children) expect(child.closed).toBe(true); vi.restoreAllMocks(); });
const policy = { heapMiB: 64, timeoutMs: 1000, maximumGroupRssMiB: 128 };

it('launches only the fixed warm entry with a private parent pipe and the maintained closed environment', async () => {
  const owner = await startOwnedLocalDevQueryCompiler(policy);
  try {
    const packets: unknown[] = [], failures: Error[] = []; owner.listen(value => packets.push(value), cause => failures.push(cause));
    await owner.send({ kind: 'neutral-data-only' });
    expect(state.args[0]?.[0]).toBe('--max-old-space-size=64'); expect(state.args[0]?.[1]).toMatch(/local-dev-query-footprint-entry\.js$/u);
    expect(state.stdio[0]).toEqual(['ignore', 'ignore', 'ignore', 'ipc', 'pipe']);
    expect(state.env[0]).not.toHaveProperty('NODE_OPTIONS'); expect(state.env[0]).not.toHaveProperty('NODE_PATH');
    expect(state.env[0]).toHaveProperty('GOMEMLIMIT', String(64 * 1024 * 1024));
    state.children[0]?.packet({ kind: 'neutral-reply' }); expect(packets).toEqual([{ kind: 'neutral-reply' }]); expect(failures).toEqual([]);
    expect(owner.alive()).toBe(true); expect(owner.maximumGroupRssBytes).toBe(128 * 1024 * 1024);
    expect(() => localRuntimeCompilerGenerationCompletion(snapshotLocalRuntimeCompilerEmissionResult({ manifestJsonPath: '/private/tmp/neutral/typekro/typekro-composition.json',
      manifestDigest: `sha256:${'a'.repeat(64)}`, consumedWeb: false, privateConfigurationFiles: [], privateCredentialRegistrations: [], capturedHostMembers: [] }))).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
  } finally { await owner.retire(); }
});

it('holds the shared compiler slot until actual child close and own-group absence, then permits the queued launch', async () => {
  const first = await startOwnedLocalDevQueryCompiler(policy); first.listen(() => {}, () => {});
  state.holdClose = true;
  let retired = false, launched = false;
  const joining = first.retire().then(() => { retired = true; });
  const next = startOwnedLocalDevQueryCompiler(policy).then(value => { launched = true; return value; });
  const predecessor=state.children[0];if(!predecessor)throw new Error('NEUTRAL_CHILD_MISSING');
  await vi.waitFor(() => expect(process.kill).toHaveBeenCalledWith(-predecessor.pid, 'SIGTERM'));
  expect(first.retire()).toBe(first.retire()); expect(retired).toBe(false); expect(launched).toBe(false); expect(state.children).toHaveLength(1);
  state.children[0]?.close(); state.holdClose = false;
  await joining; const second = await next;
  try { expect(retired).toBe(true); expect(state.children).toHaveLength(2); expect(launched).toBe(true); }
  finally { await second.retire(); }
});

it('automatically joins a naturally exited group and never lets a throwing receiver abandon retirement', async () => {
  const owner = await startOwnedLocalDevQueryCompiler(policy);
  owner.listen(() => { throw new Error('NEUTRAL_RECEIVER_ERROR'); }, () => { throw new Error('NEUTRAL_FAILURE_HANDLER'); });
  state.children[0]?.packet({ kind: 'unexpected' }); await owner.retire();
  expect(owner.alive()).toBe(false); expect(state.children[0]?.closed).toBe(true);
  await expect(owner.send({})).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
  const second = await startOwnedLocalDevQueryCompiler(policy);
  state.children[1]?.close(); await second.retire(); expect(second.alive()).toBe(false);
});

it('bounds a held send callback and retires the exact owned group after timeout', async () => {
  const owner = await startOwnedLocalDevQueryCompiler({ ...policy, timeoutMs: 20 }); state.holdSend = true;
  owner.listen(() => {}, () => {});
  try { await expect(owner.send({})).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT'); }
  finally { await owner.retire(); }
  expect(state.children).toHaveLength(1); expect(state.children[0]?.closed).toBe(true);
});

it('rejects unsolicited packets and duplicate receiver registration without exposing process error text', async () => {
  const owner = await startOwnedLocalDevQueryCompiler(policy);
  state.children[0]?.packet({ kind: 'not-requested' }); await owner.retire();
  await expect(owner.send({})).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
  const second = await startOwnedLocalDevQueryCompiler(policy), failures: Error[] = [];
  second.listen(() => {}, cause => failures.push(cause)); expect(() => second.listen(() => {}, () => {})).toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
  state.children[1]?.fail(); await second.retire();
  expect(failures).toHaveLength(1); expect(failures[0]?.message).toBe('LOCAL_RUNTIME_COMPILER_PROCESS_UNAVAILABLE');
  expect(failures[0]?.cause).toBeUndefined();
});

it('snapshots request data before a deferred send and refuses data hooks without invoking them', async () => {
  const owner = await startOwnedLocalDevQueryCompiler(policy); owner.listen(() => {}, () => {});
  try {
    const packet = { kind: 'neutral-body', source: 'before' }, sent = owner.send(packet); packet.source = 'after'; await sent;
    expect(state.sends[0]).toEqual({ kind: 'neutral-body', source: 'before' });
    let reads = 0;
    await expect(owner.send({ get source() { reads++; return 'PRIVATE'; } })).rejects.toThrow('LOCAL_RUNTIME_COMPILER_INPUT_INVALID');
    expect(reads).toBe(0); await owner.retire();
  } finally { await owner.retire(); }
});

it('makes unconfirmed retirement sticky across warm launches even after the caller loses group observation', async () => {
  // Separate private module instance prevents this deliberate sticky refusal
  // from changing the other source-only scenarios. All process operations fake.
  vi.resetModules();
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const isolated = await import('../src/pipeline/local-runtime-compiler-process.js');
  const owner = await isolated.startOwnedLocalDevQueryCompiler(policy); state.holdClose = true;
  let now = 100_000; const clock = vi.spyOn(performance, 'now').mockImplementation(() => { now += 6000; return now; });
  try {
    await expect(owner.retire()).rejects.toThrow('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED');
    clock.mockRestore();
    await expect(isolated.startOwnedLocalDevQueryCompiler(policy)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED');
    expect(state.children).toHaveLength(1);
  } finally { clock.mockRestore(); state.holdClose = false; state.children[0]?.close(); await owner.retire().catch(() => {}); }
});


it('cancels before a warm launch without taking a slot or spawning a child', async () => {
  const controller = new AbortController(); controller.abort();
  await expect(startOwnedLocalDevQueryCompiler(policy, controller.signal)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
  expect(state.children).toHaveLength(0);
});

it('settles cancellation while queued and never launches that cancelled reservation when the previous owner yields', async () => {
  const first = await startOwnedLocalDevQueryCompiler(policy), controller = new AbortController();
  const queued = startOwnedLocalDevQueryCompiler(policy, controller.signal); controller.abort();
  try {
    await expect(queued).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); expect(state.children).toHaveLength(1);
  } finally { await first.retire(); }
  const next = await startOwnedLocalDevQueryCompiler(policy);
  try { expect(state.children).toHaveLength(2); }
  finally { await next.retire(); }
});

it('retires an already spawned warm group on cancellation and refuses further sends', async () => {
  const controller = new AbortController(), owner = await startOwnedLocalDevQueryCompiler(policy, controller.signal), failures: Error[] = [];
  owner.listen(() => {}, cause => failures.push(cause)); controller.abort();
  await owner.retire(); expect(state.children[0]?.closed).toBe(true);
  expect(failures[0]?.message).toBe('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
  await expect(owner.send({})).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
});


it('cancellation settles an already pending IPC callback before its lifetime deadline', async () => {
  const controller = new AbortController(), owner = await startOwnedLocalDevQueryCompiler(policy, controller.signal);
  owner.listen(() => {}, () => {}); state.holdSend = true;
  const sending = owner.send({ kind: 'neutral' }); await vi.waitFor(() => expect(state.sends).toHaveLength(1));
  controller.abort();
  await expect(sending).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); await owner.retire();
  expect(state.children[0]?.closed).toBe(true);
});


it('keeps a bounded persistent warm session usable after the cold initialization budget has elapsed', async () => {
  let now = 10000;const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
  const owner = await startOwnedLocalDevQueryCompiler(policy);owner.listen(() => {}, () => {});
  try {
    now += policy.timeoutMs + 100;
    expect(owner.remainingMs()).toBeGreaterThan(0);
    await owner.send({ kind: 'neutral-after-initialization-only' });
    expect(state.sends).toEqual([{ kind: 'neutral-after-initialization-only' }]);
  } finally { await owner.retire();clock.mockRestore(); }
});
