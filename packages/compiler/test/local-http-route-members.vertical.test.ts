// typecast-file-boundary: the test spawns the generated worker with an fd 3 pipe and reads its JSON-line replies.
// A typed HTTP route handler edit reaches a running Local worker in place, through the
// actual emitter, the Local worker host preload, the update channel and Biomancy's provider.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Duplex } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ApplicationGraph, ApplicationServerNode } from '@archimancy/core';
import { build } from 'esbuild';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers, localHttpServerMembers } from '../src/application-http/index.js';
import { withLocalQueryMemberEmission } from '../src/application-reactive/local-query-members.js';
import { localServerRouteMemberChanges } from '../src/local-worker-members.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { localRuntimeGraphEditIdentity } from '../src/pipeline/local-runtime-graph-edit.js';
import { localApplicationFrameworkPostgresSchema } from '../src/local-framework-schema.js';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const repository = fileURLToPath(new URL('../../../', import.meta.url));
let directory = '', baseline: ApplicationGraph, edited: ApplicationGraph;

async function discover(entrypoint: string) {
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  return discovered.value.graph;
}
const server = (graph: ApplicationGraph) => {
  const node = graph.nodes.find((candidate): candidate is ApplicationServerNode => candidate.kind === 'server');
  if (!node) throw new Error('Expected the fixture server');
  return node;
};
const member = (graph: ApplicationGraph, route: string) => {
  const found = localHttpServerMembers(graph, server(graph)).find(candidate => candidate.id.endsWith(`:${route}`));
  if (!found) throw new Error(`Expected a replaceable ${route} route`);
  return found;
};

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'archimancy-http-route-members-'));
  // The twin stands in for the same file after a save, so it keeps the baseline's file name.
  const [original, twin] = await Promise.all([discover(fixture('local-http-member-routes.ts')),
    discover(fixture('local-http-member-routes-edited.ts'))]);
  baseline = original;
  edited = JSON.parse(JSON.stringify(twin).replaceAll(JSON.stringify(fixture('local-http-member-routes-edited.ts')).slice(1, -1),
    JSON.stringify(fixture('local-http-member-routes.ts')).slice(1, -1)));
  // The worker host preload and Biomancy's provider, as a Local launch loads them.
  const tsconfig = join(repository, 'tsconfig.json');
  await Promise.all([
    build({ entryPoints: [join(repository, 'packages/deployment-alchemy/src/application-process-member-update-host.ts')],
      outfile: join(directory, 'host.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent', tsconfig }),
    build({ entryPoints: [join(repository, 'packages/biomancy/src/member-slot.ts')],
      outfile: join(directory, 'provider.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent', tsconfig }),
  ]);
}, 120_000);
afterAll(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

it('classifies a route body and same-module helper edit as callback bytes only', () => {
  const before = localRuntimeGraphEditIdentity(baseline), after = localRuntimeGraphEditIdentity(edited);
  expect(after.structure).toBe(before.structure);
  expect([...after.byNode].filter(([id, digest]) => before.byNode.get(id) !== digest).map(([id]) => id)).toEqual([server(edited).id]);
  const greet = member(baseline, 'greet'), next = member(edited, 'greet');
  expect(next.compatibilityId).toBe(greet.compatibilityId);
  expect(next.callback.digest).not.toBe(greet.callback.digest);
  expect(next.callback.bindingNames).toEqual(greet.callback.bindingNames);
  expect(member(edited, 'sibling').callback.digest).toBe(member(baseline, 'sibling').callback.digest);
  // The selective path delivers exactly the edited route; a reverse edit delivers it back.
  const members = (graph: ApplicationGraph) => localHttpServerMembers(graph, server(graph));
  expect(localServerRouteMemberChanges(server(baseline), server(edited), members(baseline), members(edited))?.map(row => row.id))
    .toEqual([greet.id]);
  expect(localServerRouteMemberChanges(server(edited), server(baseline), members(edited), members(baseline))?.map(row => row.callback.digest))
    .toEqual([greet.callback.digest]);
  expect(localServerRouteMemberChanges(server(baseline), server(baseline), members(baseline), members(baseline))).toEqual([]);
  // A route whose factory can no longer be offered in the same envelope replaces the process.
  expect(localServerRouteMemberChanges(server(baseline), server(edited), members(baseline),
    members(edited).map(row => row.id === greet.id ? { ...row, compatibilityId: 'sha256:' + '0'.repeat(64) } : row))).toBeUndefined();
});

function lines(stream: NodeJS.ReadableStream) {
  const queue: string[] = [], waiting: ((line: string) => void)[] = [];
  let buffered = '';
  stream.on('data', chunk => {
    buffered += String(chunk);
    for (let end = buffered.indexOf('\n'); end >= 0; end = buffered.indexOf('\n')) {
      const line = buffered.slice(0, end); buffered = buffered.slice(end + 1);
      const next = waiting.shift(); if (next) next(line); else queue.push(line);
    }
  });
  return () => new Promise<string>((resolve, reject) => {
    const line = queue.shift(); if (line !== undefined) { resolve(line); return; }
    const timer = setTimeout(() => reject(new Error('Timed out waiting for the worker reply')), 10_000);
    waiting.push(value => { clearTimeout(timer); resolve(value); });
  });
}

// The worker's startup opens its authority database. Opt-in: the test owns a
// temporary loopback-only PostgreSQL cluster from these binaries.
const postgresBinaries = process.env.ARCHIMANCY_E2E_POSTGRES_BIN;
async function temporaryPostgres(root: string) {
  if (!postgresBinaries) throw new Error('ARCHIMANCY_E2E_POSTGRES_BIN is required');
  const pg = (command: string, args: string[]) =>
    execFileSync(join(postgresBinaries, command), args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LC_ALL: 'C' } });
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  if (!address || typeof address === 'string') throw new Error('Missing PostgreSQL port');
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const data = join(root, 'postgres');
  pg('initdb', ['-D', data, '--username=postgres', '--auth=trust', '--no-locale', '--encoding=UTF8']);
  pg('pg_ctl', ['-D', data, '-l', join(root, 'postgres.log'), '-o', `-p ${address.port} -c listen_addresses=127.0.0.1 -c unix_socket_directories=''`, '-w', 'start']);
  // The framework's own tables, as the ordered migration owner installs them.
  const schema = join(root, 'framework.sql');
  await writeFile(schema, localApplicationFrameworkPostgresSchema());
  pg('psql', ['-X', '-h', '127.0.0.1', '-p', String(address.port), '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-f', schema]);
  return { url: `postgres://postgres@127.0.0.1:${address.port}/postgres`,
    stop: () => { pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']); } };
}

it.skipIf(!postgresBinaries)('swaps one route handler in the running worker, keeps its sibling and PID, and restores it', async () => {
  const database = await temporaryPostgres(directory);
  const out = join(directory, 'emitted');
  const [artifact] = await withLocalQueryMemberEmission(() =>
    emitGeneratedApplicationHttpServers({ graph: baseline, entrypoint: fixture('local-http-member-routes.ts'), outDir: out, executionTarget: 'local' }));
  if (!artifact) throw new Error('Expected the HTTP artifact');
  const generated = await readFile(join(dirname(artifact.sourcePath), 'http.generated.ts'), 'utf8');
  expect(generated).toContain('invokeApplicationMember(route.memberSlot');
  expect(artifact.container.executionFiles?.files.find(file => file.kind === 'entrypoint'))
    .toMatchObject({ path: 'http.mjs', digest: artifact.digest });

  const databaseEnvironment = Object.fromEntries([...generated.matchAll(/\b(ARCHIMANCY_[A-Z0-9_]*DATABASE[A-Z0-9_]*_URL)\b/gu)]
    .map(([, name]) => [name, database.url]));
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const address = reservation.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  await new Promise<void>((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()));
  const origin = `http://127.0.0.1:${address.port}`, secret = randomBytes(32).toString('hex');
  const host = pathToFileURL(join(directory, 'host.mjs'));
  host.searchParams.set('provider', pathToFileURL(join(directory, 'provider.mjs')).href);
  host.searchParams.set('export', 'localMemberSlotProvider');
  let output = '';
  const child: ChildProcess = spawn(process.execPath, ['--import', host.href, '--', artifact.sourcePath], {
    cwd: dirname(artifact.sourcePath), stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...databaseEnvironment, ARCHIMANCY_HTTP_PORT: String(address.port), ARCHIMANCY_INTERNAL_OPERATION_SECRET: secret,
      ARCHIMANCY_HTTP_CONTEXT_SECRET: secret } });
  child.stdout?.on('data', chunk => { output = (output + String(chunk)).slice(-16_000); });
  child.stderr?.on('data', chunk => { output = (output + String(chunk)).slice(-16_000); });
  try {
    const deadline = Date.now() + 20_000;
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`HTTP worker exited: ${output.replaceAll(secret, '[redacted]')}`);
      if (await fetch(`${origin}/readyz`).then(response => response.ok, () => false)) break;
      if (Date.now() > deadline) throw new Error(`HTTP worker never became ready: ${output.replaceAll(secret, '[redacted]')}`);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const post = async (path: string, body: object) => {
      const response = await fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-neutral-identity': 'reader', 'idempotency-key': randomUUID() }, body: JSON.stringify(body) });
      const text = await response.text();
      expect(`${response.status} ${text}`).toMatch(/^200 /u);
      return (JSON.parse(text) as { message: string }).message;
    };
    const pipe = child.stdio[3] as Duplex, replies = lines(pipe);
    let sequence = 0;
    const deliver = async (offered: ReturnType<typeof member>, expectedGeneration: number, expectedArtifactId: string) => {
      pipe.write(JSON.stringify({ version: 'archimancy.local-member-update/v1', sequence: ++sequence, pid: child.pid,
        memberId: offered.id, expectedGeneration, expectedArtifactId, compatibilityId: offered.compatibilityId,
        bindingNames: offered.callback.bindingNames, artifact: { digest: offered.callback.digest, module: offered.callback.module } }) + '\n');
      return JSON.parse(await replies()) as Record<string, unknown>;
    };
    expect(await post('/greet', { name: 'ada' })).toBe('hello ADA');
    const original = member(baseline, 'greet'), next = member(edited, 'greet');
    expect(await deliver(next, 1, original.callback.digest)).toMatchObject({ outcome: 'replaced', generation: 2, reason: '' });
    expect(await post('/greet', { name: 'ada' })).toBe('edited hello, ADA!');
    expect(await post('/sibling', {})).toBe('sibling');
    expect(await deliver(original, 2, next.callback.digest)).toMatchObject({ outcome: 'replaced', generation: 3 });
    expect(await post('/greet', { name: 'ada' })).toBe('hello ADA');
    expect(child.exitCode).toBeNull();
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
    database.stop();
  }
}, 120_000);
