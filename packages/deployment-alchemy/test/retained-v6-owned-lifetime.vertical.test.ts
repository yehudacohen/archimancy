// Inert custody regressions: native spawn/SQL/signal ports are replaced before
// importing the private fixture. Genuine compiler source/lease remains real.
// These controls do not qualify PostgreSQL or execute role/database statements.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueRealV6NeutralSource } from './fixtures/retained-v6-real-issued-source.js';
import { createRetainedV6OwnedPostgres } from './fixtures/retained-v6-owned-postgres.js';
import { decodeNativeStarted, decodeNativeTerminal } from './fixtures/retained-v6-native-owner-record.js';

const systemPythonExecutable = [
  '/Applications/Xcode.app/Contents/Developer/Library/Frameworks/Python3.framework/Versions/3.9/bin/python3.9',
  '/usr/bin/python3',
  '/opt/homebrew/bin/python3',
  '/usr/local/bin/python3',
].find(path => existsSync(path)) ?? '/usr/bin/python3';
interface InertChild {
  readonly pid: number;
  readonly args: readonly string[];
  readonly kind: 'initdb' | 'postgres';
  readonly root: string;
  readonly nativePid: number;
  done: boolean;
  finish(code: number | null, signal: NodeJS.Signals | null): void;
}
const inert = vi.hoisted(() => ({
  children: new Set<InertChild>(), nextPid: 810_000,
  autoInit: true, denySignals: false, denyGroups: false,
  rejectIdentity: false, denyAfterReadiness: false, hostDenied: false,
  syncFailure: false, descriptorCloses: 0, observerEndFailure: false,
  setupStatements: new Array<string>(),
}));
vi.mock('node:child_process', async () => {
  // static-import-exception: loaded inside this test's isolated scope.
  const { EventEmitter } = await import('node:events');
  // static-import-exception: loaded inside this test's isolated scope.
  const { PassThrough } = await import('node:stream');
  // static-import-exception: loaded inside this test's isolated scope.
  const { readFileSync } = await import('node:fs');
  // static-import-exception: loaded inside this test's isolated scope.
  const files = await import('node:fs/promises');
  return {
    execFile: vi.fn(() => { throw Error('INERT_UNEXPECTED_EXECFILE'); }),
    spawn: vi.fn((_tool: string, args: readonly string[]) => {
      const requestPath = args[args.indexOf('--input') + 1];
      if (!requestPath) throw Error('INERT_HOST_REQUEST_MISSING');
      const input: { kind: 'initdb' | 'postgres'; root: string; nonce: string;
        parentPid: number; toolSha256: string; clock: string;
        issuedAtNs: string; deadlineNs: string } = JSON.parse(readFileSync(requestPath, 'utf8'));
      if (input.clock !== 'darwin-mach-continuous-ns/v1'
        || BigInt(input.deadlineNs) <= BigInt(input.issuedAtNs)
        || BigInt(input.deadlineNs) - BigInt(input.issuedAtNs) > 90_000_000_000n
        || BigInt(input.deadlineNs) <= process.hrtime.bigint()) throw Error('INERT_ABSOLUTE_CLOCK_CONTRACT');
      class Child extends EventEmitter implements InertChild {
        pid = ++inert.nextPid;
        nativePid = this.pid + 100_000;
        stdout = new PassThrough(); stderr = new PassThrough(); stdin = new PassThrough();
        exitCode: number | null = null;
        signalCode: NodeJS.Signals | null = null;
        done = false; finishing = false;
        readonly args = args; readonly kind = input.kind; readonly root = input.root;
        constructor() {
          super();
          this.stdin.once('finish', () => this.finish(null, 'SIGINT'));
        }
        finish(code: number | null, signal: NodeJS.Signals | null) {
          if (this.done || this.finishing) return;
          this.finishing = true;
          void (async () => {
            const normal = code === 0 && signal === null;
            await files.writeFile(join(input.root, input.kind + '.native-terminal.json'), JSON.stringify({
              schema: 'archimancy.private-v6-native-owner-result/v1', kind: input.kind,
              nonce: input.nonce, hostPid: this.pid, originalParentPid: input.parentPid,
              spawnState: 'created', pid: this.nativePid, processGroup: this.nativePid,
              exitCode: normal ? 0 : -2, joined: true, stdoutJoined: true,
              outputBytes: 0, signals: normal ? [] : ['SIGINT'], stopReason: normal ? null : 'owner-eof',
              failure: null, terminal: true, normalCompletion: normal,
              requestedStopComplete: !normal, elapsedMs: 1,
            }), { flag: 'wx', mode: 0o600 });
            this.done = true; this.exitCode = 0;
            this.emit('exit', 0, null); this.emit('close', 0, null);
          })().catch(() => {
            this.done = true; this.exitCode = 1;
            this.emit('exit', 1, null); this.emit('close', 1, null);
          });
        }
      }
      const child = new Child();
      inert.children.add(child);
      void (async () => {
        await files.writeFile(join(input.root, input.kind + '.native-started.json'), JSON.stringify({
          schema: 'archimancy.private-v6-native-owner-result/v1', kind: input.kind,
          nonce: input.nonce, hostPid: child.pid, originalParentPid: input.parentPid,
          pid: child.nativePid, processGroup: child.nativePid, toolSha256: input.toolSha256,
        }), { flag: 'wx', mode: 0o600 });
        child.stdout.write(JSON.stringify({ kind: 'native-started', nonce: input.nonce, hostPid: child.pid }) + '\n');
        if (input.kind === 'initdb' && inert.autoInit) child.finish(0, null);
      })().catch(() => child.finish(1, null));
      return child;
    }),
  };
});
vi.mock('postgres', () => ({
  default: vi.fn((options: { username: string }) => ({
    unsafe: vi.fn(async (statement: string) => {
      if (statement.includes('data_directory')) {
        const child = [...inert.children].find(value => value.kind === 'postgres');
        if (!child) throw Error('INERT_SERVER_NOT_CREATED');
        if (inert.denyAfterReadiness) inert.hostDenied = true;
        return [{ directory: join(child.root, 'postgres-data'), started: 'neutral-server-birth' }];
      }
      if (statement.startsWith('CREATE ROLE')) inert.setupStatements.push('create-role');
      if (statement.startsWith('CREATE DATABASE')) inert.setupStatements.push('create-database');
      if (statement.includes('pg_catalog.pg_roles')) {
        return [{ database: 'v6_records', role: 'v6_runtime', session_role: 'v6_runtime',
          row_security: 'on', rolsuper: false, rolbypassrls: false, rolcreatedb: false,
          rolcreaterole: false, rolreplication: false, rolinherit: false,
          rolcanlogin: true, has_membership: false }];
      }
      if (statement.includes('pg_postmaster_start_time')) {
        if (inert.rejectIdentity) throw Error('INERT_IDENTITY_READ_FAILED');
        return [{ database: 'v6_records', role: 'v6_runtime', started: 'neutral-server-birth' }];
      }
      return [];
    }),
    end: vi.fn(async () => {
      if (options.username === 'v6_runtime' && inert.observerEndFailure) throw Error('INERT_CLIENT_CLOSE_FAILED');
    }),
  })),
}));
vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, open: async (...args: Parameters<typeof original.open>) => {
    const file = await original.open(...args);
    if (typeof args[0] === 'string' && args[0].endsWith('/real-v6-observations.ndjson')) {
      const sync = file.sync.bind(file), close = file.close.bind(file);
      file.sync = async () => {
        if (inert.syncFailure) throw Error('INERT_EVIDENCE_SYNC_FAILED');
        await sync();
      };
      file.close = async () => { inert.descriptorCloses++; await close(); };
    }
    return file;
  } };
});

async function fixture(host?: () => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-v6-inert-custody-'));
  const toolsRoot = join(root, 'inert-tools');
  await mkdir(toolsRoot, { mode: 0o700 });
  const bytes = Buffer.from('NEUTRAL INERT BYTES; NEVER EXECUTED\n');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const tools = {
    initdb: { path: join(toolsRoot, 'initdb'), sha256: digest },
    postgres: { path: join(toolsRoot, 'postgres'), sha256: digest },
    psql: { path: join(toolsRoot, 'psql'), sha256: digest },
  };
  for (const tool of Object.values(tools)) await writeFile(tool.path, bytes, { flag: 'wx', mode: 0o700 });
  vi.stubEnv('PATH', toolsRoot + ':/usr/bin:/bin');
  const source = await issueRealV6NeutralSource(root);
  const release = vi.spyOn(source.lease, 'release');
  const heartbeat = vi.spyOn(source.lease, 'heartbeat');
  const owner = createRetainedV6OwnedPostgres(source, {
    tools, port: 55431, lifetimeMs: 90_000,
    processHost: {
      interpreter: await (async () => {
        const pythonExecutable = await realpath(systemPythonExecutable);
        return {
          path: pythonExecutable,
          sha256: createHash('sha256').update(await readFile(pythonExecutable)).digest('hex'),
          uid: 0,
        };
      })(),
      programSha256: createHash('sha256').update(await readFile(new URL('./fixtures/retained-v6-native-process-host.py', import.meta.url))).digest('hex'),
    },
    assertHostCurrent: host ?? (async () => { if (inert.hostDenied) throw Error('INERT_HOST_GUARD_LOST'); }),
  });
  return { root, source, owner, release, heartbeat };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function ticks() { for (let n = 0; n < 8; n++) await Promise.resolve(); }
async function until(predicate: () => boolean) {
  const end = performance.now() + 3000;
  while (!predicate()) {
    if (performance.now() >= end) throw Error('INERT_WAIT_DEADLINE');
    await new Promise<void>(resolve => setTimeout(resolve, 1));
  }
}

beforeEach(() => {
  Object.assign(inert, { autoInit: true, denySignals: false, denyGroups: false,
    rejectIdentity: false, denyAfterReadiness: false, hostDenied: false,
    syncFailure: false, descriptorCloses: 0, observerEndFailure: false });
  inert.children.clear(); inert.setupStatements.length = 0;
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    const row = [...inert.children].find(value => (value.pid === Math.abs(pid) || value.nativePid === Math.abs(pid)));
    if (!row) throw Error('INERT_UNKNOWN_SIGNAL_IDENTITY');
    if (signal === 0) {
      if (inert.denyGroups) throw Object.assign(Error('INERT_GROUP_DENIED'), { code: 'EPERM' });
      if (row.done) throw Object.assign(Error('INERT_GROUP_ABSENT'), { code: 'ESRCH' });
      return true;
    }
    throw Error('INERT_UNEXPECTED_SIGNAL'); // Parent may only request EOF, never signal a receipt PID.
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe.skipIf(process.platform !== 'darwin' || process.versions.uv !== '1.51.0')('private real-v6 fixture inert custody contracts', () => {
  it('latches a failed currentness check across apparent restoration', async () => {
    inert.hostDenied = true;
    const f = await fixture();
    await expect(f.owner.start()).rejects.toThrow('REAL_V6_FIXTURE_CURRENTNESS_LOST');
    inert.hostDenied = false;
    await expect(f.owner.fixture.assertOwnedCurrent()).rejects.toThrow('REAL_V6_FIXTURE_CURRENTNESS_LOST');
    expect(inert.children.size).toBe(0);
    await f.owner.close();
    expect(f.release).toHaveBeenCalledTimes(1);
  });
  it('joins startup suspended in the host check without admitting a late child', async () => {
    const gate = deferred(); let entered = false;
    const f = await fixture(async () => { entered = true; await gate.promise; });
    const start = f.owner.start(); void start.catch(() => {});
    await ticks(); expect(entered).toBe(true);
    const close = f.owner.close();
    await ticks(); expect(f.release).not.toHaveBeenCalled();
    expect(() => f.owner.fixture.ownClient(async () => {})).toThrow('REAL_V6_FIXTURE_CLOSING');
    gate.resolve();
    await expect(start).rejects.toThrow('REAL_V6_FIXTURE_CLOSING');
    await close;
    expect(inert.children.size).toBe(0);
    expect(f.release).toHaveBeenCalledTimes(1);
  });
  it('rechecks the fixed deadline after an awaited guard before heartbeat or spawn', async () => {
    const gate = deferred();
    const f = await fixture(() => gate.promise);
    const start = f.owner.start(); void start.catch(() => {});
    await ticks();
    const now = performance.now();
    vi.spyOn(performance, 'now').mockReturnValue(now + 100_000);
    gate.resolve();
    await expect(start).rejects.toThrow('REAL_V6_FIXTURE_DEADLINE');
    expect(f.heartbeat).not.toHaveBeenCalled();
    expect(inert.children.size).toBe(0);
    await f.owner.close();
  });
  it('does not restart the original deadline after descriptor persistence and final guard', async () => {
    const originalNow = process.hrtime.bigint();
    let clock = originalNow;
    vi.spyOn(process.hrtime, 'bigint').mockImplementation(() => clock);
    let fixtureRoot = '';
    const f = await fixture(async () => {
      if (!fixtureRoot) return;
      try {
        await readFile(join(fixtureRoot, 'initdb.native-request.json'));
        clock = originalNow + 91_000_000_000n;
      } catch (cause) {
        if (!(cause instanceof Error) || Reflect.get(cause, 'code') !== 'ENOENT') throw cause;
      }
    });
    fixtureRoot = f.root;
    await expect(f.owner.start()).rejects.toThrow('REAL_V6_FIXTURE_DEADLINE');
    const request: { clock: string; issuedAtNs: string; deadlineNs: string } =
      JSON.parse(await readFile(join(f.root, 'initdb.native-request.json'), 'utf8'));
    expect(request.clock).toBe('darwin-mach-continuous-ns/v1');
    expect(BigInt(request.deadlineNs)).toBeLessThanOrEqual(originalNow + 90_000_000_000n);
    expect(inert.children.size).toBe(0);
    await f.owner.close();
    expect(f.release).toHaveBeenCalledTimes(1);
  });
  it('checks host/source/lease again before either fresh setup statement', async () => {
    inert.denyAfterReadiness = true;
    const f = await fixture();
    await expect(f.owner.start()).rejects.toThrow('REAL_V6_FIXTURE_CURRENTNESS_LOST');
    expect(inert.setupStatements).toEqual([]);
    await f.owner.close();
    expect(f.release).toHaveBeenCalledTimes(1);
  });
  it('cancels partial initialization before waiting for startup to join', async () => {
    inert.autoInit = false;
    const f = await fixture();
    const start = f.owner.start(); void start.catch(() => {});
    await until(() => inert.children.size > 0);
    const close = f.owner.close();
    await expect(start).rejects.toThrow('REAL_V6_FIXTURE_CLOSING');
    await close;
    expect([...inert.children].every(row => row.done)).toBe(true);
    expect(inert.setupStatements).toEqual([]);
    expect(f.release).toHaveBeenCalledTimes(1);
  });
  it('latches the first same-session identity-query failure and retains no later observation', async () => {
    const f = await fixture(); await f.owner.start();
    inert.rejectIdentity = true;
    await expect(f.owner.fixture.assertOwnedCurrent()).rejects.toThrow('REAL_V6_FIXTURE_SESSION_CURRENTNESS_LOST');
    inert.rejectIdentity = false;
    await expect(f.owner.retainCheckpoint({ wouldBeSuccessful: true })).rejects.toThrow('REAL_V6_FIXTURE_SESSION_CURRENTNESS_LOST');
    await f.owner.close();
    const evidence = await readFile(join(f.root, 'real-v6-observations.ndjson'), 'utf8');
    expect(evidence).not.toContain('wouldBeSuccessful');
  });
  it('joins a pending owned operation before fence release even after PG retirement', async () => {
    const f = await fixture(); await f.owner.start();
    const pending = deferred(); let entered = false;
    const running = f.owner.run(async () => { entered = true; await pending.promise; });
    void running.catch(() => {});
    await until(() => entered);
    const close = f.owner.close();
    await until(() => [...inert.children].every(row => row.done));
    expect(f.release).not.toHaveBeenCalled();
    expect([...inert.children].every(row => row.done)).toBe(true);
    pending.resolve();
    await expect(running).rejects.toThrow('REAL_V6_FIXTURE_CLOSING');
    await close;
    expect(f.release).toHaveBeenCalledTimes(1);
  });
  it('does not convert a failed client close to physical-close success or release', async () => {
    const f = await fixture(); await f.owner.start();
    inert.observerEndFailure = true;
    await expect(f.owner.close()).rejects.toThrow('REAL_V6_FIXTURE_CLOSE_INCOMPLETE');
    const evidence = await readFile(join(f.root, 'real-v6-observations.ndjson'), 'utf8');
    expect(evidence).toContain('physical-close-incomplete');
    expect(evidence).not.toContain('physical-close-observed');
    expect(f.release).not.toHaveBeenCalled();
    expect(inert.descriptorCloses).toBe(1);
  });
  it('keeps group EPERM unresolved despite a joined direct child', async () => {
    const f = await fixture(); await f.owner.start();
    inert.denyGroups = true;
    await expect(f.owner.close()).rejects.toThrow('REAL_V6_FIXTURE_CLOSE_INCOMPLETE');
    const evidence = await readFile(join(f.root, 'real-v6-observations.ndjson'), 'utf8');
    expect(evidence).not.toContain('physical-close-observed');
    expect(f.release).not.toHaveBeenCalled();
    expect([...inert.children].every(row => row.done)).toBe(true);
  });
  it('attempts descriptor close after complete evidence write followed by sync failure', async () => {
    const f = await fixture(); await f.owner.start();
    inert.syncFailure = true;
    await expect(f.owner.retainCheckpoint({ phase: 'sync-failure' })).rejects.toThrow('INERT_EVIDENCE_SYNC_FAILED');
    await expect(f.owner.close()).rejects.toThrow('REAL_V6_FIXTURE_CLOSE_INCOMPLETE');
    expect(inert.descriptorCloses).toBe(1);
    expect(f.release).not.toHaveBeenCalled();
  });
});

describe('private native-owner exact receipt controls', () => {
  const expected = { kind: 'postgres' as const, root: '/neutral', nonce: 'a'.repeat(32),
    hostPid: 710001, parentPid: 710000, toolSha256: 'b'.repeat(64) };
  const base = { schema: 'archimancy.private-v6-native-owner-result/v1', kind: expected.kind,
    nonce: expected.nonce, hostPid: expected.hostPid, originalParentPid: expected.parentPid };
  const started = { ...base, pid: 720001, processGroup: 720001, toolSha256: expected.toolSha256 };
  const terminal = { ...base, spawnState: 'created', pid: 720001, processGroup: 720001,
    exitCode: 0, joined: true, stdoutJoined: true, outputBytes: 0, signals: [],
    stopReason: null, failure: null, terminal: true, normalCompletion: true,
    requestedStopComplete: false, elapsedMs: 1 };
  it('roundtrips exact normal and requested-stop observations without issuing signal rights', () => {
    expect(decodeNativeStarted(started, expected)).toEqual({ pid: 720001, processGroup: 720001 });
    expect(decodeNativeTerminal(terminal, expected).normalCompletion).toBe(true);
    expect(decodeNativeTerminal({ ...terminal, exitCode: -2, signals: ['SIGINT'],
      stopReason: 'owner-eof', normalCompletion: false, requestedStopComplete: true }, expected).requestedStopComplete).toBe(true);
  });
  it('refuses a stale nonce', () => {
    expect(() => decodeNativeTerminal({ ...terminal, nonce: 'c'.repeat(32) }, expected)).toThrow('REAL_V6_NATIVE_RECORD_BINDING');
  });
  it('refuses another host writer', () => {
    expect(() => decodeNativeTerminal({ ...terminal, hostPid: 710002 }, expected)).toThrow('REAL_V6_NATIVE_RECORD_BINDING');
  });
  it('refuses another original parent', () => {
    expect(() => decodeNativeTerminal({ ...terminal, originalParentPid: 710003 }, expected)).toThrow('REAL_V6_NATIVE_RECORD_BINDING');
  });
  it('binds the started native executable hash', () => {
    expect(() => decodeNativeStarted({ ...started, toolSha256: 'c'.repeat(64) }, expected)).toThrow('REAL_V6_NATIVE_STARTED_INVALID');
  });
  it('refuses a native identity/group mismatch or the host reused as native', () => {
    expect(() => decodeNativeTerminal({ ...terminal, processGroup: 720002 }, expected)).toThrow('REAL_V6_NATIVE_CUSTODY_UNRESOLVED');
    expect(() => decodeNativeStarted({ ...started, pid: expected.hostPid, processGroup: expected.hostPid }, expected)).toThrow('REAL_V6_NATIVE_STARTED_INVALID');
  });
  it('refuses incomplete direct/stream/terminal joins', () => {
    for (const changed of [{ joined: false }, { stdoutJoined: false }, { terminal: false }]) {
      expect(() => decodeNativeTerminal({ ...terminal, ...changed }, expected)).toThrow('REAL_V6_NATIVE_CUSTODY_UNRESOLVED');
    }
  });
  it('refuses an I/O failure despite a complete success-shaped JSON body', () => {
    expect(() => decodeNativeTerminal({ ...terminal, failure: 'NATIVE_OWNER_EXECUTION_OR_RECEIPT_FAILED' }, expected)).toThrow('REAL_V6_NATIVE_CUSTODY_UNRESOLVED');
  });
  it('refuses output overflow and contradictory runtime success', () => {
    expect(() => decodeNativeTerminal({ ...terminal, outputBytes: 4_194_305 }, expected)).toThrow('REAL_V6_NATIVE_CUSTODY_UNRESOLVED');
    expect(() => decodeNativeTerminal({ ...terminal, stopReason: 'deadline' }, expected)).toThrow('REAL_V6_NATIVE_CUSTODY_UNRESOLVED');
  });
  it('refuses unknown spawn state, fields and native failure relabelled as normal', () => {
    expect(() => decodeNativeTerminal({ ...terminal, spawnState: 'unknown' }, expected)).toThrow('REAL_V6_NATIVE_CUSTODY_UNRESOLVED');
    expect(() => decodeNativeTerminal({ ...terminal, futureGrant: true }, expected)).toThrow('REAL_V6_NATIVE_RECORD_SHAPE');
    expect(() => decodeNativeTerminal({ ...terminal, exitCode: 7 }, expected)).toThrow('REAL_V6_NATIVE_CUSTODY_UNRESOLVED');
  });
});
