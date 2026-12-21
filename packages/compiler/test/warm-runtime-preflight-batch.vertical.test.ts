import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isLocalRuntimePreflightBatchAdvance, isLocalRuntimePreflightBatchFinish, localRuntimePreflightBatchMember, type LocalRuntimePreflightBatchRequest, type LocalRuntimePreflightProcessReply, PREFLIGHT_BATCH_PROTOCOL_VERSION,
  type LocalRuntimePreflightInput, readLocalRuntimePreflightBatchRequest, readLocalRuntimePreflightProcessRequest, runIsolatedLocalRuntimePreflight,
  runIsolatedLocalRuntimePreflightBatch, runIsolatedLocalRuntimePreflightBatchWithRotation, withLocalRuntimePreflightOwner, localRuntimePreflightLaneCount,
  sendLocalRuntimePreflightBatchReply } from '../src/pipeline/local-runtime-preflight-process.js';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import { chmod, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withLocalRuntimePreflightProofDirectory } from '../src/pipeline/local-runtime-preflight-proof-store.js';

// Source-only transport/lifetime tests: no actual process, helper or parser is
// launched. CP1 must separately qualify the actual fixed entry and Node parser.
interface OwnedChild { pid: number; closed: boolean; termRequested: boolean; finishRequested: boolean; close(): void; reply(): void; }
interface HeldSend { readonly kind: 'request' | 'advance' | 'finish'; readonly callback: (cause: Error | null) => void; }
interface FixtureState {
  mode: string; holdClose: boolean; clock: number; clockStepMs: number; timing?: unknown;
  checker: string;
  holdRequest: boolean; holdFirstAdvance: boolean; holdFinish: boolean;
  heldSends: HeldSend[]; visited: string[]; children: OwnedChild[]; requests: unknown[];
  args: (readonly string[])[]; environments: unknown[]; stdio: (readonly unknown[])[];
}
const facade = vi.hoisted((): FixtureState => ({ mode: 'success', holdClose: false, clock: 0, clockStepMs: 0, checker: 'one',
  holdRequest: false, holdFirstAdvance: false, holdFinish: false, heldSends: [],
  visited: [], children: [], requests: [], args: [], environments: [], stdio: [] }));
vi.mock('../src/pipeline/local-runtime-preflight-checker.js', () => ({
  localRuntimePreflightCheckerIdentity: async () => facade.checker,
}));
vi.mock('node:child_process', () => ({
  spawn: (_executable: string, args: readonly string[], options: { env: unknown; stdio: readonly unknown[] }) => {
    const child = new EventEmitter(), pid = 9_000_000 + facade.children.length;
    const record: OwnedChild = { pid, closed: false, termRequested: false, finishRequested: false,
      close() { if (!record.closed) { record.closed = true; queueMicrotask(() => child.emit('close', 0, null)); } },
      reply() {} };
    let request: LocalRuntimePreflightBatchRequest | undefined, index = 0, paused = false;
    Object.assign(child, { pid, send(value: unknown, callback: (cause: Error | null) => void) {
      facade.requests.push(value);
      const single = readLocalRuntimePreflightProcessRequest(value);
      if (single) {
        if (facade.holdRequest) facade.heldSends.push({ kind: 'request', callback }); else callback(null);
        record.reply = () => {
          facade.visited.push(single.input.source);
          child.emit('message', { apiVersion: single.apiVersion, nonce: single.nonce, binding: single.binding, ok: true });
        };
        if (facade.mode === 'exit') record.close();
        else if (facade.mode !== 'hold' && facade.mode !== 'hang') queueMicrotask(record.reply);
        return true;
      }
      if (request && isLocalRuntimePreflightBatchFinish(value, request, index)) {
        record.finishRequested = true;
        if (facade.holdFinish) facade.heldSends.push({ kind: 'finish', callback });
        else callback(facade.mode === 'finish-send-failure' ? new Error('NEUTRAL_SEND_FAILURE') : null);
        if (!facade.holdClose) record.close();
        return true;
      }
      if (!request && facade.holdRequest) facade.heldSends.push({ kind: 'request', callback });
      else if (request && index === 1 && facade.holdFirstAdvance) facade.heldSends.push({ kind: 'advance', callback });
      else callback(null);
      if (!request) {
        request = readLocalRuntimePreflightBatchRequest(value);
        if (!request) throw new Error('MISSING_NEUTRAL_BATCH_REQUEST');
        paused = facade.mode === 'hold' || facade.mode === 'hang';
      } else if (!isLocalRuntimePreflightBatchAdvance(value, request, index)) throw new Error('INVALID_NEUTRAL_ADVANCE');
      const mode = facade.mode, selected = request;
      record.reply = () => {
        paused = false;
        const member = localRuntimePreflightBatchMember(selected, index);
        facade.visited.push(member.input.source);
        facade.clock += facade.clockStepMs;
        const result = mode === 'refusal' && index === 1
          || mode === 'refusal-after-rotation' && facade.children.indexOf(record) === 1 && index === 0
          ? { apiVersion: member.apiVersion, nonce: member.nonce, binding: member.binding, ok: false, code: 'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED', specifier: '@neutral/missing' }
          : { apiVersion: member.apiVersion, nonce: member.nonce, binding: member.binding, ok: true };
        const packet = { apiVersion: PREFLIGHT_BATCH_PROTOCOL_VERSION, nonce: mode === 'nonce' ? '0'.repeat(64) : selected.nonce,
          binding: selected.binding, index, result, ...(facade.timing === undefined ? {} : { timing: facade.timing }) };
        index++;
        child.emit('message', packet);
        if (mode === 'duplicate' && packet.index === 0) child.emit('message', packet);
      };
      if (mode === 'exit') record.close();
      else if (!paused) queueMicrotask(record.reply);
      return true;
    } });
    facade.children.push(record); facade.args.push(args); facade.environments.push(options.env); facade.stdio.push(options.stdio);
    queueMicrotask(() => child.emit('spawn'));
    return child;
  },
}));
const input = (name = 'first') => ({ workload: `http:provider.${name}`, source: `/neutral/${name}.mjs`, digest: 'sha256:' + 'a'.repeat(64) });
const policy = { timeoutMs: 1000, heapMiB: 64 };
beforeEach(() => {
  facade.mode = 'success'; facade.holdClose = false; facade.clock = 0; facade.clockStepMs = 0; delete facade.timing;
  facade.checker = 'one';
  facade.holdRequest = false; facade.holdFirstAdvance = false; facade.holdFinish = false;
  facade.visited.length = 0; facade.heldSends.length = 0;
  facade.children.length = 0; facade.requests.length = 0; facade.args.length = 0; facade.environments.length = 0; facade.stdio.length = 0;
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    const child = facade.children.find(item => item.pid === -pid);
    if (!child) throw new Error('FOREIGN_GROUP_MUST_NOT_BE_PROBED_OR_SIGNALED');
    if (signal === 0) { if (child.closed) throw Object.assign(new Error('gone'), { code: 'ESRCH' }); return true; }
    if (signal !== 'SIGTERM' && signal !== 'SIGKILL') throw new Error('UNEXPECTED_TEST_SIGNAL');
    child.termRequested = true;
    if (!facade.holdClose) child.close();
    return true;
  });
});
afterEach(() => { for (const child of facade.children) expect(child.closed).toBe(true); vi.restoreAllMocks(); });

it('uses one fixed parser group for ordered members and returns only after close/group absence', async () => {
  facade.holdClose = true;
  let settled = false;
  const pending = runIsolatedLocalRuntimePreflightBatch([input(), input('second')], policy).then(() => { settled = true; });
  try {
    await vi.waitFor(() => expect(facade.children[0]?.termRequested).toBe(true));
    expect(facade.children).toHaveLength(1); expect(settled).toBe(false);
    expect(facade.args[0]?.[0]).toBe('--max-old-space-size=64');
    expect(facade.args[0]?.[1]).toMatch(/local-runtime-preflight-batch-entry\.js$/u);
    expect(facade.environments[0]).not.toHaveProperty('NODE_OPTIONS');
    expect(facade.environments[0]).not.toHaveProperty('NODE_PATH');
    expect(facade.stdio[0]).toEqual(['ignore', 'ignore', 'ignore', 'ipc', 'pipe']);
    facade.children[0]?.close(); await pending;
    expect(settled).toBe(true);
  } finally { for (const child of facade.children) child.close(); await pending; }
});

it('records path-free child timings only after the complete timed batch joins', async () => {
  facade.holdClose = true;
  facade.timing = { bytesMs: 1, lexicalMs: 4, importsMs: 2 };
  const observation = createCompilationObservation();
  const pending = observation.run(() => runIsolatedLocalRuntimePreflightBatch([input(), input('second')], policy));
  try {
    await vi.waitFor(() => expect(facade.children[0]?.termRequested).toBe(true));
    expect(observation.snapshot().phases).toEqual([]);
    facade.children[0]?.close();
    await pending;
    expect(observation.snapshot().phases.map(({ phase, calls, inclusiveMs }) => [phase, calls, inclusiveMs])).toEqual([
      ['preflight-child-byte-checks', 2, 2],
      ['preflight-child-lexical', 2, 8],
      ['preflight-child-import-probe', 2, 4],
    ]);
  } finally { for (const child of facade.children) child.close(); await pending; }
});

it('refuses nonnumeric timing fields without reading accessors or recording a joined sample', async () => {
  let reads = 0;
  facade.timing = { bytesMs: 1, get lexicalMs() { reads++; throw Error('NEUTRAL_GETTER'); }, importsMs: 2 };
  const observation = createCompilationObservation();
  await expect(observation.run(() => runIsolatedLocalRuntimePreflightBatch([input()], policy)))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID', inputIndex: 0 });
  expect(reads).toBe(0);
  expect(observation.snapshot().phases).toEqual([]);
});

it.each(['nonce', 'duplicate'])('refuses %s frames and joins before failure escapes', async mode => {
  facade.mode = mode;
  await expect(runIsolatedLocalRuntimePreflightBatch([input(), input('second')], policy))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID', inputIndex: mode === 'nonce' ? 0 : 1 });
  expect(facade.children).toHaveLength(1); expect(facade.children[0]?.closed).toBe(true);
});

it('keeps the first member refusal and its numeric index without granting partial success', async () => {
  facade.mode = 'refusal';
  await expect(runIsolatedLocalRuntimePreflightBatch([input(), input('second')], policy))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED', inputIndex: 1, specifier: '@neutral/missing' });
});

it('bounds a first member that never answers and joins the owned group', async () => {
  facade.mode = 'hang';
  await expect(runIsolatedLocalRuntimePreflightBatch([input(), input('second')], { heapMiB: 64, timeoutMs: 10 }))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT', inputIndex: 0 });
});

it('bounds total age even when each next member arrives inside its own deadline', async () => {
  vi.spyOn(performance, 'now').mockImplementation(() => facade.clock);
  facade.clockStepMs = 4800;
  await expect(runIsolatedLocalRuntimePreflightBatch(Array.from({ length: 128 }, (_, index) => input(`member-${index}`)), { heapMiB: 64, timeoutMs: 5000 }))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT', inputIndex: 124 });
});

it('reuses joined syntax by content, checker and format across new placements in one compiler owner', async () => {
  const first = { ...input(), importRoot: '/neutral' };
  const edited = { ...first, digest: 'sha256:' + 'b'.repeat(64) };
  const moved = { ...first, workload: 'http:provider.other', source: '/relocated/worker.mjs', importRoot: '/relocated' };
  const owner = new AbortController();
  await withLocalRuntimePreflightOwner(owner.signal, () => runIsolatedLocalRuntimePreflightBatchWithRotation([first], policy));
  expect(readLocalRuntimePreflightBatchRequest(facade.requests[0])?.retainedSyntax).toBeUndefined();
  await withLocalRuntimePreflightOwner(owner.signal, () => runIsolatedLocalRuntimePreflightBatchWithRotation(
    [moved, edited, { ...moved, moduleFormat: 'commonjs' }], policy));
  const requests = facade.requests.map(readLocalRuntimePreflightBatchRequest).filter(request => request !== undefined);
  const reused = requests[1];
  expect(reused?.retainedSyntax).toEqual([0]);
  expect(reused?.inputs[0]?.source).toBe(moved.source);
  expect(readLocalRuntimePreflightBatchRequest({ ...reused, retainedSyntax: [1] })).toBeUndefined();
  facade.checker = 'two';
  await withLocalRuntimePreflightOwner(owner.signal, () => runIsolatedLocalRuntimePreflightBatchWithRotation([first], policy));
  expect(readLocalRuntimePreflightBatchRequest(facade.requests.at(-1))?.retainedSyntax).toBeUndefined();
  await withLocalRuntimePreflightOwner(new AbortController().signal, () => runIsolatedLocalRuntimePreflightBatchWithRotation([first], policy));
  expect(readLocalRuntimePreflightBatchRequest(facade.requests.at(-1))?.retainedSyntax).toBeUndefined();
  expect(facade.children.every(child => child.closed)).toBe(true);
});

it('carries joined syntax proofs to a later compiler owner through the per-user store, by checker, format and content', async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), 'neutral-preflight-proofs-')));
  await chmod(parent, 0o700);
  const store = join(parent, 'proofs');
  const checker = 'c'.repeat(64);
  facade.checker = checker;
  const first = { ...input(), importRoot: '/neutral' };
  const run = (members: readonly LocalRuntimePreflightInput[], directory: string | null = store) =>
    withLocalRuntimePreflightProofDirectory(directory, () => withLocalRuntimePreflightOwner(new AbortController().signal,
      () => runIsolatedLocalRuntimePreflightBatchWithRotation(members, policy)));
  const retained = () => facade.requests.map(readLocalRuntimePreflightBatchRequest).filter(request => request !== undefined).at(-1)?.retainedSyntax;
  try {
    await run([first]);
    expect(retained()).toBeUndefined();
    expect(await readdir(join(store, checker))).toEqual(['esm-' + 'a'.repeat(64)]);
    // A new owner (an exact revert in a later compile, or a restart) at a new placement.
    await run([{ ...first, source: '/relocated/first.mjs', importRoot: '/relocated' }, { ...first, digest: 'sha256:' + 'b'.repeat(64) },
      { ...first, moduleFormat: 'commonjs' }]);
    expect(retained()).toEqual([0]);
    // Bytes-only members never take or leave a lexical proof.
    await run([{ ...first, validation: 'bytes-only' }]);
    expect(retained()).toBeUndefined();
    // Another checker, no store, and a proof file with the wrong mode are all misses.
    facade.checker = 'd'.repeat(64);
    await run([first]);
    expect(retained()).toBeUndefined();
    facade.checker = checker;
    await run([first], null);
    expect(retained()).toBeUndefined();
    await chmod(join(store, checker, 'esm-' + 'a'.repeat(64)), 0o644);
    await run([first]);
    expect(retained()).toBeUndefined();
    // A checker identity that is not a digest (as in these source-only tests) is never persisted.
    facade.checker = 'one';
    const otherParent = await realpath(await mkdtemp(join(tmpdir(), 'neutral-preflight-proofs-')));
    await chmod(otherParent, 0o700);
    const other = join(otherParent, 'proofs');
    await mkdir(other, { mode: 0o700 });
    try { await run([first], other); expect(await readdir(other)).toEqual([]); }
    finally { await rm(otherParent, { recursive: true, force: true }); }
    expect(facade.children.every(child => child.closed)).toBe(true);
  } finally { await rm(parent, { recursive: true, force: true }); }
});

it('refuses reused syntax if the checker changed before its child joined', async () => {
  const owner = new AbortController();
  const run = () => withLocalRuntimePreflightOwner(owner.signal,
    () => runIsolatedLocalRuntimePreflightBatchWithRotation([input()], policy));
  await run();
  facade.holdClose = true;
  const pending = run().catch(cause => cause);
  try {
    await vi.waitFor(() => expect(facade.children[1]?.termRequested).toBe(true));
    expect(readLocalRuntimePreflightBatchRequest(facade.requests.at(-1))?.retainedSyntax).toEqual([0]);
    facade.checker = 'two';
    facade.children[1]?.close();
    expect(await pending).toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID' });
  } finally {
    facade.children[1]?.close();
    await pending;
  }
});

it('keeps 128 fast normal members in one loaded parser without increasing the child wall or descriptor cap', async () => {
  vi.spyOn(performance, 'now').mockImplementation(() => facade.clock);
  facade.clockStepMs = 1000;
  const entries = Array.from({ length: 128 }, (_, index) => input(`fast-${index}`));
  await runIsolatedLocalRuntimePreflightBatchWithRotation(entries, { heapMiB: 64, timeoutMs: 120000 });
  expect(facade.children).toHaveLength(1);
  expect(facade.visited).toEqual(entries.map(entry => entry.source));
  const request = readLocalRuntimePreflightBatchRequest(facade.requests[0]);
  expect(request?.timeBudgetMs).toBe(600000);
  expect(request?.inputs).toHaveLength(128);
});

it('joins the completed prefix before starting only the untouched tail with full member deadlines', async () => {
  vi.spyOn(performance, 'now').mockImplementation(() => facade.clock);
  facade.clockStepMs = 4800; facade.holdClose = true;
  const entries = Array.from({ length: 128 }, (_, index) => input(`rotated-${index}`));
  const originals = entries.map(entry => entry.source);
  let settled = false;
  const pending = runIsolatedLocalRuntimePreflightBatchWithRotation(entries, { heapMiB: 64, timeoutMs: 5000 })
    .then(() => { settled = true; });
  try {
    await vi.waitFor(() => expect(facade.children[0]?.finishRequested).toBe(true));
    expect(facade.children).toHaveLength(1); expect(settled).toBe(false);
    expect(facade.visited).toHaveLength(124);
    const last = entries[127]; if (!last) throw new Error('MISSING_NEUTRAL_TAIL');
    last.source = '/neutral/changed-while-prefix-joins.mjs'; entries.length = 0;
    facade.holdClose = false; facade.children[0]?.close(); await pending;
    expect(facade.children).toHaveLength(2); expect(settled).toBe(true);
    expect(facade.visited).toEqual(originals);
    const requests = facade.requests.map(readLocalRuntimePreflightBatchRequest).filter(value => value !== undefined);
    expect(requests.map(value => value.inputs.length)).toEqual([128, 4]);
    expect(requests.map(value => value.timeBudgetMs)).toEqual([600000, 20000]);
  } finally { facade.holdClose = false; for (const child of facade.children) child.close(); await pending; }
});

it.each(['refusal-after-rotation', 'finish-send-failure'])('preserves %s and never retries completed members', async mode => {
  vi.spyOn(performance, 'now').mockImplementation(() => facade.clock);
  facade.clockStepMs = 4800; facade.mode = mode;
  const entries = Array.from({ length: 128 }, (_, index) => input(`failed-${index}`));
  await expect(runIsolatedLocalRuntimePreflightBatchWithRotation(entries, { heapMiB: 64, timeoutMs: 5000 }))
    .rejects.toMatchObject({ code: mode === 'refusal-after-rotation'
      ? 'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED' : 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE', inputIndex: 124 });
  expect(facade.children).toHaveLength(mode === 'refusal-after-rotation' ? 2 : 1);
  expect(facade.visited).toEqual(entries.slice(0, mode === 'refusal-after-rotation' ? 125 : 124).map(entry => entry.source));
});

it('does not turn an actually late member into rotation or start another child', async () => {
  vi.spyOn(performance, 'now').mockImplementation(() => facade.clock);
  facade.clockStepMs = 1001;
  await expect(runIsolatedLocalRuntimePreflightBatchWithRotation([input(), input('untouched')], policy))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT', inputIndex: 0 });
  expect(facade.children).toHaveLength(1); expect(facade.visited).toEqual(['/neutral/first.mjs']);
});

it.each(['success', 'finish-failure', 'earlier-advance-failure'])('requires every actual send acknowledgment across a prefix: %s', async outcome => {
  vi.spyOn(performance, 'now').mockImplementation(() => facade.clock);
  facade.clockStepMs = 4800; facade.holdFirstAdvance = true; facade.holdFinish = true;
  const entries = Array.from({ length: 128 }, (_, index) => input(`ack-${index}`));
  let settled = false;
  const work = runIsolatedLocalRuntimePreflightBatchWithRotation(entries, { heapMiB: 64, timeoutMs: 5000 });
  void work.then(() => { settled = true; }, () => { settled = true; });
  try {
    await vi.waitFor(() => expect(facade.visited).toHaveLength(2));
    expect(facade.heldSends.map(send => send.kind)).toEqual(['advance']);
    const advance = facade.heldSends.find(send => send.kind === 'advance');
    if (!advance) throw new Error('MISSING_NEUTRAL_SEND_ACK');
    expect(settled).toBe(false); expect(facade.children).toHaveLength(1);
    // A correctly bound early reply still cannot renew another member budget
    // while the outbound advance that authorized it remains unacknowledged.
    expect(facade.requests).toHaveLength(2);
    facade.holdFirstAdvance = false;
    if (outcome === 'earlier-advance-failure') {
      advance.callback(new Error('NEUTRAL_EARLIER_ADVANCE_FAILURE'));
      await expect(work).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE', inputIndex: 1 });
      expect(facade.visited).toHaveLength(2); expect(facade.heldSends).toHaveLength(1);
    } else {
      advance.callback(null);
      await vi.waitFor(() => expect(facade.heldSends.map(send => send.kind)).toEqual(['advance', 'finish']));
      const finish = facade.heldSends.find(send => send.kind === 'finish');
      if (!finish) throw new Error('MISSING_NEUTRAL_FINISH_ACK');
      expect(settled).toBe(false); expect(facade.children).toHaveLength(1);
      facade.holdFinish = false;
      finish.callback(outcome === 'finish-failure' ? new Error('NEUTRAL_FINISH_FAILURE') : null);
      if (outcome === 'success') {
        await work; expect(facade.visited).toEqual(entries.map(entry => entry.source)); expect(facade.children).toHaveLength(2);
      } else await expect(work).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE', inputIndex: 124 });
      if (outcome === 'finish-failure') expect(facade.visited).toHaveLength(124);
    }
    if (outcome !== 'success') expect(facade.children).toHaveLength(1);
  } finally {
    facade.holdFirstAdvance = false; facade.holdFinish = false;
    for (const send of facade.heldSends) send.callback(new Error('NEUTRAL_TEST_CLEANUP'));
    for (const child of facade.children) child.close();
    await work.catch(() => undefined);
  }
});

it('does not renew an unacknowledged member deadline when its valid reply arrived early', async () => {
  vi.spyOn(performance, 'now').mockImplementation(() => facade.clock);
  facade.clockStepMs = 100; facade.holdFirstAdvance = true;
  const work = runIsolatedLocalRuntimePreflightBatchWithRotation([input(), input('second'), input('untouched')], policy);
  void work.catch(() => undefined);
  try {
    await vi.waitFor(() => expect(facade.visited).toHaveLength(2));
    const ack = facade.heldSends.find(send => send.kind === 'advance');
    if (!ack) throw new Error('MISSING_NEUTRAL_ADVANCE_ACK');
    facade.clock = 1101; ack.callback(null);
    await expect(work).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT', inputIndex: 1 });
    expect(facade.visited).toEqual(['/neutral/first.mjs', '/neutral/second.mjs']);
    expect(facade.children).toHaveLength(1);
  } finally {
    facade.holdFirstAdvance = false;
    for (const send of facade.heldSends) send.callback(new Error('NEUTRAL_TEST_CLEANUP'));
    for (const child of facade.children) child.close();
    await work.catch(() => undefined);
  }
});

it.each(['success', 'failure'])('keeps a held request-ack outcome through held group retirement: %s', async outcome => {
  facade.holdRequest = true; facade.holdClose = true;
  let settled = false;
  const work = runIsolatedLocalRuntimePreflightBatchWithRotation([input()], policy);
  void work.then(() => { settled = true; }, () => { settled = true; });
  try {
    await vi.waitFor(() => expect(facade.visited).toHaveLength(1));
    expect(facade.children[0]?.termRequested).toBe(false);
    const ack = facade.heldSends.find(send => send.kind === 'request');
    if (!ack) throw new Error('MISSING_NEUTRAL_REQUEST_ACK');
    ack.callback(outcome === 'success' ? null : new Error('NEUTRAL_REQUEST_SEND_FAILURE'));
    await vi.waitFor(() => expect(facade.children[0]?.termRequested).toBe(true));
    expect(settled).toBe(false);
    facade.holdClose = false; facade.children[0]?.close();
    if (outcome === 'success') await expect(work).resolves.toBeUndefined();
    else await expect(work).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE', inputIndex: 0 });
  } finally {
    facade.holdRequest = false; facade.holdClose = false;
    for (const send of facade.heldSends) send.callback(new Error('NEUTRAL_TEST_CLEANUP'));
    for (const child of facade.children) child.close();
    await work.catch(() => undefined);
  }
});

it.each(['success', 'failure'])('waits for the original request acknowledgment after a valid reply and actual child close: %s', async outcome => {
  facade.holdRequest = true;
  let settled = false;
  const work = runIsolatedLocalRuntimePreflightBatchWithRotation([input()], policy);
  void work.then(() => { settled = true; }, () => { settled = true; });
  try {
    await vi.waitFor(() => expect(facade.visited).toHaveLength(1));
    facade.children[0]?.close();
    await Promise.resolve(); await Promise.resolve();
    expect(settled).toBe(false);
    const ack = facade.heldSends.find(send => send.kind === 'request');
    if (!ack) throw new Error('MISSING_NEUTRAL_REQUEST_ACK');
    ack.callback(outcome === 'success' ? null : new Error('NEUTRAL_REQUEST_SEND_FAILURE'));
    if (outcome === 'success') await expect(work).resolves.toBeUndefined();
    else await expect(work).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE', inputIndex: 0 });
    expect(facade.children).toHaveLength(1);
  } finally {
    facade.holdRequest = false;
    for (const send of facade.heldSends) send.callback(new Error('NEUTRAL_TEST_CLEANUP'));
    for (const child of facade.children) child.close();
    await work.catch(() => undefined);
  }
});

it('times out a queued batch without releasing the occupied group or launching a second process', async () => {
  facade.mode = 'hold';
  const first = runIsolatedLocalRuntimePreflightBatch([input(), input('second')], policy);
  try {
    await vi.waitFor(() => expect(facade.children).toHaveLength(1));
    await expect(runIsolatedLocalRuntimePreflightBatch([input()], { heapMiB: 64, timeoutMs: 10 }))
      .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT' });
    expect(facade.children).toHaveLength(1); expect(facade.children[0]?.closed).toBe(false);
    facade.children[0]?.reply(); await first;
    facade.mode = 'success'; await expect(runIsolatedLocalRuntimePreflightBatch([input()], policy)).resolves.toBeUndefined();
    expect(facade.children).toHaveLength(2);
  } finally { if (!facade.children[0]?.closed) facade.children[0]?.reply(); await first; }
});

it('copies input before queueing and refuses empty/oversized/sparse/accessor/proxy batches before spawn', async () => {
  const getter = vi.fn(), proxyTrap = vi.fn();
  const accessor = Object.defineProperty([input()], '0', { enumerable: true, get: getter });
  const sparse = Array(2);
  const proxy = new Proxy([input()], { getPrototypeOf: proxyTrap });
  const memberProxy = [new Proxy(input(), { getPrototypeOf: proxyTrap })];
  const resolutionProxy = [{ ...input(), allowedExternalFiles: new Proxy(['/neutral/external.mjs'], { getPrototypeOf: proxyTrap }) }];
  for (const invalid of [[], Array.from({ length: 129 }, () => input()), sparse, accessor, proxy, memberProxy, resolutionProxy]) {
    await expect(runIsolatedLocalRuntimePreflightBatch(invalid, policy)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID' });
  }
  expect(getter).not.toHaveBeenCalled(); expect(proxyTrap).not.toHaveBeenCalled(); expect(facade.children).toHaveLength(0);
  const descriptor = input(), inputs = [descriptor];
  const pending = runIsolatedLocalRuntimePreflightBatch(inputs, policy);
  descriptor.source = '/neutral/changed-after-call.mjs'; inputs.push(input('new'));
  await pending;
  const captured = readLocalRuntimePreflightBatchRequest(facade.requests[0]);
  expect(captured?.inputs).toHaveLength(1); expect(captured?.inputs[0]?.source).toBe('/neutral/first.mjs');
});


it('refuses an exited batch before all members are checked and preserves the numeric frontier', async () => {
  facade.mode = 'exit';
  await expect(runIsolatedLocalRuntimePreflightBatch([input(), input('second')], policy))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_EXITED', inputIndex: 0, exitCode: 0 });
});

it('refuses a member response queued after its deadline despite delayed parent timers', async () => {
  vi.spyOn(performance, 'now').mockImplementation(() => facade.clock);
  facade.clockStepMs = 1001;
  await expect(runIsolatedLocalRuntimePreflightBatch([input()], policy))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT', inputIndex: 0 });
});

it('binds every member field and refuses an oversized batch descriptor before process creation', async () => {
  await runIsolatedLocalRuntimePreflightBatch([input(), input('second')], policy);
  const request = readLocalRuntimePreflightBatchRequest(facade.requests[0]);
  if (!request) throw new Error('MISSING_NEUTRAL_CAPTURE');
  expect(isLocalRuntimePreflightBatchAdvance({ apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, index: 1 }, request, 1)).toBe(true);
  const finish = { apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, index: 1, kind: 'finish' };
  expect(isLocalRuntimePreflightBatchFinish(finish, request, 1)).toBe(true);
  expect(isLocalRuntimePreflightBatchAdvance(finish, request, 1)).toBe(false);
  let reads = 0;
  for (const candidate of [{ ...finish, index: 0 }, { ...finish, index: 2 }, { ...finish, kind: 'advance' },
    { ...finish, nonce: '0'.repeat(64) }, { ...finish, binding: 'sha256:' + '0'.repeat(64) },
    { ...finish, extra: true }, { ...finish, get kind() { reads++; return 'finish'; } },
    new Proxy(finish, { getPrototypeOf() { reads++; throw new Error('UNEXPECTED_BOUNDARY_TRAP'); } })]) {
    expect(isLocalRuntimePreflightBatchFinish(candidate, request, 1)).toBe(false);
  }
  expect(reads).toBe(0);
  for (const extra of [{ index: 0 }, { index: 2 }, { nonce: '0'.repeat(64) }, { binding: 'sha256:' + '0'.repeat(64) }, { privateText: 'NOT_A_PROTOCOL_FIELD' }]) {
    expect(isLocalRuntimePreflightBatchAdvance({ apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, index: 1, ...extra }, request, 1)).toBe(false);
  }
  for (const extra of [{ source: '/neutral/changed.mjs' }, { moduleFormat: 'commonjs' }, { validation: 'syntax-and-bytes' },
    { allowedExternalFiles: ['/neutral/external.mjs'] }, { expectedBytes: 1 }]) {
    const inputs = [{ ...request.inputs[0], ...extra }, request.inputs[1]];
    expect(readLocalRuntimePreflightBatchRequest({ ...request, inputs })).toBeUndefined();
  }
  for (const timeBudgetMs of [0, -1, 600001, NaN, Infinity]) {
    expect(readLocalRuntimePreflightBatchRequest({ ...request, timeBudgetMs })).toBeUndefined();
  }
  for (const old of ['v1alpha1', 'v1alpha2', 'v1alpha3']) expect(readLocalRuntimePreflightBatchRequest({ ...request,
    apiVersion: 'archimancy.localRuntimePreflightBatch/' + old })).toBeUndefined();
  const before = facade.children.length;
  await expect(runIsolatedLocalRuntimePreflightBatch(Array.from({ length: 65 }, () => ({ ...input(), source: '/' + 'a'.repeat(32760) })), policy))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID' });
  expect(facade.children).toHaveLength(before);
});

it.each(['advance', 'finish', 'send-failure'])('the actual child courier awaits send completion for an early %s decision', async kind => {
  await runIsolatedLocalRuntimePreflightBatch([input(), input('second')], policy);
  const request = readLocalRuntimePreflightBatchRequest(facade.requests[0]);
  if (!request) throw new Error('MISSING_NEUTRAL_CAPTURE');
  const member = localRuntimePreflightBatchMember(request, 0), transport = new EventEmitter();
  let completeSend: (cause: Error | null) => void = () => { throw new Error('SEND_NOT_STARTED'); };
  let sentReply: unknown;
  const channel = Object.assign(transport, { send(reply: unknown, callback: (cause: Error | null) => void) {
    sentReply = reply; completeSend = callback;
  } });
  let settled = false;
  const timing = { bytesMs: 1, lexicalMs: 3, importsMs: 2 };
  const pending = sendLocalRuntimePreflightBatchReply(channel, request, 0,
    { apiVersion: member.apiVersion, nonce: member.nonce, binding: member.binding, ok: true }, timing)
    .then(value => { settled = true; return value; });
  expect(sentReply).toMatchObject({ timing });
  transport.emit('message', { apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, index: 1,
    ...(kind === 'finish' ? { kind: 'finish' } : {}) });
  await Promise.resolve(); expect(settled).toBe(false);
  completeSend(kind === 'send-failure' ? new Error('NEUTRAL_SEND_FAILURE') : null);
  expect(await pending).toBe(kind === 'send-failure' ? 'invalid' : kind);
  expect(transport.listenerCount('message')).toBe(0);
});

it.each(['missing-send', 'throwing-send', 'callback-then-throw', 'invalid-parent'])('the actual child courier refuses %s without retaining a decision listener', async mode => {
  await runIsolatedLocalRuntimePreflightBatch([input(), input('second')], policy);
  const request = readLocalRuntimePreflightBatchRequest(facade.requests[0]);
  if (!request) throw new Error('MISSING_NEUTRAL_CAPTURE');
  const member = localRuntimePreflightBatchMember(request, 0), transport = new EventEmitter();
  const reply: LocalRuntimePreflightProcessReply = { apiVersion: member.apiVersion, nonce: member.nonce, binding: member.binding, ok: true };
  if (mode === 'missing-send') {
    expect(await sendLocalRuntimePreflightBatchReply(transport, request, 0, reply)).toBe('invalid');
  } else {
    const channel = Object.assign(transport, { send(_reply: unknown, callback: (cause: Error | null) => void) {
      if (mode === 'throwing-send') throw new Error('NEUTRAL_SEND_FAILURE');
      transport.emit('message', { apiVersion: request.apiVersion, nonce: mode === 'invalid-parent' ? '0'.repeat(64) : request.nonce,
        binding: request.binding, index: 1, kind: 'finish' });
      callback(null);
      if (mode === 'callback-then-throw') throw new Error('NEUTRAL_POST_CALLBACK_FAILURE');
    } });
    expect(await sendLocalRuntimePreflightBatchReply(channel, request, 0, reply)).toBe('invalid');
  }
  expect(transport.listenerCount('message')).toBe(0);
});

// Negative original-owner cancellation, using only the inert owned child/group
// facade above. No generated source, parser, native helper or application runs.
it.each(['single', 'batch'])('refuses an already-cancelled %s owner before its callback or child exists', async kind => {
  const owner = new AbortController(); owner.abort();
  const use = vi.fn(() => kind === 'single'
    ? runIsolatedLocalRuntimePreflight(input(), policy)
    : runIsolatedLocalRuntimePreflightBatch([input()], policy));
  await expect(withLocalRuntimePreflightOwner(owner.signal, use))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
  expect(use).not.toHaveBeenCalled(); expect(facade.children).toHaveLength(0);
});

it.each(['single', 'batch'])('cancels an active %s response through its existing own-group join and ignores late data', async kind => {
  facade.mode = 'hold';
  const owner = new AbortController();
  const work = withLocalRuntimePreflightOwner(owner.signal, () => kind === 'single'
    ? runIsolatedLocalRuntimePreflight(input(), policy)
    : runIsolatedLocalRuntimePreflightBatch([input(), input('untouched')], policy));
  void work.catch(() => {});
  try {
    await vi.waitFor(() => expect(facade.children).toHaveLength(1));
    owner.abort();
    await expect(work).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
    expect(facade.children[0]?.closed).toBe(true); expect(facade.children[0]?.termRequested).toBe(true);
    const sends = facade.requests.length; facade.children[0]?.reply();
    expect(facade.requests).toHaveLength(sends); expect(facade.children).toHaveLength(1);
  } finally { for (const child of facade.children) child.close(); await work.catch(() => {}); }
});

it.each(['single', 'batch'])('cannot turn a %s reply followed by cancellation during join into success', async kind => {
  facade.holdClose = true;
  const owner = new AbortController(); let settled = false;
  const work = withLocalRuntimePreflightOwner(owner.signal, () => kind === 'single'
    ? runIsolatedLocalRuntimePreflight(input(), policy)
    : runIsolatedLocalRuntimePreflightBatch([input()], policy));
  void work.then(() => { settled = true; }, () => { settled = true; });
  try {
    await vi.waitFor(() => expect(facade.children[0]?.termRequested).toBe(true));
    owner.abort(); await Promise.resolve();
    expect(settled).toBe(false);
    facade.children[0]?.close();
    await expect(work).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
  } finally { for (const child of facade.children) child.close(); await work.catch(() => {}); }
});

it('cancels a queued parser without spawning it or poisoning the next owner slot', async () => {
  facade.mode = 'hold';
  const first = runIsolatedLocalRuntimePreflightBatch([input()], policy); void first.catch(() => {});
  const owner = new AbortController();
  let queued: Promise<void> | undefined;
  try {
    await vi.waitFor(() => expect(facade.requests).toHaveLength(1));
    queued = withLocalRuntimePreflightOwner(owner.signal, () => runIsolatedLocalRuntimePreflightBatch([input('cancelled')], policy));
    owner.abort();
    await expect(queued).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
    expect(facade.children).toHaveLength(1); expect(facade.children[0]?.closed).toBe(false);
    facade.children[0]?.reply(); await first;
    facade.mode = 'success'; await runIsolatedLocalRuntimePreflightBatch([input('next')], policy);
    expect(facade.children).toHaveLength(2); expect(facade.visited).toEqual(['/neutral/first.mjs', '/neutral/next.mjs']);
  } finally { for (const child of facade.children) child.close(); await first.catch(() => {}); await queued?.catch(() => {}); }
});

it('preserves enclosing cancellation when a nested owner supplies a different live signal', async () => {
  facade.mode = 'hold';
  const outer = new AbortController(), inner = new AbortController();
  const work = withLocalRuntimePreflightOwner(outer.signal, () =>
    withLocalRuntimePreflightOwner(inner.signal, () => runIsolatedLocalRuntimePreflightBatch([input()], policy)));
  void work.catch(() => {});
  try {
    await vi.waitFor(() => expect(facade.children).toHaveLength(1));
    outer.abort();
    await expect(work).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
    expect(inner.signal.aborted).toBe(false); expect(facade.children[0]?.closed).toBe(true);
  } finally { for (const child of facade.children) child.close(); await work.catch(() => {}); }
});

it('cancels during a rotated-prefix join without dispatching the untouched tail', async () => {
  vi.spyOn(performance, 'now').mockImplementation(() => facade.clock);
  facade.clockStepMs = 4800; facade.holdClose = true;
  const owner = new AbortController();
  const work = withLocalRuntimePreflightOwner(owner.signal, () => runIsolatedLocalRuntimePreflightBatchWithRotation(
    Array.from({ length: 128 }, (_, index) => input(String(index))), { heapMiB: 64, timeoutMs: 5000 },
  ));
  void work.catch(() => {});
  try {
    await vi.waitFor(() => expect(facade.children[0]?.finishRequested).toBe(true));
    const sends = facade.requests.length;
    owner.abort(); facade.holdClose = false; facade.children[0]?.close();
    await expect(work).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
    expect(facade.children).toHaveLength(1); expect(facade.requests).toHaveLength(sends);
    expect(facade.visited).toHaveLength(124);
  } finally { for (const child of facade.children) child.close(); await work.catch(() => {}); }
});

it('splits one ordered set into concurrent contiguous lanes and returns only after every lane joins', async () => {
  facade.holdClose = true;
  const entries = Array.from({ length: 12 }, (_, index) => input(`lane-${index}`));
  let settled = false;
  const pending = runIsolatedLocalRuntimePreflightBatchWithRotation(entries, policy, undefined, 3).then(() => { settled = true; });
  try {
    await vi.waitFor(() => expect(facade.children.filter(child => child.termRequested)).toHaveLength(3));
    expect(settled).toBe(false);
    const requests = facade.requests.map(readLocalRuntimePreflightBatchRequest).filter(value => value !== undefined);
    expect(requests.map(request => request.inputs.map(entry => entry.source)))
      .toEqual([0, 4, 8].map(start => entries.slice(start, start + 4).map(entry => entry.source)));
    facade.children[0]?.close(); facade.children[2]?.close();
    await Promise.resolve(); expect(settled).toBe(false);
    facade.children[1]?.close(); await pending;
    expect(settled).toBe(true);
    expect([...facade.visited].sort()).toEqual(entries.map(entry => entry.source).sort());
  } finally { for (const child of facade.children) child.close(); await pending.catch(() => undefined); }
});

it('reports the earliest refused member across lanes after joining every lane', async () => {
  facade.mode = 'refusal';
  const entries = Array.from({ length: 12 }, (_, index) => input(`refused-${index}`));
  await expect(runIsolatedLocalRuntimePreflightBatchWithRotation(entries, policy, undefined, 3))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED', inputIndex: 1 });
  expect(facade.children).toHaveLength(3);
});

it('keeps one lane for small sets and refuses an invalid lane count before any child', async () => {
  await runIsolatedLocalRuntimePreflightBatchWithRotation([input(), input('second'), input('third')], policy, undefined, 4);
  expect(facade.children).toHaveLength(1);
  await expect(runIsolatedLocalRuntimePreflightBatchWithRotation([input()], policy, undefined, 0))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID' });
  expect(facade.children).toHaveLength(1);
});

it('sizes parser lanes from the core budget at two threads per lane, bounded by memory', () => {
  const gib = 1024 ** 3, host = { cores: 18, memoryBytes: 128 * gib };
  // Unset budget: available parallelism minus two.
  expect(localRuntimePreflightLaneCount({ heapMiB: 3072, timeoutMs: 1000 }, host)).toBe(8);
  expect(localRuntimePreflightLaneCount({ heapMiB: 3072, timeoutMs: 1000, maxParallelism: 14 }, host)).toBe(7);
  expect(localRuntimePreflightLaneCount({ heapMiB: 3072, timeoutMs: 1000, maxParallelism: 4 }, host)).toBe(2);
  expect(localRuntimePreflightLaneCount({ heapMiB: 3072, timeoutMs: 1000, maxParallelism: 1 }, host)).toBe(1);
  expect(localRuntimePreflightLaneCount({ heapMiB: 3072, timeoutMs: 1000 }, { cores: 4, memoryBytes: 128 * gib })).toBe(1);
  expect(localRuntimePreflightLaneCount({ heapMiB: 3072, timeoutMs: 1000 }, { cores: 64, memoryBytes: 16 * gib })).toBe(1);
});
