// Opt-in real Local run of an anonymous intake command (0aj). Run it under the heavy claim:
//   ARCHIMANCY_LOCAL_NATIVE_ANONYMOUS_INTAKE_LIVE=1 node scripts/run-vitest-files.mjs \
//     packages/server/test/local-native-anonymous-intake.e2e.test.ts -- --config vitest.e2e.config.ts
// A neutral app on one database: a signed-out visitor's request is an append-only model create declared
// `.public({ anonymous: true })`. It reads an operator setting that an anonymous query serves and appends a journal
// row, in its own command processor group. Through the real generated gateway: a same-origin submission succeeds,
// a replay of the same key returns the retained result and appends nothing, a different input with the same key
// conflicts, a cross-site request is refused; the kernel refuses a read of the journal; no row anywhere carries the
// client address; the intake's role appends and reads only. The test removes its containers, volumes and roots.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

const exec = promisify(execFile);
const enabled = process.env.ARCHIMANCY_LOCAL_NATIVE_ANONYMOUS_INTAKE_LIVE === '1';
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
  readonly hostPort: number; readonly gatewayPort: number; readonly container: string; readonly volume: string; readonly sourceRoot: string }) {
  const legacy = await readFile(resolve('packages/server/test/fixtures/local-native-http-application.ts'), 'utf8');
  const identity = legacy.slice(legacy.indexOf('const authenticate ='), legacy.indexOf('const database ='));
  const migrations = join(input.sourceRoot, 'intake-migrations');
  await mkdir(join(migrations, 'meta'), { recursive: true });
  await writeFile(join(migrations, '0000_intake.sql'), [
    'CREATE TABLE intake_settings (id text PRIMARY KEY, label text NOT NULL);',
    'CREATE TABLE intake_requests (id text PRIMARY KEY, setting_id text NOT NULL);',
    'CREATE TABLE intake_journal (id text PRIMARY KEY, request_id text NOT NULL, setting_id text NOT NULL);',
    "INSERT INTO intake_settings (id, label) VALUES ('setting-1', 'neutral');", ''].join('\n'));
  await writeFile(join(migrations, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql',
    entries: [{ idx: 0, version: '7', when: 1700000000000, tag: '0000_intake', breakpoints: true }] }));
  return `import { app, ApplicationHost, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app(${JSON.stringify(input.application)});
${identity.replaceAll('native-http-application', input.application)}
const database = Database.postgres.local({ context: ${JSON.stringify(context)}, image: ${JSON.stringify(input.image)},
  physical: { port: ${input.postgresPort}, containerName: ${JSON.stringify(input.container)}, volumeName: ${JSON.stringify(input.volume)} } });
const provider = application.provide(TransactionalDatabase, database);
application.profile('local', profile => {
  profile.provide(TransactionalDatabase, database);
  profile.provide(IdentityProvider, identity);
  profile.provide(EventLog, EventLog.jetStream({ name: 'intake-events', namespace: 'intake-system' }));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'intake-host', port: ${input.hostPort} }));
});
const settings = pgTable('intake_settings', { id: text('id').primaryKey(), label: text('label').notNull() });
const requests = pgTable('intake_requests', { id: text('id').primaryKey(), settingId: text('setting_id').notNull() });
const journal = pgTable('intake_journal', { id: text('id').primaryKey(), requestId: text('request_id').notNull(), settingId: text('setting_id').notNull() });
const relational = application.database.bind('intake', { provider, schema: { settings, requests, journal }, migrations: { path: './intake-migrations' } });
const Setting = application.model(settings, { name: 'IntakeSetting', database: relational });
export const IntakeRequest = application.model(requests, { name: 'IntakeRequest', database: relational });
const IntakeJournal = application.model(journal, { name: 'IntakeJournal', database: relational });
const PublicSetting = application.query('intake.setting.v1', {
  input: type({}), output: Setting.schema.select.array(), database: relational, reads: [Setting],
  authorize: () => true, run: async ({ context }) => context.database(relational).select().from(Setting),
}).public({ anonymous: true });
IntakeRequest.create.beforeCommit({ processor: { group: 'anonymous-intake' }, transaction: { models: [Setting, IntakeJournal] } },
  async function recordIntake(record, input, context) {
    if (context.principal?.kind !== 'anonymous') throw new Error('intake-principal-not-anonymous');
    if (!await context.models.IntakeSetting?.get({ id: input.settingId })) throw new Error('intake-setting-missing');
    const journalRows = context.models.IntakeJournal;
    if (!journalRows) throw new Error('intake-journal-missing');
    // The kernel refuses a read of a private participant: an anonymous intake only appends to it.
    const refused = await journalRows.get({ id: 'probe' }).then(() => false, error => String(error).includes('anonymous-intake-append-only'));
    if (!refused) throw new Error('intake-journal-readable');
    await journalRows.create({ id: \`journal-\${record.value.id}\`, spec: { id: \`journal-\${record.value.id}\`, requestId: record.value.id, settingId: input.settingId } });
  });
IntakeRequest.create.public({ anonymous: true });
application.gateway('public', { visibility: 'public', queries: [PublicSetting], commands: [IntakeRequest.create],
  authorizeCommand: () => false, basePath: '/__archimancy/v1/queries', deployment: {
  namespace: 'intake-system', cursorSecret: { name: 'intake-cursors', key: 'key' }, port: ${input.gatewayPort},
} });
export const composition = application.composition;
`;
}

it.skipIf(!enabled)('admits an anonymous append through the real gateway, replays it, and keeps the client address out of every row', async () => {
  const digests: unknown = JSON.parse(await docker(['image', 'inspect', 'postgres:17-alpine', '--format', '{{json .RepoDigests}}']));
  const digest = Array.isArray(digests) ? digests.find((value): value is string => typeof value === 'string' && /postgres@sha256:[a-f0-9]{64}$/u.test(value)) : undefined;
  if (!digest) throw new Error('The selected Docker context needs the postgres:17-alpine image');
  const suffix = randomUUID().slice(0, 12);
  const application = `native-intake-${suffix}`, container = `archimancy-intake-${suffix}`, volume = `${container}-data`;
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-anonymous-intake-live-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.anonymous-intake-live-'));
  // typecast: freePorts(3) resolves exactly three ports.
  const [postgresPort, hostPort, gatewayPort] = await freePorts(3) as [number, number, number];
  const entrypoint = join(sourceRoot, 'app.ts');
  await writeFile(entrypoint, await authorApplication({ application, image: digest.includes('/') ? digest : `docker.io/library/${digest}`,
    postgresPort, hostPort, gatewayPort, container, volume, sourceRoot }), { flag: 'wx', mode: 0o600 });
  const configuration: Parameters<typeof openApiLocalNativeOperationController>[0] = {
    operationId: 'development', application, entrypoint, compositionName: 'composition', profile: 'local',
    stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'),
    configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy-state.json')], apiOwner: `fixture:${application}` };
  console.info(JSON.stringify({ fixture: 'local-native-anonymous-intake', root, sourceRoot, container, volume }));
  const eventLogs = new Map<string, string>();
  const failures: unknown[] = [];
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  const psql = (sql: string) => docker(['exec', '-i', container, 'sh', '-c',
    'PGPASSWORD="$(cat /run/archimancy/postgres-password)" exec psql -X -q -At --host=127.0.0.1 --username=archimancy --dbname=archimancy -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -f -'], sql);
  const command = `http://127.0.0.1:${gatewayPort}/commands/models.IntakeRequest.create.v1`;
  const browser = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty',
    origin: `http://127.0.0.1:${hostPort}` };
  const submit = (key: string, input: Record<string, unknown>, headers: Record<string, string> = browser) => fetch(`${command}/submit`, { method: 'POST', headers,
    body: JSON.stringify({ input: { id: key, ...input }, commandId: key, idempotencyKey: key }), signal: AbortSignal.timeout(15_000) });
  const settle = async (submitted: Response) => {
    expect(submitted.status, await submitted.clone().text()).toBe(202);
    // typecast: an accepted command submission carries its signed progress cursor.
    let cursor = (await submitted.json() as { progressCursor: string }).progressCursor;
    for (const deadline = Date.now() + 60_000; Date.now() < deadline;) {
      const polled = await fetch(`${command}/progress`, { method: 'POST', headers: browser, body: JSON.stringify({ cursor }), signal: AbortSignal.timeout(15_000) });
      expect(polled.status, await polled.clone().text()).toBe(200);
      // typecast: the gateway answers durable progress with the command progress protocol.
      const progress = await polled.json() as { durableResult: string; progressCursor: string; output?: unknown; rejection?: unknown; failure?: unknown };
      if (progress.durableResult !== 'pending') return progress;
      cursor = progress.progressCursor;
      await new Promise(accept => setTimeout(accept, 250));
    }
    throw new Error('Anonymous intake did not settle within 60 seconds.');
  };
  try {
    controller = await openApiLocalNativeOperationController(configuration);
    await controller.admit();
    expect(await controller.startApplication()).toMatchObject({ phase: 'ready', applicationState: 'ready' });
    const inspector = await openLocalNativeAtomicOperationStore(configuration.stateRoot, { application, operationId: 'development', apiOwner: 'fixture-reader' });
    try {
      for (const event of (await inspector.read('development'))?.selection.managedEventLogs ?? []) eventLogs.set(event.physical.containerName, event.physical.volumeName);
    } finally { inspector.close(); }
    const key = randomUUID();
    const first = await settle(await submit(key, { settingId: 'setting-1' }));
    expect(first, JSON.stringify(first)).toMatchObject({ durableResult: 'succeeded' });
    // Replay: the same key and input return the retained result and append nothing.
    const replay = await settle(await submit(key, { settingId: 'setting-1' }));
    expect(replay).toMatchObject({ durableResult: 'succeeded', output: first.output });
    expect(await psql(`SELECT count(*) FROM intake_journal WHERE request_id = '${key}';`)).toBe('1');
    expect(await psql(`SELECT count(*) FROM intake_requests WHERE id = '${key}';`)).toBe('1');
    // The same key with different input conflicts; a cross-site page and a short key are refused.
    const conflict = await submit(key, { settingId: 'setting-other' });
    expect(conflict.status, await conflict.clone().text()).toBe(409);
    expect((await submit(randomUUID(), { settingId: 'setting-1' }, { ...browser, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await submit('short', { settingId: 'setting-1' })).status).toBe(400);
    // No row of the application or of the framework's command, change and audit tables carries the client address.
    const tables = ['intake_requests', 'intake_journal', 'archimancy_command_admissions', 'archimancy_command_inbox', 'archimancy_command_results',
      'archimancy_model_history', 'archimancy_event_outbox', 'archimancy_command_outbox', 'archimancy_model_changes', 'archimancy_authority_audit'];
    for (const table of tables) {
      expect(await psql(`SELECT count(*) FROM ${table} t WHERE row_to_json(t)::text ~ '127\\.0\\.0\\.1|::1|x-archimancy-client-address';`), table).toBe('0');
    }
    // The durable principal is the closed anonymous intake principal, the same for every visitor.
    expect(await psql(`SELECT DISTINCT string_agg(key, ',' ORDER BY key) FROM archimancy_command_admissions a,
      jsonb_object_keys((CASE WHEN jsonb_typeof(a.authorization_receipt) = 'string' THEN (a.authorization_receipt #>> '{}')::jsonb ELSE a.authorization_receipt END)->'principal') AS key
      GROUP BY a.scope;`)).toBe('admittedAt,audience,authenticationMethod,authorityRevision,catalogRevision,expiresAt,id,identity,intakeOperationId,kind,trustedContextDigest');
    // The intake's own processor role appends to the journal, reads only the setting and writes only its own model.
    const grants = (await psql(`SELECT grantee || ' ' || table_name || ' ' || string_agg(privilege_type, ',' ORDER BY privilege_type)
      FROM information_schema.role_table_grants WHERE grantee LIKE 'archimancy_w_%' AND table_name LIKE 'intake_%'
      GROUP BY grantee, table_name ORDER BY grantee, table_name;`)).split('\n').filter(Boolean).map(line => line.split(' '));
    const byRole = new Map<string, string>();
    for (const [grantee, table, privileges] of grants) byRole.set(grantee ?? '', `${byRole.get(grantee ?? '') ?? ''}${table}:${privileges} `);
    expect([...byRole.values()].map(value => value.trim())).toContain('intake_journal:INSERT,SELECT intake_requests:DELETE,INSERT,SELECT,UPDATE intake_settings:SELECT');
    expect(await controller.stopApplication()).toMatchObject({ applicationState: 'stopped' });
    await controller.close();
    controller = undefined;
    console.info(JSON.stringify({ fixture: 'local-native-anonymous-intake', passed: true, grants: [...byRole.entries()] }));
  } catch (cause) { failures.push(cause); }
  try { await controller?.stopApplication(); } catch (cause) { failures.push(cause); }
  try { await controller?.close(); } catch (cause) { failures.push(cause); }
  // This test alone owns these exact names; it removes them, never by prefix.
  for (const name of [container, ...eventLogs.keys()]) {
    try { if (await docker(['container', 'ls', '--all', '--filter', `name=^/${name}$`, '--format', '{{.ID}}'])) await docker(['container', 'rm', '--force', name]); }
    catch (cause) { failures.push(cause); }
  }
  for (const name of [volume, ...eventLogs.values()]) {
    try { if (await docker(['volume', 'ls', '--filter', `name=^${name}$`, '--format', '{{.Name}}'])) await docker(['volume', 'rm', name]); }
    catch (cause) { failures.push(cause); }
  }
  try { await rm(root, { recursive: true, force: true }); await rm(sourceRoot, { recursive: true, force: true }); }
  catch (cause) { failures.push(cause); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'Anonymous intake run and cleanup failed.', { cause: failures[0] });
}, 900_000);
