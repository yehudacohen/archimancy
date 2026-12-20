import { createServer } from 'node:http';
import { startArchimancyLocalResourceAuthority } from '../../dist/local-resource-authority.js';
const busyMs = Number(process.argv[3]);
if (!Number.isSafeInteger(busyMs) || busyMs < 1 || busyMs > 20000 || !process.send) throw Error('NEUTRAL_FIXTURE_INPUT_INVALID');
const port = Number(process.argv[4] ?? 0);
if (!Number.isSafeInteger(port) || port < 0 || port > 65535) throw Error('NEUTRAL_FIXTURE_PORT_INVALID');
const mode = process.argv[5] ?? 'busy';
if (!['busy', 'negative-readiness'].includes(mode)) throw Error('NEUTRAL_FIXTURE_MODE_INVALID');
const authority = await startArchimancyLocalResourceAuthority({ statePath: process.argv[2], token: 'neutral-authority-policy-token', port: mode === 'busy' ? port : 0 });
let unreadyUntil = 0;
// Labelled fixture-only negative readiness response. Unlike the busy mode, this
// is an explicit503 from a responsive peer, not an inference from a timeout.
const proxy = mode === 'negative-readiness' ? createServer(async (request, response) => {
  try {
    if (request.url === '/healthz') {
      response.statusCode = request.headers.authorization !== 'Bearer neutral-authority-policy-token' ? 401 : Date.now() < unreadyUntil ? 503 : 200;
      response.end(); return;
    }
    let bytes = 0; const chunks = [];
    for await (const chunk of request) { bytes += chunk.length; if (bytes > 16384) throw Error('NEUTRAL_BODY_TOO_LARGE'); chunks.push(chunk); }
    const result = await fetch(authority.origin + request.url, { method: request.method, redirect: 'error',
      headers: { authorization: request.headers.authorization ?? '', 'content-type': 'application/json' },
      ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
    response.statusCode = result.status; response.end(Buffer.from(await result.arrayBuffer()));
  } catch { response.statusCode = 500; response.end(); }
}) : undefined;
if (proxy) await new Promise(resolve => proxy.listen(port, '127.0.0.1', resolve));
const address = proxy?.address();
const origin = address && typeof address !== 'string' ? 'http://127.0.0.1:' + address.port : authority.origin;
let first = true;
authority.store.subscribe(() => {
  if (!first) return; first = false;
  process.send({ kind: 'busy' });
  // Fixture-only synchronous privileged-store observer; production has no stall hook.
  if (mode === 'busy') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, busyMs);
  else unreadyUntil = Date.now() + busyMs;
});
process.send({ kind: 'ready', origin });
let stopping;
const stop = () => { stopping ??= (async () => { if (proxy) await new Promise(resolve => { proxy.close(resolve); proxy.closeIdleConnections(); }); await authority.close(); process.disconnect(); process.exitCode = 0; })(); };
process.once('SIGTERM', stop); process.once('SIGINT', stop);
