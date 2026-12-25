// A PostgreSQL client process whose server closes a connection that a
// transaction or a reservation still holds, the way PostgreSQL ends a session
// after `idle_in_transaction_session_timeout`. The scripted server speaks just
// enough of the wire protocol for simple queries and records every statement
// it receives per session (./scripted-postgres-server.mjs). The probe prints one JSON line describing what the
// client observed; if the driver throws outside its callers the process dies
// before printing it.
//
// Usage: node postgres-closed-connection-probe.mjs <postgres module URL> <transaction|queued-transaction|reservation>
import { startScriptedPostgresServer } from './scripted-postgres-server.mjs';

const [moduleUrl, scenario] = process.argv.slice(2);
// static-import-exception: the test passes the driver it resolved, so the probe loads exactly that module.
const { default: postgres } = await import(moduleUrl);

const { port, sessions, close } = await startScriptedPostgresServer();

const sql = postgres({
  host: '127.0.0.1', port, database: 'probe', username: 'probe',
  max: 1, prepare: false, fetch_types: false, connect_timeout: 5, idle_timeout: 0, onnotice: () => {},
});
const settle = (promise) => promise.then((value) => ({ ok: true, value }), (error) => ({ ok: false, code: error?.code, name: error?.name }));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The server ends the session that holds a transaction, as PostgreSQL does
// for a transaction left idle past its timeout.
const closeSession = async (index) => {
  while (!sessions[index]?.inTransaction && !sessions[index]?.reserved) await pause(5);
  sessions[index].socket.end();
};

const observed = {};
if (scenario === 'transaction' || scenario === 'queued-transaction') {
  let next;
  const transaction = settle(sql.begin(async (tx) => {
    await tx.unsafe('select 1');
    await closeSession(0);
    // The application keeps working after its connection is gone, then issues
    // its next statement in the same transaction.
    await pause(100);
    next = settle(tx.unsafe('select 2'));
    return next;
  }));
  // With max: 1 a query queued behind the transaction makes the pool reconnect
  // the same connection object as soon as the transaction's session closes.
  const queued = scenario === 'queued-transaction' ? settle(sql.unsafe('select 3')) : undefined;
  observed.transaction = await transaction;
  await pause(150);
  observed.next = await next;
  if (queued) observed.queued = await queued;
} else if (scenario === 'reservation') {
  // Open the pool's connection first: with fetch_types off, postgres.js 3.4
  // never hands a cold connection to reserve().
  await sql.unsafe('select 0');
  const reserved = await sql.reserve();
  sessions[0].reserved = true;
  await settle(reserved.unsafe('select 1'));
  await closeSession(0);
  await pause(100);
  observed.reserved = await settle(reserved.unsafe('select 2'));
  reserved.release();
} else if (scenario === 'nextwrite-null-socket') {
  // Large payload (>= 1024 bytes) triggers synchronous nextWrite(fn) instead of setImmediate.
  const largeSql = `select '${'x'.repeat(2048)}'`;
  const transaction = settle(sql.begin(async (tx) => {
    await tx.unsafe('select 1');
    await closeSession(0);
    await pause(100);
    return settle(tx.unsafe(largeSql));
  }));
  observed.large = await transaction;
} else {
  throw new Error(`unknown scenario ${scenario}`);
}
// The pool still serves new work on a fresh session afterwards.
observed.after = await settle(sql.unsafe('select 4'));
observed.sessions = sessions.map((session) => session.statements);
await sql.end({ timeout: 1 });
close();
console.log(JSON.stringify(observed));
