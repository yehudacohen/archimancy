// typecast-file-boundary: Module tests inspect emitted files and manifests after asserting their generated shape.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as billingSchemaExports from '@archimancy/billing/schema';
import { discoverApplicationGraph } from '@archimancy/compiler';
import * as dataLifecycleSchemaExports from '@archimancy/data-lifecycle/schema';
import {
  applicationAgenticStartModules,
  applicationAgenticStartSelection,
  createApplicationAgenticStart,
  renderApplicationAgenticStartManagedPackage,
  renderApplicationAgenticStartTemplates,
  resolveApplicationAgenticStartModules,
} from '@archimancy/start-agentic';
import * as usageSchemaExports from '@archimancy/usage/schema';
import { afterEach, describe, expect, it } from 'vitest';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

const featurePackages = [
  '@archimancy/agents',
  '@archimancy/approvals',
  '@archimancy/artifacts',
  '@archimancy/billing',
  '@archimancy/conversations',
  '@archimancy/data-lifecycle',
  '@archimancy/documents',
  '@archimancy/evals',
  '@archimancy/integrations',
  '@archimancy/knowledge',
  '@archimancy/notifications',
  '@archimancy/operations-ui',
  '@archimancy/research',
  '@archimancy/usage',
];

describe('Agentic Start modules', () => {
  it('renders a lean shell that carries no feature source, schema or package', async () => {
    const files = await renderApplicationAgenticStartTemplates('lean-app', {});
    const paths = Object.keys(files);

    expect(paths).toEqual(expect.arrayContaining([
      'src/app.ts',
      'src/application.ts',
      'src/database-schema.ts',
      'src/navigation.ts',
      'src/providers.ts',
      'src/routes/__root.tsx',
      'src/routes/index.tsx',
      'test/application.test.ts',
    ]));
    expect(paths.filter(path => path.startsWith('src/features/'))).toEqual([]);
    expect(paths).not.toContain('drizzle-after-framework/zzzz_agentic_product_catalog.sql');
    expect(files['src/database-schema.ts']).not.toContain('./features/');
    expect(files['src/database-schema.ts']).toContain("export * from './product-schema';");
    expect(files['src/application.ts']).not.toContain('./features/');
    expect(files['src/application.ts']).toContain("export * from './product';");
    expect(files['src/application.ts']).toContain("import './providers';");
    expect(files['src/navigation.ts']).toContain('export const navigation: readonly NavigationEntry[] = [\n  ...productNavigation,\n];');
    const manifest = JSON.parse(
      renderApplicationAgenticStartManagedPackage('lean-app', {}, '^0.1.0'),
    ) as { dependencies: Record<string, string>; scripts: Record<string, string> };
    for (const name of featurePackages) {
      expect(manifest.dependencies).not.toHaveProperty(name);
    }
    expect(manifest.dependencies['@archimancy/start-agentic']).toBe('^0.1.0');
    expect(manifest.dependencies.postgres).toBe('3.4.9 || 3.4.11 || 3.4.12');
    // Profiles are the only assembly selector; the compile check names one so
    // a module's Drizzle history compiles through the selected database.
    expect(manifest.scripts['app:check']).toContain('--profile starter');
  });

  it('adds exactly the selected module files and rendered entries', async () => {
    const lean = await renderApplicationAgenticStartTemplates('lean-app', {});
    const selected = await renderApplicationAgenticStartTemplates('lean-app', {
      modules: ['integrations'],
    });
    const added = Object.keys(selected).filter(path => !(path in lean)).sort();
    const changed = Object.keys(lean)
      .filter(path => selected[path] !== lean[path])
      .sort();

    expect(added).toEqual([
      'src/features/integrations/model.ts',
      'src/features/integrations/schema.ts',
      'src/features/integrations/view.tsx',
      'src/routes/integrations.tsx',
      'test/integrations.test.ts',
    ]);
    expect(changed).toEqual([
      'src/application.ts',
      'src/database-schema.ts',
      'src/navigation.ts',
    ]);
    expect(selected['src/application.ts']).toContain(
      "export { IntegrationConnection, IntegrationConnections } from './features/integrations/model';",
    );
    expect(selected['src/database-schema.ts']).toContain(
      "from './features/integrations/schema';",
    );
    expect(selected['src/navigation.ts']).toContain("{ to: '/integrations', label: 'Integrations' },");
    const leanPackage = JSON.parse(
      renderApplicationAgenticStartManagedPackage('lean-app', {}, '^0.1.0'),
    ) as { dependencies: Record<string, string> };
    const selectedPackage = JSON.parse(
      renderApplicationAgenticStartManagedPackage('lean-app', { modules: ['integrations'] }, '^0.1.0'),
    ) as { dependencies: Record<string, string> };
    expect(Object.keys(selectedPackage.dependencies).filter(name => !(name in leanPackage.dependencies)))
      .toEqual(['@archimancy/integrations']);
  });

  it('exports every module table at the top level, where drizzle-kit discovers it', async () => {
    const files = await renderApplicationAgenticStartTemplates('lean-app', { modules: ['billing'] });
    expect(files['src/database-schema.ts']).toContain("export * from './features/billing/schema';");
    const billingSchema = files['src/features/billing/schema.ts'] ?? '';
    expect(billingSchema).toContain("export * from '@archimancy/billing/schema';");
    expect(billingSchema).toContain("export * from '@archimancy/usage/schema';");
    const topLevel = new Set<unknown>([...Object.values(billingSchemaExports), ...Object.values(usageSchemaExports)]);
    const grouped = [
      ...Object.values(billingSchemaExports.applicationBillingSchema),
      ...Object.values(usageSchemaExports.applicationUsageSchema),
    ];
    expect(grouped.length).toBeGreaterThan(0);
    expect(grouped.filter(table => !topLevel.has(table))).toEqual([]);
  });

  it('exports the data-lifecycle table the workspaces module registers, so its migration creates it', async () => {
    const files = await renderApplicationAgenticStartTemplates('lean-app', { modules: ['workspaces'] });
    expect(files['src/features/workspaces/schema.ts']).toContain("export * from '@archimancy/data-lifecycle/schema';");
    const schema = applicationAgenticStartModules.workspaces?.schema;
    if (!schema || schema.exports === 'all') throw new Error('Expected named workspaces schema exports');
    expect(schema.tables).toContain('data_lifecycle_requests');
    const exported = new Set<unknown>(schema.exports.map(name => (dataLifecycleSchemaExports as Record<string, unknown>)[name]).filter(Boolean));
    const grouped = Object.values(dataLifecycleSchemaExports.applicationDataLifecycleSchema);
    expect(grouped.length).toBeGreaterThan(0);
    expect(grouped.filter(table => !exported.has(table))).toEqual([]);
    expect(exported.has(dataLifecycleSchemaExports.applicationDataLifecycleState)).toBe(true);
    for (const name of schema.exports) {
      expect(files['src/database-schema.ts']).toContain(name);
    }
  });

  it('keeps only the schema of a retained module so no migration drops its tables', async () => {
    const retained = await renderApplicationAgenticStartTemplates('lean-app', {
      retainedModules: ['integrations'],
    });

    expect(Object.keys(retained).filter(path => path.includes('integrations')))
      .toEqual(['src/features/integrations/schema.ts']);
    expect(retained['src/database-schema.ts']).toContain("from './features/integrations/schema';");
    expect(retained['src/application.ts']).not.toContain('integrations');
    expect(retained['src/navigation.ts']).not.toContain('integrations');
    const manifest = JSON.parse(
      renderApplicationAgenticStartManagedPackage('lean-app', { retainedModules: ['integrations'] }, '^0.1.0'),
    ) as { dependencies: Record<string, string> };
    expect(manifest.dependencies['@archimancy/integrations']).toBe('^0.1.0');
  });

  it('refuses unknown, duplicate and preset-combined selections before writing', () => {
    expect(() => resolveApplicationAgenticStartModules(['billing-portal'])).toThrow(
      'Unknown Agentic Start module "billing-portal"',
    );
    expect(() => resolveApplicationAgenticStartModules(['integrations', 'integrations']))
      .toThrow('is selected twice');
    expect(() => applicationAgenticStartSelection({ example: 'product', modules: ['integrations'] }))
      .toThrow('complete overlay and takes no Agentic Start modules');
    expect(() => applicationAgenticStartSelection({
      modules: ['integrations'],
      retainedModules: ['integrations'],
    })).toThrow('both selected and retained');
  });

  it('keeps the catalog closed: prerequisites exist and no module requires itself transitively', () => {
    const visit = (id: string, path: readonly string[]): void => {
      const module = applicationAgenticStartModules[id];
      expect(module, `${path.join(' -> ')} names an unknown module`).toBeDefined();
      expect(path).not.toContain(id);
      for (const required of module?.requires ?? []) visit(required, [...path, id]);
    };
    for (const id of Object.keys(applicationAgenticStartModules)) visit(id, []);
  });

  it('records the selection as tracked metadata at creation', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'archimancy-start-modules-'));
    temporaryDirectories.push(parent);
    const target = join(parent, 'connections-app');

    const result = await createApplicationAgenticStart({
      targetDirectory: target,
      archimancyVersion: 'workspace:*',
      install: false,
      modules: ['integrations'],
      run: () => writeOfficialScaffold(target),
    });

    expect(result.example).toBeUndefined();
    expect(result.modules).toEqual(['integrations']);
    const lineage = JSON.parse(await readFile(join(target, '.archimancy-start.json'), 'utf8'));
    expect(lineage).toMatchObject({
      apiVersion: 'archimancy.startLineage/v1alpha3',
      modules: ['integrations'],
      appliedModules: ['integrations'],
    });
    expect(lineage).not.toHaveProperty('example');
    expect(Object.keys(lineage.files)).toContain('src/features/integrations/model.ts');
  });

  it('discovers no feature nodes in the lean shell and only the module nodes it adds', async () => {
    const temporaryRoot = join(process.cwd(), '.archimancy-tmp');
    await mkdir(temporaryRoot, { recursive: true });
    const parent = await mkdtemp(join(temporaryRoot, 'agentic-start-modules-'));
    temporaryDirectories.push(parent);
    const graphs = [];
    for (const modules of [[], ['integrations']]) {
      const target = join(parent, modules.length === 0 ? 'lean-app' : 'connections-app');
      await createApplicationAgenticStart({
        targetDirectory: target,
        projectName: 'modules-app',
        archimancyVersion: 'workspace:*',
        install: false,
        modules,
        run: () => writeOfficialScaffold(target),
      });
      const result = await discoverApplicationGraph(join(target, 'src/application.ts'), 'application');
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      graphs.push(result.value);
    }
    const [lean, selected] = graphs;
    const ids = (graph: typeof lean) => new Set(graph?.nodes.map(node => `${node.kind}:${'id' in node ? node.id : ''}`));
    const leanIds = ids(lean);
    const selectedIds = ids(selected);
    expect([...leanIds].filter(id => id.startsWith('model:'))).toEqual([]);
    expect([...leanIds].every(id => selectedIds.has(id))).toBe(true);
    const added = [...selectedIds].filter(id => !leanIds.has(id));
    expect(added).toContain('model:model.integration-connection');
    expect(added.filter(id => id.startsWith('model:'))).toEqual(['model:model.integration-connection']);
  }, 120_000);
});

async function writeOfficialScaffold(target: string): Promise<void> {
  await mkdir(join(target, 'src/routes'), { recursive: true });
  await writeFile(
    join(target, 'package.json'),
    `${JSON.stringify({
      name: 'upstream',
      scripts: { dev: 'vite --port 3000' },
      dependencies: {
        '@tanstack/react-start': '1.168.28',
        '@tanstack/react-router': '1.168.28',
        react: '^19.1.0',
      },
    })}\n`,
  );
  await writeFile(join(target, 'src/routes/index.tsx'), 'export const upstream = true;\n');
  await writeFile(join(target, 'src/routes/__root.tsx'), 'export const upstream = true;\n');
  await writeFile(join(target, 'src/router.tsx'), 'export const upstream = true;\n');
}
