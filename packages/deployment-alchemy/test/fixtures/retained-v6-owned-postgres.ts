// Private supplier-test fixture. No top-level process, SQL or credential access.
// This owns only a newly initialized neutral cluster; it cannot attach to an
// existing server or issue application/provider bootstrap authority.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readNativeStarted, readNativeTerminal } from './retained-v6-native-owner-record.js';
import postgres from 'postgres';
import { assertApplicationPostgresRestrictedRole } from '@archimancy/runtime-postgres/sql';
import { assertApplicationPostgresRetainedMigrationSourceCurrent } from '@archimancy/compiler/postgres-retained-migration-source';
import { waitForApplicationProcessGroupExit } from '../../src/application-process-group-exit.js';
import { canonicalApplicationPostgresConnection } from '../../src/postgres-retained-migration-psql.js';
import type { issueRealV6NeutralSource } from './retained-v6-real-issued-source.js';
import type { OwnedV6Fixture, OwnedV6SqlSession } from './retained-v6-real-runtime-ports.js';

type SourceFixture = Awaited<ReturnType<typeof issueRealV6NeutralSource>>;
export interface RetainedV6PostgresTestSelection {
  /** Three exact tools from ONE qualified directory, never a discovered PATH. */
  readonly tools: Readonly<Record<'initdb' | 'postgres' | 'psql', {
    readonly path: string; readonly sha256: string;
  }>>;
  /** Fixed maintained finite owner; program path is derived, not caller supplied. */
  readonly processHost: {
    readonly interpreter: { readonly path: string; readonly sha256: string; readonly uid: number };
    readonly programSha256: string;
  };
  readonly port: number;
  /** Fixed lifetime; neither lease heartbeat nor readiness restarts this clock. */
  readonly lifetimeMs: number;
  /** Actual enclosing qualification guard; it grants no operational lease. */
  readonly assertHostCurrent: () => Promise<void>;
}
interface OwnedChild {
  readonly kind: 'initdb' | 'postgres';
  readonly child: ChildProcess;
  readonly closed: Promise<void>;
  readonly pid: number | undefined;
  exited: boolean;
  joined: boolean;
  code: number | null;
  signal: NodeJS.Signals | null;
  outputBytes: number;
  failure: string | undefined;
  readonly nonce: string;
  controlEnded: boolean;
  startedNotice: boolean;
  nativePid: number | undefined;
  nativeProcessGroup: number | undefined;
  nativeTerminal: Awaited<ReturnType<typeof readNativeTerminal>> | undefined;
}

/** Construct before start(), so even failed/partial startup has the SAME owner
 * and original child handles available to close(). No removal of evidence roots. */
export function createRetainedV6OwnedPostgres(
  source: SourceFixture, selection: RetainedV6PostgresTestSelection,
) {
  if (!Number.isSafeInteger(selection.port) || selection.port < 1024 || selection.port > 65535
    || !Number.isSafeInteger(selection.lifetimeMs) || selection.lifetimeMs < 1000 || selection.lifetimeMs > 90_000) {
    throw Error('REAL_V6_FIXTURE_SELECTION_INVALID');
  }
  const tools = Object.freeze({
    initdb: Object.freeze({ ...selection.tools.initdb }),
    postgres: Object.freeze({ ...selection.tools.postgres }),
    psql: Object.freeze({ ...selection.tools.psql }),
  });
  const toolDirectory = dirname(tools.psql.path);
  const processHost = Object.freeze({
    interpreter: Object.freeze({ ...selection.processHost.interpreter }),
    programSha256: selection.processHost.programSha256,
  });
  const hostProgram = fileURLToPath(new URL('./retained-v6-native-process-host.py', import.meta.url));
  const selectedPort = selection.port, lifetimeMs = selection.lifetimeMs;
  const assertHostCurrent = selection.assertHostCurrent;
  const sourceRoot = source.root, sourceLease = source.lease, issuedSource = source.source;
  const selectedPath = process.env.PATH;
  // This private qualification pins the demonstrated Darwin/libuv clock
  // shared with Python CLOCK_MONOTONIC_RAW; no cross-process origin guess.
  if (process.platform !== 'darwin' || process.versions.uv !== '1.51.0') {
    throw Error('REAL_V6_FIXTURE_COMMON_CLOCK_UNAVAILABLE');
  }
  const continuousDeadline = process.hrtime.bigint() + BigInt(lifetimeMs) * 1_000_000n;
  const deadline = performance.now() + lifetimeMs;
  const expectedIdentity = Object.freeze({ database: 'v6_records', role: 'v6_runtime' });
  const data = join(sourceRoot, 'postgres-data'), socket = join(sourceRoot, 'postgres-socket');
  const adminPassword = randomBytes(32).toString('hex'), password = randomBytes(32).toString('hex');
  const children: OwnedChild[] = [];
  const clients = new Set<() => Promise<void>>();
  const active = new Set<Promise<unknown>>();
  const checks = new Set<Promise<void>>();
  let processStarted = false, started = false, closing = false, loss: Error | undefined;
  let startup: Promise<OwnedV6Fixture> | undefined;
  let closePromise: Promise<{ readonly closed: true; readonly leaseReleased: true }> | undefined;
  let observations: FileHandle | undefined, observationBytes = 0;
  let writeQueue: Promise<void> = Promise.resolve();
  let server: OwnedChild | undefined, observer: ReturnType<typeof postgres> | undefined;
  let serverStart = '', connection = '';
  const fail = (code: string) => { loss ??= Error(code); return loss; };
  const ownClient = (operation: () => Promise<void>) => {
    assertLive();
    let closingClient: Promise<void> | undefined;
    const close = () => {
      if (!closingClient) closingClient = Promise.resolve().then(operation).then(() => { clients.delete(close); });
      return closingClient;
    };
    clients.add(close);
    return close;
  };
  function assertLive() {
    if (loss) throw loss;
    if (closing) throw fail('REAL_V6_FIXTURE_CLOSING');
    if (performance.now() >= deadline || process.hrtime.bigint() >= continuousDeadline) throw fail('REAL_V6_FIXTURE_DEADLINE');
  }
  function assertServerLive() {
    if (!server || server.exited || server.joined || server.failure) throw fail('REAL_V6_FIXTURE_ORIGINAL_SERVER_NOT_LIVE');
  }
  async function retain(value: unknown, currentEvidence = false) {
    const bytes = Buffer.from(JSON.stringify(value) + '\n');
    if (bytes.byteLength > 1_048_576 || observationBytes + bytes.byteLength > 16_777_216) {
      throw fail('REAL_V6_FIXTURE_OBSERVATION_CAPACITY');
    }
    observationBytes += bytes.byteLength;
    const pending = writeQueue.then(async () => {
      if (!observations) throw fail('REAL_V6_FIXTURE_OBSERVATION_NOT_OPEN');
      if (currentEvidence) assertLive();
      await observations.writeFile(bytes);
      await observations.sync();
      if (currentEvidence) assertLive();
    });
    // Latch the first durable-I/O failure; subsequent work cannot hide it.
    writeQueue = pending.catch(() => { throw fail('REAL_V6_FIXTURE_OBSERVATION_IO'); });
    void writeQueue.catch(() => {});
    await pending;
  }
  async function assertTools() {
    if (!selectedPath || selectedPath.split(':')[0] !== toolDirectory || process.env.PATH !== selectedPath) {
      throw fail('REAL_V6_FIXTURE_PSQL_PATH_CHANGED');
    }
    const entries = [
      ...(['initdb', 'postgres', 'psql'] as const).map(name => ({
        tool: tools[name], native: true, executable: true, uid: process.getuid?.(),
      })),
      { tool: processHost.interpreter, native: false, executable: true, uid: processHost.interpreter.uid },
      { tool: { path: hostProgram, sha256: processHost.programSha256 }, native: false, executable: false, uid: process.getuid?.() },
    ];
    for (const { tool, native, executable, uid } of entries) {
      if (!tool || !isAbsolute(tool.path) || (native && dirname(tool.path) !== toolDirectory)
        || !/^[a-f0-9]{64}$/u.test(tool.sha256) || await realpath(tool.path) !== tool.path
        || (uid !== 0 && uid !== process.getuid?.())) {
        throw fail('REAL_V6_FIXTURE_TOOL_INVALID');
      }
      const before = await lstat(tool.path);
      if (!before.isFile() || before.isSymbolicLink() || before.uid !== uid
        || before.nlink !== 1 || (before.mode & 0o022) !== 0 || (executable && (before.mode & 0o111) === 0)
        || before.size > 67_108_864) throw fail('REAL_V6_FIXTURE_TOOL_CUSTODY');
      const file = await open(tool.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = await file.stat();
        const identity = (value: typeof opened) => [value.dev, value.ino, value.mode, value.uid,
          value.nlink, value.size, value.mtimeMs, value.ctimeMs].join(':');
        if (identity(opened) !== identity(before)) throw fail('REAL_V6_FIXTURE_TOOL_CHANGED');
        // Bounded descriptor read: growth cannot make readFile allocate an
        // unbounded body before the final currentness comparison.
        const bytes = Buffer.alloc(opened.size + 1);
        let length = 0;
        while (length < bytes.length) {
          const result = await file.read(bytes, length, bytes.length - length, length);
          if (!result.bytesRead) break;
          length += result.bytesRead;
        }
        const after = await file.stat(), pathAfter = await lstat(tool.path);
        if (length !== opened.size || createHash('sha256').update(bytes.subarray(0, length)).digest('hex') !== tool.sha256
          || identity(after) !== identity(opened) || identity(pathAfter) !== identity(opened)) {
          throw fail('REAL_V6_FIXTURE_TOOL_CHANGED');
        }
      } finally { await file.close(); }
    }
  }
  function current(requireServer = true): Promise<void> {
    const check = (async () => {
    try {
      assertLive();
      await assertHostCurrent();
      assertLive();
      if (!sourceLease.assertCurrent) throw fail('REAL_V6_FIXTURE_CURRENT_LEASE_REQUIRED');
      await sourceLease.assertCurrent();
      await assertApplicationPostgresRetainedMigrationSourceCurrent(issuedSource);
      await assertTools();
      assertLive();
      if (requireServer) {
        if (!started) throw fail('REAL_V6_FIXTURE_NOT_STARTED');
        assertServerLive();
      }
      // Fence heartbeat never renews the HOST claim or fixed fixture clock.
      await sourceLease.heartbeat();
      assertLive();
      if (requireServer) assertServerLive();
    } catch {
      throw fail('REAL_V6_FIXTURE_CURRENTNESS_LOST');
    }
    })();
    checks.add(check);
    void check.then(() => checks.delete(check), () => checks.delete(check));
    return check;
  }
  function requestStop(row: OwnedChild) {
    // EOF is a request to the live original finite owner. It owns the native
    // Popen/group and alone may signal it. The JS owner never kills the watcher
    // or acquires signal authority from its receipt's native PID.
    if (row.controlEnded) return;
    row.controlEnded = true;
    row.child.stdin?.end();
  }
  function coordinates(row: OwnedChild) {
    if (row.pid === undefined) throw fail('REAL_V6_FIXTURE_HOST_IDENTITY_UNRESOLVED');
    return { kind: row.kind, root: sourceRoot, nonce: row.nonce,
      hostPid: row.pid, parentPid: process.pid, toolSha256: tools[row.kind].sha256 };
  }
  async function awaitNativeStarted(row: OwnedChild) {
    while (!row.startedNotice) {
      assertLive();
      if (row.exited || row.joined || row.failure) throw fail('REAL_V6_FIXTURE_NATIVE_START_REFUSED');
      await new Promise<void>(resolve => setTimeout(resolve, 10));
    }
    const native = await readNativeStarted(coordinates(row));
    row.nativePid = native.pid;
    row.nativeProcessGroup = native.processGroup;
    assertLive();
  }
  async function nativeTerminal(row: OwnedChild) {
    if (!row.joined || row.code !== 0 || row.signal !== null) throw Error('REAL_V6_FIXTURE_NATIVE_HOST_NOT_CLOSED');
    const value = await readNativeTerminal(coordinates(row));
    if (row.nativePid !== undefined && (value.pid !== row.nativePid || value.processGroup !== row.nativeProcessGroup)) {
      throw Error('REAL_V6_FIXTURE_NATIVE_IDENTITY_CHANGED');
    }
    if (value.pid !== null) {
      row.nativePid = value.pid;
      row.nativeProcessGroup = value.processGroup;
    }
    row.nativeTerminal = value;
    return value;
  }
  async function startChild(kind: OwnedChild['kind']): Promise<OwnedChild> {
    assertLive();
    const tool = tools[kind], nonce = randomBytes(16).toString('hex');
    const issuedAt = process.hrtime.bigint();
    const phaseDeadline = issuedAt + BigInt(kind === 'initdb' ? 20_000 : 90_000) * 1_000_000n;
    const nativeDeadline = phaseDeadline < continuousDeadline ? phaseDeadline : continuousDeadline;
    if (nativeDeadline <= issuedAt) throw fail('REAL_V6_FIXTURE_DEADLINE');
    const descriptor = Buffer.from(JSON.stringify({
      schema: 'archimancy.private-v6-native-owner/v1', kind, root: sourceRoot,
      parentPid: process.pid, nonce, clock: 'darwin-mach-continuous-ns/v1',
      issuedAtNs: issuedAt.toString(), deadlineNs: nativeDeadline.toString(),
      toolPath: tool.path, toolSha256: tool.sha256, port: selectedPort,
    }) + '\n');
    const path = join(sourceRoot, kind + '.native-request.json');
    const file = await open(path, 'wx', 0o600);
    try { await file.writeFile(descriptor); await file.sync(); } finally { await file.close(); }
    await current(false);
    assertLive();
    const child = spawn(processHost.interpreter.path,
      ['-I', '-B', hostProgram, '--input', path, '--sha256', createHash('sha256').update(descriptor).digest('hex')], {
      cwd: sourceRoot, detached: true, env: { PATH: selectedPath, LC_ALL: 'C' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Register synchronously BEFORE any fallible event/log persistence.
    let joined!: () => void;
    const closed = new Promise<void>(resolve => { joined = resolve; });
    const row: OwnedChild = { kind, child, closed, pid: child.pid, exited: false, joined: false,
      code: null, signal: null, outputBytes: 0, failure: undefined, nonce,
      controlEnded: false, startedNotice: false, nativePid: undefined,
      nativeProcessGroup: undefined, nativeTerminal: undefined };
    children.push(row); processStarted = true;
    child.once('error', () => { row.failure ??= 'spawn-or-process-error'; });
    child.stdin?.on('error', () => { if (!row.exited && !row.controlEnded) row.failure ??= 'owner-channel-error'; });
    child.once('exit', () => { row.exited = true; });
    child.once('close', (code, exitSignal) => {
      row.exited = true; row.joined = true; row.code = code; row.signal = exitSignal; joined();
    });
    let notice = '';
    child.stdout?.on('data', (bytes: Buffer) => {
      row.outputBytes += bytes.byteLength;
      notice += bytes.toString('utf8');
      if (Buffer.byteLength(notice) > 1024 || row.startedNotice) {
        row.failure ??= 'owner-control-capacity'; requestStop(row); return;
      }
      if (!notice.endsWith('\n')) return;
      try {
        const value: unknown = JSON.parse(notice);
        if (!value || typeof value !== 'object' || Array.isArray(value)
          || Object.keys(value).sort().join('|') !== 'hostPid|kind|nonce'
          || !('kind' in value) || value.kind !== 'native-started'
          || !('nonce' in value) || value.nonce !== nonce
          || !('hostPid' in value) || value.hostPid !== child.pid) throw Error('CONTROL_FRAME');
        row.startedNotice = true;
      } catch { row.failure ??= 'owner-control-invalid'; requestStop(row); }
    });
    child.stderr?.on('data', (bytes: Buffer) => {
      row.outputBytes += bytes.byteLength;
      row.failure ??= 'owner-stderr'; requestStop(row);
    });
    return row;
  }
  const view = () => ({
    processStarted, started, closing, failure: loss?.message ?? null,
    children: children.map(row => ({ kind: row.kind, identityKind: 'finite-native-owner',
      pid: row.pid ?? null, processGroup: row.pid ?? null,
      nativePid: row.nativePid ?? null, nativeProcessGroup: row.nativeProcessGroup ?? null,
      nativeTerminal: row.nativeTerminal ?? null, exited: row.exited, joined: row.joined, code: row.code, signal: row.signal,
      outputBytes: row.outputBytes, failure: row.failure ?? null })),
  });
  const clock = setTimeout(() => {
    fail('REAL_V6_FIXTURE_DEADLINE');
    // Start cancellation now; never place escalation behind hung SQL/startup.
    void close().catch(() => {});
  }, lifetimeMs);
  clock.unref?.();

  function assertSessionCurrent(sql: OwnedV6SqlSession): Promise<void> {
    const check = (async () => {
      try {
        await current();
        const rows = await sql.unsafe('SELECT pg_catalog.current_database() AS database, current_user AS role, pg_catalog.pg_postmaster_start_time()::text AS started');
        if (rows.length !== 1 || rows[0]?.database !== expectedIdentity.database
          || rows[0]?.role !== expectedIdentity.role || rows[0]?.started !== serverStart) {
          throw fail('REAL_V6_FIXTURE_SERVER_CONNECTION_CHANGED');
        }
        await assertApplicationPostgresRestrictedRole({ unsafe: statement => sql.unsafe(statement) }, expectedIdentity);
        await current();
      } catch { throw fail('REAL_V6_FIXTURE_SESSION_CURRENTNESS_LOST'); }
    })();
    active.add(check);
    void check.then(() => active.delete(check), () => active.delete(check));
    return check;
  }
  async function assertOwnedCurrent() {
    await current();
    if (!observer) throw fail('REAL_V6_FIXTURE_OBSERVER_MISSING');
    const selectedObserver = observer;
    await assertSessionCurrent({ unsafe: statement => selectedObserver.unsafe(statement) });
  }
  async function retainEvidence(value: unknown) {
    await assertOwnedCurrent();
    await retain(value, true);
    await assertOwnedCurrent();
  }
  const fixture: OwnedV6Fixture = Object.freeze({
    get connection() { if (!started) throw Error('REAL_V6_FIXTURE_NOT_STARTED'); return connection; },
    expectedIdentity,
    connectionIdentity: Object.freeze({ uid: 'fresh-neutral-v6-test', resourceVersion: randomBytes(16).toString('hex') }),
    assertOwnedCurrent, assertSessionCurrent, ownClient,
    retainObservation: (value: Parameters<OwnedV6Fixture['retainObservation']>[0]) => retainEvidence({ kind: 'database-observation', value }),
  });
  return {
    fixture, snapshot: view,
    start() {
      if (startup || processStarted || started || closing) throw Error('REAL_V6_FIXTURE_ONE_START_REQUIRED');
      // Register BEFORE the first asynchronous step, including failed init.
      startup = Promise.resolve().then(async () => {
      await current(false);
      const root = await lstat(sourceRoot);
      if (!root.isDirectory() || root.isSymbolicLink() || root.uid !== process.getuid?.()
        || (root.mode & 0o077) !== 0 || await realpath(sourceRoot) !== sourceRoot) {
        throw fail('REAL_V6_FIXTURE_ROOT_INVALID');
      }
      observations = await open(join(sourceRoot, 'real-v6-observations.ndjson'), 'wx', 0o600);
      assertLive();
      await mkdir(data, { mode: 0o700 }); await mkdir(socket, { mode: 0o700 });
      const passwordPath = join(sourceRoot, 'fixture-admin-password');
      await writeFile(passwordPath, adminPassword + '\n', { flag: 'wx', mode: 0o600 });
      await current(false);
      const init = await startChild('initdb');
      await retain({ kind: 'spawned', ...view() });
      const initTimer = setTimeout(() => {
        init.failure ??= 'initialization-timeout';
        fail('REAL_V6_FIXTURE_INIT_TIMEOUT');
        void close().catch(() => {});
      }, 20_000);
      try {
        await awaitNativeStarted(init);
        await init.closed;
      } finally { clearTimeout(initTimer); }
      const initialized = await nativeTerminal(init);
      if (!initialized.normalCompletion || init.failure) throw fail('REAL_V6_FIXTURE_INIT_FAILED');
      await current(false);
      server = await startChild('postgres');
      await retain({ kind: 'spawned', ...view() });
      await awaitNativeStarted(server);
      await retain({ kind: 'native-created', ...view() });
      assertLive();
      const admin = postgres({ host: '127.0.0.1', port: selectedPort, username: 'v6_admin',
        password: adminPassword, database: 'postgres', ssl: false, max: 1, connect_timeout: 1, prepare: false });
      const closeAdmin = ownClient(async () => { await admin.end({ timeout: 2 }); });
      const adminIdentity = async () => {
        await current(false);
        assertServerLive();
        const rows = await admin.unsafe("SELECT pg_catalog.current_setting('data_directory') AS directory, pg_catalog.pg_postmaster_start_time()::text AS started");
        if (rows.length !== 1 || rows[0]?.directory !== data || rows[0]?.started !== serverStart) {
          throw fail('REAL_V6_FIXTURE_ORIGINAL_DATA_IDENTITY_REQUIRED');
        }
        await current(false);
        assertServerLive();
      };
      try {
        const readyUntil = Math.min(deadline, performance.now() + 10_000);
        for (;;) {
          await current(false);
          if (server.exited || server.joined || server.failure) throw fail('REAL_V6_FIXTURE_SERVER_START_FAILED');
          let rows: readonly Record<string, unknown>[];
          try { rows = await admin.unsafe("SELECT pg_catalog.current_setting('data_directory') AS directory, pg_catalog.pg_postmaster_start_time()::text AS started"); }
          catch {
            if (performance.now() >= readyUntil) throw fail('REAL_V6_FIXTURE_SERVER_READY_TIMEOUT');
            await new Promise<void>(resolve => setTimeout(resolve, 50)); continue;
          }
          if (rows.length !== 1 || rows[0]?.directory !== data || typeof rows[0]?.started !== 'string') {
            throw fail('REAL_V6_FIXTURE_ORIGINAL_DATA_IDENTITY_REQUIRED');
          }
          serverStart = rows[0].started; break;
        }
        // Fresh fixture-owned bootstrap only. All identifier/password bytes are
        // fixed ASCII or freshly generated hex, never consumer/config values.
        await adminIdentity();
        await admin.unsafe("CREATE ROLE v6_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT PASSWORD '" + password + "'");
        await adminIdentity();
        await admin.unsafe('CREATE DATABASE v6_records OWNER v6_runtime');
        await adminIdentity();
      } finally { await closeAdmin(); }
      connection = canonicalApplicationPostgresConnection('postgresql://v6_runtime:' + password
        + '@127.0.0.1:' + selectedPort + '/v6_records?sslmode=disable&gssencmode=disable');
      await current(false);
      assertServerLive();
      observer = postgres({ host: '127.0.0.1', port: selectedPort, username: expectedIdentity.role,
        password, database: expectedIdentity.database, ssl: false, max: 1, connect_timeout: 1, prepare: false });
      const selectedObserver = observer;
      ownClient(async () => { await selectedObserver.end({ timeout: 2 }); });
      started = true;
      await assertOwnedCurrent();
      await retainEvidence({ kind: 'owned-server-ready', identity: expectedIdentity, ...view() });
      return fixture;
      });
      return startup;
    },
    run<T>(operation: (value: OwnedV6Fixture) => Promise<T>): Promise<T> {
      if (closing) return Promise.reject(Error('REAL_V6_FIXTURE_CLOSING'));
      const result = (async () => {
        await assertOwnedCurrent();
        const value = await operation(fixture);
        await assertOwnedCurrent();
        return value;
      })();
      active.add(result);
      void result.then(() => active.delete(result), () => active.delete(result));
      return result;
    },
    retainCheckpoint: (value: unknown) => retainEvidence({ kind: 'phase-checkpoint', value }),
    close,
  };

  async function retireChild(row: OwnedChild) {
    requestStop(row);
    // Never kill the finite owner. Its independent parent-loss/deadline loop
    // retains the ORIGINAL native Popen through SIGINT/KILL and kernel join.
    await row.closed;
    const native = await nativeTerminal(row);
    for (const pid of [native.processGroup, row.pid]) {
      if (pid === null || pid === undefined) continue;
      if (!await waitForApplicationProcessGroupExit({
        pid, timeoutMs: 5000, step: 'post-sigkill-wait', current: async () => {},
        probe: () => {
          try { process.kill(-pid, 0); return true; }
          catch (cause) {
            if (cause instanceof Error && Reflect.get(cause, 'code') === 'ESRCH') return false;
            throw cause;
          }
        },
      })) throw Error('REAL_V6_FIXTURE_PROCESS_GROUP_STILL_PRESENT');
    }
  }
  function close() {
    closing = true;
    if (closePromise) return closePromise;
    closePromise = (async () => {
      // Begin both client cancellation and original-group escalation BEFORE
      // joining startup/operations. No new client or child can register now.
      const retirement = [...children.map(retireChild), ...[...clients].map(operation => operation())];
      const retirementResult = Promise.allSettled(retirement);
      await Promise.allSettled([...(startup ? [startup] : []), ...active, ...checks]);
      const errors: unknown[] = [];
      for (const result of await retirementResult) {
        if (result.status === 'rejected') errors.push(result.reason);
      }
      if (clients.size || children.some(row => !row.joined)) errors.push(Error('REAL_V6_FIXTURE_RETIREMENT_UNRESOLVED'));
      clearTimeout(clock);
      try {
        await writeQueue;
        if (observations) {
          await retain(errors.length
            ? { kind: 'physical-close-incomplete', failures: errors.length, leaseReleased: false, ...view() }
            : { kind: 'physical-close-observed', leaseReleased: false, ...view() });
        }
      } catch (cause) { errors.push(cause); }
      finally {
        // Durable-write failure must not skip descriptor retirement. Any
        // close/sync/process uncertainty still prevents fence release.
        if (observations) {
          try { await observations.close(); } catch (cause) { errors.push(cause); }
          observations = undefined;
        }
      }
      if (errors.length) throw new AggregateError(errors, 'REAL_V6_FIXTURE_CLOSE_INCOMPLETE');
      await sourceLease.release();
      return Object.freeze({ closed: true as const, leaseReleased: true as const });
    })();
    return closePromise;
  }
}
