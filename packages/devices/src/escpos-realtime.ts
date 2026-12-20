import type { DeviceConnection } from './transport.js';

/**
 * ESC/POS real-time commands: status queries and the drawer-kick pulse. They
 * need no encoder, so a drawer or a status read carries none.
 */

/** The drawer-kick pulse (ESC p) on connector pin 2 or 5 of the printer's drawer port. */
export function encodeDrawerKick(options: { readonly pin?: 2 | 5; readonly onMs?: number; readonly offMs?: number } = {}): Uint8Array {
  // ESC p m t1 t2: t1 and t2 count 2 ms units.
  const units = (ms: number) => Math.max(0, Math.min(255, Math.round(ms / 2)));
  return Uint8Array.of(0x1b, 0x70, options.pin === 5 ? 1 : 0, units(options.onMs ?? 100), units(options.offMs ?? 500));
}

/** DLE EOT n: real-time status transmission. */
const escPosStatusQuery = Object.freeze({
  printer: Uint8Array.of(0x10, 0x04, 0x01),
  offline: Uint8Array.of(0x10, 0x04, 0x02),
  paper: Uint8Array.of(0x10, 0x04, 0x04),
});

export interface EscPosStatus {
  readonly online: boolean;
  readonly coverOpen: boolean;
  readonly paperOut: boolean;
  readonly paperNearEnd: boolean;
  /** Whether the drawer's switch reads open, by the binding's polarity. */
  readonly drawerOpen: boolean;
}

/**
 * Reads the three status bytes. Each answer is one byte with bits 1 and 4
 * set and bit 0 and bit 7 clear; anything else isn't a status answer.
 */
function parseEscPosStatus(bytes: { readonly printer: number; readonly offline: number; readonly paper: number }, options: { readonly drawerOpenWhen?: 'high' | 'low' } = {}): EscPosStatus {
  for (const value of [bytes.printer, bytes.offline, bytes.paper]) {
    if ((value & 0x93) !== 0x12) throw new Error(`Not an ESC/POS status byte: 0x${value.toString(16)}.`);
  }
  const pinHigh = (bytes.printer & 0x04) !== 0;
  return Object.freeze({
    online: (bytes.printer & 0x08) === 0,
    coverOpen: (bytes.offline & 0x04) !== 0,
    paperOut: (bytes.paper & 0x60) !== 0 || (bytes.offline & 0x20) !== 0,
    paperNearEnd: (bytes.paper & 0x0c) !== 0,
    drawerOpen: (options.drawerOpenWhen ?? 'high') === 'high' ? pinHigh : !pinHigh,
  });
}

/** Queries and parses the three status bytes; `undefined` when the transport can't read or the printer doesn't answer. */
export async function readEscPosStatus(connection: DeviceConnection, timeoutMs: number, options: { readonly drawerOpenWhen?: 'high' | 'low' } = {}): Promise<EscPosStatus | undefined> {
  if (!connection.read) return undefined;
  const answers: number[] = [];
  for (const query of [escPosStatusQuery.printer, escPosStatusQuery.offline, escPosStatusQuery.paper]) {
    await connection.write(query);
    const answer = await connection.read(1, timeoutMs);
    if (!answer || answer[0] === undefined) return undefined;
    answers.push(answer[0]);
  }
  const [printer = 0, offline = 0, paper = 0] = answers;
  return parseEscPosStatus({ printer, offline, paper }, options);
}
