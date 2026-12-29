import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RivetEngineConnection } from '../src/host.js';

export interface LocalRivetEngine {
  readonly connection: Required<RivetEngineConnection>;
  /**
   * Stops the engine process while keeping its storage directory and configured
   * node pools intact, so a subsequent {@link resume} models an engine outage
   * and replacement replica reattaching persistent storage.
   */
  pause(): Promise<void>;
  /** Starts a paused engine process again on the same storage and ports. */
  resume(): Promise<void>;
  /**
   * Kills the engine process at once (SIGKILL, as a node lost to a spot interruption) and starts it again on the
   * same storage and ports, as a replaced replica reattaching its volume.
   */
  restart(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Test-owned single-process Rivet Engine: file-system object storage in a
 * fresh temporary directory, loopback-only ports and a random admin token.
 * The test that starts it stops it and deletes its storage; the runtime
 * package itself never manages engine lifecycle.
 */
export async function startLocalRivetEngine(options: {
  readonly pool?: string;
  /** Start on a port a workload was already given, to test a workload that started before its engine. */
  readonly guardPort?: number;
  readonly token?: string;
} = {}): Promise<LocalRivetEngine> {
  const binary = process.env.ARCHIMANCY_TEST_RIVET_ENGINE_BINARY || engineBinary();
  const pool = options.pool ?? 'default';
  const [freeGuard, peer, metrics] = await freePorts(3);
  const guard = options.guardPort ?? freeGuard;
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-rivet-engine-'));
  const token = options.token ?? randomBytes(24).toString('hex');
  const endpoint = `http://127.0.0.1:${guard}`;
  await mkdir(join(directory, 'log'));
  await mkdir(join(directory, 'objects'));
  await writeFile(join(directory, 'config.json'), JSON.stringify({
    topology: {
      datacenter_label: 1,
      datacenters: { default: { datacenter_label: 1, is_leader: true, peer_url: `http://127.0.0.1:${peer}`, public_url: `${endpoint}/` } },
    },
  }));
  const spawnEngine = () => spawn(binary, ['--config', join(directory, 'config.json')], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH ?? '',
      HOME: directory,
      RIVET__AUTH__ADMIN_TOKEN: token,
      RIVET__GUARD__HOST: '127.0.0.1',
      RIVET__GUARD__PORT: String(guard),
      RIVET__API_PEER__HOST: '127.0.0.1',
      RIVET__API_PEER__PORT: String(peer),
      RIVET__METRICS__HOST: '127.0.0.1',
      RIVET__METRICS__PORT: String(metrics),
      RIVET__STORAGE__LOG_DIRECTORY: join(directory, 'log'),
      RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH: join(directory, 'objects'),
      RIVET__STORAGE__AUTO_PROVISION_PARTITIONS: '1',
      // Explicit budgets: the engine otherwise sizes its log shard and cache from free disk and refuses to start on a nearly full host.
      RIVET__STORAGE__LOG_SHARD__MAX_DISK_BYTES: String(512 * 1024 * 1024),
      RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES: String(256 * 1024 * 1024),
      RIVET__STORAGE__BALANCING__ENABLED: 'false',
    },
  });
  let diagnostics = '';
  let child = spawnEngine();
  const appendDiagnostics = (chunk: Buffer) => {
    diagnostics = (diagnostics + chunk.toString('utf8')).replaceAll(token, '[redacted]').slice(-4_000);
  };
  const capture = (process: ChildProcess) => {
    process.stdout?.on('data', appendDiagnostics);
    process.stderr?.on('data', appendDiagnostics);
  };
  const formatHttpFailure = async (response: Response): Promise<string> => {
    const body = (await response.text().catch(() => '')).replaceAll(token, '[redacted]').slice(0, 300);
    return `HTTP ${response.status}${body ? `: ${body}` : ''}`;
  };
  const probeHealth = async (remainingMs: number): Promise<string | undefined> => {
    try {
      const response = await fetch(`${endpoint}/health`, {
        signal: AbortSignal.timeout(Math.min(10_000, Math.max(1, remainingMs))),
      });
      if (response.ok) {
        void response.body?.cancel().catch(() => undefined);
        return undefined;
      }
      return await formatHttpFailure(response);
    } catch (error) {
      return (error instanceof Error ? error.message : String(error)).replaceAll(token, '[redacted]');
    }
  };
  const configurePool = async (remainingMs: number): Promise<string | undefined> => {
    try {
      const response = await fetch(`${endpoint}/pools/${pool}?namespace=default`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ drain_on_version_upgrade: true }),
        signal: AbortSignal.timeout(Math.min(10_000, Math.max(1, remainingMs))),
      });
      if (response.ok) {
        void response.body?.cancel().catch(() => undefined);
        return undefined;
      }
      return await formatHttpFailure(response);
    } catch (error) {
      return (error instanceof Error ? error.message : String(error)).replaceAll(token, '[redacted]');
    }
  };
  capture(child);
  const killOnExit = () => { child.kill('SIGKILL'); };
  process.once('exit', killOnExit);
  let stopped = false;
  const stop = async () => {
    stopped = true;
    process.removeListener('exit', killOnExit);
    await terminate(child);
    await rm(directory, { recursive: true, force: true });
  };
  const pause = async () => {
    await terminate(child);
  };
  const resume = async () => {
    if (stopped) throw new Error('Rivet engine cannot resume after stop().');
    if (child.exitCode === null && child.signalCode === null) return;
    child = spawnEngine();
    capture(child);
    await until(probeHealth, child, () => diagnostics, 'engine health after resume');
  };
  try {
    await until(probeHealth, child, () => diagnostics, 'engine health');
    // A serverful node pool is installation configuration the engine owner
    // performs before application workloads join it.
    await until(configurePool, child, () => diagnostics, 'node pool configuration', { maxDelayMs: 500 });
  } catch (cause) {
    await stop();
    throw cause;
  }
  const restart = async () => {
    if (stopped) throw new Error('Rivet engine cannot restart after stop().');
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.kill('SIGKILL');
    await exited;
    child = spawnEngine();
    capture(child);
    await until(probeHealth, child, () => diagnostics, 'engine health after restart');
  };
  return { connection: { endpoint, namespace: 'default', token, pool }, pause, resume, restart, stop };
}

function engineBinary(): string {
  const fromPackage = createRequire(new URL('../package.json', import.meta.url));
  const fromRivetKit = createRequire(fromPackage.resolve('rivetkit'));
  const cli: unknown = fromRivetKit('@rivetkit/engine-cli');
  const getEnginePath = cli && typeof cli === 'object' ? Reflect.get(cli, 'getEnginePath') : undefined;
  if (typeof getEnginePath !== 'function') throw new Error('The RivetKit engine CLI package does not expose getEnginePath().');
  const path: unknown = getEnginePath();
  if (typeof path !== 'string') throw new Error('The RivetKit engine CLI returned no binary path.');
  return path;
}

export async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise<ReturnType<typeof createServer>>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  })));
  const ports = servers.map((server) => {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Loopback port allocation failed.');
    return address.port;
  });
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  return ports;
}

async function until(
  probe: (remainingMs: number) => Promise<string | undefined>,
  child: ChildProcess,
  diagnostics: () => string,
  label: string,
  options: { readonly timeoutMs?: number; readonly initialDelayMs?: number; readonly maxDelayMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  const maxDelayMs = options.maxDelayMs ?? 250;
  let delayMs = options.initialDelayMs ?? 100;
  let lastFailure: string | undefined;
  const formatFailure = (reason: string) => {
    const detail = [lastFailure ? `last failure: ${lastFailure}` : '', diagnostics().trim()].filter(Boolean).join('\n');
    return `Rivet engine ${reason} ${label}: ${detail || '(no output captured)'}`;
  };
  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null) {
      const exitReason = child.exitCode !== null ? `exited (${child.exitCode})` : `exited (signal ${child.signalCode})`;
      throw new Error(formatFailure(`${exitReason} before`));
    }
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw new Error(formatFailure('timed out during'));
    lastFailure = await probe(remainingMs);
    if (lastFailure === undefined) return;
    if (Date.now() > deadline) throw new Error(formatFailure('timed out during'));
    await new Promise((resolve) => setTimeout(resolve, Math.min(delayMs, Math.max(1, deadline - Date.now()))));
    delayMs = Math.min(maxDelayMs, Math.round(delayMs * 1.5));
  }
}

async function terminate(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await exited;
  clearTimeout(timer);
}
