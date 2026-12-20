import { type ChildProcess, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { isAbsolute, join, resolve } from 'node:path';
import {
  type ApplicationProcessActorRuntime,
  expandProcessTemplateValue,
  type ProcessActorEnsureRequest,
  ProcessActorRuntimeError,
  type ProcessExecRequest,
  type ProcessExecResult,
  type ProcessHandle,
  type ProcessPhase,
  type ProcessTemplate,
  sealProcessEndpoint,
  validateProcessActorIdentity,
} from './process-actor-runtime.js';

export interface LocalProcessActorRuntimeOptions {
  /** Directory that holds each actor's retained state. The caller owns it. */
  readonly root: string;
  /** Ambient variables passed through to every process. Default: PATH only. */
  readonly inheritEnvironment?: readonly string[];
  readonly terminationGraceMs?: number;
}

interface Running {
  readonly child: ChildProcess;
  readonly exited: Promise<void>;
  readonly ports: Readonly<Record<string, number>>;
  readonly password?: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly cwd: string;
  stopping: boolean;
}

interface ActorRecord {
  handle: ProcessHandle;
  phase: ProcessPhase;
  template: ProcessTemplate;
  running?: Running | undefined;
  readonly state: string;
  /** Serializes ensure, suspend and release for one key. */
  queue: Promise<unknown>;
}

const maximumExecOutput = 1_048_576;

/**
 * Plain local processes. NOT ISOLATED: the process runs as the current user
 * with full file-system and network access. For development only. Egress is not
 * enforced and only environment secret injection is available.
 */
export function createLocalProcessActorRuntime(options: LocalProcessActorRuntimeOptions): ApplicationProcessActorRuntime {
  if (!isAbsolute(options.root)) throw new ProcessActorRuntimeError('PROCESS_ACTOR_TEMPLATE_INVALID', 'Local process host root must be absolute.');
  const grace = options.terminationGraceMs ?? 5_000;
  const inherited = options.inheritEnvironment ?? ['PATH'];
  const records = new Map<string, ActorRecord>();
  let closed = false;
  const killAllOnExit = () => {
    for (const record of records.values()) killGroup(record.running?.child, 'SIGKILL');
  };
  process.once('exit', killAllOnExit);

  const serialized = <T>(record: ActorRecord, operation: () => Promise<T>): Promise<T> => {
    const next = record.queue.then(operation, operation);
    const prune = () => {
      // Keep a destroyed record addressable until every operation already
      // queued for its key has run. An ensure behind destroy can reuse it.
      if (record.queue === tail && record.phase === 'absent') records.delete(recordKey(record.handle.actor));
    };
    const tail = next.then(prune, prune);
    record.queue = tail;
    return next;
  };
  const current = (handle: ProcessHandle): ActorRecord => {
    const record = records.get(recordKey(handle.actor));
    if (!record || record.handle.actor.epoch !== handle.actor.epoch || record.handle.actor.fence !== handle.actor.fence) {
      throw new ProcessActorRuntimeError('PROCESS_ACTOR_HANDLE_STALE', `Handle for ${handle.actor.id}/${handle.actor.key} epoch ${handle.actor.epoch} is not current.`);
    }
    return record;
  };
  const running = (record: ActorRecord): Running => {
    if (record.phase !== 'running' || !record.running) {
      throw new ProcessActorRuntimeError('PROCESS_ACTOR_NOT_RUNNING', `${record.handle.actor.id}/${record.handle.actor.key} is ${record.phase}.`);
    }
    return record.running;
  };
  const stop = async (record: ActorRecord): Promise<void> => {
    const active = record.running;
    if (!active) return;
    active.stopping = true;
    await terminate(active, grace);
    if (record.running === active) record.running = undefined;
  };

  const runtime: ApplicationProcessActorRuntime = {
    provider: 'archimancy',
    kind: 'local-process',
    capabilities: Object.freeze({ isolation: 'none', snapshots: Object.freeze([]), egressEnforced: false, secretInjection: Object.freeze(['environment'] as const) }),

    async ensure(request) {
      if (closed) throw new ProcessActorRuntimeError('PROCESS_ACTOR_CLOSED', 'The local process host is closed.');
      validateProcessActorIdentity(request.actor);
      validateRequest(request);
      const key = recordKey(request.actor);
      let record = records.get(key);
      if (!record) {
        record = {
          handle: handleFor(request),
          phase: 'absent',
          template: request.template,
          state: join(options.root, createHash('sha256').update(key).digest('hex').slice(0, 24)),
          queue: Promise.resolve(),
        };
        records.set(key, record);
      }
      const target = record;
      return serialized(target, async () => {
        if (closed) throw new ProcessActorRuntimeError('PROCESS_ACTOR_CLOSED', 'The local process host is closed.');
        const existing = target.handle.actor;
        if (target.phase !== 'absent') {
          if (request.actor.epoch < existing.epoch) {
            throw new ProcessActorRuntimeError('PROCESS_ACTOR_EPOCH_STALE', `Epoch ${request.actor.epoch} is older than current epoch ${existing.epoch}.`);
          }
          if (request.actor.epoch === existing.epoch) {
            if (request.actor.fence !== existing.fence) {
              throw new ProcessActorRuntimeError('PROCESS_ACTOR_FENCE_CONFLICT', `Epoch ${existing.epoch} is held by another fence.`);
            }
            if (target.phase === 'running') return target.handle;
            throw new ProcessActorRuntimeError('PROCESS_ACTOR_EPOCH_LOST', `Epoch ${existing.epoch} is ${target.phase}; resume with a new epoch.`);
          }
          await stop(target);
        }
        target.handle = handleFor(request);
        target.template = request.template;
        target.phase = 'starting';
        try {
          target.running = await start(target, request, inherited);
        } catch (cause) {
          target.phase = 'lost';
          throw cause;
        }
        const started = target.running;
        void started.exited.then(() => {
          if (target.running === started && !started.stopping) {
            killGroup(started.child, 'SIGKILL');
            target.running = undefined;
            target.phase = 'lost';
          }
        });
        target.phase = 'running';
        return target.handle;
      });
    },

    async endpoint(handle, port) {
      const active = running(current(handle));
      const bound = active.ports[port];
      if (bound === undefined) throw new ProcessActorRuntimeError('PROCESS_ACTOR_PORT_UNKNOWN', `Template has no port ${JSON.stringify(port)}.`);
      return sealProcessEndpoint(`http://127.0.0.1:${bound}`, authorization(current(handle).template, port, active.password));
    },

    async exec(handle, request) {
      const active = running(current(handle));
      return execute(active, request);
    },

    async suspend(handle, fidelity) {
      const record = current(handle);
      if (fidelity !== 'none') {
        throw new ProcessActorRuntimeError('PROCESS_ACTOR_SNAPSHOT_UNSUPPORTED', `The local process host has no ${fidelity} snapshots.`);
      }
      await serialized(record, async () => {
        current(handle);
        await stop(record);
        record.phase = 'suspended';
      });
      return undefined;
    },

    async release(handle, disposition) {
      const record = records.get(recordKey(handle.actor));
      if (!record) return;
      await serialized(record, async () => {
        current(handle);
        if (record.phase === 'absent') return;
        await stop(record);
        if (disposition === 'destroy') {
          await rm(record.state, { recursive: true, force: true });
          record.phase = 'absent';
        } else {
          record.phase = 'suspended';
        }
      });
    },

    async observe(handle) {
      const record = records.get(recordKey(handle.actor));
      return record ? { phase: record.phase, epoch: record.handle.actor.epoch } : { phase: 'absent', epoch: 0 };
    },

    async close() {
      closed = true;
      process.removeListener('exit', killAllOnExit);
      await Promise.all([...records.values()].map(record => serialized(record, async () => {
        await stop(record);
        if (record.phase === 'running' || record.phase === 'starting') record.phase = 'suspended';
      })));
    },
  };
  return Object.freeze(runtime);
}

function validateRequest(request: ProcessActorEnsureRequest): void {
  if (request.egress.kind !== 'unenforced') {
    throw new ProcessActorRuntimeError('PROCESS_ACTOR_EGRESS_UNENFORCEABLE', 'The local process host cannot enforce an egress allow list; use a host with egress enforcement.');
  }
  if (request.restore) throw new ProcessActorRuntimeError('PROCESS_ACTOR_SNAPSHOT_UNSUPPORTED', 'The local process host cannot restore snapshots.');
  for (const secret of request.secrets ?? []) {
    if (secret.kind !== 'environment') {
      throw new ProcessActorRuntimeError('PROCESS_ACTOR_SECRET_UNSUPPORTED', 'The local process host supports environment secret injection only.');
    }
  }
  if (!/^[a-z][a-z0-9-]{0,62}$/u.test(request.template.name)) {
    throw new ProcessActorRuntimeError('PROCESS_ACTOR_TEMPLATE_INVALID', 'Template name must be a lowercase label.');
  }
}

function handleFor(request: ProcessActorEnsureRequest): ProcessHandle {
  return Object.freeze({
    apiVersion: 'archimancy.processHandle/v1alpha1',
    runtime: 'local-process',
    actor: Object.freeze({ ...request.actor }),
    template: request.template.name,
    startedAt: new Date().toISOString(),
  });
}

function recordKey(actor: { readonly id: string; readonly key: string }): string {
  return JSON.stringify([actor.id, actor.key]);
}

function authorization(template: ProcessTemplate, port: string, password: string | undefined): Record<string, string> {
  const authentication = template.ports?.[port]?.authentication;
  if (!authentication || !password) return {};
  return { authorization: `Basic ${Buffer.from(`${authentication.username}:${password}`).toString('base64')}` };
}

async function start(record: ActorRecord, request: ProcessActorEnsureRequest, inherited: readonly string[]): Promise<Running> {
  const { template } = request;
  const state = join(record.state, 'state');
  await mkdir(state, { recursive: true, mode: 0o700 });
  const portNames = Object.keys(template.ports ?? {});
  const ports = Object.fromEntries((await freePorts(portNames.length)).map((port, index) => [portNames[index], port]));
  const values = { state, ports };
  const expand = (value: string) => expandProcessTemplateValue(value, values);
  const environment: Record<string, string> = {};
  for (const name of inherited) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  for (const [name, value] of Object.entries(template.environment ?? {})) environment[name] = expand(value);
  const execEnvironment = Object.freeze({ ...environment });
  const authenticated = Object.values(template.ports ?? {}).find(port => port.authentication)?.authentication;
  const password = authenticated ? randomBytes(32).toString('base64url') : undefined;
  if (authenticated && password) environment[authenticated.passwordEnvironment] = password;
  const cwd = template.cwd ? resolve(expand(template.cwd)) : state;
  await mkdir(cwd, { recursive: true });
  const [command, ...args] = [expand(template.command[0]), ...template.command.slice(1).map(expand)] as const;
  const secretNames = (request.secrets ?? []).map(secret => secret.kind === 'environment' ? secret.name : '');
  // Secrets are opened only for the spawn call and enter only this child's environment.
  const { child, spawned, exited } = await openSecrets(request.secrets ?? [], secretNames, (secrets) => {
    const child = spawn(command, args, { cwd, env: { ...environment, ...secrets }, stdio: 'ignore', detached: true });
    const spawned = once(child, 'spawn').then(() => true, () => false);
    const exited = new Promise<void>((resolveExit) => {
      child.once('exit', () => resolveExit());
      child.once('error', () => resolveExit());
    });
    return { child, spawned, exited };
  });
  const active: Running = { child, exited, ports, ...(password ? { password } : {}), environment: execEnvironment, cwd, stopping: false };
  try {
    if (!await spawned) {
      throw new ProcessActorRuntimeError('PROCESS_ACTOR_START_FAILED', `${template.name} could not be spawned.`);
    }
    await waitForReadiness(template, active);
  } catch (cause) {
    active.stopping = true;
    await terminate(active, 1_000);
    throw cause;
  }
  return active;
}

async function openSecrets<T>(
  secrets: NonNullable<ProcessActorEnsureRequest['secrets']>,
  names: readonly string[],
  run: (values: Record<string, string>) => T,
): Promise<T> {
  const values: Record<string, string> = {};
  const open = async (index: number): Promise<T> => {
    const secret = secrets[index];
    if (!secret) return run(values);
    return secret.secret.use(async (value) => {
      values[names[index] ?? ''] = value;
      return open(index + 1);
    });
  };
  try { return await open(0); } finally { for (const name of Object.keys(values)) values[name] = ''; }
}

async function waitForReadiness(template: ProcessTemplate, active: Running): Promise<void> {
  const ready = Object.entries(template.ports ?? {}).filter(([, port]) => port.readiness);
  if (ready.length === 0) {
    if (active.child.exitCode !== null || active.child.signalCode !== null) {
      throw new ProcessActorRuntimeError('PROCESS_ACTOR_START_FAILED', `${template.name} exited during start.`);
    }
    return;
  }
  for (const [name, port] of ready) {
    const deadline = Date.now() + (port.readiness?.timeoutMs ?? 30_000);
    const headers = authorization(template, name, active.password);
    for (;;) {
      if (active.child.exitCode !== null || active.child.signalCode !== null) {
        throw new ProcessActorRuntimeError('PROCESS_ACTOR_START_FAILED', `${template.name} exited before port ${name} was ready.`);
      }
      const response = await fetch(`http://127.0.0.1:${active.ports[name]}${port.readiness?.path ?? '/'}`, { headers, redirect: 'error', signal: AbortSignal.timeout(2_000) })
        .catch(() => undefined);
      await response?.body?.cancel().catch(() => undefined);
      if (response?.ok) break;
      if (Date.now() > deadline) throw new ProcessActorRuntimeError('PROCESS_ACTOR_START_FAILED', `${template.name} port ${name} was not ready in time.`);
      await new Promise(resolveWait => setTimeout(resolveWait, 100));
    }
  }
}

async function execute(active: Running, request: ProcessExecRequest): Promise<ProcessExecResult> {
  if (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1) {
    throw new ProcessActorRuntimeError('PROCESS_ACTOR_TEMPLATE_INVALID', 'exec needs a positive timeoutMs.');
  }
  request.signal?.throwIfAborted();
  const cwd = request.cwd ? resolve(active.cwd, request.cwd) : active.cwd;
  const [command, ...args] = request.command;
  const child = spawn(command, args, { cwd, env: { ...active.environment }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk: Buffer) => { stdout = (stdout + chunk.toString('utf8')).slice(-maximumExecOutput); });
  child.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-maximumExecOutput); });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killGroup(child, 'SIGKILL'); }, request.timeoutMs);
  const abort = () => killGroup(child, 'SIGKILL');
  request.signal?.addEventListener('abort', abort, { once: true });
  try {
    const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolveExit, reject) => {
      child.once('error', reject);
      child.once('close', (exitCode, exitSignal) => resolveExit([exitCode, exitSignal]));
    });
    return Object.freeze({ exitCode: code, signal, timedOut, stdout, stderr });
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener('abort', abort);
    killGroup(child, 'SIGKILL');
  }
}

function killGroup(child: ChildProcess | undefined, signal: NodeJS.Signals): void {
  if (!child?.pid) return;
  try { process.kill(-child.pid, signal); } catch { /* the group already exited */ }
}

async function terminate(active: Running, graceMs: number): Promise<void> {
  const { child } = active;
  if (child.exitCode === null && child.signalCode === null) {
    killGroup(child, 'SIGTERM');
    const graceful = await Promise.race([active.exited.then(() => true), delay(graceMs).then(() => false)]);
    if (!graceful) {
      killGroup(child, 'SIGKILL');
      const forced = await Promise.race([active.exited.then(() => true), delay(5_000).then(() => false)]);
      if (!forced) throw new ProcessActorRuntimeError('PROCESS_ACTOR_NOT_RUNNING', 'Process did not exit after SIGKILL.');
    }
  }
  // Descendants that outlived the leader are part of this actor; remove them too.
  killGroup(child, 'SIGKILL');
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolveDelay => { const timer = setTimeout(resolveDelay, milliseconds); timer.unref(); });
}

async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(Array.from({ length: count }, async () => {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server;
  }));
  const ports = servers.map((server) => {
    const address = server.address();
    if (!address || typeof address === 'string') throw new ProcessActorRuntimeError('PROCESS_ACTOR_START_FAILED', 'Loopback port allocation failed.');
    return address.port;
  });
  await Promise.all(servers.map(server => new Promise<void>(resolveClose => server.close(() => resolveClose()))));
  return ports;
}
