import { createServer, type Socket } from 'node:net';
import postgres from 'postgres';
import { expect, test, vi } from 'vitest';
import { applicationLocalSqlRetirement } from '../src/local-sql-retirement.js';

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
test('abort starts one immediate owned-pool retirement and repeated close joins it', async () => {
  const loss = new AbortController(), gate = deferred();
  const end = vi.fn(() => gate.promise);
  const retirement = applicationLocalSqlRetirement({ end }, 2, loss.signal);
  loss.abort(new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST'));
  await Promise.resolve();
  expect(end).toHaveBeenCalledExactlyOnceWith({ timeout: 0 });
  const first = retirement.close();
  expect(retirement.close()).toBe(first);
  let settled = false; void first.then(() => { settled = true; });
  await Promise.resolve(); expect(settled).toBe(false);
  gate.resolve(); await first;
});
test('normal retirement is idempotent and a later abort does not start another driver close', async () => {
  const loss = new AbortController(), end = vi.fn(async () => {});
  const retirement = applicationLocalSqlRetirement({ end }, 1, loss.signal);
  const first = retirement.close(); await first; loss.abort();
  expect(retirement.close()).toBe(first);
  expect(end).toHaveBeenCalledExactlyOnceWith({ timeout: 1 });
});
test('an already-lost scope retires immediately and retains its exact retirement failure for the owner', async () => {
  const loss = new AbortController(), cause = new Error('neutral retirement failure'); loss.abort();
  const end = vi.fn(async () => { throw cause; });
  const retirement = applicationLocalSqlRetirement({ end }, 2, loss.signal);
  await expect(retirement.close()).rejects.toBe(cause);
  await expect(retirement.close()).rejects.toBe(cause);
  expect(end).toHaveBeenCalledExactlyOnceWith({ timeout: 0 });
});

test('the real postgres.js driver settles a connection attempt and closes its own silent socket on loss', async () => {
  const received = deferred(), remoteClosed = deferred(), loss = new AbortController();
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket); socket.on('data', received.resolve);
    socket.on('close', () => { sockets.delete(socket); remoteClosed.resolve(); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing neutral socket');
  const sql = postgres({ host: '127.0.0.1', port: address.port, database: 'notes', username: 'reader', password: 'inert',
    max: 1, ssl: false, connect_timeout: 5, idle_timeout: 1, prepare: false });
  const retirement = applicationLocalSqlRetirement(sql, 1, loss.signal);
  const query = sql.unsafe('SELECT 1').then(() => ({ failed: false }), () => ({ failed: true }));
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await received.promise;
    loss.abort(new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST'));
    expect(await query).toEqual({ failed: true });
    await retirement.close();
    await Promise.race([remoteClosed.promise, new Promise<void>((_, reject) => {
      deadline = setTimeout(() => reject(new Error('Owned socket close unobserved')), 2000);
    })]);
    expect(sockets.size).toBe(0);
  } finally {
    if (deadline) clearTimeout(deadline);
    loss.abort(); await retirement.close(); await query;
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}, 8000);
