import { createServer, type Server, type Socket } from 'node:net';
import type { DeviceConnection, DeviceTransport } from './transport.js';
import { deviceInbox } from './transport.js';

/**
 * Virtual devices (design Appendix B), so satellites and journeys run without
 * hardware: a receipt printer that records the ESC/POS byte stream, decodes
 * the subset the encoder emits into commands and a text preview, records
 * drawer kicks and answers status queries; and a scanner that types at
 * scanner speed or writes a serial scanner's bytes.
 */
export type VirtualPrinterCommand =
  | { readonly kind: 'initialize' }
  | { readonly kind: 'text'; readonly text: string; readonly bold: boolean; readonly underline: boolean; readonly width: number; readonly height: number }
  | { readonly kind: 'newline' }
  | { readonly kind: 'feed'; readonly lines: number }
  | { readonly kind: 'align'; readonly align: 'left' | 'center' | 'right' }
  | { readonly kind: 'barcode'; readonly symbology: number; readonly data: string }
  | { readonly kind: 'qr'; readonly data: string }
  | { readonly kind: 'image'; readonly widthBytes: number; readonly heightDots: number }
  | { readonly kind: 'cut'; readonly partial: boolean }
  | { readonly kind: 'drawer-kick'; readonly pin: 2 | 5; readonly onMs: number; readonly offMs: number }
  | { readonly kind: 'status-query'; readonly request: number }
  | { readonly kind: 'setting'; readonly command: string }
  | { readonly kind: 'unknown'; readonly byte: number };

export interface VirtualPrinterState {
  online: boolean;
  coverOpen: boolean;
  paperOut: boolean;
  paperNearEnd: boolean;
  /** The drawer's switch; a kick opens it, `closeDrawer` closes it. */
  drawerOpen: boolean;
}

export interface VirtualReceiptPrinter {
  /** Every byte received, in order. */
  readonly bytes: () => Uint8Array;
  readonly commands: () => readonly VirtualPrinterCommand[];
  /** The printed text so far, one string per printed line. */
  readonly preview: () => string;
  /** Printed receipts, split at each cut. */
  readonly receipts: () => readonly string[];
  readonly lastReceipt: () => string | undefined;
  readonly kicks: () => readonly { readonly pin: 2 | 5; readonly onMs: number; readonly offMs: number }[];
  readonly state: VirtualPrinterState;
  closeDrawer(): void;
  /** An in-process transport to this printer (no socket). */
  transport(identity?: string): DeviceTransport;
  /** Listens on TCP like a network printer (port 0 picks a free port). */
  listen(options?: { readonly port?: number; readonly host?: string }): Promise<{ readonly host: string; readonly port: number }>;
  close(): Promise<void>;
}

export function createVirtualReceiptPrinter(options: { readonly columns?: number; readonly drawerOpenWhen?: 'high' | 'low' } = {}): VirtualReceiptPrinter {
  const columns = options.columns ?? 42;
  const received: number[] = [];
  const commands: VirtualPrinterCommand[] = [];
  const state: VirtualPrinterState = { online: true, coverOpen: false, paperOut: false, paperNearEnd: false, drawerOpen: false };
  // Printed output: lines of finished receipts and the receipt in progress.
  const finished: string[] = [];
  let lines: string[] = [];
  let line = '';
  let style: { bold: boolean; underline: boolean; width: number; height: number; align: 'left' | 'center' | 'right'; codepage: number } = {
    bold: false, underline: false, width: 1, height: 1, align: 'left', codepage: 0,
  };
  const servers: Server[] = [];
  const sockets = new Set<Socket>();

  const statusByte = (request: number): number => {
    let value = 0x12;
    if (request === 1) {
      const pinHigh = (options.drawerOpenWhen ?? 'high') === 'high' ? state.drawerOpen : !state.drawerOpen;
      if (pinHigh) value |= 0x04;
      if (!state.online || state.coverOpen || state.paperOut) value |= 0x08;
    } else if (request === 2) {
      if (state.coverOpen) value |= 0x04;
      if (state.paperOut) value |= 0x20;
    } else if (request === 4) {
      if (state.paperNearEnd) value |= 0x0c;
      if (state.paperOut) value |= 0x60;
    }
    return value;
  };

  const endLine = () => {
    const pad = Math.max(0, columns - line.length);
    const aligned = style.align === 'center' ? `${' '.repeat(Math.floor(pad / 2))}${line}` : style.align === 'right' ? `${' '.repeat(pad)}${line}` : line;
    lines.push(aligned.trimEnd());
    line = '';
  };
  const cut = (partial: boolean) => {
    if (line) endLine();
    commands.push({ kind: 'cut', partial });
    finished.push(lines.join('\n'));
    lines = [];
  };

  /**
   * Decodes one command at `at`. Returns its length, or 0 when the buffer
   * ends mid-command (wait for more bytes).
   */
  const decodeAt = (buffer: readonly number[], at: number, answer: (byte: number) => void): number => {
    const byte = buffer[at] ?? 0;
    const has = (count: number) => at + count <= buffer.length;
    const arg = (offset: number) => buffer[at + offset] ?? 0;
    if (byte === 0x0a) {
      endLine();
      commands.push({ kind: 'newline' });
      return 1;
    }
    if (byte === 0x0d) return 1;
    if (byte === 0x1b) {
      if (!has(2)) return 0;
      const command = arg(1);
      switch (command) {
        case 0x40: // ESC @
          style = { bold: false, underline: false, width: 1, height: 1, align: 'left', codepage: 0 };
          commands.push({ kind: 'initialize' });
          return 2;
        case 0x45: case 0x2d: case 0x61: case 0x74: case 0x4d: case 0x64: case 0x32: case 0x33: case 0x47: case 0x7b: case 0x56: case 0x72: case 0x20: case 0x4a: case 0x52: {
          if (command === 0x32) {
            commands.push({ kind: 'setting', command: 'ESC 2' });
            return 2;
          }
          if (!has(3)) return 0;
          const value = arg(2);
          if (command === 0x45) style.bold = (value & 1) === 1;
          else if (command === 0x2d) style.underline = (value & 3) !== 0;
          else if (command === 0x61) {
            style.align = value % 48 === 1 ? 'center' : value % 48 === 2 ? 'right' : 'left';
            commands.push({ kind: 'align', align: style.align });
            return 3;
          } else if (command === 0x74) style.codepage = value;
          else if (command === 0x64 || command === 0x4a) {
            if (line) endLine();
            const count = command === 0x64 ? value : 1;
            for (let index = 0; index < count; index += 1) lines.push('');
            commands.push({ kind: 'feed', lines: count });
            return 3;
          }
          commands.push({ kind: 'setting', command: `ESC ${String.fromCharCode(command)}` });
          return 3;
        }
        case 0x70: { // ESC p m t1 t2: drawer kick
          if (!has(5)) return 0;
          const pin: 2 | 5 = arg(2) % 48 === 1 ? 5 : 2;
          const kick = { pin, onMs: arg(3) * 2, offMs: arg(4) * 2 };
          commands.push({ kind: 'drawer-kick', ...kick });
          state.drawerOpen = true;
          return 5;
        }
        case 0x69: case 0x6d: // ESC i / ESC m: cut
          cut(command === 0x6d);
          return 2;
        case 0x2a: { // ESC * m nL nH d...: bit image
          if (!has(5)) return 0;
          const mode = arg(2);
          const width = arg(3) + arg(4) * 256;
          const size = width * (mode >= 32 ? 3 : 1);
          if (!has(5 + size)) return 0;
          commands.push({ kind: 'image', widthBytes: width, heightDots: mode >= 32 ? 24 : 8 });
          return 5 + size;
        }
        default:
          commands.push({ kind: 'unknown', byte });
          return 1;
      }
    }
    if (byte === 0x1d) {
      if (!has(2)) return 0;
      const command = arg(1);
      switch (command) {
        case 0x21: { // GS ! n: size
          if (!has(3)) return 0;
          style.width = ((arg(2) >> 4) & 0x07) + 1;
          style.height = (arg(2) & 0x07) + 1;
          return 3;
        }
        case 0x42: case 0x48: case 0x66: case 0x68: case 0x77: case 0x61: // one-byte settings
          if (!has(3)) return 0;
          commands.push({ kind: 'setting', command: `GS ${String.fromCharCode(command)}` });
          return 3;
        case 0x4c: case 0x57: case 0x50: // two-byte settings
          if (!has(4)) return 0;
          commands.push({ kind: 'setting', command: `GS ${String.fromCharCode(command)}` });
          return 4;
        case 0x56: { // GS V m [n]: cut
          if (!has(3)) return 0;
          const mode = arg(2);
          const withFeed = mode === 65 || mode === 66 || mode === 97 || mode === 98 || mode === 103 || mode === 104;
          if (withFeed && !has(4)) return 0;
          cut(mode === 1 || mode === 49 || mode === 66 || mode === 98 || mode === 104);
          return withFeed ? 4 : 3;
        }
        case 0x6b: { // GS k m ...: barcode
          if (!has(3)) return 0;
          const symbology = arg(2);
          if (symbology <= 6) {
            const end = buffer.indexOf(0, at + 3);
            if (end < 0) return 0;
            const data = String.fromCharCode(...buffer.slice(at + 3, end));
            commands.push({ kind: 'barcode', symbology, data });
            if (line) endLine();
            lines.push(alignBlock(`[barcode ${data}]`));
            return end - at + 1;
          }
          if (!has(4)) return 0;
          const length = arg(3);
          if (!has(4 + length)) return 0;
          const data = String.fromCharCode(...buffer.slice(at + 4, at + 4 + length));
          commands.push({ kind: 'barcode', symbology, data });
          if (line) endLine();
          lines.push(alignBlock(`[barcode ${data.replace(/^\{[A-C]/u, '')}]`));
          return 4 + length;
        }
        case 0x28: { // GS ( k pL pH cn fn ...: 2D codes
          if (!has(5)) return 0;
          const length = arg(3) + arg(4) * 256;
          if (!has(5 + length)) return 0;
          if (arg(2) === 0x6b && length >= 3) {
            const symbol = arg(5);
            const fn = arg(6);
            if (symbol === 0x31 && fn === 0x50) qrPending = String.fromCharCode(...buffer.slice(at + 8, at + 5 + length));
            if (symbol === 0x31 && fn === 0x51 && qrPending !== undefined) {
              commands.push({ kind: 'qr', data: qrPending });
              if (line) endLine();
              lines.push(alignBlock(`[qr ${qrPending}]`));
              qrPending = undefined;
            }
          }
          return 5 + length;
        }
        case 0x76: { // GS v 0 m xL xH yL yH d...: raster image
          if (!has(8)) return 0;
          const widthBytes = arg(4) + arg(5) * 256;
          const height = arg(6) + arg(7) * 256;
          if (!has(8 + widthBytes * height)) return 0;
          commands.push({ kind: 'image', widthBytes, heightDots: height });
          if (line) endLine();
          lines.push(alignBlock(`[image ${widthBytes * 8}x${height}]`));
          return 8 + widthBytes * height;
        }
        case 0x72: // GS r n: status
          if (!has(3)) return 0;
          commands.push({ kind: 'status-query', request: arg(2) });
          answer(statusByte(arg(2) === 2 ? 1 : 4));
          return 3;
        default:
          commands.push({ kind: 'unknown', byte });
          return 1;
      }
    }
    if (byte === 0x10) {
      if (!has(2)) return 0;
      if (arg(1) === 0x04) { // DLE EOT n: real-time status
        if (!has(3)) return 0;
        commands.push({ kind: 'status-query', request: arg(2) });
        answer(statusByte(arg(2)));
        return 3;
      }
      if (arg(1) === 0x14) { // DLE DC4 fn m t: real-time pulse
        if (!has(5)) return 0;
        if (arg(2) === 1) {
          const pin: 2 | 5 = arg(3) === 1 ? 5 : 2;
          const kick = { pin, onMs: arg(4) * 100, offMs: arg(4) * 100 };
          commands.push({ kind: 'drawer-kick', ...kick });
          state.drawerOpen = true;
        }
        return 5;
      }
      commands.push({ kind: 'unknown', byte });
      return 1;
    }
    if (byte === 0x1c) { // FS: kanji mode switches
      if (!has(2)) return 0;
      if (arg(1) === 0x2e || arg(1) === 0x26) return 2;
      commands.push({ kind: 'unknown', byte });
      return 1;
    }
    if (byte < 0x20) {
      commands.push({ kind: 'unknown', byte });
      return 1;
    }
    // Printable run.
    let end = at;
    while (end < buffer.length && (buffer[end] ?? 0) >= 0x20) end += 1;
    const text = decodeText(buffer.slice(at, end), style.codepage);
    if (!state.paperOut) {
      commands.push({ kind: 'text', text, bold: style.bold, underline: style.underline, width: style.width, height: style.height });
      // A double-width glyph takes two columns: render it with a space after it so columns line up.
      line += style.width > 1 ? [...text].map(glyph => glyph + ' '.repeat(style.width - 1)).join('') : text;
    }
    return end - at;
  };
  let qrPending: string | undefined;
  const alignBlock = (text: string) => {
    const pad = Math.max(0, columns - text.length);
    return style.align === 'center' ? `${' '.repeat(Math.floor(pad / 2))}${text}` : style.align === 'right' ? `${' '.repeat(pad)}${text}` : text;
  };

  /** One stream per connection, so a command split across writes waits for its rest. */
  const stream = (answer: (byte: number) => void) => {
    let pending: number[] = [];
    return (bytes: Uint8Array) => {
      received.push(...bytes);
      pending.push(...bytes);
      let at = 0;
      while (at < pending.length) {
        const used = decodeAt(pending, at, answer);
        if (used === 0) break;
        at += used;
      }
      pending = pending.slice(at);
    };
  };

  const printer: VirtualReceiptPrinter = {
    bytes: () => Uint8Array.from(received),
    commands: () => [...commands],
    preview: () => [...finished, [...lines, ...(line ? [line] : [])].join('\n')].filter(Boolean).join('\n'),
    receipts: () => [...finished],
    lastReceipt: () => finished.at(-1),
    kicks: () => commands.flatMap(command => command.kind === 'drawer-kick' ? [{ pin: command.pin, onMs: command.onMs, offMs: command.offMs }] : []),
    state,
    closeDrawer() {
      state.drawerOpen = false;
    },
    transport(identity = 'virtual:receipt-printer'): DeviceTransport {
      return Object.freeze({
        identity,
        async open(): Promise<DeviceConnection> {
          const inbox = deviceInbox();
          const feed = stream(byte => inbox.push(Uint8Array.of(byte)));
          let written = 0;
          let open = true;
          return {
            get written() { return written; },
            async write(bytes) {
              if (!open) throw new Error('closed');
              feed(bytes);
              written += bytes.length;
            },
            read: inbox.read,
            onData: inbox.onData,
            async close() {
              open = false;
            },
          };
        },
      });
    },
    async listen(listenOptions = {}) {
      const server = createServer(socket => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => undefined);
        const feed = stream(byte => socket.write(Uint8Array.of(byte)));
        socket.on('data', chunk => feed(new Uint8Array(chunk)));
      });
      servers.push(server);
      const host = listenOptions.host ?? '127.0.0.1';
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(listenOptions.port ?? 0, host, () => resolve());
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('The virtual printer has no TCP address.');
      return { host, port: address.port };
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
    },
  };
  return printer;
}

/** Code page 437's upper half, which the encoder uses for rules and boxes. */
const cp437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';

function decodeText(bytes: readonly number[], codepage: number): string {
  if (codepage === 16) return new TextDecoder('windows-1252').decode(Uint8Array.from(bytes));
  return bytes.map(byte => byte < 0x80 ? String.fromCharCode(byte) : codepage === 0 ? (cp437[byte - 0x80] ?? '?') : '?').join('');
}

/** A scanner for tests and `archimancy dev`: keyboard-wedge keystrokes, or a serial scanner's bytes. */
export interface VirtualBarcodeScanner {
  /** Key events as a keyboard-wedge scanner types `data` and its terminator, `intervalMs` apart. */
  keystrokes(data: string, options?: { readonly startAt?: number; readonly intervalMs?: number; readonly terminator?: string }): readonly { readonly key: string; readonly at: number }[];
  /** A serial scanner's transport; `scan` sends a code through it. */
  transport(identity?: string): DeviceTransport;
  scan(data: string, terminator?: '\r' | '\n' | '\r\n'): void;
}

export function createVirtualBarcodeScanner(): VirtualBarcodeScanner {
  const connections = new Set<(bytes: Uint8Array) => void>();
  return {
    keystrokes(data, options = {}) {
      const start = options.startAt ?? 0;
      const interval = options.intervalMs ?? 8;
      const keys = [...data, options.terminator ?? 'Enter'];
      return keys.map((key, index) => ({ key, at: start + index * interval }));
    },
    transport(identity = 'virtual:barcode-scanner') {
      return Object.freeze({
        identity,
        async open(): Promise<DeviceConnection> {
          const inbox = deviceInbox();
          connections.add(inbox.push);
          return {
            written: 0,
            async write() { /* scanners take no input here */ },
            read: inbox.read,
            onData: inbox.onData,
            async close() {
              connections.delete(inbox.push);
            },
          };
        },
      });
    },
    scan(data, terminator = '\r') {
      const bytes = Uint8Array.from([...data, ...terminator].map(character => character.charCodeAt(0) & 0xff));
      for (const push of connections) push(bytes);
    },
  };
}
