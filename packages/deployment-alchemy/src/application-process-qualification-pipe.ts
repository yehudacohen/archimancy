import { Duplex } from 'node:stream';
import { maximumApplicationLocalMemberUpdates } from '@archimancy/runtime/member-slot';

const maximumFrameBytes = 256 * 1024;
const failure = () => new Error('APPLICATION_PROCESS_QUALIFICATION_CHANNEL_UNCONFIRMED');
export interface ApplicationProcessQualificationPort {
  readonly signal: AbortSignal;
  onFrame(handler: (frame: string, signal: AbortSignal) => Promise<void>): void;
  send(frame: string): Promise<void>;
  /** Capture during the handler; await only OUTSIDE that same handler. */
  inboundSettled(): Promise<void>;
}
/** @internal Dedicated owned byte stream ONLY. No PID, spawn, signal, listener
 * socket, native read or JSON authority. Fixed bounds apply BEFORE decoding.
 * One accepted read callback/write each; overlap refuses rather than queues.
 * The existing ApplicationProcess owns process retirement. close aborts and
 * joins accepted callbacks/writes; a hung currentness/handler keeps it pending. */
export function bindApplicationProcessQualificationPipe(value: unknown, assertCurrent: () => Promise<void>, authorityLost?: AbortSignal,
  mode: 'qualification' | 'local-member-update' = 'qualification') {
  if (!(value instanceof Duplex)) throw new Error('APPLICATION_PROCESS_QUALIFICATION_CHANNEL_MISSING');
  const stream = value;
  const maximumFrames = mode === 'local-member-update' ? maximumApplicationLocalMemberUpdates : 4;
  const cancellation = new AbortController();
  let closed = false, refused = false, closing: Promise<void> | undefined;
  let reader: ((frame: string, signal: AbortSignal) => Promise<void>) | undefined;
  let read: Promise<void> | undefined, write: Promise<void> | undefined;
  let received = 0, sent = 0, buffered = 0;
  let buffer: Buffer | undefined;
  let reportFailure: () => void = () => {};
  const failed = new Promise<void>(resolve => { reportFailure = resolve; });
  const refuse = () => {
    if (closed || refused) return;
    refused = true; buffer = undefined; buffered = 0;
    cancellation.abort(failure()); stream.destroy(); reportFailure();
  };
  const open = () => { if (closed || refused || cancellation.signal.aborted) throw failure(); };
  const current = async () => { open(); await assertCurrent(); open(); };
  const onError = () => refuse(), onClose = () => { if (!closed) refuse(); };
  const onData = (value: unknown) => {
    if (closed || refused) return;
    if (!Buffer.isBuffer(value) || value.length > maximumFrameBytes * 4 + 4) { refuse(); return; }
    let start = 0;
    while (start < value.length && !closed && !refused) {
      const end = value.indexOf(10,start), stop = end < 0 ? value.length : end, count = stop - start;
      if (buffered + count > maximumFrameBytes) { refuse(); return; }
      // One fixed allocation per frame: no quadratic concatenation or a
      // retained Buffer object for each adversarial one-byte fragment.
      if (count) { buffer ??= Buffer.allocUnsafe(maximumFrameBytes); value.copy(buffer,buffered,start,stop); buffered += count; }
      if (end < 0) return;
      if (!buffered || received >= maximumFrames || read || !reader) { refuse(); return; }
      let frame: string;
      try { frame = new TextDecoder('utf-8',{ fatal:true }).decode(buffer?.subarray(0,buffered)); }
      catch { refuse(); return; }
      buffer = undefined; buffered = 0; received++;
      const handler = reader;
      const pending = Promise.resolve().then(async () => {
        await current(); open(); await handler(frame,cancellation.signal); await current(); open();
      }).catch(() => { refuse(); }).finally(() => { if (read === pending) read = undefined; });
      read = pending; start = end + 1;
    }
  };
  // Keep already-buffered child bytes paused until trusted setup installs its
  // handler. A slow custody write before attach must not create an early-frame
  // false refusal or deliver data to an uninitialized decoder.
  stream.pause(); stream.on('data',onData); stream.on('error',onError); stream.on('close',onClose); stream.on('end',onClose);
  // Qualification component only: fixed whole-channel bound. This is a failure
  // trigger, never a process/driver join or a healthy completion receipt.
  const timer = mode === 'qualification' ? setTimeout(refuse,30_000) : undefined;
  timer?.unref();
  authorityLost?.addEventListener('abort',refuse,{ once:true });
  if (authorityLost?.aborted || stream.destroyed || stream.readableEnded || stream.writableEnded) refuse();
  const port: ApplicationProcessQualificationPort = Object.freeze({
    signal:cancellation.signal,
    onFrame(handler: (frame: string, signal: AbortSignal) => Promise<void>) {
      if (closed || refused || reader || typeof handler !== 'function') { refuse(); throw failure(); }
      reader = handler; stream.resume();
    },
    inboundSettled() {
      if (closed || refused || !read) return Promise.reject(failure());
      const accepted = read;
      // This promise includes handler/currentness AND the read-slot finalizer.
      // It rejects if close/failure intervened; no timer/job-order heuristic.
      const joined = accepted.then(() => { open(); });
      void joined.catch(() => {}); return joined;
    },
    send(frame: string) {
      if (closed || refused || write || sent >= maximumFrames || typeof frame !== 'string' || !frame.length
        || frame.includes('\n') || Buffer.byteLength(frame) > maximumFrameBytes) { refuse(); return Promise.reject(failure()); }
      sent++;
      const bytes = Buffer.from(`${frame}\n`);
      const pending = Promise.resolve().then(async () => {
        await current(); open();
        await new Promise<void>((resolve,reject) => {
          try { stream.write(bytes,cause => { if (cause) reject(failure()); else resolve(); }); }
          catch { reject(failure()); }
        });
        await current(); open();
      }).catch(() => { refuse(); throw failure(); }).finally(() => { if (write === pending) write = undefined; });
      // Retain a rejection observer even if a faulty setup caller forgets to
      // await its send; the returned promise still rejects and failure retires.
      void pending.catch(() => {}); write = pending; return pending;
    },
  });
  return Object.freeze({
    port, failed,
    refuse,
    assertHealthy() { if (closed || refused) throw failure(); },
    assertBound() { if (!reader) refuse(); if (closed || refused) throw failure(); },
    observation: () => Object.freeze({ closed, refused, received, sent, bufferedBytes:buffered, busy:read !== undefined || write !== undefined }),
    close(): Promise<void> {
      if (!closing) {
        closed = true; clearTimeout(timer); authorityLost?.removeEventListener('abort',refuse);
        cancellation.abort(failure()); buffer = undefined; buffered = 0;
        // Destroy settles accepted native writes; accepted JS hooks still join.
        stream.destroy(); const joined = [read,write];
        closing = (async () => {
          await Promise.allSettled(joined);
          stream.removeListener('data',onData); stream.removeListener('close',onClose); stream.removeListener('end',onClose);
          // Retain the fixed no-data error observer for a late stream error.
        })();
      }
      return closing;
    },
  });
}
