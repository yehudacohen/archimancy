import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  applicationAgenticStartDefinition,
  applicationStartTemplateRevision,
  renderApplicationAgenticStartManagedPackage,
  renderApplicationAgenticStartTemplates,
} from '@archimancy/start-agentic';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type ApplicationStartUpdateCommand,
  applyApplicationStartUpdate,
  checkApplicationStartUpdate,
} from '../src/application-start-update-command.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('archimancy start update with Agentic Start modules', () => {
  it('adds a stateful module from the tracked selection and writes its migration', async () => {
    const root = await leanProject([]);
    const productSource = "export const productOwned = 'kept';\n";
    await writeFile(join(root, 'src/product.ts'), productSource);
    await editLineage(root, lineage => ({ ...lineage, modules: ['integrations'] }));

    const report = await checkApplicationStartUpdate(root);
    expect(report.updateAvailable).toBe(true);
    expect(report.conflicts).toBe(false);
    expect(report.moduleChanges).toEqual([expect.objectContaining({
      module: 'integrations',
      change: 'added',
      tables: ['integration_connections'],
    })]);
    expect(report.paths.filter(({ state }) => state === 'upstream-added').map(({ path }) => path))
      .toContain('src/features/integrations/model.ts');

    const commands = recorder();
    const result = await applyApplicationStartUpdate(root, { run: commands.run });
    expect(commands.names).toEqual(['bun install', 'bun run db:generate', 'bun run generate-routes']);
    expect(result.applied).toEqual(expect.arrayContaining([
      'package.json',
      'src/application.ts',
      'src/database-schema.ts',
      'src/features/integrations/model.ts',
      'src/routes/integrations.tsx',
    ]));
    expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).dependencies)
      .toHaveProperty('@archimancy/integrations', 'workspace:*');
    expect(await lineageOf(root)).toMatchObject({
      apiVersion: 'archimancy.startLineage/v1alpha3',
      modules: ['integrations'],
      appliedModules: ['integrations'],
    });
    expect(result.preserved).toContain('src/product.ts');
    expect(await readFile(join(root, 'src/product.ts'), 'utf8')).toBe(productSource);
    expect(result.report).toMatchObject({ updateAvailable: false, conflicts: false, moduleChanges: [] });
  });

  it('retains a removed module\'s tables until an approved data disposition retires them', async () => {
    const root = await leanProject(['integrations']);
    await writeFile(join(root, 'package.json'), withApplicationEntry(await readFile(join(root, 'package.json'), 'utf8')));
    await editLineage(root, lineage => ({ ...lineage, modules: [] }));

    const removal = recorder();
    const retained = await applyApplicationStartUpdate(root, { run: removal.run });
    expect(retained.report.moduleChanges).toEqual([expect.objectContaining({
      module: 'integrations',
      change: 'retirement-pending',
    })]);
    expect(removal.names).toEqual(['bun install', 'bun run generate-routes']);
    expect(retained.removed).toEqual(expect.arrayContaining([
      'src/features/integrations/model.ts',
      'src/features/integrations/view.tsx',
      'src/routes/integrations.tsx',
      'test/integrations.test.ts',
    ]));
    await access(join(root, 'src/features/integrations/schema.ts'));
    expect(await readFile(join(root, 'src/database-schema.ts'), 'utf8'))
      .toContain("from './features/integrations/schema';");
    expect(await readFile(join(root, 'src/application.ts'), 'utf8')).not.toContain('integrations');
    const retainedPackage = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    expect(retainedPackage.dependencies).toHaveProperty('@archimancy/integrations');
    expect(retainedPackage.dependencies).toHaveProperty('application-owned', '1.0.0');
    expect(await lineageOf(root)).toMatchObject({
      modules: [],
      appliedModules: [],
      retainedModules: {
        integrations: {
          tables: ['integration_connections'],
          types: ['integration_connection_kind', 'integration_connection_state'],
        },
      },
    });
    const pending = await checkApplicationStartUpdate(root);
    expect(pending.updateAvailable).toBe(false);

    await editLineage(root, lineage => ({
      ...lineage,
      dataDispositions: {
        integrations: {
          disposition: 'verified-empty',
          approvedBy: 'product-owner',
          approvedAt: '2026-11-23T23:00:00Z',
        },
      },
    }));
    const failing = recorder({ failOnce: 'bun run db:generate' });
    await expect(applyApplicationStartUpdate(root, { run: failing.run }))
      .rejects.toThrow('simulated bun run db:generate failure');
    expect((await lineageOf(root)).retainedModules).toBeDefined();
    const guards = await journalTags(root);
    expect(guards).toHaveLength(1);
    const guardSource = await readFile(join(root, 'drizzle', `${guards[0]}.sql`), 'utf8');
    expect(guardSource).toContain('"integration_connections"');

    const retry = recorder();
    const retired = await applyApplicationStartUpdate(root, { run: retry.run });
    expect(retry.names).toEqual(['bun install', 'bun run db:generate']);
    expect(await journalTags(root)).toEqual(guards);
    await expect(access(join(root, 'src/features/integrations/schema.ts'))).rejects.toThrow();
    expect(await readFile(join(root, 'src/database-schema.ts'), 'utf8')).not.toContain('integrations');
    const retiredPackage = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    expect(retiredPackage.dependencies).not.toHaveProperty('@archimancy/integrations');
    expect(retiredPackage.dependencies).toHaveProperty('application-owned', '1.0.0');
    expect(await lineageOf(root)).not.toHaveProperty('retainedModules');
    expect(retired.report).toMatchObject({ updateAvailable: false, conflicts: false });

    await editLineage(root, lineage => ({ ...lineage, modules: ['integrations'] }));
    const readd = recorder();
    await applyApplicationStartUpdate(root, { run: readd.run });
    expect(readd.names).toEqual(['bun install', 'bun run db:generate', 'bun run generate-routes']);
    await access(join(root, 'src/features/integrations/model.ts'));
  });

  it('refuses to remove a module whose source the product edited', async () => {
    const root = await leanProject(['integrations']);
    const model = join(root, 'src/features/integrations/model.ts');
    await writeFile(model, `${await readFile(model, 'utf8')}\n// product edit\n`);
    await editLineage(root, lineage => ({ ...lineage, modules: [] }));

    await expect(applyApplicationStartUpdate(root, { run: recorder().run }))
      .rejects.toThrow('src/features/integrations/model.ts');
    expect(await readFile(model, 'utf8')).toContain('// product edit');
    expect(await lineageOf(root)).toMatchObject({ appliedModules: ['integrations'] });
  });

  it('refuses an incomplete data disposition', async () => {
    const root = await leanProject(['integrations']);
    await editLineage(root, lineage => ({
      ...lineage,
      modules: [],
      dataDispositions: { integrations: { disposition: 'archived', approvedBy: 'owner', approvedAt: '2026-11-23T23:00:00Z' } },
    }));
    await expect(checkApplicationStartUpdate(root)).rejects.toThrow('must name the authorized archive');
  });

  it('guards a verified-empty retirement on PostgreSQL', async () => {
    const root = await leanProject(['integrations']);
    await editLineage(root, lineage => ({
      ...lineage,
      modules: [],
      dataDispositions: {
        integrations: { disposition: 'verified-empty', approvedBy: 'owner', approvedAt: '2026-11-23T23:00:00Z' },
      },
    }));
    await applyApplicationStartUpdate(root, { run: recorder().run });
    const [guard] = await journalTags(root);
    const guardSql = await readFile(join(root, 'drizzle', `${guard}.sql`), 'utf8');
    const database = new PGlite();
    try {
      await database.exec('CREATE TABLE "integration_connections" (id uuid PRIMARY KEY, name text NOT NULL);');
      await database.exec("INSERT INTO \"integration_connections\" VALUES ('00000000-0000-4000-8000-000000000001', 'kept');");
      await expect(database.exec(guardSql)).rejects.toThrow('integration_connections still holds rows');
      await database.exec('DELETE FROM "integration_connections";');
      await database.exec('CREATE TABLE "product_links" (connection uuid REFERENCES "integration_connections"(id));');
      await expect(database.exec(guardSql)).rejects.toThrow('another table still references its tables');
      await database.exec('DROP TABLE "product_links";');
      await database.exec(guardSql);
      await database.exec('DROP TABLE "integration_connections";');
      await database.exec(guardSql);
    } finally {
      await database.close();
    }
  });
});

async function leanProject(modules: readonly string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-start-modules-'));
  roots.push(root);
  const selection = { modules };
  const templates = await renderApplicationAgenticStartTemplates('modules-app', selection);
  const managed = renderApplicationAgenticStartManagedPackage('modules-app', selection, 'workspace:*');
  for (const [path, source] of Object.entries({ ...templates, 'package.json': managed })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  const files = Object.fromEntries(
    Object.entries({ ...templates, 'package.json': managed }).map(([path, source]) => [path, digest(source)]),
  );
  await writeFile(join(root, '.archimancy-start.json'), JSON.stringify({
    apiVersion: 'archimancy.startLineage/v1alpha3',
    start: 'agentic',
    startVersion: applicationAgenticStartDefinition.version,
    generatorVersion: applicationAgenticStartDefinition.version,
    projectName: 'modules-app',
    modules,
    appliedModules: modules,
    packageVersion: 'workspace:*',
    templateRevision: applicationStartTemplateRevision(files),
    files,
  }, null, 2));
  return root;
}

function withApplicationEntry(source: string): string {
  const manifest = JSON.parse(source);
  manifest.dependencies['application-owned'] = '1.0.0';
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

async function lineageOf(root: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(root, '.archimancy-start.json'), 'utf8'));
}

async function editLineage(
  root: string,
  edit: (lineage: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  await writeFile(join(root, '.archimancy-start.json'), JSON.stringify(edit(await lineageOf(root)), null, 2));
}

async function journalTags(root: string): Promise<string[]> {
  try {
    const journal = JSON.parse(await readFile(join(root, 'drizzle/meta/_journal.json'), 'utf8'));
    return journal.entries.map((entry: { tag: string }) => entry.tag);
  } catch {
    return [];
  }
}

/**
 * Stands in for the project's commands. `drizzle-kit generate --custom`
 * records a journal entry and an empty migration, as drizzle-kit does.
 */
function recorder(options: { readonly failOnce?: string } = {}) {
  const names: string[] = [];
  let failed = false;
  return {
    names,
    async run(command: ApplicationStartUpdateCommand) {
      const name = [command.executable, ...command.arguments].join(' ');
      names.push(name.startsWith('bun x drizzle-kit generate --custom') ? 'custom guard' : name);
      if (name.startsWith('bun x drizzle-kit generate --custom')) {
        const custom = command.arguments.find(argument => argument.startsWith('--name='))?.slice('--name='.length);
        const tags = await journalTags(command.cwd);
        const tag = `${String(tags.length).padStart(4, '0')}_${custom}`;
        await mkdir(join(command.cwd, 'drizzle/meta'), { recursive: true });
        await writeFile(join(command.cwd, 'drizzle/meta/_journal.json'), JSON.stringify({
          entries: [...tags, tag].map((entry, idx) => ({ idx, tag: entry })),
        }));
        await writeFile(join(command.cwd, 'drizzle', `${tag}.sql`), '-- Custom SQL migration file\n');
      }
      if (options.failOnce === name && !failed) {
        failed = true;
        throw new Error(`simulated ${name} failure`);
      }
    },
  };
}

function digest(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}
