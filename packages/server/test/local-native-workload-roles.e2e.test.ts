// Opt-in real Local run of per-workload PostgreSQL roles
// (docs/per-workload-postgres-roles.md). Run it under the heavy claim:
//   ARCHIMANCY_LOCAL_NATIVE_WORKLOAD_ROLES_LIVE=1 node scripts/run-vitest-files.mjs \
//     packages/server/test/local-native-workload-roles.e2e.test.ts -- --config vitest.e2e.config.ts
// A neutral app on one database: a query gateway searches model A through a
// PostgreSQL search index in its own schema (with its search projection
// worker), the profile's layout moves its plain read of model A into its own
// gateway partition, and an HTTP command writes model B. As each workload's
// own role, in the real container, the other workload's table is refused, the
// search workloads use only the migrated search tables and create nothing, and
// both query-only gateways hold no framework table with model rows, commands
// or outboxes (the partition reads only the change index columns it needs) while
// the command workloads keep them; the same holds after a retained reopen.
// The test removes its containers, volumes and roots.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

const exec = promisify(execFile);
const enabled = process.env.ARCHIMANCY_LOCAL_NATIVE_WORKLOAD_ROLES_LIVE === '1';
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

/** The neutral two-workload app, built from the maintained HTTP migration fixture. */
async function authorApplication(input: { readonly application: string; readonly image: string; readonly postgresPort: number;
  readonly hostPort: number; readonly gatewayPort: number; readonly container: string; readonly volume: string; readonly sourceRoot: string }) {
  const fixtures = resolve('packages/compiler/test/fixtures');
  let source = await readFile(join(fixtures, 'native-local-http-migration.ts'), 'utf8');
  const legacy = await readFile(resolve('packages/server/test/fixtures/local-native-http-application.ts'), 'utf8');
  const identity = legacy.slice(legacy.indexOf('const authenticate ='), legacy.indexOf('const database ='));
  const replace = (old: string, next: string) => {
    if (!source.includes(old)) throw new Error(`Workload roles fixture seam is missing: ${old.slice(0, 60)}`);
    source = source.replace(old, next);
  };
  replace('application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));', identity);
  replace("application.profile('local', profile => {", "application.profile('local', profile => {\n  profile.provide(IdentityProvider, identity);\n  profile.provide(Search, Search.postgres({ database, schema: 'neutral_search' }));"
    + "\n  profile.defaults({ layout: { http: [{ name: 'record-reads', reason: 'authority', note: 'plain reads hold only their read grants',"
    + " members: [{ gateway: 'records', queries: ['records.read.v1'] }] }] } });");
  replace('import { app, ApplicationHost,', 'import { app, ApplicationHost, Search, search,');
  replace("const records = pgTable('native_records', { id: text('id').primaryKey() });",
    "const records = pgTable('native_records', { id: text('id').primaryKey() });\nconst notes = pgTable('native_notes', { id: text('id').primaryKey() });");
  replace('schema: { records }', 'schema: { records, notes }');
  replace("application.model(records, { name: 'Record', database: relational });",
    "const Record = application.model(records, { name: 'Record', database: relational });\nexport const Note = application.model(notes, { name: 'Note', database: relational });");
  replace("application.http('api').post('ping'", `const ReadRecords = application.query('records.read.v1', {
  input: type({}), output: Record.schema.select.array(), database: relational, reads: [Record],
  authorize: ({ principal }) => principal.identity?.subject === 'native-user',
  run: async ({ context }) => context.database(relational).select().from(Record),
}).public();
const RecordSearch = Record.index('record-identities', search.text(Record.id).as('id'));
application.role('authenticated').can(RecordSearch.search);
application.gateway('records', { queries: [ReadRecords, RecordSearch.search], visibility: 'public', basePath: '/__archimancy/v1/queries', deployment: {
  namespace: 'native-migration-system', cursorSecret: { name: 'record-cursors', key: 'key' }, port: ${input.gatewayPort},
} });
const api = application.http('api');
export const CreateNote = api.post('create-note', '/note-create', {
  input: type({ id: 'string' }), output: Note.schema.select,
}, async ({ input }) => (await Note.create(input)).value).public();
export const CreateRecord = api.post('create-record', '/record-create', {
  input: type({ id: 'string' }), output: Record.schema.select,
}, async ({ input }) => (await Record.create(input)).value).public();
export const Ping = api.post('ping'`);
  replace("ApplicationHost.managed({ name: 'native-migration-host' })", `ApplicationHost.managed({ name: 'native-migration-host', port: ${input.hostPort} })`);
  replace("context: 'inert-daemon'", `context: ${JSON.stringify(context)}`);
  // biome-ignore lint/suspicious/noTemplateCurlyInString: match the fixture's source expression without evaluating it.
  replace("`docker.io/library/postgres@sha256:${'a'.repeat(64)}`", JSON.stringify(input.image));
  replace('port: 25439', `port: ${input.postgresPort}`);
  replace("'inert-http-db'", JSON.stringify(input.container));
  replace("'inert-http-data'", JSON.stringify(input.volume));
  source = source.replaceAll('native-http-application', input.application);
  await cp(join(fixtures, 'native-local-http-after.sql'), join(input.sourceRoot, 'native-local-http-after.sql'));
  const migrations = join(input.sourceRoot, 'native-local-http-migrations');
  await cp(join(fixtures, 'native-local-http-migrations'), migrations, { recursive: true });
  await writeFile(join(migrations, '0001_notes.sql'), 'CREATE TABLE native_notes (id text PRIMARY KEY);\n');
  // typecast: the maintained drizzle journal fixture is a JSON object with an entries array.
  const journal = JSON.parse(await readFile(join(migrations, 'meta/_journal.json'), 'utf8')) as { entries: unknown[] };
  journal.entries.push({ idx: 1, version: '7', when: 1700000000001, tag: '0001_notes', breakpoints: true });
  await writeFile(join(migrations, 'meta/_journal.json'), JSON.stringify(journal));
  return source;
}

it.skipIf(!enabled)('gives each Local workload its own PostgreSQL role, refusing the other workload\'s table, fresh and after a retained reopen', async () => {
  const digests: unknown = JSON.parse(await docker(['image', 'inspect', 'postgres:17-alpine', '--format', '{{json .RepoDigests}}']));
  const digest = Array.isArray(digests) ? digests.find((value): value is string => typeof value === 'string' && /postgres@sha256:[a-f0-9]{64}$/u.test(value)) : undefined;
  if (!digest) throw new Error('The selected Docker context needs the postgres:17-alpine image');
  const suffix = randomUUID().slice(0, 12);
  const application = `native-roles-${suffix}`, container = `archimancy-roles-${suffix}`, volume = `${container}-data`;
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-workload-roles-live-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.workload-roles-live-'));
  // typecast: freePorts(3) resolves exactly three ports.
  const [postgresPort, hostPort, gatewayPort] = await freePorts(3) as [number, number, number];
  const entrypoint = join(sourceRoot, 'app.ts');
  await writeFile(entrypoint, await authorApplication({ application, image: digest.includes('/') ? digest : `docker.io/library/${digest}`,
    postgresPort, hostPort, gatewayPort, container, volume, sourceRoot }), { flag: 'wx', mode: 0o600 });
  const configuration: Parameters<typeof openApiLocalNativeOperationController>[0] = {
    operationId: 'development', application, entrypoint, compositionName: 'composition', profile: 'local',
    stateRoot: join(root, 'authority'), privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'),
    configurationEnvironment: {}, environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy-state.json')], apiOwner: `fixture:${application}` };
  console.info(JSON.stringify({ fixture: 'local-native-workload-roles', root, sourceRoot, container, volume }));
  const deferred: string[] = [];
  const info = console.info;
  console.info = (...values: unknown[]) => {
    if (typeof values[0] === 'string' && values[0].startsWith('POSTGRES_WORKLOAD_ROLE_DEFERRED')) deferred.push(values[0]);
    info(...values);
  };
  const eventLogs = new Map<string, string>();
  const failures: unknown[] = [];
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  /** psql as the database administrator inside the container; the statements go on stdin. */
  const psql = (sql: string) => docker(['exec', '-i', container, 'sh', '-c',
    'PGPASSWORD="$(cat /run/archimancy/postgres-password)" exec psql -X -q -At --host=127.0.0.1 --username=archimancy --dbname=archimancy -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -f -'], sql);
  /** One statement as a workload role; resolves to the SQLSTATE of a refusal, or 'allowed'. */
  const asRole = (role: string, statement: string) => psql(`SET ROLE ${role};\n${statement};\n`).then(() => 'allowed', (cause: { stderr?: string }) => {
    const state = /ERROR: {1,2}([0-9A-Z]{5})/u.exec(cause.stderr ?? '')?.[1];
    if (!state) throw cause;
    return state;
  });
  const run = async (phase: 'fresh' | 'retained') => {
    controller = await openApiLocalNativeOperationController({ ...configuration, environment: phase, apiOwner: `fixture:${application}:${phase}` });
    await controller.admit();
    const started = await controller.startApplication();
    expect(started).toMatchObject({ phase: 'ready', applicationState: 'ready' });
    // The partition and the search gateway share the declared port preference; each serves on its own origin.
    const origin = (nodeId: string) => {
      const found = started.endpoints?.find(endpoint => endpoint.nodeId === `runtime:reactive:${nodeId}`)?.origin;
      if (!found) throw new Error(`No endpoint for ${nodeId}: ${JSON.stringify(started.endpoints?.map(endpoint => endpoint.nodeId))}`);
      return found;
    };
    const inspector = await openLocalNativeAtomicOperationStore(configuration.stateRoot, { application, operationId: 'development', apiOwner: `fixture-reader:${phase}` });
    try {
      for (const event of (await inspector.read('development'))?.selection.managedEventLogs ?? []) eventLogs.set(event.physical.containerName, event.physical.volumeName);
    } finally { inspector.close(); }
    const headers = { 'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-native-test-identity': 'native-user' };
    const note = `note-${phase}`;
    const created = await fetch(`http://127.0.0.1:${hostPort}/note-create`, { method: 'POST', headers, body: JSON.stringify({ id: note }), signal: AbortSignal.timeout(15_000) });
    expect(created.status, await created.clone().text()).toBe(200);
    expect(await created.json()).toEqual({ id: note });
    // A command on each model: both run through the database's one command processor.
    const record = `record-${phase}`;
    const createdRecord = await fetch(`http://127.0.0.1:${hostPort}/record-create`, { method: 'POST', headers: { ...headers, 'idempotency-key': randomUUID() },
      body: JSON.stringify({ id: record }), signal: AbortSignal.timeout(15_000) });
    expect(createdRecord.status, await createdRecord.clone().text()).toBe(200);
    expect(await createdRecord.json()).toEqual({ id: record });
    expect(await psql(`SELECT (SELECT string_agg(id, ',') FROM native_notes WHERE id = '${note}') || ',' || (SELECT string_agg(id, ',') FROM native_records WHERE id = '${record}');`))
      .toBe(`${note},${record}`);
    const read = await fetch(`${origin('gateway.record-reads')}/__archimancy/v1/queries/records.read.v1/snapshot`, { method: 'POST', headers,
      body: '{"input":{}}', signal: AbortSignal.timeout(15_000) });
    expect(read.status, await read.clone().text()).toBe(200);
    expect(await read.json()).toMatchObject({ kind: 'snapshot', value: expect.arrayContaining([{ id: 'after-framework' }]) });
    const searched = await fetch(`${origin('gateway.records')}/__archimancy/v1/queries/record-identities.search/snapshot`, { method: 'POST', headers,
      body: '{"input":{"text":"after-framework"}}', signal: AbortSignal.timeout(15_000) });
    // The fixture principal holds no role assignment, so the gateway's authority refuses the search before it
    // runs; the search runtime already read its tables as its own role in its readiness check, and below.
    expect(searched.status, await searched.clone().text()).toBe(403);
    // The search workloads hold exactly the migrated search tables in their schema, and create nothing there.
    const searchRoles = (await psql(`SELECT DISTINCT grantee FROM information_schema.role_table_grants
      WHERE grantee LIKE 'archimancy_w_%' AND table_schema = 'neutral_search' ORDER BY grantee;`)).split('\n').filter(Boolean);
    expect(searchRoles.length).toBeGreaterThanOrEqual(2);
    for (const role of searchRoles) {
      expect(await psql(`SELECT string_agg(table_name || ':' || privileges, ' ' ORDER BY table_name) FROM (SELECT table_name, string_agg(privilege_type, ',' ORDER BY privilege_type) AS privileges
        FROM information_schema.role_table_grants WHERE grantee = '${role}' AND table_schema = 'neutral_search' GROUP BY table_name) AS grants;`))
        .toBe(['archimancy_search_applied_changes', 'archimancy_search_documents', 'archimancy_search_generations', 'archimancy_search_indexes']
          .map(table => `${table}:DELETE,INSERT,SELECT,UPDATE`).join(' '));
      expect(await asRole(role, 'CREATE TABLE neutral_search.refused (id text)')).toBe('42501');
      expect(await asRole(role, 'CREATE SCHEMA refused_search')).toBe('42501');
    }
    // Every workload role connects by its own CONNECT grant, not PUBLIC's default.
    expect(await psql(`SELECT count(*) FROM pg_roles r WHERE r.rolname LIKE 'archimancy_w_%' AND NOT EXISTS (SELECT 1 FROM pg_database d, aclexplode(d.datacl) a
      WHERE d.datname = current_database() AND a.grantee = r.oid AND a.privilege_type = 'CONNECT');`)).toBe('0');
    // Each workload's role, found by its grants on the two model tables: the database's one command processor
    // (both tables) and the HTTP route that creates notes write; the gateway only reads records; the HTTP worker's
    // authority anchor and the host's identity anchors are read-only; the search projection worker reads its source.
    const rows = (await psql(`SELECT grantee || ' ' || table_name || ' ' || string_agg(privilege_type, ',' ORDER BY privilege_type)
      FROM information_schema.role_table_grants WHERE grantee LIKE 'archimancy_w_%' AND table_name IN ('native_records', 'native_notes')
      GROUP BY grantee, table_name ORDER BY table_name;`)).split('\n').filter(Boolean).map(line => line.split(' '));
    const write = 'DELETE,INSERT,SELECT,UPDATE';
    // One command processor serves both models: with the two routes (one role writes both tables) that makes two roles
    // writing both tables. With a processor for each model it would be one.
    const bothTables = rows.filter(([grantee, table, privileges]) => table === 'native_records' && privileges === 'DELETE,INSERT,SELECT,UPDATE'
      && rows.some(row => row[0] === grantee && row[1] === 'native_notes' && row[2] === 'DELETE,INSERT,SELECT,UPDATE'));
    expect(bothTables).toHaveLength(2);
    expect(rows.map(([, table, privileges]) => [table, privileges]).sort()).toEqual([['native_notes', write], ['native_notes', write],
      ['native_notes', 'SELECT'], ['native_records', write], ['native_records', write], ['native_records', 'SELECT'], ['native_records', 'SELECT'],
      ['native_records', 'SELECT'], ['native_records', 'SELECT']]);
    const reader = rows.find(([grantee, table, privileges]) => table === 'native_records' && privileges === 'SELECT'
      && !rows.some(row => row[0] === grantee && row[1] === 'native_notes'))?.[0] ?? '';
    // The command processor and the HTTP route each write both models; neither may reach beyond the model tables.
    const writers = bothTables.map(([grantee]) => grantee ?? '');
    expect(writers).not.toContain(reader);
    // The workloads log in as their own roles, not the shared runtime role.
    const sessions = (await psql("SELECT DISTINCT usename FROM pg_stat_activity WHERE usename LIKE 'archimancy_w_%' ORDER BY usename;")).split('\n');
    expect(sessions).toEqual(expect.arrayContaining([reader, ...writers]));
    expect(await asRole(reader, 'SELECT count(*) FROM native_records')).toBe('allowed');
    expect(await asRole(reader, 'SELECT count(*) FROM native_notes')).toBe('42501');
    expect(await asRole(reader, "INSERT INTO native_records (id) VALUES ('refused')")).toBe('42501');
    for (const writer of writers) {
      expect(await asRole(writer, 'SELECT count(*) FROM native_notes')).toBe('allowed');
      expect(await asRole(writer, 'SELECT count(*) FROM native_records')).toBe('allowed');
    }
    for (const role of [reader, ...writers]) expect(await asRole(role, 'CREATE TABLE native_refused (id text)')).toBe('42501');
    // Framework tables follow placement. The partition is the one role with column privileges on the change index:
    // exactly the invalidation columns, and no table privilege there or on any table holding model rows, commands or outboxes.
    const rowContent = ['archimancy_command_admissions', 'archimancy_command_inbox', 'archimancy_command_outbox', 'archimancy_command_results',
      'archimancy_event_outbox', 'archimancy_model_history'];
    const tableGrants = async (role: string) => (await psql(`SELECT table_name || ':' || string_agg(privilege_type, ',' ORDER BY privilege_type)
      FROM information_schema.role_table_grants WHERE grantee = '${role}' AND table_name LIKE 'archimancy_%' GROUP BY table_name ORDER BY table_name;`))
      .split('\n').filter(Boolean);
    const columnHolders = (await psql(`SELECT DISTINCT pg_get_userbyid(x.grantee) FROM pg_attribute a, aclexplode(a.attacl) x
      WHERE a.attrelid = 'archimancy_model_changes'::regclass AND pg_get_userbyid(x.grantee) LIKE 'archimancy_w_%';`)).split('\n').filter(Boolean);
    expect(columnHolders).toHaveLength(1);
    const partition = columnHolders[0] ?? '';
    expect(await psql(`SELECT string_agg(a.attname || ':' || x.privilege_type, ',' ORDER BY a.attname) FROM pg_attribute a, aclexplode(a.attacl) x
      WHERE a.attrelid = 'archimancy_model_changes'::regclass AND x.grantee = '${partition}'::regrole::oid;`))
      .toBe('commit_position:SELECT,context_digest:SELECT,model:SELECT,operation:SELECT,recorded_at:SELECT,sequence:SELECT');
    expect(await tableGrants(partition)).toEqual(['archimancy_authority_audit', 'archimancy_authority_records', 'archimancy_authority_revisions',
      'archimancy_model_change_commit_frontier', 'archimancy_operation_catalog_references', 'archimancy_operation_catalogs',
      'archimancy_operational_observations'].map(table => table === 'archimancy_model_change_commit_frontier' ? `${table}:SELECT` : `${table}:${write}`));
    expect(sessions).toContain(partition);
    expect(await asRole(partition, 'SELECT max(commit_position) FROM archimancy_model_changes')).toBe('allowed');
    expect(await asRole(partition, 'SELECT archimancy_position_model_changes()')).toBe('allowed');
    expect(await asRole(partition, 'SELECT identity FROM archimancy_model_changes')).toBe('42501');
    for (const table of rowContent) expect(await asRole(partition, `SELECT count(*) FROM ${table}`), table).toBe('42501');
    // The search gateway is query-only too: it reads the whole change index for its sources, and no row content.
    // Its search projection worker, the command processor and the HTTP route keep the full framework set.
    const searchGateway: string[] = [];
    for (const role of searchRoles) {
      const grants = await tableGrants(role);
      if (grants.some(grant => grant.startsWith('archimancy_model_history:'))) continue;
      searchGateway.push(role);
      expect(grants).toEqual(expect.arrayContaining(['archimancy_model_change_commit_frontier:SELECT', 'archimancy_model_changes:SELECT']));
      for (const table of rowContent) expect(grants.some(grant => grant.startsWith(`${table}:`)), table).toBe(false);
    }
    expect(searchGateway).toHaveLength(1);
    for (const role of writers) {
      expect(await tableGrants(role)).toEqual(expect.arrayContaining([...rowContent, 'archimancy_model_changes'].map(table => `${table}:${write}`)));
    }
    expect(deferred).toEqual([]);
    // The owner and runtime roles are named for this application environment; no server-wide name exists.
    expect(await psql("SELECT string_agg(left(rolname, 11), ',' ORDER BY rolname) FROM pg_roles WHERE rolname ~ '^archimancy_(o|r)_' OR rolname IN ('archimancy_owner', 'archimancy_runtime');"))
      .toBe('archimancy_o_,archimancy_r_');
    expect(await psql("SELECT pg_get_userbyid(relowner) ~ '^archimancy_o_[0-9a-f]{20}$' FROM pg_class WHERE relname = 'archimancy_privileged_setup';")).toBe('t');
    expect(await controller.stopApplication()).toMatchObject({ applicationState: 'stopped' });
    await controller.close();
    controller = undefined;
    info(JSON.stringify({ fixture: 'local-native-workload-roles', phase, passed: true, reader, writers }));
  };
  try {
    await run('fresh');
    await run('retained');
  } catch (cause) { failures.push(cause); }
  try { await controller?.stopApplication(); } catch (cause) { failures.push(cause); }
  try { await controller?.close(); } catch (cause) { failures.push(cause); }
  console.info = info;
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
  if (failures.length > 1) throw new AggregateError(failures, 'Workload roles run and cleanup failed.', { cause: failures[0] });
}, 900_000);
