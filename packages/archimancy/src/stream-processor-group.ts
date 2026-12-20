// Stream processor groups: several generated stream handlers in one process.
//
// A named `processor.group` compiles to one artifact whose entry runs this host.
// Each member is the handler's own generated runtime, started in its own worker
// thread: its own module instances, runtime, store, consumer and environment,
// so its own database connection and role. The host passes each member the
// variables carrying its scope prefix under their plain names, and every
// unscoped variable unchanged. A member whose thread ends is restarted without
// touching the others; each member commits its own checkpoint.
import { createServer, type Server } from 'node:http';
import { parentPort, Worker, workerData } from 'node:worker_threads';

export interface ApplicationStreamProcessorHealth {
  readonly ready: boolean;
  readonly body: Readonly<Record<string, unknown>>;
}

const memberMarker = 'archimancyStreamProcessorGroupMember';
const startupPhase = (phase: string) => {
  try { Reflect.get(globalThis, Symbol.for('archimancy.internal.startup-phase/v1'))?.(phase); } catch {}
};

function groupMember(): boolean {
  return parentPort !== null && workerData !== null && typeof workerData === 'object' && typeof Reflect.get(workerData, memberMarker) === 'string';
}

function respond(server: Server, status: () => ApplicationStreamProcessorHealth | Promise<ApplicationStreamProcessorHealth>): void {
  server.on('request', (request, response) => {
    const live = request.url === '/live';
    if (!live && request.url !== '/ready') { response.writeHead(404); response.end(); return; }
    void Promise.resolve(status()).then(health => {
      response.writeHead(live || health.ready ? 200 : 503, { 'content-type': 'application/json' });
      response.end(JSON.stringify(health.body));
    }, () => { response.writeHead(503); response.end(); });
  });
}

/**
 * Serves one stream processor's health and stop request: its own HTTP listener
 * and signals as a standalone process, or its group host's messages as a member.
 */
export function serveApplicationStreamProcessorHealth(options: {
  readonly status: () => ApplicationStreamProcessorHealth;
  readonly stop: () => Promise<void>;
}): { close(): Promise<void> } {
  const port = parentPort;
  if (port && groupMember()) {
    const onMessage = (message: unknown) => {
      const type = message !== null && typeof message === 'object' ? Reflect.get(message, 'type') : undefined;
      if (type === 'status' && message !== null && typeof message === 'object') port.postMessage({ type: 'status', id: Reflect.get(message, 'id'), ...options.status() });
      else if (type === 'stop') void options.stop();
    };
    port.on('message', onMessage);
    port.unref();
    return { async close() { port.off('message', onMessage); } };
  }
  const server = createServer();
  respond(server, options.status);
  server.once('listening', () => startupPhase('listener-bound'));
  // @environment runtime ARCHIMANCY_HEALTH_PORT: written by the deploy target.
  server.listen(Number(process.env.ARCHIMANCY_HEALTH_PORT ?? '8080'), '0.0.0.0');
  process.once('SIGTERM', () => { void options.stop(); });
  process.once('SIGINT', () => { void options.stop(); });
  return { close: () => new Promise<void>(resolve => { server.close(() => resolve()); }) };
}

export interface ApplicationStreamProcessorGroupMember {
  /** The handler's processor name. */
  readonly name: string;
  /** The member's own generated runtime module. */
  readonly module: URL;
  /** `applicationScopedEnvironmentName(scope, '')`: the prefix of this member's own variables. */
  readonly environmentPrefix: string;
}

interface RunningMember {
  readonly member: ApplicationStreamProcessorGroupMember;
  worker: Worker | undefined;
  restarts: number;
  restartTimer: ReturnType<typeof setTimeout> | undefined;
}

const statusTimeoutMs = 2_000;
const stopTimeoutMs = 25_000;

/** The member's environment: shared variables, then its own scoped variables under their plain names. */
function applicationStreamProcessorGroupMemberEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  prefixes: readonly string[],
  own: string,
): Record<string, string> {
  const shared: Record<string, string> = {}, scoped: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (value === undefined) continue;
    const prefix = prefixes.find(candidate => name.startsWith(candidate));
    if (prefix === undefined) shared[name] = value;
    else if (prefix === own && name.length > prefix.length) scoped[name.slice(prefix.length)] = value;
  }
  return { ...shared, ...scoped };
}

/** Runs the group's members until a stop signal, restarting a member whose thread ends. */
export async function runApplicationStreamProcessorGroup(options: {
  readonly group: string;
  readonly members: readonly ApplicationStreamProcessorGroupMember[];
}): Promise<void> {
  const prefixes = options.members.map(member => member.environmentPrefix);
  if (options.members.length === 0 || new Set(options.members.map(member => member.name)).size !== options.members.length
    || new Set(prefixes).size !== prefixes.length || prefixes.some(prefix => !/^ARCHIMANCY_SCOPE_S[A-F0-9]{12}__$/u.test(prefix))) {
    throw new Error('ARCHIMANCY_STREAM_PROCESSOR_GROUP_INVALID');
  }
  let stopping = false, nextStatus = 0;
  const running: RunningMember[] = options.members.map(member => ({ member, worker: undefined, restarts: 0, restartTimer: undefined }));
  const start = (entry: RunningMember) => {
    const worker = new Worker(entry.member.module, {
      env: applicationStreamProcessorGroupMemberEnvironment(process.env, prefixes, entry.member.environmentPrefix),
      workerData: { [memberMarker]: entry.member.name },
    });
    entry.worker = worker;
    worker.on('error', error => {
      console.error(JSON.stringify({ event: 'archimancy.stream-processor-group.member-failed', group: options.group,
        member: entry.member.name, error: error instanceof Error ? error.message : String(error) }));
    });
    worker.once('exit', code => {
      if (entry.worker === worker) entry.worker = undefined;
      if (stopping) return;
      entry.restarts += 1;
      const delayMs = Math.min(60_000, 1_000 * 2 ** Math.min(6, entry.restarts - 1));
      console.error(JSON.stringify({ event: 'archimancy.stream-processor-group.member-exited', group: options.group,
        member: entry.member.name, code, restartInMs: delayMs }));
      entry.restartTimer = setTimeout(() => { entry.restartTimer = undefined; if (!stopping) start(entry); }, delayMs);
    });
  };
  const memberStatus = (entry: RunningMember): Promise<ApplicationStreamProcessorHealth> => {
    const worker = entry.worker;
    if (!worker) {
      return Promise.resolve({
        ready: false,
        body: {
          running: false,
          phase: 'restarting',
          waitingOn: { reason: 'member-restarting', member: entry.member.name, restarts: entry.restarts },
        },
      });
    }
    const id = ++nextStatus;
    return new Promise(resolve => {
      const done = (health: ApplicationStreamProcessorHealth) => { clearTimeout(timer); worker.off('message', onMessage); resolve(health); };
      const timer = setTimeout(() => done({
        ready: false,
        body: {
          running: true,
          responding: false,
          phase: 'initializing',
          waitingOn: { reason: 'member-unresponsive', member: entry.member.name, timeoutMs: statusTimeoutMs },
        },
      }), statusTimeoutMs);
      const onMessage = (message: unknown) => {
        if (message === null || typeof message !== 'object' || Reflect.get(message, 'type') !== 'status' || Reflect.get(message, 'id') !== id) return;
        const body: unknown = Reflect.get(message, 'body');
        done({ ready: Reflect.get(message, 'ready') === true, body: body !== null && typeof body === 'object' ? Object.fromEntries(Object.entries(body)) : {} });
      };
      worker.on('message', onMessage);
      worker.postMessage({ type: 'status', id });
    });
  };
  const status = async (): Promise<ApplicationStreamProcessorHealth> => {
    const members = await Promise.all(running.map(async entry => ({ entry, health: await memberStatus(entry) })));
    const ready = !stopping && members.every(({ health }) => health.ready);
    const degradedMembers = members
      .filter(({ health }) => health.ready && health.body.degraded === true)
      .map(({ entry, health }) => ({
        member: entry.member.name,
        ...(typeof health.body.phase === 'string' ? { phase: health.body.phase } : {}),
        ...(health.body.waitingOn !== undefined ? { waitingOn: health.body.waitingOn } : {}),
        ...(typeof health.body.lastError === 'string' ? { lastError: health.body.lastError } : {}),
      }));
    const degraded = ready && degradedMembers.length > 0;
    const waitingOn = members
      .filter(({ health }) => !health.ready)
      .map(({ entry, health }) => {
        const memberWaiting = health.body.waitingOn;
        return {
          member: entry.member.name,
          ...(typeof health.body.phase === 'string' ? { phase: health.body.phase } : {}),
          ...(memberWaiting !== undefined ? { waitingOn: memberWaiting } : { reason: 'member-not-ready' }),
          ...(typeof health.body.lastError === 'string' ? { lastError: health.body.lastError } : {}),
        };
      });
    return {
      ready,
      body: {
        ready,
        ...(degraded ? { degraded: true, degradedMembers } : {}),
        group: options.group,
        stopping,
        ...(waitingOn.length > 0 ? { waitingOn } : {}),
        members: Object.fromEntries(members.map(({ entry, health }) =>
          [entry.member.name, { ...health.body, ready: health.ready, restarts: entry.restarts }])),
      },
    };
  };
  const server = createServer();
  respond(server, status);
  let finished!: () => void;
  const stopped = new Promise<void>(resolve => { finished = resolve; });
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await Promise.all(running.map(async entry => {
      if (entry.restartTimer) clearTimeout(entry.restartTimer);
      const worker = entry.worker;
      if (!worker) return;
      const exited = new Promise<void>(resolve => { worker.once('exit', () => resolve()); });
      worker.postMessage({ type: 'stop' });
      const timeout = new Promise<'timeout'>(resolve => { setTimeout(() => resolve('timeout'), stopTimeoutMs).unref(); });
      if (await Promise.race([exited, timeout]) === 'timeout') await worker.terminate();
    }));
    await new Promise<void>(resolve => { server.close(() => resolve()); });
    finished();
  };
  process.once('SIGTERM', () => { void stop(); });
  process.once('SIGINT', () => { void stop(); });
  for (const entry of running) start(entry);
  server.once('listening', () => startupPhase('listener-bound'));
  server.listen(Number(process.env.ARCHIMANCY_HEALTH_PORT ?? '8080'), '0.0.0.0');
  await stopped;
}
