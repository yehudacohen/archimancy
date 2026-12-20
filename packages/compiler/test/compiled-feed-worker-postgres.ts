// typecast-file-boundary: the discovered graph's nodes are narrowed by their kind discriminants.
// Test support: compile a fixture's feed (or HTTP server), start its generated worker over a disposable PostgreSQL
// container and drive it: a feed through the framework's feed client with a signed schedule admission, a route over
// HTTP. Callers own the opt-in gate.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplicationFeedRuntimeClient } from '../../archimancy/src/feed-runtime.js';
import { type ApplicationFeedNode, type ApplicationGraph, createApplicationAdmissionContextV1 } from '@archimancy/core';
import postgres from 'postgres';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { emitGeneratedApplicationReactive, type GeneratedApplicationReactiveArtifact } from '../src/application-reactive/index.js';
import { localApplicationFrameworkPostgresSchema } from '../src/local-framework-schema.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

/** The environment the worker's generated Deployment declares. */
export function workerEnvironment(worker: GeneratedApplicationReactiveArtifact): readonly { readonly name: string; readonly value?: unknown }[] {
  return worker.resources.filter(resource => resource.kind === 'Deployment').flatMap(resource => {
    const template = Reflect.get(resource.spec ?? {}, 'template');
    const containers = Reflect.get(Reflect.get(template ?? {}, 'spec') ?? {}, 'containers');
    // typecast: a generated Deployment's containers carry Kubernetes env entries.
    return Array.isArray(containers) ? containers.flatMap(container => (Reflect.get(container, 'env') ?? []) as { name: string; value?: unknown }[]) : [];
  });
}

export async function compileFeedWorker(entrypoint: string, root: string): Promise<{
  readonly graph: ApplicationGraph; readonly feed: ApplicationFeedNode; readonly worker: GeneratedApplicationReactiveArtifact;
}> {
  const { graph, workers } = await compileFeedWorkers(entrypoint, root);
  const [first] = workers;
  if (!first) throw new Error('The fixture feed was not discovered.');
  return { graph, ...first };
}

/** Every feed of the fixture with its generated worker, in graph order. */
export async function compileFeedWorkers(entrypoint: string, root: string): Promise<{
  readonly graph: ApplicationGraph;
  readonly workers: readonly { readonly feed: ApplicationFeedNode; readonly worker: GeneratedApplicationReactiveArtifact }[];
}> {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph } = discovered.value;
  const feeds = graph.nodes.filter((node): node is ApplicationFeedNode => node.kind === 'feed');
  if (feeds.length === 0) throw new Error('The fixture feed was not discovered.');
  const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint, executionTarget: 'local' });
  const workers = feeds.map((feed) => {
    const worker = artifacts.find(artifact => artifact.kind === 'feedWorker' && artifact.nodeId === feed.id);
    if (!worker) throw new Error(`No feed worker was generated for ${feed.id}.`);
    return { feed, worker };
  });
  return { graph, workers };
}

export interface CompiledFeedWorkerRun {
  /** The fixture's first feed and its client. */
  readonly feed: ApplicationFeedNode;
  readonly client: ReturnType<typeof createApplicationFeedRuntimeClient>;
  /** The client of each feed of the fixture, by feed definition id; each feed runs its own worker. */
  readonly clients: ReadonlyMap<string, ReturnType<typeof createApplicationFeedRuntimeClient>>;
  /** The database owner connection, for setup and assertions. */
  readonly sql: ReturnType<typeof postgres>;
  /** The database URL the workers use, for a test's own connections. */
  readonly databaseUrl: string;
  /** The workers' combined stdout and stderr so far. */
  output(): string;
}

/** A fresh PostgreSQL 17 container with the framework's schema and `setupSql` applied, removed after `body`. */
export async function withDisposablePostgres<T>(setupSql: string | undefined, body: (database: { readonly sql: ReturnType<typeof postgres>; readonly url: string }) => Promise<T>): Promise<T> {
  const name = `archimancy-compiled-worker-${randomUUID()}`;
  const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  let owner: ReturnType<typeof postgres> | undefined;
  try {
    docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_USER=archimancy', 'postgres:17-alpine']);
    const port = Number(docker(['inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name]));
    owner = postgres({ host: '127.0.0.1', port, username: 'archimancy', database: 'archimancy', max: 2, prepare: false, onnotice: () => {} });
    for (const deadline = Date.now() + 30_000; ;) {
      try { await owner.unsafe('SELECT 1'); break; }
      catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 200)); }
    }
    await owner.unsafe(localApplicationFrameworkPostgresSchema());
    if (setupSql) await owner.unsafe(setupSql);
    return await body({ sql: owner, url: `postgres://archimancy@127.0.0.1:${port}/archimancy` });
  } finally {
    await owner?.end({ timeout: 2 });
    try { docker(['rm', '-f', name]); } catch {}
  }
}

/** Spawns a generated worker and waits for its readiness endpoint; returns it with its output so far. */
async function startGeneratedWorker(sourcePath: string, listen: number, env: Readonly<Record<string, string>>) {
  const child = spawn(process.execPath, [sourcePath], { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '', ...env } });
  let output = '';
  child.stdout?.on('data', chunk => { output += String(chunk); });
  child.stderr?.on('data', chunk => { output += String(chunk); });
  for (const deadline = Date.now() + 30_000; ;) {
    const ready = await fetch(`http://127.0.0.1:${listen}/readyz`).then(response => response.ok, () => false);
    if (ready) break;
    if (Date.now() >= deadline || child.exitCode !== null) throw new Error(`The generated worker did not become ready:\n${output}`);
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return { child, output: () => output };
}

export interface CompiledHttpServerRun {
  /** Sends a JSON request to the generated server. */
  request(method: string, path: string, body: unknown, headers?: Readonly<Record<string, string>>): Promise<{ readonly status: number; readonly body: unknown }>;
  readonly sql: ReturnType<typeof postgres>;
  output(): string;
}

/** Runs `body` against the fixture's compiled HTTP server `server` on a fresh PostgreSQL 17 container. */
export async function withCompiledHttpServerOverPostgres<T>(options: {
  readonly entrypoint: string;
  readonly server: string;
  /** The server's database URL variables; each names the disposable database. */
  readonly databaseEnvironment: readonly string[];
  readonly setupSql?: string;
  readonly environment?: Readonly<Record<string, string>>;
}, body: (run: CompiledHttpServerRun) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-compiled-http-server-'));
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const discovered = await discoverApplicationGraphWithExports(options.entrypoint, 'composition', { profile: 'local' });
    if (!discovered.ok) throw new Error(discovered.error.message);
    const artifacts = await emitGeneratedApplicationHttpServers({ graph: discovered.value.graph, entrypoint: options.entrypoint, outDir: root, executionTarget: 'local' });
    const artifact = artifacts.find(candidate => candidate.name === options.server);
    if (!artifact) throw new Error(`No HTTP server ${options.server} was generated.`);
    return await withDisposablePostgres(options.setupSql, async ({ sql, url }) => {
      const listen = 20_000 + Math.floor(Math.random() * 20_000);
      const databases = Object.fromEntries(options.databaseEnvironment.map(name => [name, url]));
      const started = await startGeneratedWorker(artifact.sourcePath, listen, {
        ARCHIMANCY_HTTP_PORT: String(listen), ARCHIMANCY_HTTP_CONTEXT_SECRET: 'neutral-context-secret-of-at-least-32-bytes', ...databases, ...options.environment });
      child = started.child;
      return await body({ sql, output: started.output, async request(method, path, payload, headers = {}) {
        const response = await fetch(`http://127.0.0.1:${listen}${path}`, { method, headers: { 'content-type': 'application/json', ...headers },
          ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
        const text = await response.text();
        let parsed: unknown = text;
        try { parsed = JSON.parse(text); } catch {}
        return { status: response.status, body: parsed };
      } });
    });
  } finally {
    child?.kill('SIGTERM');
    await rm(root, { recursive: true, force: true });
  }
}

/** Runs `body` against the fixture's compiled feed workers on a fresh PostgreSQL 17 container, then removes it. */
export async function withCompiledFeedWorkerOverPostgres<T>(options: {
  readonly entrypoint: string;
  /** Application tables the workers write; the framework's own schema is always applied first. */
  readonly setupSql?: string;
  readonly environment?: Readonly<Record<string, string>>;
}, body: (run: CompiledFeedWorkerRun) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-compiled-feed-worker-'));
  const children: ReturnType<typeof spawn>[] = [];
  try {
    const { workers } = await compileFeedWorkers(options.entrypoint, root);
    return await withDisposablePostgres(options.setupSql, async ({ sql, url }) => {
      const internalSecret = 'neutral-internal-operation-secret-of-32-bytes';
      const outputs: (() => string)[] = [];
      const clients = new Map<string, ReturnType<typeof createApplicationFeedRuntimeClient>>();
      for (const { feed, worker } of workers) {
        const listen = 20_000 + Math.floor(Math.random() * 20_000);
        // A worker selects a profile variant only when its feed binds a provider runtime.
        const variant = workerEnvironment(worker).find(entry => entry.name === 'ARCHIMANCY_PROFILE_VARIANT')?.value;
        const started = await startGeneratedWorker(worker.sourcePath, listen, {
          PORT: String(listen), ...(typeof variant === 'string' ? { ARCHIMANCY_PROFILE_VARIANT: variant } : {}),
          ARCHIMANCY_FEED_DATABASE_URL: url,
          ARCHIMANCY_INTERNAL_OPERATION_SECRET: internalSecret, ARCHIMANCY_CONTEXT_SECRET: 'neutral-context-secret-of-at-least-32-bytes',
          ...options.environment });
        children.push(started.child);
        outputs.push(started.output);
        const admission = createApplicationAdmissionContextV1({
          admission: { principal: { id: 'principal:service:neutral-operator', kind: 'service',
            identity: { id: 'neutral-operator', kind: 'service', issuer: 'neutral', subject: 'neutral-operator' },
            authenticationMethod: 'neutral', audience: [`archimancy://feeds/${feed.definition.id}/poll`], trustedContextDigest: 'sha256:neutral-context',
            catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1', admittedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 600_000).toISOString() }, trustedContext: {} },
          operation: { id: `archimancy://feeds/${feed.definition.id}/poll`, transport: 'schedule' },
          correlationId: 'neutral-feed-poll',
        });
        clients.set(feed.definition.id, createApplicationFeedRuntimeClient({ feed: feed.definition.id, endpoint: () => `http://127.0.0.1:${listen}`,
          internalSecret: () => internalSecret, admission: () => admission }));
      }
      const [first] = workers;
      const client = first && clients.get(first.feed.definition.id);
      if (!first || !client) throw new Error('The fixture feed was not discovered.');
      return await body({ feed: first.feed, client, clients, sql, databaseUrl: url, output: () => outputs.map(output => output()).join('') });
    });
  } finally {
    for (const child of children) child.kill('SIGTERM');
    await rm(root, { recursive: true, force: true });
  }
}
