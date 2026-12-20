// Runs the example on native Local against a fake source and checks the feed:
// scheduled polling, a duplicate (by webhook and by a later poll), a webhook
// item, a retention-gap reset that resyncs and deletes the rows the snapshot
// dropped, and a restart that keeps the cursor and generation. The handler and
// resync.complete page the model with findPage inside the page transaction.
// Usage: node scripts/feed-check.mjs (from this folder).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const started = Date.now();
const log = (...values) => console.log(`[feed-check ${((Date.now() - started) / 1000).toFixed(1)}s]`, ...values);

// The fake source: an append-only event log with a retention floor, and a snapshot.
const source = { events: [], floor: 0, snapshot: [] };
const event = (eventId, entryId, value) => ({ eventId, entryId, value });
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://source');
  const position = Number(url.searchParams.get('cursor') || '0');
  const reply = (status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
  if (url.pathname === '/events') {
    if (position < source.floor) return reply(410, { error: 'delivery.cursor_restart_required' });
    const items = source.events.slice(position, position + 2);
    return reply(200, { items, cursor: String(position + items.length), more: position + items.length < source.events.length });
  }
  if (url.pathname === '/snapshot') {
    const items = source.snapshot.slice(position, position + 2);
    const done = position + items.length >= source.snapshot.length;
    return reply(200, { items, cursor: done ? String(source.events.length) : String(position + items.length), done });
  }
  reply(404, { error: 'not_found' });
});
await new Promise(resolve => server.listen(26923, '127.0.0.1', resolve));

// Start fresh: this check owns the example's Local state and every container and volume whose Alchemy id
// belongs to the feed-inbox application (its database and its event log).
const docker = (...args) => execFileSync('docker', ['--context', 'orbstack', ...args], { encoding: 'utf8' }).trim();
const owned = (kind) => docker(kind, 'ls', ...(kind === 'container' ? ['--all'] : []), '--filter', 'label=alchemy::id', '--format', `{{.${kind === 'container' ? 'Names' : 'Name'}}}\t{{.Label "alchemy::id"}}`)
  .split('\n').filter(Boolean).map(line => line.split('\t')).filter(([, id]) => id.startsWith('archimancy://applications/feed-inbox/')).map(([name]) => name);
for (const name of owned('container')) docker('container', 'rm', '--force', name);
for (const name of owned('volume')) docker('volume', 'rm', name);
rmSync('.archimancy/local', { recursive: true, force: true });

let dev;
let origin;
let readOrigin;
async function start(label) {
  dev = spawn('archimancy', ['dev', 'src/application.ts', '--profile', 'local', '--composition-name', 'composition', '--no-portal'],
    { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  const exited = new Promise(resolve => dev.once('exit', code => resolve(code)));
  await new Promise((resolve, reject) => {
    let buffered = '';
    const onData = chunk => {
      const text = chunk.toString();
      process.stdout.write(text.split('\n').filter(Boolean).map(line => `  [dev] ${line}\n`).join(''));
      buffered += text;
      if (/Local application ready/u.test(buffered)) resolve();
    };
    dev.stdout.on('data', onData); dev.stderr.on('data', onData);
    void exited.then(code => reject(new Error(`archimancy dev exited with ${code} before Ready`)));
  });
  dev.exited = exited;
  // Ready writes the route map: each route's origin, method, path, parameters and admission.
  const map = JSON.parse(readFileSync('.archimancy/local/feed-inbox/routes.json', 'utf8'));
  const route = name => map.routes.find(candidate => candidate.name === name) ?? assert.fail(`route map has no ${name}: ${JSON.stringify(map.routes)}`);
  assert.equal(route('list-entries').admission, 'anonymous-query');
  assert.equal(route('entries-state').admission, 'authenticated-command');
  assert.equal(route('source-events').admission, 'webhook');
  readOrigin = route('list-entries').origin;
  origin = route('entries-state').origin;
  assert.equal(route('poll-entries').origin, origin);
  assert.equal(route('source-events').origin, origin);
  log(`${label}: ready, reads at ${readOrigin}, feed routes at ${origin}`);
}
async function stop() {
  dev.kill('SIGINT');
  const code = await Promise.race([dev.exited, delay(120_000).then(() => 'timeout')]);
  log('dev stopped', code);
}
async function call(path, body = {}, headers = {}) {
  const response = await fetch(new URL(path, origin), {
    method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(), 'x-example-operator': 'operator', ...headers }, body: JSON.stringify(body),
  });
  const text = await response.text();
  assert.ok(response.ok, `${path} -> HTTP ${response.status}: ${text}`);
  return JSON.parse(text);
}
const entries = async () => {
  const response = await fetch(new URL('/feed/entries?input=%7B%7D', readOrigin));
  const text = await response.text();
  assert.ok(response.ok, `/feed/entries -> HTTP ${response.status}: ${text}`);
  const value = JSON.parse(text);
  return Object.fromEntries((Array.isArray(value) ? value : value.items ?? value.value).map(row => [row.id, `${row.value}@${row.generation}`]));
};
const until = async (label, check, seconds = 60) => {
  for (const deadline = Date.now() + seconds * 1000; ; await delay(1000)) {
    try { const value = await check(); if (value) return value; } catch (error) { if (Date.now() > deadline) throw error; }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
  }
};

try {
  await start('first start');
  // Scheduled polling: the framework poll schedule (every 15s) handles the log without any call.
  source.events.push(event('e1', 'a', 1), event('e2', 'b', 2), event('e3', 'a', 3));
  await until('scheduled poll', async () => { const rows = await entries(); return rows.a === '3@1' && rows.b === '2@1' && rows; }, 90);
  log('scheduled poll handled the log', JSON.stringify(await entries()));

  // A duplicate by webhook (same key, same content) is skipped; a new webhook item is handled.
  const duplicate = await call('/webhooks/source', { id: 'w1', items: [event('e2', 'b', 2)] }, { 'x-example-source': 'fake-source' });
  assert.equal(duplicate.duplicates, 1); assert.equal(duplicate.handled, 0);
  const pushed = await call('/webhooks/source', { id: 'w2', items: [event('e4', 'c', 4)] }, { 'x-example-source': 'fake-source' });
  assert.equal(pushed.handled, 1);
  // The same item later reached by polling is a duplicate.
  source.events.push(event('e4', 'c', 4));
  const polled = await call('/feed/poll');
  assert.equal(polled.duplicates, 1); assert.equal(polled.handled, 0); assert.equal(polled.generation, 1);
  log('duplicates skipped', JSON.stringify({ duplicate, pushed, polled }), JSON.stringify(await entries()));

  // A retention gap: the source drops the cursor's position; the feed resyncs from the snapshot in generation 2.
  // The snapshot no longer carries c, so resync.complete finds it by paging and deletes it.
  source.events.push(event('e5', 'a', 5));
  source.floor = source.events.length + 1;
  source.snapshot = [event('s-a', 'a', 50), event('s-b', 'b', 20)];
  source.events.push(event('e6', 'b', 6));
  const reset = await call('/feed/poll');
  assert.equal(reset.reset?.reason, 'cursor_expired'); assert.equal(reset.generation, 2); assert.equal(reset.phase, 'polling');
  const afterReset = await entries();
  assert.deepEqual(afterReset, { a: '50@2', b: '20@2' });
  log('reset resynced', JSON.stringify(reset), JSON.stringify(afterReset));
  source.floor = 0;
  const stateBefore = await call('/feed/state');

  // A restart keeps the cursor and the generation; only the new event is handled.
  await stop();
  source.events.push(event('e7', 'c', 7));
  await start('restart');
  const stateAfter = await call('/feed/state');
  // The cursor survived: it is where it stopped, or one event on if the scheduled poll already ran after Ready.
  assert.equal(stateAfter.generation, 2);
  assert.ok([stateBefore.cursor, String(Number(stateBefore.cursor) + 1)].includes(stateAfter.cursor), JSON.stringify({ stateBefore, stateAfter }));
  const resumed = await call('/feed/poll');
  assert.equal(resumed.generation, 2); assert.equal(resumed.cursor, String(Number(stateBefore.cursor) + 1), JSON.stringify(resumed));
  // Only the new event is handled, once, by this call or by the scheduled poll; the earlier rows are not touched.
  assert.ok(resumed.handled <= 1 && resumed.duplicates === 0, JSON.stringify(resumed));
  assert.deepEqual(await entries(), { a: '50@2', b: '20@2', c: '7@2' });
  log('restart resumed', JSON.stringify({ stateBefore, stateAfter, resumed }));
  log('PASS');
} finally {
  if (dev && dev.exitCode === null) await stop();
  server.close();
}
