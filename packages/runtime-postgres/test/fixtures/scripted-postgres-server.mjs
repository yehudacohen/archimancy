// A scripted PostgreSQL server that speaks just enough of the wire protocol
// for simple and parameterless extended queries. It records every statement it
// receives per session and whether each session is still open, so a probe can
// observe exactly which connections a client opened, used and closed. A
// statement naming the column `stamp` returns one timestamptz row.
import { createServer } from 'node:net';

export async function startScriptedPostgresServer(options = {}) {
  const listenPort = options.port ?? 0;
  const sessions = [];
  const server = createServer((socket) => {
    const session = { statements: [], socket, inTransaction: false, open: true };
    sessions.push(session);
    let buffer = Buffer.alloc(0);
    let started = false;
    const send = (type, body) => {
      const header = Buffer.alloc(5);
      header.write(type, 0, 'latin1');
      header.writeInt32BE(body.length + 4, 1);
      socket.write(Buffer.concat([header, body]));
    };
    const int32 = (value) => { const out = Buffer.alloc(4); out.writeInt32BE(value); return out; };
    const ready = () => send('Z', Buffer.from(session.inTransaction ? 'T' : 'I', 'latin1'));
    let pending;
    const stamp = () => {
      const name = Buffer.from('stamp\0', 'utf8');
      const field = Buffer.alloc(18);
      field.writeInt32BE(0, 0);
      field.writeInt16BE(0, 4);
      field.writeInt32BE(1184, 6);
      field.writeInt16BE(8, 10);
      field.writeInt32BE(-1, 12);
      field.writeInt16BE(0, 16);
      const count = Buffer.alloc(2);
      count.writeInt16BE(1);
      send('T', Buffer.concat([count, name, field]));
      const value = Buffer.from('2026-01-02 03:04:05+00', 'utf8');
      send('D', Buffer.concat([count, int32(value.length), value]));
    };
    const complete = (text) => {
      const statement = text.trim().toLowerCase();
      session.statements.push(statement);
      if (/\bstamp\b/u.test(statement)) stamp();
      if (statement.startsWith('begin')) session.inTransaction = true;
      if (statement === 'commit' || statement === 'rollback') session.inTransaction = false;
      const tag = statement.startsWith('begin') ? 'BEGIN' : statement === 'commit' ? 'COMMIT' : statement === 'rollback' ? 'ROLLBACK' : 'SELECT 0';
      send('C', Buffer.from(`${tag}\0`, 'utf8'));
    };
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (!started) {
          if (buffer.length < 4) return;
          const length = buffer.readInt32BE(0);
          if (buffer.length < length) return;
          buffer = buffer.subarray(length);
          started = true;
          send('R', int32(0));
          send('K', Buffer.concat([int32(sessions.length), int32(7)]));
          ready();
          continue;
        }
        if (buffer.length < 5) return;
        const type = String.fromCharCode(buffer[0]);
        const length = buffer.readInt32BE(1);
        if (buffer.length < length + 1) return;
        const body = buffer.subarray(5, length + 1);
        buffer = buffer.subarray(length + 1);
        if (type === 'X') { socket.end(); return; }
        if (type === 'Q') {
          complete(body.toString('utf8').replace(/\0$/u, ''));
          ready();
        } else if (type === 'P') {
          // Parse: an (empty) statement name, then the query text.
          const nameEnd = body.indexOf(0);
          pending = body.subarray(nameEnd + 1, body.indexOf(0, nameEnd + 1)).toString('utf8');
        } else if (type === 'S') {
          // Parse, Describe, Bind and Execute of one parameterless statement.
          send('1', Buffer.alloc(0));
          send('t', Buffer.alloc(2));
          if (!/\bstamp\b/u.test((pending ?? '').toLowerCase())) send('n', Buffer.alloc(0));
          send('2', Buffer.alloc(0));
          complete(pending ?? '');
          pending = undefined;
          ready();
        } else if (type !== 'B' && type !== 'D' && type !== 'E' && type !== 'H') {
          throw new Error(`unexpected frontend message ${type}`);
        }
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => { session.open = false; });
  });
  await new Promise((resolve) => server.listen(listenPort, '127.0.0.1', resolve));
  const { port } = server.address();
  return { port, sessions, server, close: () => server.close() };
}
