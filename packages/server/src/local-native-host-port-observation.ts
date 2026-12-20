import { BlockList, isIP } from 'node:net';

const maximumOutputBytes = 1024 * 1024;
const maximumSocketRows = 4096;
const tcpStates = new Set([
  'CLOSED', 'IDLE', 'BOUND', 'LISTEN', 'SYN_SENT', 'SYN_RCVD', 'SYN_RECV',
  'ESTABLISHED', 'CLOSE_WAIT', 'FIN_WAIT_1', 'FIN_WAIT1', 'CLOSING',
  'LAST_ACK', 'FIN_WAIT_2', 'FIN_WAIT2', 'TIME_WAIT',
]);

type HostPortObservationCheck =
  | 'port' | 'binding' | 'probe-deadline' | 'probe-completion'
  | 'probe-executable-missing' | 'probe-executable-access' | 'probe-output-capacity' | 'probe-failed'
  | 'probe-stderr' | 'endpoint-shape' | 'endpoint-address'
  | 'output-shape' | 'output-capacity' | 'output-characters'
  | 'socket-capacity' | 'socket-fields' | 'socket-state' | 'socket-endpoints'
  | 'process-field' | 'file-field' | 'socket-field' | 'output-empty';

/** Closed diagnostic labels only; never retain tool output, endpoints or paths. */
class HostPortObservationUnavailable extends Error {
  constructor(check: HostPortObservationCheck) {
    super(`LOCAL_NATIVE_OPERATION_FRESH_HOST_PORT_OBSERVATION_UNAVAILABLE: check=${check}`);
  }
}

function unavailable(check: HostPortObservationCheck): never {
  throw new HostPortObservationUnavailable(check);
}

function failedProbeCheck(cause: unknown): HostPortObservationCheck {
  if (!(cause instanceof Error)) return 'probe-failed';
  const code = Object.getOwnPropertyDescriptor(cause, 'code');
  if (!code || !Object.hasOwn(code, 'value')) return 'probe-failed';
  if (code.value === 'ENOENT') return 'probe-executable-missing';
  if (code.value === 'EACCES' || code.value === 'EPERM') return 'probe-executable-access';
  if (code.value === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return 'probe-output-capacity';
  return 'probe-failed';
}

function checkedPort(port: number): void {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) unavailable('port');
}

/** @internal Fixed numeric field output; no process command or endpoint is retained. */
export function localNativeHostPortProbeArguments(port: number): readonly string[] {
  checkedPort(port);
  // lsof's T field selection enables all TCP information. Apply -Ts AFTER
  // -F so only connection state is emitted, as the strict parser requires.
  return ['-nP', '-FpfPnT', '-Ts', `-iTCP:${port}`];
}

/**
 * @internal SAME original execFile operation and deadline; no added process,
 * timer, kill or probe. Inspect the real returned child on both resolution
 * branches because Node can resolve code-zero output after a timeout kill.
 * The post-await monotonic bound also refuses a delayed completion even when
 * no signal was successfully sent. This does not hard-bound an event-loop stall.
 */
export async function runLocalNativeHostPortProbe(
  args: readonly string[],
  execute: (args: readonly string[]) => Promise<{
    readonly stdout: string; readonly stderr: string;
  }> & { readonly child: {
    readonly exitCode: number | null;
    readonly signalCode: string | null;
    readonly killed: boolean;
  } },
  now: () => number = () => performance.now(),
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const started = now();
  const pending = execute(args);
  let failed = false;
  let failure: unknown;
  try {
    return await pending;
  } catch (cause) {
    failed = true;
    failure = cause;
    throw cause;
  } finally {
    const elapsed = now() - started;
    if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= 10_000) unavailable('probe-deadline');
    if (pending.child.killed !== false || pending.child.signalCode !== null) unavailable('probe-completion');
    if (failed) {
      const check = failedProbeCheck(failure);
      if (check === 'probe-executable-missing' || check === 'probe-executable-access') unavailable(check);
    }
    if (pending.child.exitCode !== (failed ? 1 : 0)) unavailable('probe-completion');
  }
}

function endpoint(value: string): { readonly address: string; readonly port: number } {
  const match = /^(\[[0-9a-fA-F:.]+\]|[0-9.]+|\*):([1-9][0-9]{0,4})$/u.exec(value);
  if (!match?.[1] || !match[2]) unavailable('endpoint-shape');
  const address = match[1].startsWith('[') ? match[1].slice(1, -1) : match[1];
  const port = Number(match[2]);
  checkedPort(port);
  if (address !== '*' && !isIP(address)) unavailable('endpoint-address');
  return { address, port };
}

/**
 * @internal Pure interpretation of lsof's selected p/f/P/n/T fields.
 * A numeric remote-port match is not local port occupancy. Established sockets
 * on a different local address do not own an explicitly selected loopback binding.
 * The default host-wide mode conservatively retains all local TCP occupancy. All listeners
 * remain conservative conflicts, as do any-state loopback/wildcard endpoints.
 * Missing or unfamiliar fields/states refuse; this is sampled absence, not a
 * bind reservation or permission to adopt a process.
 */
export function parseLocalNativeHostPortObservation(
  port: number, stdout: string, binding: 'loopback' | 'host' = 'host',
): 'absent' | 'present' {
  return parseLocalNativeHostPortHolders(port, stdout, binding).length ? 'present' : 'absent';
}

/** @internal The same strict interpretation, returning the process IDs whose sockets occupy the port. */
export function parseLocalNativeHostPortHolders(
  port: number, stdout: string, binding: 'loopback' | 'host' = 'host',
): readonly number[] {
  checkedPort(port);
  if (binding !== 'loopback' && binding !== 'host') unavailable('binding');
  if (typeof stdout !== 'string' || !stdout.endsWith('\n')) unavailable('output-shape');
  if (Buffer.byteLength(stdout) > maximumOutputBytes) unavailable('output-capacity');
  if (/[^\x20-\x7e\n]/u.test(stdout)) unavailable('output-characters');
  const loopback = new BlockList();
  loopback.addSubnet('127.0.0.0', 8, 'ipv4');
  loopback.addAddress('0.0.0.0', 'ipv4');
  loopback.addAddress('::', 'ipv6');
  loopback.addAddress('::1', 'ipv6');
  loopback.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');
  loopback.addAddress('::ffff:0.0.0.0', 'ipv6');
  let processSeen = false;
  let processFiles = 0;
  let sockets = 0;
  const holders = new Set<number>();
  let pid = 0;
  let fields: Map<string, string> | undefined;
  const finish = () => {
    if (!fields) return;
    sockets += 1;
    if (sockets > maximumSocketRows) unavailable('socket-capacity');
    if (fields.size !== 3 || fields.get('P') !== 'TCP') unavailable('socket-fields');
    const name = fields.get('n'), state = fields.get('T');
    if (!name || !state || !state.startsWith('ST=') || !tcpStates.has(state.slice(3))) unavailable('socket-state');
    const parts = name.split('->');
    const local = endpoint(parts[0] ?? '');
    const remote = parts.length === 2 ? endpoint(parts[1] ?? '') : undefined;
    if (parts.length > 2 || (state === 'ST=LISTEN' && remote)
      || (!['ST=CLOSED', 'ST=IDLE', 'ST=BOUND', 'ST=LISTEN'].includes(state) && !remote)
      || (local.port !== port && remote?.port !== port)) unavailable('socket-endpoints');
    if (local.port === port) {
      const family = isIP(local.address);
      if (binding === 'host' || state === 'ST=LISTEN' || local.address === '*'
        || loopback.check(local.address, family === 4 ? 'ipv4' : 'ipv6')) holders.add(pid);
    }
    fields = undefined;
  };
  for (const line of stdout.slice(0, -1).split('\n')) {
    const key = line[0], value = line.slice(1);
    if (key === 'p') {
      finish();
      if (!/^[1-9][0-9]*$/u.test(value) || (processSeen && processFiles === 0)) unavailable('process-field');
      processSeen = true;
      processFiles = 0;
      pid = Number(value);
    } else if (key === 'f') {
      finish();
      if (!processSeen || !/^[0-9]+$/u.test(value)) unavailable('file-field');
      processFiles += 1;
      fields = new Map();
    } else {
      if (!fields || (key !== 'P' && key !== 'n' && key !== 'T') || fields.has(key)) unavailable('socket-field');
      fields.set(key, value);
    }
  }
  finish();
  if (!processSeen || processFiles === 0 || sockets === 0) unavailable('output-empty');
  return Object.freeze([...holders].sort((left, right) => left - right));
}

/** @internal Default observer adapter, with an injected non-effectful test probe. */
export async function observeLocalNativeHostPort(
  port: number,
  probe: (args: readonly string[]) => Promise<{ readonly stdout: string; readonly stderr: string }>,
  binding: 'loopback' | 'host' = 'host',
): Promise<'absent' | 'present'> {
  return (await observeLocalNativeHostPortHolders(port, probe, binding)).length ? 'present' : 'absent';
}

/** @internal The same observation, returning the holding process IDs (empty when absent). */
export async function observeLocalNativeHostPortHolders(
  port: number,
  probe: (args: readonly string[]) => Promise<{ readonly stdout: string; readonly stderr: string }>,
  binding: 'loopback' | 'host' = 'host',
): Promise<readonly number[]> {
  const args = localNativeHostPortProbeArguments(port);
  if (binding !== 'loopback' && binding !== 'host') unavailable('binding');
  try {
    const result = await probe(args);
    if (typeof result.stderr !== 'string' || result.stderr.trim() !== '') unavailable('probe-stderr');
    return parseLocalNativeHostPortHolders(port, result.stdout, binding);
  } catch (cause) {
    // Only the tool's completely silent no-match status proves no selection.
    // A parser failure, diagnostic, timeout, signal or missing field is unknown.
    if (cause instanceof Error && cause.name === 'Error' && 'code' in cause && cause.code === 1
      && 'killed' in cause && cause.killed === false && 'signal' in cause && cause.signal === null
      && 'stdout' in cause && typeof cause.stdout === 'string' && cause.stdout === ''
      && 'stderr' in cause && typeof cause.stderr === 'string' && cause.stderr === '') return Object.freeze([]);
    if (cause instanceof HostPortObservationUnavailable) throw cause;
    unavailable(failedProbeCheck(cause));
  }
}
