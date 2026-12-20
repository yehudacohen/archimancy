import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * Starters `bun create archimancy` generates. Each one compiles with the real compiler and runs on the Local
 * runtime with `archimancy dev`; the create-archimancy tests generate and compile every entry here. Add a starter
 * only when it meets the same bar.
 */
export type StarterTemplateId = 'api';

export interface StarterTemplateDescriptor {
  readonly id: StarterTemplateId;
  readonly title: string;
  readonly summary: string;
}

export interface RenderStarterTemplateOptions {
  readonly projectName: string;
  readonly template: StarterTemplateId;
  readonly archimancyVersion?: string;
}

export interface ScaffoldStarterTemplateOptions {
  readonly targetDirectory: string;
  readonly template: StarterTemplateId;
  readonly projectName?: string;
  readonly archimancyVersion?: string;
  readonly progress?: (event: { readonly message: string }) => void;
}

export interface ScaffoldStarterTemplateResult {
  readonly projectName: string;
  readonly targetDirectory: string;
  readonly template: StarterTemplateId;
  readonly files: readonly string[];
}

export const DEFAULT_STARTER_TEMPLATE: StarterTemplateId = 'api';

export const STARTER_TEMPLATE_CATALOG: readonly StarterTemplateDescriptor[] = Object.freeze([
  {
    id: 'api',
    title: 'HTTP API',
    summary: 'One PostgreSQL model with list and create routes, runnable locally with archimancy dev and deployable to AWS EKS.',
  },
]);

const CATALOG_BY_ID = new Map<StarterTemplateId, StarterTemplateDescriptor>(
  STARTER_TEMPLATE_CATALOG.map((descriptor) => [descriptor.id, descriptor]),
);

export function isStarterTemplateId(value: string): value is StarterTemplateId {
  // typecast: map membership check narrows StarterTemplateId
  return CATALOG_BY_ID.has(value as StarterTemplateId);
}

export function getStarterTemplate(id: StarterTemplateId): StarterTemplateDescriptor {
  const descriptor = CATALOG_BY_ID.get(id);
  if (!descriptor) {
    throw new Error(
      `Unknown Archimancy template ${JSON.stringify(id)}. Available templates: ${STARTER_TEMPLATE_CATALOG.map((t) => t.id).join(', ')}.`,
    );
  }
  return descriptor;
}

export function formatStarterTemplateMenu(): string {
  const lines = ['Archimancy starters:', ''];
  STARTER_TEMPLATE_CATALOG.forEach((item, index) => {
    lines.push(`  ${index + 1}. ${item.id.padEnd(12)} ${item.title}`);
    lines.push(`     ${item.summary}`);
  });
  lines.push('', 'For the full product starter (needs a Kubernetes context), use --start agentic.');
  return `${lines.join('\n')}\n`;
}

function sanitizePackageName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  return cleaned || 'archimancy-app';
}

const identitySchemaFile = [
  '/**',
  ' * Who can sign in: people identified by an email address. In production Ory uses this schema; the Local',
  ' * runtime signs you in as a local developer, so development needs no accounts.',
  ' */',
  'export const identitySchema = JSON.stringify({',
  "  $id: 'https://schemas.example.com/person.json',",
  "  $schema: 'http://json-schema.org/draft-07/schema#',",
  "  type: 'object',",
  '  properties: {',
  '    traits: {',
  "      type: 'object',",
  '      properties: {',
  "        email: { type: 'string', format: 'email', 'ory.sh/kratos': { credentials: { password: { identifier: true } } } },",
  '      },',
  "      required: ['email'],",
  '      additionalProperties: false,',
  '    },',
  '  },',
  '});',
  '',
].join('\n');

const notesMigration = [
  'CREATE TABLE "notes" (',
  '\t"id" text PRIMARY KEY NOT NULL,',
  '\t"body" text NOT NULL,',
  '\t"created_at" timestamp with time zone DEFAULT now() NOT NULL',
  ');',
  '',
].join('\n');

const notesMigrationSnapshot = {
  id: '4dafed4f-613e-420e-899f-f7219e558987',
  prevId: '00000000-0000-0000-0000-000000000000',
  version: '7',
  dialect: 'postgresql',
  tables: {
    'public.notes': {
      name: 'notes',
      schema: '',
      columns: {
        id: { name: 'id', type: 'text', primaryKey: true, notNull: true },
        body: { name: 'body', type: 'text', primaryKey: false, notNull: true },
        created_at: { name: 'created_at', type: 'timestamp with time zone', primaryKey: false, notNull: true, default: 'now()' },
      },
      indexes: {},
      foreignKeys: {},
      compositePrimaryKeys: {},
      uniqueConstraints: {},
      policies: {},
      checkConstraints: {},
      isRLSEnabled: false,
    },
  },
  enums: {},
  schemas: {},
  sequences: {},
  roles: {},
  policies: {},
  views: {},
  _meta: { columns: {}, schemas: {}, tables: {} },
};

const notesMigrationJournal = {
  version: '7',
  dialect: 'postgresql',
  entries: [{ idx: 0, version: '7', when: 1796879445193, tag: '0000_init', breakpoints: true }],
};

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function renderApiStarter(projectName: string, archimancyVersion: string): Record<string, string> {
  return {
    'package.json': json({
      name: projectName,
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: {
        dev: 'archimancy dev --profile local',
        check: 'archimancy dev --profile local --admit-only',
        'db:generate': 'drizzle-kit generate',
        test: 'vitest run',
      },
      dependencies: {
        '@archimancy/archimancy': archimancyVersion,
        // The Local runtime and production run durable work on Rivet; the compiler's generated code imports it.
        '@archimancy/runtime-rivet': archimancyVersion,
        '@archimancy/runtimes': archimancyVersion,
        'drizzle-orm': '^0.45.1',
      },
      devDependencies: {
        '@archimancy/cli': archimancyVersion,
        'drizzle-kit': '0.31.10',
        typescript: '^5.8.2',
        vitest: '^4.1.11',
      },
      archimancy: { template: 'api', entrypoint: 'src/application.ts', compositionName: 'composition' },
    }),
    'tsconfig.json': json({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
      },
      include: ['src', 'test'],
    }),
    'drizzle.config.ts': [
      "import { defineConfig } from 'drizzle-kit';",
      '',
      "export default defineConfig({ dialect: 'postgresql', schema: './src/schema.ts', out: './drizzle' });",
      '',
    ].join('\n'),
    'drizzle/0000_init.sql': notesMigration,
    'drizzle/meta/0000_snapshot.json': json(notesMigrationSnapshot),
    'drizzle/meta/_journal.json': json(notesMigrationJournal),
    'src/app.ts': [
      "import { app } from '@archimancy/archimancy';",
      '',
      `export const application = app('${projectName}', { namespace: '${projectName}-system' });`,
      '',
    ].join('\n'),
    'src/schema.ts': [
      "import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';",
      '',
      "export const notes = pgTable('notes', {",
      "  id: text('id').primaryKey(),",
      "  body: text('body').notNull(),",
      "  createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),",
      '});',
      '',
    ].join('\n'),
    'src/identity-schema.ts': identitySchemaFile,
    'src/environments.ts': [
      "import { defineEnvironments } from '@archimancy/runtimes';",
      "import { defineAwsEksRuntime } from '@archimancy/runtimes/aws-eks';",
      "import { defineLocalRuntime } from '@archimancy/runtimes/local';",
      "import { application } from './app';",
      "import { identitySchema } from './identity-schema';",
      '',
      '/** Where this program runs: the Local runtime for development, AWS EKS for production. */',
      'export const environments = defineEnvironments(application, {',
      '  // Each environment binds these databases in its profile: PostgreSQL in a container locally, a PostgreSQL cluster on EKS.',
      "  databases: ['main'],",
      '  identity: { schema: identitySchema },',
      '  local: defineLocalRuntime(),',
      "  production: defineAwsEksRuntime({ environment: 'production' }),",
      '});',
      '',
    ].join('\n'),
    'src/application.ts': [
      "import { TransactionalDatabase, type } from '@archimancy/archimancy';",
      "import { application } from './app';",
      "import { environments } from './environments';",
      "import { notes } from './schema';",
      '',
      "// The program asks for a transactional database named `main`; each environment's profile supplies the real one.",
      "const provider = application.inject(TransactionalDatabase.named('main'));",
      "const database = application.database.bind('main', { provider, schema: { notes }, migrations: '../drizzle' });",
      "export const Note = application.model(notes, { name: 'Note', database });",
      '',
      'export const AllNotes = Note.view({',
      '  input: type({}),',
      '  output: Note.schema.select.array(),',
      '  database,',
      '  authorize: () => true,',
      '  budgets: { maxRows: 50 },',
      '}, function allNotes(_input, context) {',
      '  return context.select(Note).orderBy(note => note.id.asc());',
      '});',
      'AllNotes.public({ anonymous: true });',
      '',
      `const http = application.http('api', { namespace: '${projectName}-system' });`,
      "export const listNotes = http.get('list-notes', '/notes', AllNotes);",
      "export const addNote = http.post('add-note', '/notes', {",
      "  input: type({ body: 'string > 0' }),",
      "  output: type({ id: 'string' }),",
      '  authorize: () => true,',
      '}, async request => {',
      '  const note = await Note.create({ id: crypto.randomUUID(), body: request.input.body });',
      '  return { id: note.value.id };',
      '});',
      '',
      'export { application, environments };',
      'export const composition = application.composition;',
      '',
    ].join('\n'),
    'test/application.test.ts': [
      "import { applicationGraphFor } from '@archimancy/archimancy';",
      "import { describe, expect, it } from 'vitest';",
      "import { composition, environments } from '../src/application';",
      '',
      `describe('${projectName}', () => {`,
      "  it('composes one application with local and production environments', () => {",
      '    expect(applicationGraphFor(composition)).toBeDefined();',
      "    expect(Object.keys(environments.environments)).toEqual(['local', 'production']);",
      '  });',
      '});',
      '',
    ].join('\n'),
    'README.md': [
      `# ${projectName}`,
      '',
      'An HTTP API built with Archimancy: one PostgreSQL model with list and create routes.',
      '',
      '```sh',
      'bun install',
      'bun run dev',
      '```',
      '',
      '`bun run dev` starts PostgreSQL and Rivet in Docker, runs the application on the Local runtime, and prints',
      'its routes. In another terminal:',
      '',
      '```sh',
      `curl -X POST http://127.0.0.1:3000/notes -H 'content-type: application/json' -H 'idempotency-key: first-note' -d '{"body":"hello"}'`,
      `curl 'http://127.0.0.1:3000/notes?input=%7B%7D'`,
      '```',
      '',
      'A command such as `POST /notes` takes an `idempotency-key` header, so a retried request creates one note, not two.',
      '',
      'Change a handler in `src/application.ts` while `bun run dev` runs and the next request uses the new code.',
      'To change the table, edit `src/schema.ts` and run `bun run db:generate` to add a migration.',
      '',
    ].join('\n'),
  };
}

export function renderStarterTemplate(options: RenderStarterTemplateOptions): Record<string, string> {
  getStarterTemplate(options.template);
  return renderApiStarter(sanitizePackageName(options.projectName), options.archimancyVersion ?? '^0.1.0');
}

export async function scaffoldStarterTemplate(
  options: ScaffoldStarterTemplateOptions,
): Promise<ScaffoldStarterTemplateResult> {
  const targetDirectory = resolve(options.targetDirectory);
  const projectName = sanitizePackageName(options.projectName ?? basename(targetDirectory));
  const descriptor = getStarterTemplate(options.template);
  options.progress?.({ message: `Creating ${projectName} from the ${descriptor.id} starter in ${targetDirectory}` });
  const files = renderStarterTemplate({
    projectName,
    template: descriptor.id,
    ...(options.archimancyVersion ? { archimancyVersion: options.archimancyVersion } : {}),
  });
  await mkdir(targetDirectory, { recursive: true });
  const written: string[] = [];
  for (const [relativePath, content] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const fullPath = join(targetDirectory, relativePath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, 'utf8');
    written.push(relativePath);
  }
  return Object.freeze({ projectName, targetDirectory, template: descriptor.id, files: Object.freeze(written) });
}
