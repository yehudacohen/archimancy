// Opt-in real Local run of a model command carried by EventLog.rivet(...). Run it under the heavy claim:
//   ARCHIMANCY_LOCAL_NATIVE_RIVET_EVENT_LOG_LIVE=1 node scripts/run-vitest-files.mjs \
//     packages/server/test/local-native-rivet-event-log.e2e.test.ts -- --config vitest.e2e.config.ts
// ARCHIMANCY_LOCAL_NATIVE_RIVET_EVENT_LOG_LIVE=admit stops after admission (no containers start).
// A neutral app on one database whose event log is Rivet streams on the engine of its owned ActorRuntime.rivet():
// an anonymous submission through the real generated gateway is published to the stream, consumed by the
// command processor from the Rivet events pool and settled; a replay returns the retained result. No JetStream
// server runs. The test removes its containers, volumes and roots.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

const exec = promisify(execFile);
const mode = process.env.ARCHIMANCY_LOCAL_NATIVE_RIVET_EVENT_LOG_LIVE;
const context = 'orbstack';
const docker = async (args: readonly string[], input?: string) => {
  const child = exec('docker', ['--context', context, ...args], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  if (input !== undefined) { child.child.stdin?.end(input); }
  return (await child).stdout.trim();
};

async function freePorts(count: number): Promise<number[]> {
  const listeners = Array.from({ length: count }, () => createServer());
  try {
    return await Promise.all(listeners.map(listener => new Promise<number>((accept, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', () => {
        const address = listener.address();
        if (!address || typeof address === 'string') reject(new Error('Fixture port unavailable'));
        else accept(address.port);
      });
    })));
  } finally {
    await Promise.all(listeners.map(listener => new Promise<void>(accept => listener.close(() => accept()))));
  }
}

async function authorApplication(input: { readonly application: string; readonly image: string; readonly postgresPort: number;
  readonly hostPort: number; readonly gatewayPort: number; readonly container: string; readonly volume: string; readonly sourceRoot: string;
  readonly includeActorAndOutboxConsumer?: boolean }) {
  const legacy = await readFile(resolve('packages/server/test/fixtures/local-native-http-application.ts'), 'utf8');
  const identity = legacy.slice(legacy.indexOf('const authenticate ='), legacy.indexOf('const database ='));
  const migrations = join(input.sourceRoot, 'notes-migrations');
  await mkdir(join(migrations, 'meta'), { recursive: true });
  await mkdir(join(input.sourceRoot, 'node_modules', '@archimancy'), { recursive: true });
  await symlink(resolve('packages/runtime-rivet'), join(input.sourceRoot, 'node_modules', '@archimancy', 'runtime-rivet'));
  await writeFile(join(input.sourceRoot, 'package.json'), JSON.stringify({
    name: input.application, private: true, type: 'module',
    dependencies: { '@archimancy/archimancy': '0.1.0', '@archimancy/runtime-rivet': '0.1.0' },
  }));
  await writeFile(join(migrations, '0000_notes.sql'), [
    'CREATE TABLE rivet_notes (id text PRIMARY KEY, body text NOT NULL);',
    'CREATE TABLE rivet_note_journal (id text PRIMARY KEY, note_id text NOT NULL);',
    'CREATE TABLE rivet_note_summaries (id text PRIMARY KEY, note_count integer NOT NULL, last_note_id text NOT NULL);', ''].join('\n'));
  await writeFile(join(migrations, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql',
    entries: [{ idx: 0, version: '7', when: 1700000000000, tag: '0000_notes', breakpoints: true }] }));
  const actorImport = input.includeActorAndOutboxConsumer ? 'actor, ' : '';
  const actorPool = input.includeActorAndOutboxConsumer ? "{ pool: 'actors' }" : '';
  const actorAndConsumer = input.includeActorAndOutboxConsumer ? `
const NoteCounter = application.actor('note-counter.v1', {
  key: type('string'),
  state: type({ count: 'number.integer >= 0', lastNoteId: 'string' }),
  protocol: {
    record: actor.command({ input: type({ noteId: 'string' }), output: type({ count: 'number.integer >= 0', lastNoteId: 'string' }) }),
    read: actor.command({ input: type({}), output: type({ count: 'number.integer >= 0', lastNoteId: 'string' }) }),
  },
});
NoteCounter.read.public();
NoteCounter.record.public();
NoteSummary.create.public();
NoteCounter.on.initialize(() => ({ count: 0, lastNoteId: '' }));
NoteCounter.on.record(async (turn, payload) => {
  const current = await turn.state();
  const next = { count: current.count + 1, lastNoteId: payload.noteId };
  await turn.setState(next);
  return next;
});
NoteCounter.on.read(async (turn) => turn.state());
Note.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function countCreatedNote(event) {
  await NoteCounter.record('global', { noteId: event.value.id });
  const state = await NoteCounter.read('global', {});
  await NoteSummary.create({ id: \`summary-\${event.value.id}\`, noteCount: state.count, lastNoteId: state.lastNoteId });
});
` : '';
  return `import { ${actorImport}ActorRuntime, app, ApplicationHost, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { integer, pgTable, text } from 'drizzle-orm/pg-core';

const application = app(${JSON.stringify(input.application)});
${identity.replaceAll('native-http-application', input.application)}
const database = Database.postgres.local({ context: ${JSON.stringify(context)}, image: ${JSON.stringify(input.image)},
  physical: { port: ${input.postgresPort}, containerName: ${JSON.stringify(input.container)}, volumeName: ${JSON.stringify(input.volume)} } });
const provider = application.provide(TransactionalDatabase, database);
// The application owns one Rivet engine; its event-log streams join it in their own node pool.
const actors = ActorRuntime.rivet(${actorPool});
const events = EventLog.rivet({ actorRuntime: actors, stream: 'NOTES' });
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, database);
  profile.provide(IdentityProvider, identity);
  profile.provide(ActorRuntime, actors);
  profile.provide(EventLog, events);
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'notes-host', port: ${input.hostPort} }));
});
const notes = pgTable('rivet_notes', { id: text('id').primaryKey(), body: text('body').notNull() });
const journal = pgTable('rivet_note_journal', { id: text('id').primaryKey(), noteId: text('note_id').notNull() });
const summaries = pgTable('rivet_note_summaries', { id: text('id').primaryKey(), noteCount: integer('note_count').notNull(), lastNoteId: text('last_note_id').notNull() });
const relational = application.database.bind('notes', { provider, schema: { notes, journal, summaries }, migrations: { path: './notes-migrations' } });
export const Note = application.model(notes, { name: 'RivetNote', database: relational });
const NoteJournal = application.model(journal, { name: 'RivetNoteJournal', database: relational });
const NoteSummary = application.model(summaries, { name: 'RivetNoteSummary', database: relational });
const PublicNotes = application.query('rivet.notes.v1', {
  input: type({}), output: Note.schema.select.array(), database: relational, reads: [Note],
  authorize: () => true, run: async ({ context }) => context.database(relational).select().from(Note),
}).public({ anonymous: true });
Note.create.beforeCommit({ processor: { group: 'rivet-notes' }, transaction: { models: [NoteJournal] } },
  async function recordNote(record, _input, context) {
    const journalRows = context.models.RivetNoteJournal;
    if (!journalRows) throw new Error('note-journal-missing');
    await journalRows.create({ id: \`journal-\${record.value.id}\`, spec: { id: \`journal-\${record.value.id}\`, noteId: record.value.id } });
  });
Note.create.public({ anonymous: true });${actorAndConsumer}
application.gateway('public', { visibility: 'public', queries: [PublicNotes], commands: [Note.create],
  authorizeCommand: () => false, basePath: '/__archimancy/v1/queries', deployment: {
  namespace: 'notes-system', cursorSecret: { name: 'notes-cursors', key: 'key' }, port: ${input.gatewayPort},
} });
export const composition = application.composition;
`;
}

it.skipIf(mode !== '1' && mode !== 'admit')('carries a model command through EventLog.rivet on the owned Local engine', async () => {
  const digests: unknown = JSON.parse(await docker(['image', 'inspect', 'postgres:17-alpine', '--format', '{{json .RepoDigests}}']));
  const digest = Array.isArray(digests) ? digests.find((value): value is string => typeof value === 'string' && /postgres@sha256:[a-f0-9]{64}$/u.test(value)) : undefined;
  if (!digest) throw new Error('The selected Docker context needs the postgres:17-alpine image');
  const suffix = randomUUID().slice(0, 12);
  const application = `native-rivet-${suffix}`, container = `archimancy-rivet-notes-${suffix}`, volume = `${container}-data`;
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-rivet-event-log-live-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.rivet-event-log-live-'));
  // typecast: freePorts(3) resolves exactly three ports.
  const [postgresPort, hostPort, gatewayPort] = await freePorts(3) as [number, number, number];
  const entrypoint = join(sourceRoot, 'app.ts');
  await writeFile(entrypoint, await authorApplication({ application, image: digest.includes('/') ? digest : `docker.io/library/${digest}`,
    postgresPort, hostPort, gatewayPort, container, volume, sourceRoot }), { flag: 'wx', mode: 0o600 });
  const configuration: Parameters<typeof openApiLocalNativeOperationController>[0] = {
    operationId: 'development', application, entrypoint, compositionName: 'composition', profile: 'local',
    stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'),
    configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy-state.json')], apiOwner: `fixture:${application}` };
  console.info(JSON.stringify({ fixture: 'local-native-rivet-event-log', root, sourceRoot, container, volume }));
  const engines = new Map<string, string>();
  const failures: unknown[] = [];
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  const psql = (sql: string) => docker(['exec', '-i', container, 'sh', '-c',
    'PGPASSWORD="$(cat /run/archimancy/postgres-password)" exec psql -X -q -At --host=127.0.0.1 --username=archimancy --dbname=archimancy -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -f -'], sql);
  const command = `http://127.0.0.1:${gatewayPort}/commands/models.RivetNote.create.v1`;
  const browser = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty',
    origin: `http://127.0.0.1:${hostPort}` };
  const submit = (key: string, input: Record<string, unknown>) => fetch(`${command}/submit`, { method: 'POST', headers: browser,
    body: JSON.stringify({ input: { id: key, ...input }, commandId: key, idempotencyKey: key }), signal: AbortSignal.timeout(15_000) });
  const settle = async (submitted: Response) => {
    expect(submitted.status, await submitted.clone().text()).toBe(202);
    // typecast: an accepted command submission carries its signed progress cursor.
    let cursor = (await submitted.json() as { progressCursor: string }).progressCursor;
    for (const deadline = Date.now() + 60_000; Date.now() < deadline;) {
      const polled = await fetch(`${command}/progress`, { method: 'POST', headers: browser, body: JSON.stringify({ cursor }), signal: AbortSignal.timeout(15_000) });
      expect(polled.status, await polled.clone().text()).toBe(200);
      // typecast: the gateway answers durable progress with the command progress protocol.
      const progress = await polled.json() as { durableResult: string; progressCursor: string; output?: unknown };
      if (progress.durableResult !== 'pending') return progress;
      cursor = progress.progressCursor;
      await new Promise(accept => setTimeout(accept, 250));
    }
    throw new Error('The Rivet-carried command did not settle within 60 seconds.');
  };
  try {
    controller = await openApiLocalNativeOperationController(configuration);
    const admission = await controller.admit();
    expect(['ready', 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF'], JSON.stringify(admission)).toContain(admission.code ?? admission.phase);
    if (mode === '1') {
      expect(await controller.startApplication()).toMatchObject({ phase: 'ready', applicationState: 'ready' });
      const inspector = await openLocalNativeAtomicOperationStore(configuration.stateRoot, { application, operationId: 'development', apiOwner: 'fixture-reader' });
      try {
        const selection = (await inspector.read('development'))?.selection;
        // The only event-log infrastructure is the actor runtime's engine, which configures both actor and events pools.
        expect(selection?.managedEventLogs ?? []).toEqual([]);
        expect(selection?.managedActorRuntimes?.map(engine => engine.allocation.additionalPools)).toEqual([['events']]);
        for (const engine of selection?.managedActorRuntimes ?? []) engines.set(engine.allocation.containerName, engine.allocation.volumeName);
      } finally { inspector.close(); }
      expect(engines.size).toBe(1);
      const key = randomUUID();
      const first = await settle(await submit(key, { body: 'carried by rivet' }));
      expect(first, JSON.stringify(first)).toMatchObject({ durableResult: 'succeeded' });
      const replay = await settle(await submit(key, { body: 'carried by rivet' }));
      expect(replay).toMatchObject({ durableResult: 'succeeded', output: first.output });
      expect(await psql(`SELECT count(*) FROM rivet_notes WHERE id = '${key}';`)).toBe('1');
      expect(await psql(`SELECT count(*) FROM rivet_note_journal WHERE note_id = '${key}';`)).toBe('1');
      expect(await controller.stopApplication()).toMatchObject({ applicationState: 'stopped' });
    }
    await controller.close();
    controller = undefined;
    console.info(JSON.stringify({ fixture: 'local-native-rivet-event-log', passed: true, mode }));
  } catch (cause) { failures.push(cause); }
  try { await controller?.stopApplication(); } catch (cause) { failures.push(cause); }
  try { await controller?.close(); } catch (cause) { failures.push(cause); }
  // This test alone owns these exact names; it removes them, never by prefix.
  for (const name of [container, ...engines.keys()]) {
    try { if (await docker(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}'])) await docker(['container', 'rm', '--force', name]); }
    catch (cause) { failures.push(cause); }
  }
  for (const name of [volume, ...engines.values()]) {
    try { if (await docker(['volume', 'ls', '--filter', `name=^${name}$`, '--format', '{{.Name}}'])) await docker(['volume', 'rm', name]); }
    catch (cause) { failures.push(cause); }
  }
  try { await rm(root, { recursive: true, force: true }); await rm(sourceRoot, { recursive: true, force: true }); }
  catch (cause) { failures.push(cause); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Rivet event-log run and cleanup failed.', { cause: failures[0] });
}, 900_000);

it.skipIf(mode !== '1' && mode !== 'admit')('runs ActorRuntime.rivet (actors pool) and EventLog.rivet (events pool + outbox consumer) together on one shared Local engine', async () => {
  const digests: unknown = JSON.parse(await docker(['image', 'inspect', 'postgres:17-alpine', '--format', '{{json .RepoDigests}}']));
  const digest = Array.isArray(digests) ? digests.find((value): value is string => typeof value === 'string' && /postgres@sha256:[a-f0-9]{64}$/u.test(value)) : undefined;
  if (!digest) throw new Error('The selected Docker context needs the postgres:17-alpine image');
  const suffix = randomUUID().slice(0, 12);
  const application = `native-rivet-both-${suffix}`, container = `archimancy-rivet-both-${suffix}`, volume = `${container}-data`;
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-rivet-both-live-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.rivet-both-live-'));
  // typecast: freePorts(3) resolves exactly three ports.
  const [postgresPort, hostPort, gatewayPort] = await freePorts(3) as [number, number, number];
  const entrypoint = join(sourceRoot, 'app.ts');
  await writeFile(entrypoint, await authorApplication({
    application, image: digest.includes('/') ? digest : `docker.io/library/${digest}`,
    postgresPort, hostPort, gatewayPort, container, volume, sourceRoot, includeActorAndOutboxConsumer: true,
  }), { flag: 'wx', mode: 0o600 });
  const configuration: Parameters<typeof openApiLocalNativeOperationController>[0] = {
    operationId: 'development', application, entrypoint, compositionName: 'composition', profile: 'local',
    stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'),
    configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy-state.json')], apiOwner: `fixture:${application}` };
  console.info(JSON.stringify({ fixture: 'local-native-rivet-actors-and-events', root, sourceRoot, container, volume }));
  const engines = new Map<string, string>();
  const failures: unknown[] = [];
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  const command = `http://127.0.0.1:${gatewayPort}/commands/models.RivetNote.create.v1`;
  const browser = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty',
    origin: `http://127.0.0.1:${hostPort}`, 'x-native-test-identity': 'native-user' };
  const submit = (key: string, input: Record<string, unknown>) => fetch(`${command}/submit`, { method: 'POST', headers: browser,
    body: JSON.stringify({ input: { id: key, ...input }, commandId: key, idempotencyKey: key }), signal: AbortSignal.timeout(15_000) });
  const settle = async (submitted: Response) => {
    expect(submitted.status, await submitted.clone().text()).toBe(202);
    // typecast: an accepted command submission carries its signed progress cursor.
    let cursor = (await submitted.json() as { progressCursor: string }).progressCursor;
    for (const deadline = Date.now() + 60_000; Date.now() < deadline;) {
      const polled = await fetch(`${command}/progress`, { method: 'POST', headers: browser, body: JSON.stringify({ cursor }), signal: AbortSignal.timeout(15_000) });
      expect(polled.status, await polled.clone().text()).toBe(200);
      // typecast: the gateway answers durable progress with the command progress protocol.
      const progress = await polled.json() as { durableResult: string; progressCursor: string; output?: unknown };
      if (progress.durableResult !== 'pending') return progress;
      cursor = progress.progressCursor;
      await new Promise(accept => setTimeout(accept, 250));
    }
    throw new Error('The Rivet-carried command did not settle within 60 seconds.');
  };
  const psql = (sql: string) => docker(['exec', '-i', container, 'sh', '-c',
    'PGPASSWORD="$(cat /run/archimancy/postgres-password)" exec psql -X -q -At --host=127.0.0.1 --username=archimancy --dbname=archimancy -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -f -'], sql);
  const waitForSummary = async (noteId: string) => {
    for (const deadline = Date.now() + 60_000; Date.now() < deadline;) {
      const row = await psql(`SELECT note_count || '|' || last_note_id FROM rivet_note_summaries WHERE id = 'summary-${noteId}';`);
      if (row) return row;
      await new Promise(accept => setTimeout(accept, 250));
    }
    throw new Error(`NoteCounter actor summary for ${noteId} was not recorded within 60 seconds.`);
  };
  try {
    controller = await openApiLocalNativeOperationController(configuration);
    const admission = await controller.admit();
    expect(['ready', 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF'], JSON.stringify(admission)).toContain(admission.code ?? admission.phase);
    if (mode === '1') {
      expect(await controller.startApplication()).toMatchObject({ phase: 'ready', applicationState: 'ready' });
      const inspector = await openLocalNativeAtomicOperationStore(configuration.stateRoot, { application, operationId: 'development', apiOwner: 'fixture-reader' });
      try {
        const record = await inspector.read('development');
        const selection = record?.selection;
        expect(selection?.managedEventLogs ?? []).toEqual([]);
        expect(selection?.managedActorRuntimes?.map(engine => engine.allocation.additionalPools)).toEqual([['events']]);
        for (const engine of selection?.managedActorRuntimes ?? []) engines.set(engine.allocation.containerName, engine.allocation.volumeName);
      } finally { inspector.close(); }
      expect(engines.size).toBe(1);
      const firstKey = randomUUID();
      expect(await settle(await submit(firstKey, { body: 'first note on shared rivet engine' }))).toMatchObject({ durableResult: 'succeeded' });
      expect(await waitForSummary(firstKey)).toBe(`1|${firstKey}`);
      const secondKey = randomUUID();
      expect(await settle(await submit(secondKey, { body: 'second note on shared rivet engine' }))).toMatchObject({ durableResult: 'succeeded' });
      expect(await waitForSummary(secondKey)).toBe(`2|${secondKey}`);
      expect(await controller.stopApplication()).toMatchObject({ applicationState: 'stopped' });
    }
    await controller.close();
    controller = undefined;
    console.info(JSON.stringify({ fixture: 'local-native-rivet-actors-and-events', passed: true, mode }));
  } catch (cause) { failures.push(cause); }
  try { await controller?.stopApplication(); } catch (cause) { failures.push(cause); }
  try { await controller?.close(); } catch (cause) { failures.push(cause); }
  for (const name of [container, ...engines.keys()]) {
    try { if (await docker(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}'])) await docker(['container', 'rm', '--force', name]); }
    catch (cause) { failures.push(cause); }
  }
  for (const name of [volume, ...engines.values()]) {
    try { if (await docker(['volume', 'ls', '--filter', `name=^${name}$`, '--format', '{{.Name}}'])) await docker(['volume', 'rm', name]); }
    catch (cause) { failures.push(cause); }
  }
  try { await rm(root, { recursive: true, force: true }); await rm(sourceRoot, { recursive: true, force: true }); }
  catch (cause) { failures.push(cause); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Rivet actors+events run and cleanup failed.', { cause: failures[0] });
}, 900_000);
