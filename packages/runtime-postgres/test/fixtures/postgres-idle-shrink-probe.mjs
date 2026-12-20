// A PostgreSQL client process whose pool opens three connections in one burst
// and then serves steady light traffic, one statement at a time. Connections
// the burst opened that the steady traffic does not need must go idle and
// close after idle_timeout; the probe prints which sessions are still open.
//
// Usage: node postgres-idle-shrink-probe.mjs <postgres module URL>
import { startScriptedPostgresServer } from './scripted-postgres-server.mjs';

const [moduleUrl] = process.argv.slice(2);
// static-import-exception: the test passes the driver it resolved, so the probe loads exactly that module.
const { default: postgres } = await import(moduleUrl);

const { port, sessions, close } = await startScriptedPostgresServer();
const sql = postgres({
  host: '127.0.0.1', port, database: 'probe', username: 'probe',
  max: 3, prepare: false, fetch_types: false, connect_timeout: 5, idle_timeout: 1, onnotice: () => {},
});
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The burst: three statements at once open all three connections.
await Promise.all([sql.unsafe('select 1'), sql.unsafe('select 2'), sql.unsafe('select 3')]);
const opened = sessions.length;
// Steady light traffic for 2.4 s, one statement every 200 ms: well inside the
// one-second idle window for one connection, and also for three in rotation.
for (let index = 0; index < 12; index += 1) {
  await sql.unsafe(`select ${10 + index}`);
  await pause(200);
}
const observed = { opened, open: sessions.filter((session) => session.open).length };
await sql.end({ timeout: 1 });
close();
console.log(JSON.stringify(observed));
