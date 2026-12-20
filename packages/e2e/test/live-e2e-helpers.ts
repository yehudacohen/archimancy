// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import {
  type ChildProcessWithoutNullStreams,
  execFile,
  spawn,
} from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as kubernetes from '@kubernetes/client-node';
import { describe } from 'vitest';

const execFileAsync = promisify(execFile);

export function describeLive(name: string, factory: () => void): void {
  describeOptInE2e(name, 'ARCHIMANCY_E2E_LIVE', factory);
}

export function describeGeneratedArtifacts(name: string, factory: () => void): void {
  describeOptInE2e(name, 'ARCHIMANCY_E2E', factory);
}

function describeOptInE2e(name: string, envVar: string, factory: () => void): void {
  const enabled = process.env[envVar] === '1';
  const title = enabled ? name : `${name} (skipped; set ${envVar}=1${process.env.ARCHIMANCY_E2E_CONTEXT ? '' : ' and ARCHIMANCY_E2E_CONTEXT for context pinning'} to run)`;
  (enabled ? describe : describe.skip)(title, factory);
}

export async function assertExpectedKubectlContext(): Promise<void> {
  const expectedContext = process.env.ARCHIMANCY_E2E_CONTEXT;
  const context = await kubectl(['config', 'current-context']);
  if (expectedContext && context.stdout.trim() !== expectedContext) {
    throw new Error(`Expected kubectl context ${expectedContext}, got ${context.stdout.trim()}.`);
  }
}

export interface LiveNamespaceLease {
  readonly name: string;
  acquire(): Promise<void>;
  ownership(): LiveNamespaceOwnershipReceipt | undefined;
  pods(labelSelector: string): Promise<readonly LiveNamespacedPod[]>;
  deletePod(pod: Pick<LiveNamespacedPod, 'name' | 'uid'>): Promise<LivePodDeletionReceipt>;
  release(): Promise<LiveNamespaceReleaseReceipt>;
}

export interface LiveNamespacedPod {
  readonly name: string;
  readonly uid: string;
  readonly ready: boolean;
  readonly terminating: boolean;
}

export type LivePodDeletionReceipt =
  | { readonly status: 'alreadyAbsent' | 'deleted'; readonly name: string; readonly uid: string }
  | { readonly status: 'replacementObserved'; readonly name: string; readonly uid: string; readonly replacementUid: string };

export interface LivePortForwardCustody {
  readonly pid: number;
  readonly localPort?: number;
  readonly remotePort: number;
}

export interface LiveOwnedPortForward {
  readonly endpoint: string;
  readonly custody: LivePortForwardCustody;
  running(): boolean;
  close(): Promise<void>;
}

export class LivePortForwardStartupError extends Error {
  readonly custody: LivePortForwardCustody;
  readonly cleanup: 'deleted' | 'failed';

  constructor(
    message: string,
    forward: Omit<LiveOwnedPortForward, 'endpoint'>,
    cleanup: 'deleted' | 'failed',
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
    this.custody = forward.custody;
    this.cleanup = cleanup;
  }
}

interface LivePortForwardEffects {
  readonly spawnProcess?: () => ChildProcessWithoutNullStreams;
  readonly startupTimeoutMs?: number;
}

/**
 * Starts a port-forward while retaining PID custody before waiting for output.
 * Any startup rejection first terminates and observes the exact child, then
 * returns its real PID and cleanup disposition through a typed error.
 */
export async function startOwnedPortForward(
  namespace: string,
  resource: string,
  remotePort: number,
  effects: LivePortForwardEffects = {},
): Promise<LiveOwnedPortForward> {
  const child = effects.spawnProcess?.() ?? spawn(
    'kubectl',
    ['port-forward', '--namespace', namespace, resource, `0:${remotePort}`],
    { cwd: process.cwd(), env: process.env },
  );
  const pid = child.pid;
  if (!pid || !Number.isSafeInteger(pid) || pid < 1) {
    child.kill('SIGKILL');
    throw new Error('kubectl port-forward did not expose a process ID.');
  }
  let localPort: number | undefined;
  const custody = (): LivePortForwardCustody => ({
    pid,
    ...(localPort === undefined ? {} : { localPort }),
    remotePort,
  });
  const owned = {
    get custody() { return custody(); },
    running: () => child.exitCode === null && child.signalCode === null,
    close: () => closeOwnedChildProcess(child),
  };
  let output = '';
  try {
    const endpoint = await new Promise<string>((resolve, reject) => {
      const finish = (result: { readonly endpoint: string } | { readonly error: Error }) => {
        clearTimeout(timeout);
        child.stdout.off('data', onData);
        child.stderr.off('data', onData);
        child.off('error', onError);
        child.off('exit', onExit);
        if ('endpoint' in result) resolve(result.endpoint);
        else reject(result.error);
      };
      const onData = (chunk: Buffer) => {
        output = `${output}${chunk.toString()}`.slice(-16_384);
        const match = output.match(new RegExp(`Forwarding from 127\\.0\\.0\\.1:(\\d+) -> ${remotePort}`));
        if (match?.[1]) finish({ endpoint: `http://127.0.0.1:${match[1]}` });
      };
      const onError = (error: Error) => finish({ error });
      const onExit = (code: number | null) => finish({
        error: new Error(`kubectl port-forward exited with code ${code}.\n${output}`),
      });
      const timeout = setTimeout(() => finish({
        error: new Error(`Timed out starting kubectl port-forward.\n${output}`),
      }), effects.startupTimeoutMs ?? 30_000);
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('error', onError);
      child.once('exit', onExit);
    });
    localPort = Number(new URL(endpoint).port);
    if (!Number.isSafeInteger(localPort) || localPort < 1 || localPort > 65_535) {
      throw new Error(`kubectl port-forward exposed an invalid local port ${localPort}.`);
    }
    return { endpoint, ...owned };
  } catch (cause) {
    let cleanup: 'deleted' | 'failed' = 'deleted';
    try {
      await owned.close();
      if (owned.running()) cleanup = 'failed';
    } catch {
      cleanup = 'failed';
    }
    throw new LivePortForwardStartupError(
      cause instanceof Error ? cause.message : 'kubectl port-forward startup failed.',
      owned,
      cleanup,
      { cause },
    );
  }
}

async function closeOwnedChildProcess(child: ChildProcessWithoutNullStreams): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  if (await waitForChildProcessExit(child, 5_000)) return;
  child.kill('SIGKILL');
  if (!await waitForChildProcessExit(child, 5_000)) {
    throw new Error(`Owned process ${child.pid ?? 'unknown'} did not terminate.`);
  }
}

async function waitForChildProcessExit(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timeout);
      resolve(true);
    };
    const timeout = setTimeout(() => {
      child.off('exit', onExit);
      resolve(child.exitCode !== null || child.signalCode !== null);
    }, timeoutMs);
    child.once('exit', onExit);
  });
}

export interface LiveNamespaceOwnershipReceipt {
  readonly name: string;
  readonly uid: string;
  readonly admittedClientIdentity: string;
}

export type LiveNamespaceReleaseReceipt =
  | { readonly status: 'notOwned'; readonly name: string }
  | ({ readonly status: 'alreadyAbsent' | 'deleted' } & LiveNamespaceOwnershipReceipt)
  | ({ readonly status: 'replacementObserved'; readonly replacementUid: string } & LiveNamespaceOwnershipReceipt);

interface LiveNamespaceClient {
  readonly identity: string;
  create(name: string): Promise<{ readonly uid: string }>;
  read(name: string): Promise<{ readonly uid: string } | undefined>;
  delete(name: string, uid: string): Promise<void>;
  listPods?(namespace: string, labelSelector: string): Promise<readonly LiveNamespacedPod[]>;
  readPod?(namespace: string, name: string): Promise<LiveNamespacedPod | undefined>;
  deletePod?(namespace: string, name: string, uid: string): Promise<void>;
}

interface LiveNamespaceLeaseEffects {
  readonly admitClient: () => Promise<LiveNamespaceClient>;
  readonly sleep?: (milliseconds: number) => Promise<void>;
}

/**
 * Owns one disposable live-test Namespace only after context admission and a
 * successful create. The receipt retains the admitted API client and created
 * UID, so context drift or a same-named replacement cannot redirect cleanup.
 * Vitest still executes afterAll when beforeAll rejects; without an ownership
 * receipt that path performs no provider operation.
 */
export function createLiveNamespaceLease(
  name: string,
  effects: LiveNamespaceLeaseEffects = {
    admitClient: admitLiveNamespaceClient,
  },
): LiveNamespaceLease {
  let ownership: {
    readonly client: LiveNamespaceClient;
    readonly uid: string;
  } | undefined;
  const lease: LiveNamespaceLease = Object.freeze({
    name,
    async acquire() {
      if (ownership) throw new Error(`Live Namespace ${name} is already owned by this fixture.`);
      const client = await effects.admitClient();
      const created = await client.create(name);
      ownership = { client, uid: requiredKubernetesUid(created.uid, name) };
    },
    ownership() {
      return ownershipReceipt(name, ownership);
    },
    async pods(labelSelector: string) {
      const current = await requireOwnedNamespace(name, ownership);
      if (!current.client.listPods) throw new Error(`Live Namespace ${name} client cannot list Pods.`);
      return current.client.listPods(name, nonEmpty(labelSelector, 'Pod label selector'));
    },
    async deletePod(
      pod: Pick<LiveNamespacedPod, 'name' | 'uid'>,
    ): Promise<LivePodDeletionReceipt> {
      const current = await requireOwnedNamespace(name, ownership);
      if (!current.client.readPod || !current.client.deletePod) {
        throw new Error(`Live Namespace ${name} client cannot delete Pods.`);
      }
      const podName = nonEmpty(pod.name, 'Pod name');
      const podUid = nonEmpty(pod.uid, 'Pod UID');
      const live = await current.client.readPod(name, podName);
      if (!live) return { status: 'alreadyAbsent', name: podName, uid: podUid };
      if (live.uid !== podUid) {
        return {
          status: 'replacementObserved',
          name: podName,
          uid: podUid,
          replacementUid: live.uid,
        };
      }
      await assertOwnedNamespace(name, current);
      await current.client.deletePod(name, podName, podUid);
      const startedAt = Date.now();
      while (Date.now() - startedAt < 60_000) {
        await assertOwnedNamespace(name, current);
        const remaining = await current.client.readPod(name, podName);
        if (!remaining) return { status: 'deleted', name: podName, uid: podUid };
        if (remaining.uid !== podUid) {
          return {
            status: 'replacementObserved',
            name: podName,
            uid: podUid,
            replacementUid: remaining.uid,
          };
        }
        await (effects.sleep ?? sleep)(500);
      }
      throw new Error(`Timed out waiting for owned Pod ${name}/${podName} UID ${podUid} to be deleted.`);
    },
    async release(): Promise<LiveNamespaceReleaseReceipt> {
      if (!ownership) return { status: 'notOwned', name };
      const { client, uid } = ownership;
      const current = await client.read(name);
      if (!current) {
        ownership = undefined;
        return {
          status: 'alreadyAbsent',
          name,
          uid,
          admittedClientIdentity: client.identity,
        };
      }
      if (current.uid !== uid) {
        ownership = undefined;
        return {
          status: 'replacementObserved',
          name,
          uid,
          admittedClientIdentity: client.identity,
          replacementUid: current.uid,
        };
      }
      await client.delete(name, uid);
      const startedAt = Date.now();
      while (Date.now() - startedAt < 120_000) {
        const remaining = await client.read(name);
        if (!remaining) {
          ownership = undefined;
          return {
            status: 'deleted',
            name,
            uid,
            admittedClientIdentity: client.identity,
          };
        }
        if (remaining.uid !== uid) {
          ownership = undefined;
          return {
            status: 'replacementObserved',
            name,
            uid,
            admittedClientIdentity: client.identity,
            replacementUid: remaining.uid,
          };
        }
        await (effects.sleep ?? sleep)(2_000);
      }
      throw new Error(
        `Timed out waiting for owned Namespace ${name} UID ${uid} to be deleted through admitted client ${client.identity}.`,
      );
    },
  });
  return lease;
}

function ownershipReceipt(
  name: string,
  ownership: { readonly client: LiveNamespaceClient; readonly uid: string } | undefined,
): LiveNamespaceOwnershipReceipt | undefined {
  return ownership
    ? {
        name,
        uid: ownership.uid,
        admittedClientIdentity: ownership.client.identity,
      }
    : undefined;
}

async function admitLiveNamespaceClient(): Promise<LiveNamespaceClient> {
  const expectedContext = process.env.ARCHIMANCY_E2E_CONTEXT;
  const kubeConfig = new kubernetes.KubeConfig();
  kubeConfig.loadFromDefault();
  const actualContext = kubeConfig.getCurrentContext();
  if (expectedContext && actualContext !== expectedContext) {
    throw new Error(`Expected kubectl context ${expectedContext}, got ${actualContext}.`);
  }
  const cluster = kubeConfig.getCurrentCluster();
  if (!cluster?.server) throw new Error(`Kubernetes context ${actualContext} has no cluster server.`);
  const core = kubeConfig.makeApiClient(kubernetes.CoreV1Api);
  const identity = `${actualContext}\0${cluster.server}`;
  return Object.freeze({
    identity,
    async create(name: string) {
      const created = await core.createNamespace({
        body: {
          apiVersion: 'v1',
          kind: 'Namespace',
          metadata: { name },
        },
        fieldManager: 'archimancy-e2e',
        fieldValidation: 'Strict',
      });
      return { uid: requiredKubernetesUid(created.metadata?.uid, name) };
    },
    async read(name: string) {
      try {
        const current = await core.readNamespace({ name });
        return { uid: requiredKubernetesUid(current.metadata?.uid, name) };
      } catch (cause) {
        if (kubernetesStatusCode(cause) === 404) return undefined;
        throw cause;
      }
    },
    async delete(name: string, uid: string) {
      try {
        await core.deleteNamespace({
          name,
          propagationPolicy: 'Background',
          body: {
            apiVersion: 'v1',
            kind: 'DeleteOptions',
            preconditions: { uid },
            propagationPolicy: 'Background',
          },
        });
      } catch (cause) {
        if (kubernetesStatusCode(cause) === 404) return;
        throw cause;
      }
    },
    async listPods(namespace: string, labelSelector: string) {
      const listed = await core.listNamespacedPod({ namespace, labelSelector });
      return listed.items.map((pod) => livePod(pod, namespace));
    },
    async readPod(namespace: string, name: string) {
      try {
        return livePod(await core.readNamespacedPod({ namespace, name }), namespace);
      } catch (cause) {
        if (kubernetesStatusCode(cause) === 404) return undefined;
        throw cause;
      }
    },
    async deletePod(namespace: string, name: string, uid: string) {
      try {
        await core.deleteNamespacedPod({
          namespace,
          name,
          propagationPolicy: 'Background',
          body: {
            apiVersion: 'v1',
            kind: 'DeleteOptions',
            preconditions: { uid },
            propagationPolicy: 'Background',
          },
        });
      } catch (cause) {
        if (kubernetesStatusCode(cause) === 404) return;
        throw cause;
      }
    },
  });
}

async function requireOwnedNamespace(
  name: string,
  ownership: { readonly client: LiveNamespaceClient; readonly uid: string } | undefined,
): Promise<{ readonly client: LiveNamespaceClient; readonly uid: string }> {
  if (!ownership) throw new Error(`Live Namespace ${name} is not owned by this fixture.`);
  await assertOwnedNamespace(name, ownership);
  return ownership;
}

async function assertOwnedNamespace(
  name: string,
  ownership: { readonly client: LiveNamespaceClient; readonly uid: string },
): Promise<void> {
  const current = await ownership.client.read(name);
  if (!current) throw new Error(`Owned Namespace ${name} UID ${ownership.uid} is absent.`);
  if (current.uid !== ownership.uid) {
    throw new Error(
      `Owned Namespace ${name} UID ${ownership.uid} was replaced by UID ${current.uid}; refusing child-resource access.`,
    );
  }
}

function livePod(pod: kubernetes.V1Pod, namespace: string): LiveNamespacedPod {
  const name = nonEmpty(pod.metadata?.name, `Pod name in Namespace ${namespace}`);
  const uid = nonEmpty(pod.metadata?.uid, `Pod ${namespace}/${name} UID`);
  return {
    name,
    uid,
    ready: pod.status?.conditions?.some((condition) =>
      condition.type === 'Ready' && condition.status === 'True') ?? false,
    terminating: pod.metadata?.deletionTimestamp !== undefined,
  };
}

function nonEmpty(value: string | undefined, label: string): string {
  const normalized = value?.trim();
  if (!normalized) throw new Error(`${label} is required.`);
  return normalized;
}

function requiredKubernetesUid(value: string | undefined, name: string): string {
  if (!value?.trim()) throw new Error(`Kubernetes Namespace ${name} has no UID.`);
  return value.trim();
}

function kubernetesStatusCode(cause: unknown): number | undefined {
  if (!cause || typeof cause !== 'object') return undefined;
  try {
    const direct = Reflect.get(cause, 'statusCode') ?? Reflect.get(cause, 'code');
    if (typeof direct === 'number') return direct;
    const response = Reflect.get(cause, 'response');
    if (response && typeof response === 'object') {
      const nested = Reflect.get(response, 'statusCode') ?? Reflect.get(response, 'status');
      if (typeof nested === 'number') return nested;
    }
    const body = Reflect.get(cause, 'body');
    if (body && typeof body === 'object' && typeof Reflect.get(body, 'code') === 'number') {
      return Reflect.get(body, 'code') as number;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Extracts only the bounded, structured Job-controller diagnostic contract. */
export function applicationJobControllerDiagnostics(logs: string): readonly string[] {
  const diagnostics: string[] = [];
  for (const line of logs.split('\n')) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    if (Reflect.get(value, 'event') !== 'archimancy.jobController.requestFailed') continue;
    const code = Reflect.get(value, 'code');
    const causeName = Reflect.get(value, 'causeName');
    const causeCode = Reflect.get(value, 'causeCode');
    if (typeof code !== 'string' || !/^(?:[a-z][a-z0-9_]{0,127}|[A-Z][A-Z0-9_]{1,127})$/u.test(code)) continue;
    if (typeof causeName !== 'string' || !/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/u.test(causeName)) continue;
    if (causeCode !== undefined
      && !(typeof causeCode === 'number' && Number.isSafeInteger(causeCode))
      && !(typeof causeCode === 'string' && /^(?:[A-Z][A-Z0-9_]{1,127}|[0-9A-Z]{5})$/u.test(causeCode))) continue;
    diagnostics.push(JSON.stringify({
      event: 'archimancy.jobController.requestFailed',
      code,
      causeName,
      ...(causeCode === undefined ? {} : { causeCode }),
    }));
  }
  return diagnostics;
}

export async function generatedManifestPaths(directory: string): Promise<readonly string[]> {
  const yamlNames = (await readdir(directory)).filter((name) => name.endsWith('.yaml') || name.endsWith('.yml')).sort();
  if (yamlNames.length === 0) {
    throw new Error(`Generated manifest directory contains no YAML files: ${directory}.`);
  }
  return yamlNames.map((name) => join(directory, name));
}

export async function kubectl(args: readonly string[]): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return exec('kubectl', args, process.cwd());
}

export async function waitForKubernetesResourceDeleted(
  resource: string,
  timeout: number,
): Promise<void> {
  const started = Date.now();
  let last = '';
  while (Date.now() - started < timeout) {
    const result = await kubectl(['get', resource, '--ignore-not-found=true', '--output=name']);
    last = result.stdout.trim();
    if (last === '') return;
    await sleep(2_000);
  }
  throw new Error(`Timed out waiting for ${resource} to be deleted. Last value: ${last}`);
}

export async function docker(args: readonly string[], cwd: string): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return exec('docker', args, cwd);
}

export async function exec(command: string, args: readonly string[], cwd: string): Promise<{ readonly stdout: string; readonly stderr: string }> {
  try {
    return await execFileAsync(command, args, { cwd, env: process.env, maxBuffer: 50 * 1024 * 1024 });
  } catch (error) {
    if (error instanceof Error) {
      throw new Error(`${command} ${args.join(' ')} failed: ${error.message}`);
    }
    throw new Error(`${command} ${args.join(' ')} failed.`);
  }
}

export function formatSettledOutput(result: PromiseSettledResult<{ readonly stdout: string; readonly stderr: string }>): string {
  if (result.status === 'fulfilled') {
    return `${result.value.stdout}\n${result.value.stderr}`.trim();
  }
  return result.reason instanceof Error ? result.reason.message : String(result.reason);
}

export function logsIncludesOperationKind(logs: string, kind: string): boolean {
  return logs.includes(`kind: "${kind}"`) || logs.includes(`kind: \\"${kind}\\"`) || logs.includes(`"kind":"${kind}"`) || logs.includes(`\\"kind\\":\\"${kind}\\"`);
}

export function logsIncludeJsonField(logs: string, field: string, value: string): boolean {
  return logs.includes(`${field}: "${value}"`)
    || logs.includes(`${field}: \\"${value}\\"`)
    || logs.includes(`"${field}":"${value}"`)
    || logs.includes(`\\"${field}\\":\\"${value}\\"`);
}

export async function sleep(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}
