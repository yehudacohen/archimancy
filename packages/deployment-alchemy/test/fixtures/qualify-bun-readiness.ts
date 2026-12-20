import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { applicationProcessReadiness, type ApplicationProcessProps } from '../../src/application-process-resource.js';

// Executed by Bun, including the production readiness helper's actual fetch.
// The owned real Bun child cannot bind until the parent proves refused polling.
const reservation = createServer();
reservation.listen(0, '127.0.0.1');
await once(reservation, 'listening');
const address = reservation.address();
assert(address && typeof address !== 'string');
const port = address.port;
await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
const child = spawn(process.execPath, ['--no-env-file', '--eval', `
  const http = require('node:http');
  const readline = require('node:readline');
  const server = http.createServer((_request, response) => response.end('ready'));
  readline.createInterface({ input: process.stdin }).on('line', line => {
    if (line === 'bind') server.listen(${port}, '127.0.0.1', () => console.log('bound'));
    if (line === 'stop') server.close(() => process.exit(0));
  });
  console.log('unbound');
`], { env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
const closed = once(child, 'close');
const lines = createInterface({ input: child.stdout });
const output = lines[Symbol.asyncIterator]();
const timeout = setTimeout(() => child.kill('SIGTERM'), 10_000);
const props: ApplicationProcessProps = { executable: process.execPath, args: [], cwd: process.cwd(),
  configurationDigest: 'sha256:' + 'a'.repeat(64), environmentNames: [], sensitiveEnvironmentNames: [],
  healthUrl: `http://127.0.0.1:${port}/ready`, startupTimeoutMs: 5000 };
let observedCode: unknown;
try {
  assert.equal((await output.next()).value, 'unbound');
  try { await fetch(props.healthUrl); } catch (cause) {
    assert(cause instanceof Error);
    observedCode = Object.getOwnPropertyDescriptor(cause, 'code')?.value;
  }
  assert.equal(observedCode, 'ConnectionRefused');
  let fences = 0;
  const current = async () => { fences++; };
  const deadline = Date.now() + 5000;
  // Repeat before binding: transport unavailability returns false, never Ready.
  assert.equal(await applicationProcessReadiness(props, {}, deadline, current), false);
  assert.equal(await applicationProcessReadiness(props, {}, deadline, current), false);
  assert.equal(fences, 4);
  const lost = new Error('NEUTRAL_FENCE_LOST');
  let lostFences = 0;
  await assert.rejects(applicationProcessReadiness(props, {}, deadline,
    async () => { if (++lostFences === 2) throw lost; }), cause => cause === lost);
  child.stdin.write('bind\n');
  assert.equal((await output.next()).value, 'bound');
  assert.equal(await applicationProcessReadiness(props, {}, deadline, current), true);
  assert.equal(await applicationProcessReadiness(props, {}, Date.now(), current), false);
  child.stdin.write('stop\n');
  const [code, signal] = await closed;
  assert.equal(code, 0); assert.equal(signal, null);
  console.log(JSON.stringify({ runtime: 'bun', observedCode, refusedProbes: 2,
    readyAfterBind: true, expiredDeadlineReady: false, exactFenceFailure: true, childClosed: true }));
} finally {
  clearTimeout(timeout); lines.close(); child.stdin.end();
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  await closed;
}
