// A model column whose default is an imported framework value
// (`authenticatedPrincipalId`) must keep that import in every generated module
// that evaluates the table declaration. With the table declared in the
// entrypoint, a generated callback captures the declaration itself.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generatedCallbackFactoryModule } from '../src/application-callback-module.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const entrypointSource = `import { app, ApplicationHost, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { authenticatedPrincipalId } from '@archimancy/archimancy/drizzle';
import { type } from 'arktype';
import { asc, eq } from 'drizzle-orm';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('neutral-imported-default', { namespace: 'neutral-imported-default-system' });
const records = pgTable('neutral_records', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull().default(authenticatedPrincipalId),
  body: text('body').notNull(),
});
const postgres = Database.postgres.local();
const identity = IdentityProvider.fromEvidence(async () => undefined);
const provider = application.provide(TransactionalDatabase, postgres);
application.provide(IdentityProvider, identity);
application.profile('local', (profile) => {
  profile.provide(TransactionalDatabase, postgres);
  profile.provide(IdentityProvider, identity);
  profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-events', namespace: 'neutral-imported-default-system' }));
  profile.provide(ApplicationHost, ApplicationHost.managed({ name: 'neutral-host' }));
});
const database = application.database.bind('records', { provider, schema: { records }, migrations: { path: './migrations' } });
export const Record = application.model(records, { name: 'Record', database });
Record.create.applicationPolicy();

export const MyRecords = Record.view({
  input: type({}),
  output: Record.schema.select.array(),
  database,
  authorize: ({ principal }) => Boolean(principal?.id),
  budgets: { maxRows: 10 },
}, async function myRecords(_input, context) {
  return database.select().from(records).where(eq(records.ownerId, context.principal.id)).orderBy(asc(records.id)).limit(10);
});

application.gateway('records', {
  queries: [MyRecords],
  commands: [Record.create],
  authorizeCommand: ({ principal }) => Boolean(principal.id),
  deployment: { namespace: 'neutral-imported-default-system', cursorSecret: { name: 'neutral-records-cursors', key: 'key' } },
});

export const composition = application.composition;
`;

const migration = `CREATE TABLE neutral_records (
  id text PRIMARY KEY,
  owner_id text NOT NULL DEFAULT nullif(current_setting('archimancy.principal.id', true), ''),
  body text NOT NULL
);
`;

async function files(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
}

describe('imported column default capture', () => {
  it('keeps the imported default binding in the generated query callback that declares the table', async () => {
    const root = await mkdtemp(join(tmpdir(), 'neutral-imported-default-'));
    try {
      await mkdir(join(root, 'migrations/meta'), { recursive: true });
      await writeFile(join(root, 'migrations/0000_records.sql'), migration);
      await writeFile(join(root, 'migrations/meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql',
        entries: [{ idx: 0, version: '7', when: 1763424000000, tag: '0000_records', breakpoints: true }] }));
      const entrypoint = join(root, 'application.ts');
      await writeFile(entrypoint, entrypointSource);
      const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
      if (!discovered.ok) throw new Error(discovered.error.message);
      const outDir = join(root, 'emitted');
      await emitGeneratedApplicationReactive({ graph: discovered.value.graph, entrypoint, outDir, executionTarget: 'local' });
      const generated = (await files(outDir)).filter(path => path.endsWith('.generated.ts'));
      const declaring = [];
      for (const path of generated) {
        const source = await readFile(path, 'utf8');
        if (source.includes('.default(authenticatedPrincipalId)')) declaring.push({ path, source });
      }
      expect(declaring.length).toBeGreaterThan(0);
      for (const { path, source } of declaring) {
        expect(source).toMatch(/import \{[^}]*\bauthenticatedPrincipalId\b[^}]*\} from ['"]@archimancy\/archimancy\/drizzle['"]/u);
        // Evaluating the module declares the table; a dropped import throws here.
        // static-import-exception: the generated callback module exists only after emission.
        const module = await import(pathToFileURL(path).href);
        expect(module).toBeDefined();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('keeps the imported default binding in a generated callback module (workflows, jobs, processors, HTTP)', () => {
    const module = generatedCallbackFactoryModule({
      exportName: 'createCallback',
      injectedIdentifiers: [],
      source: 'async function step(input) { return records.ownerId.name + input.id; }',
      dependencies: {
        resolveDir: '/neutral',
        source: `import { authenticatedPrincipalId } from '@archimancy/archimancy/drizzle';
import { pgTable, text } from 'drizzle-orm/pg-core';
const records = pgTable('neutral_records', { id: text('id').primaryKey(), ownerId: text('owner_id').notNull().default(authenticatedPrincipalId) });`,
      },
    });
    expect(module).toMatch(/import \{ authenticatedPrincipalId \} from ['"]@archimancy\/archimancy\/drizzle['"]/u);
  });
});
