import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  type ApplicationProcessActorRuntime,
  isProcessActorRuntimeError,
  type ProcessActorIdentity,
  type ProcessActorRuntimeErrorCode,
  type ProcessHandle,
  type ProcessSecretSource,
  type ProcessTemplate,
} from './process-actor-runtime.js';

/** The test runner's `describe` and `it`. Vitest, Bun and node:test all fit. */
export interface ProcessActorRuntimeConformanceHarness {
  describe(name: string, body: () => void): unknown;
  it(name: string, body: () => Promise<void>, timeoutMs?: number): unknown;
  afterAll(body: () => Promise<void>): unknown;
}

export interface ProcessActorRuntimeConformanceSubject {
  readonly runtime: ApplicationProcessActorRuntime;
  /**
   * A command that runs `source` (a CommonJS program) with Node. A local host
   * passes `[process.execPath, '-e', source]`; an image host runs it in an
   * image that has Node.
   */
  nodeCommand(source: string): readonly [string, ...string[]];
  /** When the host can see process ids, checks that one has exited. */
  processAlive?(pid: number): boolean;
  /** Removes everything the subject created. Runs after the suite. */
  cleanup(): Promise<void>;
}

/** Fixture server every host runs. It answers only the sealed credential. */
export const processActorConformanceServerSource = `
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const child_process = require('node:child_process');
const expected = 'Basic ' + Buffer.from('fixture:' + process.env.FIXTURE_PASSWORD).toString('base64');
if (process.env.FIXTURE_IGNORE_TERM === '1') process.on('SIGTERM', () => {});
const stateFile = path.join(process.env.FIXTURE_STATE, 'value');
const server = http.createServer((request, response) => {
  if (request.headers.authorization !== expected) { response.writeHead(401).end(); return; }
  const url = new URL(request.url, 'http://fixture');
  const send = (value) => { response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value)); };
  if (url.pathname === '/health') return send({ ok: true });
  if (url.pathname === '/pid') return send({ pid: process.pid, cwd: process.cwd() });
  if (url.pathname === '/secret-digest') {
    const value = process.env[url.searchParams.get('name')];
    return send({ digest: value === undefined ? null : crypto.createHash('sha256').update(value).digest('hex') });
  }
  if (url.pathname === '/state' && request.method === 'POST') { fs.writeFileSync(stateFile, url.searchParams.get('value')); return send({ ok: true }); }
  if (url.pathname === '/state') return send({ value: fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : null });
  if (url.pathname === '/descendant') {
    const child = child_process.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    return send({ pid: child.pid });
  }
  if (url.pathname === '/exit') { send({ ok: true }); setTimeout(() => process.exit(3), 10); return; }
  response.writeHead(404).end();
});
server.listen(Number(process.env.FIXTURE_PORT), '127.0.0.1');
`;

/**
 * ProcessActorRuntime conformance: epoch binding and fencing, the sealed
 * endpoint handshake, bounded exec, secret injection, crash and recovery,
 * suspend and resume with retained state, fail-closed egress, and cleanup
 * with exactly one owner.
 */
export function processActorRuntimeConformance(
  harness: ProcessActorRuntimeConformanceHarness,
  makeSubject: () => ProcessActorRuntimeConformanceSubject,
): void {
  const { describe, it, afterAll } = harness;
  describe('ProcessActorRuntime conformance', () => {
    let subject: ProcessActorRuntimeConformanceSubject | undefined;
    const use = () => { subject ??= makeSubject(); return subject; };
    afterAll(async () => {
      if (!subject) return;
      await subject.runtime.close();
      await subject.cleanup();
    });
    const template = (options: { readonly ignoreTerminate?: boolean } = {}): ProcessTemplate => ({
      name: 'conformance-server',
      command: use().nodeCommand(processActorConformanceServerSource),
      environment: {
        FIXTURE_STATE: '{{state}}',
        FIXTURE_PORT: '{{port.http}}',
        ...(options.ignoreTerminate ? { FIXTURE_IGNORE_TERM: '1' } : {}),
      },
      ports: { http: { protocol: 'http', readiness: { path: '/health' }, authentication: { kind: 'basic', username: 'fixture', passwordEnvironment: 'FIXTURE_PASSWORD' } } },
    });
    const actor = (key: string, epoch = 1, fence = `fence-${epoch}`): ProcessActorIdentity => ({ id: 'conformance.v1/host', key, epoch, fence });
    const ensure = (identity: ProcessActorIdentity, extra: Partial<Parameters<ApplicationProcessActorRuntime['ensure']>[0]> = {}) =>
      use().runtime.ensure({ actor: identity, template: template(), egress: { kind: 'unenforced', reason: 'development' }, ...extra });
    const get = async (handle: ProcessHandle, path: string, method = 'GET') => {
      const endpoint = await use().runtime.endpoint(handle, 'http');
      const response = await fetch(`${endpoint.origin}${path}`, { method, headers: endpoint.headers });
      assert.equal(response.status, 200, `${method} ${path}`);
      // typecast: the fixture server answers only JSON objects.
      return response.json() as Promise<Record<string, unknown>>;
    };
    const rejectsWith = async (operation: Promise<unknown>, code: ProcessActorRuntimeErrorCode) => {
      await assert.rejects(operation, (error: unknown) => isProcessActorRuntimeError(error, code));
    };
    const egressSupported = () => use().runtime.capabilities.egressEnforced;

    it('binds one process to an actor epoch behind a sealed endpoint', async () => {
      const handle = await ensure(actor(`seal-${randomUUID()}`));
      assert.equal(handle.apiVersion, 'archimancy.processHandle/v1alpha1');
      assert.deepEqual((await use().runtime.observe(handle)), { phase: 'running', epoch: 1 });
      const endpoint = await use().runtime.endpoint(handle, 'http');
      assert.equal((await fetch(`${endpoint.origin}/health`)).status, 401, 'the endpoint refuses callers without the sealed credential');
      assert.deepEqual(await get(handle, '/health'), { ok: true });
      const serialized = JSON.stringify({ endpoint, handle });
      for (const value of Object.values(endpoint.headers)) assert.ok(!serialized.includes(value), 'credentials never serialize');
      await rejectsWith(use().runtime.endpoint(handle, 'missing'), 'PROCESS_ACTOR_PORT_UNKNOWN');
      await use().runtime.release(handle, 'destroy');
    }, 60_000);

    it('treats the same epoch and fence as idempotent and fences every other epoch', async () => {
      const key = `fence-${randomUUID()}`;
      const first = await ensure(actor(key, 2));
      const pid = (await get(first, '/pid')).pid;
      const again = await ensure(actor(key, 2));
      assert.equal((await get(again, '/pid')).pid, pid);
      await rejectsWith(ensure(actor(key, 2, 'other-fence')), 'PROCESS_ACTOR_FENCE_CONFLICT');
      await rejectsWith(ensure(actor(key, 1)), 'PROCESS_ACTOR_EPOCH_STALE');
      const starting = ensure(actor(key, 3));
      const racingRelease = rejectsWith(use().runtime.release(first, 'destroy'), 'PROCESS_ACTOR_HANDLE_STALE');
      const [next] = await Promise.all([starting, racingRelease]);
      assert.notEqual((await get(next, '/pid')).pid, pid);
      if (typeof pid === 'number' && use().processAlive) assert.equal(use().processAlive?.(pid), false, 'the older epoch process is gone');
      await rejectsWith(use().runtime.endpoint(first, 'http'), 'PROCESS_ACTOR_HANDLE_STALE');
      await rejectsWith(use().runtime.exec(first, { command: ['true'], timeoutMs: 5_000 }), 'PROCESS_ACTOR_HANDLE_STALE');
      await rejectsWith(use().runtime.release(first, 'destroy'), 'PROCESS_ACTOR_HANDLE_STALE');
      assert.deepEqual(await use().runtime.observe(first), { phase: 'running', epoch: 3 });
      await use().runtime.release(next, 'destroy');
    }, 60_000);

    it('keeps retained state across epochs and across suspend and resume', async () => {
      const key = `state-${randomUUID()}`;
      const first = await ensure(actor(key, 1));
      await get(first, '/state?value=kept', 'POST');
      const second = await ensure(actor(key, 2));
      assert.deepEqual(await get(second, '/state'), { value: 'kept' });
      assert.equal(await use().runtime.suspend(second, 'none'), undefined);
      assert.equal((await use().runtime.observe(second)).phase, 'suspended');
      await rejectsWith(use().runtime.endpoint(second, 'http'), 'PROCESS_ACTOR_NOT_RUNNING');
      await rejectsWith(ensure(actor(key, 2)), 'PROCESS_ACTOR_EPOCH_LOST');
      const resumed = await ensure(actor(key, 3));
      assert.deepEqual(await get(resumed, '/state'), { value: 'kept' });
      for (const fidelity of ['memory', 'rootfs', 'volumes'] as const) {
        if (use().runtime.capabilities.snapshots.includes(fidelity)) continue;
        await rejectsWith(use().runtime.suspend(resumed, fidelity), 'PROCESS_ACTOR_SNAPSHOT_UNSUPPORTED');
      }
      await use().runtime.release(resumed, 'destroy');
    }, 60_000);

    it('reports a crash as lost and recovers only under a new epoch', async () => {
      const key = `crash-${randomUUID()}`;
      const handle = await ensure(actor(key, 1));
      await get(handle, '/exit', 'POST');
      await until(async () => (await use().runtime.observe(handle)).phase === 'lost');
      await rejectsWith(ensure(actor(key, 1)), 'PROCESS_ACTOR_EPOCH_LOST');
      const recovered = await ensure(actor(key, 2));
      assert.deepEqual(await get(recovered, '/health'), { ok: true });
      await use().runtime.release(recovered, 'destroy');
    }, 60_000);

    it('runs bounded commands next to the process without its secrets', async () => {
      const secretValue = `secret-${randomUUID()}`;
      let opened = 0;
      const secret: ProcessSecretSource = { use: async (callback) => { opened += 1; return callback(secretValue); } };
      const handle = await ensure(actor(`exec-${randomUUID()}`), { secrets: [{ kind: 'environment', name: 'FIXTURE_SECRET', secret }] });
      assert.equal(opened, 1);
      assert.deepEqual(await get(handle, '/secret-digest?name=FIXTURE_SECRET'), { digest: createHash('sha256').update(secretValue).digest('hex') });
      const node = use().nodeCommand('process.stdout.write(JSON.stringify({ cwd: process.cwd(), hasSecret: Boolean(process.env.FIXTURE_SECRET), hasPassword: Boolean(process.env.FIXTURE_PASSWORD) }))');
      const result = await use().runtime.exec(handle, { command: node, timeoutMs: 20_000 });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { cwd: (await get(handle, '/pid')).cwd, hasSecret: false, hasPassword: false });
      const slow = await use().runtime.exec(handle, { command: use().nodeCommand('setTimeout(() => {}, 60000)'), timeoutMs: 300 });
      assert.equal(slow.timedOut, true);
      assert.notEqual(slow.exitCode, 0);
      assert.ok(!JSON.stringify(handle).includes(secretValue));
      await use().runtime.release(handle, 'destroy');
    }, 60_000);

    it('fails closed on egress and secret forms the host cannot enforce', async () => {
      const key = `egress-${randomUUID()}`;
      if (!egressSupported()) {
        await rejectsWith(ensure(actor(key), { egress: { kind: 'allow', hosts: ['example.com'] } }), 'PROCESS_ACTOR_EGRESS_UNENFORCEABLE');
      }
      if (!use().runtime.capabilities.secretInjection.includes('egress-header')) {
        const secret: ProcessSecretSource = { use: async (callback) => callback('unused') };
        await rejectsWith(ensure(actor(key), { secrets: [{ kind: 'egress-header', host: 'example.com', header: 'authorization', secret }] }), 'PROCESS_ACTOR_SECRET_UNSUPPORTED');
      }
    }, 30_000);

    it('cleans up with exactly one owner, including descendants and stubborn processes', async () => {
      const key = `cleanup-${randomUUID()}`;
      const handle = await use().runtime.ensure({ actor: actor(key, 1), template: template({ ignoreTerminate: true }), egress: { kind: 'unenforced', reason: 'development' } });
      const leader = (await get(handle, '/pid')).pid;
      const descendant = (await get(handle, '/descendant')).pid;
      await get(handle, '/state?value=gone', 'POST');
      await use().runtime.release(handle, 'destroy');
      await use().runtime.release(handle, 'destroy');
      assert.equal((await use().runtime.observe(handle)).phase, 'absent');
      if (use().processAlive && typeof leader === 'number' && typeof descendant === 'number') {
        await until(async () => !use().processAlive?.(leader) && !use().processAlive?.(descendant));
      }
      const fresh = await ensure(actor(key, 1, 'fresh'));
      assert.deepEqual(await get(fresh, '/state'), { value: null }, 'destroy removed the retained state');
      await use().runtime.release(fresh, 'retain');
      assert.equal((await use().runtime.observe(fresh)).phase, 'suspended');
      await use().runtime.release(fresh, 'destroy');
    }, 60_000);
  });
}

async function until(condition: () => Promise<boolean>, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the process host.');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}
