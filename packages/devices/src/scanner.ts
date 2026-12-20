import type { BarcodeScan } from './contracts.js';

/**
 * Barcode scanners (design 5.1.1). Two modes:
 *
 * - keyboard wedge: the scanner types the code and a terminator faster than a
 *   person can. The browser or UI client feeds its key events to the decoder,
 *   which tells a scan from typing by the gap between keys. No driver.
 * - serial: the satellite reads the scanner's port and frames scans by the
 *   terminator.
 *
 * A scan is data. Control characters a symbology carries (GS separators in
 * GS1 codes) stay in it; nothing in a scan is interpreted as a command (3.7
 * T18), and the receiving route validates it against its route's schema like any
 * input.
 */
export interface KeyboardWedgeOptions {
  /** Longest gap between a scanner's keys; typing is slower. 35 ms by default. */
  readonly maxGapMs?: number;
  /** Shortest code accepted as a scan. 4 by default. */
  readonly minLength?: number;
  /** Keys that end a scan. `Enter` by default; some scanners send `Tab`. */
  readonly terminators?: readonly string[];
}

export type KeyboardWedgeResult =
  | { readonly kind: 'pending' }
  /** A complete scan; the browser or UI client stops these keys from reaching the focused field. */
  | { readonly kind: 'scan'; readonly scan: BarcodeScan }
  /** Keys a person typed; the browser or UI client lets them through. */
  | { readonly kind: 'typed'; readonly keys: readonly string[] };

export interface KeyboardWedgeDecoder {
  /**
   * One `KeyboardEvent.key` and its time in epoch milliseconds: `Date.now()`, or
   * `performance.timeOrigin + event.timeStamp` (a raw `event.timeStamp` counts
   * from page load and would date the scan in 1970).
   */
  key(key: string, at: number): KeyboardWedgeResult;
  /** Ends a burst that stopped without a terminator (call on a timer); returns its keys as typing. */
  flush(at: number): KeyboardWedgeResult;
}

export function createKeyboardWedgeDecoder(options: KeyboardWedgeOptions = {}): KeyboardWedgeDecoder {
  const maxGap = options.maxGapMs ?? 35;
  const minLength = options.minLength ?? 4;
  const terminators = new Set(options.terminators ?? ['Enter']);
  let keys: string[] = [];
  let last = Number.NEGATIVE_INFINITY;
  let fast = true;

  const release = (): KeyboardWedgeResult => {
    const typed = keys;
    keys = [];
    fast = true;
    return typed.length > 0 ? { kind: 'typed', keys: typed } : { kind: 'pending' };
  };

  return Object.freeze({
    key(key: string, at: number): KeyboardWedgeResult {
      const gap = at - last;
      last = at;
      if (keys.length > 0 && gap > maxGap) fast = false;
      if (terminators.has(key)) {
        if (keys.length >= minLength && fast) {
          const data = keys.join('');
          keys = [];
          return { kind: 'scan', scan: Object.freeze({ data, at: new Date(at).toISOString() }) };
        }
        const typed = release();
        return typed.kind === 'typed' ? { kind: 'typed', keys: [...typed.keys, key] } : { kind: 'typed', keys: [key] };
      }
      // Only printable keys (one character) can be part of a scan; anything else is typing.
      if ([...key].length !== 1) {
        const typed = release();
        return typed.kind === 'typed' ? { kind: 'typed', keys: [...typed.keys, key] } : { kind: 'typed', keys: [key] };
      }
      if (keys.length > 0 && !fast) {
        // A slow key: everything so far was typing; this key may start a scan.
        const typed = release();
        keys = [key];
        return typed;
      }
      keys.push(key);
      return { kind: 'pending' };
    },
    flush(at: number): KeyboardWedgeResult {
      if (keys.length === 0 || at - last <= maxGap) return { kind: 'pending' };
      return release();
    },
  });
}

/**
 * Frames a serial scanner's bytes into scans by its terminator (CR, LF or
 * CRLF). Bytes decode as ISO-8859-1 (byte n is code point n). A line longer
 * than `maxLength` is discarded up to the next terminator, never emitted in part.
 */
export function createSerialScanFramer(onScan: (scan: BarcodeScan) => void, options: { readonly maxLength?: number; readonly now?: () => Date } = {}) {
  const maxLength = options.maxLength ?? 4096;
  const now = options.now ?? (() => new Date());
  let buffer: number[] = [];
  let discarding = false;
  return (bytes: Uint8Array) => {
    for (const byte of bytes) {
      if (byte === 0x0d || byte === 0x0a) {
        if (!discarding && buffer.length > 0) onScan(Object.freeze({ data: buffer.map(code => String.fromCharCode(code)).join(''), at: now().toISOString() }));
        buffer = [];
        discarding = false;
        continue;
      }
      if (discarding) continue;
      if (buffer.length >= maxLength) {
        buffer = [];
        discarding = true;
        continue;
      }
      buffer.push(byte);
    }
  };
}
