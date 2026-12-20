// typecast-file-boundary: In-memory Duplex only. No fd, spawn, process signal,
// native provider, JSON authority or real ApplicationProcess lifecycle executes.
import { Duplex } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { bindApplicationProcessQualificationPipe as bind } from '../src/application-process-qualification-pipe.js';
class Stream extends Duplex {
  readonly written: Buffer[] = [];
  override _read() {}
  override _write(value: Buffer,_encoding: BufferEncoding,done: (error?: Error | null) => void) { this.written.push(Buffer.from(value)); done(); }
}
const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));
it('splits UTF8 frames safely before delivering bounded text under currentness checks', async () => {
  const stream = new Stream(), current = vi.fn(async () => {}), owner = bind(stream,current), handler = vi.fn(async (_frame: string,_signal: AbortSignal) => {});
  owner.port.onFrame(handler); stream.emit('data',Buffer.from([0xc3])); stream.emit('data',Buffer.from([0xa9]));
  expect(handler).not.toHaveBeenCalled(); expect(owner.observation().bufferedBytes).toBe(2);
  stream.emit('data',Buffer.from('\n')); await vi.waitFor(() => expect(owner.observation().busy).toBe(false));
  expect(handler).toHaveBeenCalledWith('é',owner.port.signal); expect(current).toHaveBeenCalledTimes(2);
  expect(owner.observation()).toMatchObject({ received:1,bufferedBytes:0,refused:false }); await owner.close();
});
it('copies retained bytes and cannot be changed by a reused input buffer', async () => {
  const stream = new Stream(), owner = bind(stream,async () => {}), handler = vi.fn(async (_frame: string) => {}), bytes = Buffer.from('first');
  owner.port.onFrame(handler); stream.emit('data',bytes); bytes.fill(120); stream.emit('data',Buffer.from('\n'));
  await vi.waitFor(() => expect(owner.observation().busy).toBe(false)); expect(handler).toHaveBeenCalledWith('first',owner.port.signal); await owner.close();
});
it('bounds frame bytes before any handler/JSON decoder can run', async () => {
  const stream = new Stream(), owner = bind(stream,async () => {}), handler = vi.fn(async () => {}); owner.port.onFrame(handler);
  stream.emit('data',Buffer.alloc(256*1024,97)); expect(owner.observation().refused).toBe(false);
  stream.emit('data',Buffer.from('b')); expect(owner.observation().refused).toBe(true); await owner.failed; expect(handler).not.toHaveBeenCalled(); expect(owner.observation().bufferedBytes).toBe(0);
  expect(() => owner.assertHealthy()).toThrow('UNCONFIRMED'); await owner.close();
});
it('accepts an exact256KiB frame and four sequential frames, refuses a fifth', async () => {
  const stream = new Stream(), owner = bind(stream,async () => {}), handler = vi.fn(async () => {}); owner.port.onFrame(handler);
  stream.emit('data',Buffer.concat([Buffer.alloc(256*1024,97),Buffer.from('\n')]));
  await vi.waitFor(() => expect(owner.observation().busy).toBe(false));
  for (let n = 0; n < 3; n++) { stream.emit('data',Buffer.from('small\n')); await vi.waitFor(() => expect(owner.observation().busy).toBe(false)); }
  expect(handler).toHaveBeenCalledTimes(4); stream.emit('data',Buffer.from('fifth\n')); await owner.failed;
  expect(handler).toHaveBeenCalledTimes(4); await owner.close();
});
it.each(['empty','invalid-utf8','non-buffer','oversized-chunk'] as const)('refuses %s input without decoding or leaking it', async shape => {
  const stream = new Stream(), owner = bind(stream,async () => {}), handler = vi.fn(async () => {}); owner.port.onFrame(handler);
  const bytes = shape === 'empty' ? Buffer.from('\n') : shape === 'invalid-utf8' ? Buffer.from([0xff,10]) : shape === 'non-buffer' ? 'private' : Buffer.alloc(1024*1024+5);
  stream.emit('data',bytes); await owner.failed; expect(handler).not.toHaveBeenCalled();
  expect(() => owner.assertHealthy()).toThrow('APPLICATION_PROCESS_QUALIFICATION_CHANNEL_UNCONFIRMED'); await owner.close();
});
it('refuses overlap without queueing a second handler and joins the first on close', async () => {
  let finish!: () => void; const held = new Promise<void>(resolve => { finish = resolve; });
  const stream = new Stream(), owner = bind(stream,async () => {}), handler = vi.fn(() => held); owner.port.onFrame(handler);
  stream.emit('data',Buffer.from('one\n')); await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
  stream.emit('data',Buffer.from('two\n')); await owner.failed; expect(owner.port.signal.aborted).toBe(true);
  let joined = false; const close = owner.close(); expect(owner.close()).toBe(close); void close.then(() => { joined = true; });
  await nextTurn(); expect(joined).toBe(false); finish(); await close; expect(joined).toBe(true); expect(handler).toHaveBeenCalledOnce();
});
it('refuses coalesced overlapping frames instead of silently queueing them', async () => {
  const stream = new Stream(), owner = bind(stream,async () => {}), handler = vi.fn(async () => {}); owner.port.onFrame(handler);
  stream.emit('data',Buffer.from('one\ntwo\n')); await owner.failed; await owner.close(); expect(handler).not.toHaveBeenCalled();
});
it('close aborts and joins pending currentness without a late handler call', async () => {
  let finish!: () => void; const held = new Promise<void>(resolve => { finish = resolve; });
  const stream = new Stream(), current = vi.fn(() => held), owner = bind(stream,current), handler = vi.fn(async () => {}); owner.port.onFrame(handler);
  stream.emit('data',Buffer.from('one\n')); await vi.waitFor(() => expect(current).toHaveBeenCalledOnce());
  let joined = false; const close = owner.close(); void close.then(() => { joined = true; }); await nextTurn(); expect(joined).toBe(false);
  expect(owner.port.signal.aborted).toBe(true); finish(); await close; expect(handler).not.toHaveBeenCalled(); expect(joined).toBe(true);
});
it('sends bounded newline-framed bytes with checks before and after actual stream write', async () => {
  const stream = new Stream(), current = vi.fn(async () => {}), owner = bind(stream,current);
  await owner.port.send('{"kind":"request"}'); expect(stream.written.map(bytes => bytes.toString())).toEqual(['{"kind":"request"}\n']);
  expect(current).toHaveBeenCalledTimes(2); expect(owner.observation()).toMatchObject({ sent:1,busy:false,refused:false }); await owner.close();
});
it.each(['empty','newline','oversized'] as const)('refuses %s output before writing', async shape => {
  const stream = new Stream(), current = vi.fn(async () => {}), owner = bind(stream,current);
  const value = shape === 'empty' ? '' : shape === 'newline' ? 'one\ntwo' : 'x'.repeat(256*1024+1);
  await expect(owner.port.send(value)).rejects.toThrow('UNCONFIRMED'); expect(stream.written).toHaveLength(0); expect(current).not.toHaveBeenCalled(); await owner.close();
});
it('refuses overlapping writes and never queues a second payload', async () => {
  let finish!: () => void; const held = new Promise<void>(resolve => { finish = resolve; });
  const stream = new Stream(), owner = bind(stream,() => held), first = owner.port.send('one'), refused = expect(first).rejects.toThrow('UNCONFIRMED');
  await expect(owner.port.send('two')).rejects.toThrow('UNCONFIRMED'); finish(); await refused;
  expect(stream.written).toHaveLength(0); await owner.close();
});
it.each([1,2])('withholds successful send if currentness check%s fails, with fixed error', async check => {
  const stream = new Stream(), current = vi.fn(async () => {}), raw = new Error('private authority details');
  if (check === 2) current.mockResolvedValueOnce(); current.mockRejectedValueOnce(raw);
  const owner = bind(stream,current); let failure: unknown;
  try { await owner.port.send('one'); } catch (cause) { failure = cause; }
  expect(failure).toEqual(new Error('APPLICATION_PROCESS_QUALIFICATION_CHANNEL_UNCONFIRMED')); expect(failure).not.toHaveProperty('cause');
  expect(stream.written).toHaveLength(check-1); await owner.close();
});
it('bounds the whole qualification channel at30s, never calling that completion or custody', async () => {
  vi.useFakeTimers(); const stream = new Stream(), owner = bind(stream,async () => {});
  try { await vi.advanceTimersByTimeAsync(29_999); expect(owner.observation().refused).toBe(false);
    await vi.advanceTimersByTimeAsync(1); await owner.failed; expect(owner.observation().refused).toBe(true); expect(owner.port.signal.aborted).toBe(true);
  } finally { await owner.close(); vi.useRealTimers(); }
});
it('claim loss refuses immediately, aborts accepted work and still joins it', async () => {
  const claim = new AbortController(), stream = new Stream(), owner = bind(stream,async () => {},claim.signal);
  claim.abort(new Error('private claim failure')); await owner.failed;
  await expect(owner.port.send('one')).rejects.toThrow('UNCONFIRMED'); expect(owner.port.signal.aborted).toBe(true); await owner.close();
});
it('unexpected EOF/error refuses, while intentional close removes data listeners', async () => {
  for (const event of ['end','close','error']) {
    const stream = new Stream(), owner = bind(stream,async () => {}); stream.emit(event,new Error('private stream error')); await owner.failed; await owner.close();
    expect(stream.listenerCount('data')).toBe(0); expect(() => owner.assertHealthy()).toThrow('UNCONFIRMED');
  }
});
it('requires a single handler registration and refuses data before registration', async () => {
  const stream = new Stream(), owner = bind(stream,async () => {}); stream.emit('data',Buffer.from('one\n')); await owner.failed; await owner.close();
  const second = bind(new Stream(),async () => {}); second.port.onFrame(async () => {});
  expect(() => second.port.onFrame(async () => {})).toThrow('UNCONFIRMED'); await second.failed; await second.close();
});

it.each([1,2])('refuses inbound work at currentness check%s without exposing raw causes', async check => {
  const stream = new Stream(), current = vi.fn(async () => {}), raw = new Error('private provider failure'), handler = vi.fn(async () => {});
  if (check === 2) current.mockResolvedValueOnce(); current.mockRejectedValueOnce(raw);
  const owner = bind(stream,current); owner.port.onFrame(handler); stream.emit('data',Buffer.from('one\n'));
  await owner.failed; expect(handler).toHaveBeenCalledTimes(check-1);
  expect(() => owner.assertHealthy()).toThrow('APPLICATION_PROCESS_QUALIFICATION_CHANNEL_UNCONFIRMED'); await owner.close();
});

it('retains already-buffered input paused until trusted setup registers its decoder', async () => {
  const stream = new Stream(), current = vi.fn(async () => {}), owner = bind(stream,current), handler = vi.fn(async () => {});
  stream.push(Buffer.from('already-buffered\n')); await nextTurn(); expect(current).not.toHaveBeenCalled(); expect(owner.observation().received).toBe(0);
  owner.port.onFrame(handler); await vi.waitFor(() => expect(handler).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(owner.observation().busy).toBe(false)); expect(owner.observation().refused).toBe(false); await owner.close();
});
it('refuses an already-destroyed stream instead of missing its earlier close event', async () => {
  const stream = new Stream(); stream.destroy(); await nextTurn(); const owner = bind(stream,async () => {});
  await owner.failed; expect(() => owner.assertHealthy()).toThrow('UNCONFIRMED'); await owner.close();
});

it('requires handler registration before setup can be considered bound', async () => {
  const first = bind(new Stream(),async () => {}); expect(() => first.assertBound()).toThrow('UNCONFIRMED'); await first.failed; await first.close();
  const second = bind(new Stream(),async () => {}); second.port.onFrame(async () => {}); expect(() => second.assertBound()).not.toThrow();
  await second.close(); expect(() => second.assertBound()).toThrow('UNCONFIRMED');
});

it.each(['callback','write'] as const)('checks cancellation at the %s effect boundary after currentness resolves', async kind => {
  const claim = new AbortController(), stream = new Stream(), write = vi.spyOn(stream,'write'), handler = vi.fn(async () => {});
  // First queued microtask runs before current() resumes; second runs AFTER
  // its final check but BEFORE the awaiting effect resumes. No sleeps/stalls.
  const current = async () => { queueMicrotask(() => queueMicrotask(() => claim.abort())); };
  const owner = bind(stream,current,claim.signal); owner.port.onFrame(handler);
  if (kind === 'callback') stream.emit('data',Buffer.from('one\n'));
  else await expect(owner.port.send('one')).rejects.toThrow('UNCONFIRMED');
  await owner.failed; await owner.close(); expect(handler).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
});
it('exposes inbound settlement only after post-currentness and read-slot release', async () => {
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  const stream = new Stream(), current = vi.fn(async () => {}); current.mockResolvedValueOnce().mockImplementationOnce(() => held);
  const owner = bind(stream,current); let boundary: Promise<void> | undefined, settled = false;
  owner.port.onFrame(async () => { boundary = owner.port.inboundSettled(); void boundary.then(() => { settled = true; }); });
  stream.emit('data',Buffer.from('one\n')); await vi.waitFor(() => expect(current).toHaveBeenCalledTimes(2));
  expect(settled).toBe(false); release(); await boundary; expect(settled).toBe(true); expect(owner.observation().busy).toBe(false); await owner.close();
});
it('inbound settlement rejects after close and cannot be issued outside an active read', async () => {
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  const stream = new Stream(), current = vi.fn(async () => {}); current.mockResolvedValueOnce().mockImplementationOnce(() => held);
  const owner = bind(stream,current); await expect(owner.port.inboundSettled()).rejects.toThrow('UNCONFIRMED');
  let boundary: Promise<void> | undefined; owner.port.onFrame(async () => { boundary = owner.port.inboundSettled(); });
  stream.emit('data',Buffer.from('one\n')); await vi.waitFor(() => expect(current).toHaveBeenCalledTimes(2));
  const refused = expect(boundary).rejects.toThrow('UNCONFIRMED'), close = owner.close(); release(); await refused; await close;
});
