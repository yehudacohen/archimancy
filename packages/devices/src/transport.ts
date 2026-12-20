import { connect, type Socket } from 'node:net';

/**
 * How bytes reach a device: TCP (port 9100), a serial port or USB. A job
 * opens a connection, writes, may read status answers, and closes. `written`
 * counts the bytes the device side accepted, so a failed job can prove that
 * nothing reached the device (and is safe to retry) or not.
 */
export interface DeviceTransport {
  /** Stable identity of the physical device: jobs on one identity run one at a time. */
  readonly identity: string;
  open(): Promise<DeviceConnection>;
}

export interface DeviceConnection {
  write(bytes: Uint8Array): Promise<void>;
  /** Bytes written so far on this connection. */
  readonly written: number;
  /** Reads what the device sent, up to `length` bytes, or undefined after `timeoutMs`. Absent on write-only links. */
  read?(length: number, timeoutMs: number): Promise<Uint8Array | undefined>;
  /** Device-initiated data (a scanner's scans). */
  onData?(listener: (bytes: Uint8Array) => void): () => void;
  /** Called once when the link drops without `close()` being called (unplugged, errored, a write deadline passed). */
  onClose?(listener: (error?: Error) => void): () => void;
  close(): Promise<void>;
}

export class DeviceTransportError extends Error {
  constructor(readonly code: 'DEVICE_UNREACHABLE' | 'DEVICE_WRITE_FAILED' | 'DEVICE_CLOSED', message: string, readonly written: number) {
    super(`${code}: ${message}`);
    this.name = 'DeviceTransportError';
  }
}

/** How long a write, and a serial or USB open, may take before the link is destroyed; 10 s and 5 s. */
export const defaultWriteTimeoutMs = 10_000;
export const defaultOpenTimeoutMs = 5_000;

/**
 * Settles with `work`, or fails with `timeoutError()` after `timeoutMs` and
 * runs `onTimeout` (which destroys the link). A late result of `work` is
 * ignored.
 */
export function withDeadline<T>(work: Promise<T>, timeoutMs: number, onTimeout: () => void | Promise<void>, timeoutError: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      void Promise.resolve().then(onTimeout).catch(() => undefined);
      reject(timeoutError());
    }, timeoutMs);
    work.then(
      value => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}

/** Tells listeners once that a link dropped; shared by every transport. */
export function closeSignal() {
  const listeners = new Set<(error?: Error) => void>();
  let fired = false;
  let failure: Error | undefined;
  return {
    get fired() { return fired; },
    get failure() { return failure; },
    fire(error?: Error) {
      if (fired) return;
      fired = true;
      failure = error;
      for (const listener of [...listeners]) listener(error);
      listeners.clear();
    },
    on(listener: (error?: Error) => void) {
      if (fired) {
        listener(failure);
        return () => undefined;
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The most device-sent bytes a connection keeps for `read` while nobody consumes them. */
export const deviceInboxLimit = 64 * 1024;

/**
 * Buffers device-sent bytes for `read` and fans them out to `onData`
 * listeners; shared by every transport. The buffer is bounded: past `limit`
 * bytes the oldest are dropped.
 */
export function deviceInbox(limit: number = deviceInboxLimit) {
  let buffered: Uint8Array = new Uint8Array(0);
  const waiting: (() => void)[] = [];
  const listeners = new Set<(bytes: Uint8Array) => void>();
  return {
    push(bytes: Uint8Array) {
      if (listeners.size > 0) {
        for (const listener of listeners) listener(bytes);
        return;
      }
      const joined = new Uint8Array(buffered.length + bytes.length);
      joined.set(buffered, 0);
      joined.set(bytes, buffered.length);
      buffered = joined.length > limit ? joined.slice(joined.length - limit) : joined;
      for (const wake of waiting.splice(0)) wake();
    },
    async read(length: number, timeoutMs: number): Promise<Uint8Array | undefined> {
      const deadline = Date.now() + timeoutMs;
      while (buffered.length < length) {
        const left = deadline - Date.now();
        if (left <= 0) return undefined;
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, left);
          waiting.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      const taken = buffered.slice(0, length);
      buffered = buffered.slice(length);
      return taken;
    },
    onData(listener: (bytes: Uint8Array) => void) {
      listeners.add(listener);
      if (buffered.length > 0) {
        const pending = buffered;
        buffered = new Uint8Array(0);
        listener(pending);
      }
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** A network printer: raw TCP, port 9100 by default. */
export function tcpDeviceTransport(options: { readonly host: string; readonly port?: number; readonly connectTimeoutMs?: number; readonly writeTimeoutMs?: number }): DeviceTransport {
  const port = options.port ?? 9100;
  return Object.freeze({
    identity: `tcp:${options.host}:${port}`,
    open: () => new Promise<DeviceConnection>((resolve, reject) => {
      const socket: Socket = connect({ host: options.host, port });
      const inbox = deviceInbox();
      let written = 0;
      let closed = false;
      const dropped = closeSignal();
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new DeviceTransportError('DEVICE_UNREACHABLE', `No connection to ${options.host}:${port}.`, 0));
      }, options.connectTimeoutMs ?? 5_000);
      socket.once('error', error => {
        clearTimeout(timer);
        reject(new DeviceTransportError('DEVICE_UNREACHABLE', error.message, 0));
      });
      socket.on('data', chunk => inbox.push(new Uint8Array(chunk)));
      socket.on('close', () => {
        closed = true;
        dropped.fire();
      });
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.removeAllListeners('error');
        socket.on('error', () => undefined);
        const writeTimeoutMs = options.writeTimeoutMs ?? defaultWriteTimeoutMs;
        resolve({
          get written() { return written; },
          write: bytes => withDeadline(new Promise<void>((done, fail) => {
            if (closed) {
              fail(new DeviceTransportError('DEVICE_CLOSED', 'The connection closed.', written));
              return;
            }
            socket.write(bytes, error => {
              if (error) fail(new DeviceTransportError('DEVICE_WRITE_FAILED', error.message, written));
              else {
                written += bytes.length;
                done();
              }
            });
          }), writeTimeoutMs, () => { socket.destroy(); }, () => new DeviceTransportError('DEVICE_WRITE_FAILED', `The write to ${options.host}:${port} didn't finish in ${writeTimeoutMs} ms.`, written)),
          read: inbox.read,
          onData: inbox.onData,
          onClose: dropped.on,
          close: () => new Promise<void>(done => {
            if (closed) {
              done();
              return;
            }
            socket.end(() => done());
            setTimeout(() => {
              socket.destroy();
              done();
            }, 1_000).unref();
          }),
        });
      });
    }),
  });
}
