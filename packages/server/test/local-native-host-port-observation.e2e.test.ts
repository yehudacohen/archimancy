import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open, realpath, lstat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { observeLocalNativeHostPort, runLocalNativeHostPortProbe } from '../src/local-native-host-port-observation.js';
import { assertClaimedLiveTest, claimedLiveTestInputs } from './fixtures/claimed-live-test.js';

const execute = promisify(execFile);
const enabled = process.env.ARCHIMANCY_HOST_PORT_OBSERVATION_LIVE === '1';

// Physical compatibility only: own one ephemeral loopback listener, read only
// numeric lsof fields and close. No application port, provider or bootstrap.
test.skipIf(!enabled || process.platform !== 'darwin')('real Node/lsof observes its own ephemeral listener and its joined close', async () => {
  const assertCurrent = () => assertClaimedLiveTest({ ...claimedLiveTestInputs(),
    enabled: process.env.ARCHIMANCY_HOST_PORT_OBSERVATION_LIVE });
  await assertCurrent();
  const ledgerPath = process.env.ARCHIMANCY_HOST_PORT_OBSERVATION_LEDGER;
  if (!ledgerPath || !isAbsolute(ledgerPath)) throw Error('HOST_PORT_TEST_LEDGER_REQUIRED');
  // Verify the FIRST PATH match. A shadow does not authorize executing it or
  // silently substituting a different tool; this is not an AF runtime proof.
  let tool: string | undefined;
  const selectedPath = process.env.PATH ?? '';
  for (const directory of selectedPath.split(':')) {
    if (!isAbsolute(directory)) throw Error('HOST_PORT_TEST_PATH_INVALID');
    const candidate = join(directory, 'lsof');
    try { await lstat(candidate); tool = await realpath(candidate); break; }
    catch (cause) {
      if (!(cause instanceof Error) || Reflect.get(cause, 'code') !== 'ENOENT') throw cause;
    }
  }
  if (tool !== '/usr/sbin/lsof') throw Error('HOST_PORT_TEST_SYSTEM_TOOL_REQUIRED');
  const metadata = await lstat(tool);
  if (!metadata.isFile() || metadata.uid !== 0 || (metadata.mode & 0o022)) throw Error('HOST_PORT_TEST_SYSTEM_TOOL_REQUIRED');
  const ledger = await open(ledgerPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  const write = async (value: object) => { await ledger.writeFile(`${JSON.stringify(value)}\n`); await ledger.sync(); };
  const server = createServer();
  let listenerClosed = true;
  let selectedPort: number | undefined;
  let primary: unknown;
  let failed = false;
  const cleanup: unknown[] = [];
  const probes: { pid: number | undefined; joined: boolean }[] = [];
  const pendingJoins = new Set<Promise<void>>();
  const started = performance.now();
  try {
    await write({ kind: 'host-port-test-entered', pid: process.pid });
    await assertCurrent();
    listenerClosed = false;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1') throw Error('HOST_PORT_TEST_LISTENER_IDENTITY');
    selectedPort = address.port;
    await write({ kind: 'host-port-listener-bound', port: selectedPort });
    const probe = async (args: readonly string[]) => {
      await assertCurrent();
      if (process.env.PATH !== selectedPath) throw Error('HOST_PORT_TEST_PATH_CHANGED');
      const pending = execute('lsof', [...args], { timeout: 10_000, maxBuffer: 1024 * 1024 });
      // Register the real created identity immediately, before receipt I/O.
      const row = { pid: pending.child.pid, joined: false };
      probes.push(row);
      const joined = new Promise<void>(resolve => pending.child.once('close', () => { row.joined = true; resolve(); }));
      pendingJoins.add(joined);
      // Attach both outcomes immediately so receipt latency cannot create an
      // unhandled rejected child promise. The product wrapper remains exact.
      const outcome = runLocalNativeHostPortProbe(args, () => pending).then(
        value => ({ ok: true as const, value }), cause => ({ ok: false as const, cause }));
      try {
        if (!row.pid) throw Error('HOST_PORT_TEST_PROBE_IDENTITY');
        await write({ kind: 'host-port-probe-created', pid: row.pid });
        const result = await outcome;
        if (!result.ok) throw result.cause;
        return result.value;
      } finally {
        await joined;
        pendingJoins.delete(joined);
        await write({ kind: 'host-port-probe-closed', pid: row.pid, joined: row.joined,
          exitCode: pending.child.exitCode, signal: pending.child.signalCode, killed: pending.child.killed });
      }
    };
    expect(await observeLocalNativeHostPort(selectedPort, probe, 'loopback')).toBe('present');
    await new Promise<void>((resolve, reject) => server.close(cause => cause ? reject(cause) : resolve()));
    listenerClosed = true;
    await write({ kind: 'host-port-listener-closed', port: selectedPort });
    expect(await observeLocalNativeHostPort(selectedPort, probe, 'loopback')).toBe('absent');
    await assertCurrent();
    expect(probes).toHaveLength(2);
    expect(probes.every(row => row.joined && row.pid !== undefined)).toBe(true);
  } catch (cause) { failed = true; primary = cause; }
  finally {
    if (server.listening) {
      try { await new Promise<void>((resolve, reject) => server.close(cause => cause ? reject(cause) : resolve())); listenerClosed = true; }
      catch (cause) { cleanup.push(cause); }
    } else if (server.address() === null) listenerClosed = true;
    await Promise.allSettled(pendingJoins);
    try { await write({ kind: 'host-port-test-terminal', ok: !failed && cleanup.length === 0, listenerClosed,
      port: selectedPort ?? null, probes: probes.map(row => ({ pid: row.pid ?? null, joined: row.joined })), elapsedMs: performance.now() - started,
      scope: 'Neutral source/system-lsof compatibility; not installed AF runtime, historical cause or serving proof.' }); }
    catch (cause) { cleanup.push(cause); }
    try { await ledger.close(); } catch (cause) { cleanup.push(cause); }
  }
  if (failed && cleanup.length) throw new AggregateError([primary, ...cleanup], 'Host-port component and custody receipt failed.');
  if (failed) throw primary;
  if (cleanup.length) throw new AggregateError(cleanup, 'Host-port component custody receipt failed.');
}, 35_000);
