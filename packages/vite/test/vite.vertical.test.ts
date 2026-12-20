// typecast-file-boundary: Vite plugin tests use minimal structural doubles for the hooks exercised by the generic adapter.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build, type Plugin } from 'vite';
import { describe, expect, it, onTestFinished } from 'vitest';
import { installNativeFixture, nativeFixtureName, nativeFixtureValue } from '../../compiler/test/fixtures/native-package.js';
import {
  type ArchimancyVitePlugin,
  archimancyApplicationCallbacks,
  archimancyVite,
} from '../src/index.js';

const fixtureRoot = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const profileApplication = resolve(fixtureRoot, '../../../compiler/test/fixtures/v09-profile-selected-celld-app.ts');

describe('framework-neutral Archimancy Vite integration', () => {
  it('projects supervised listener bindings only into the development server', () => {
    const names = ['ARCHIMANCY_LOCAL_URL', 'HOST', 'PORT'] as const;
    const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
    try {
      process.env.ARCHIMANCY_LOCAL_URL = 'http://127.0.0.1:45678';
      process.env.HOST = '127.0.0.1';
      process.env.PORT = '45678';
      expect(adapter().config({}, { command: 'serve' })).toMatchObject({ server: { host: '127.0.0.1', port: 45678, strictPort: true } });
      expect(adapter().config({}, { command: 'build' })).not.toHaveProperty('server');
    } finally {
      for (const name of names) {
        const value = previous[name];
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  });

  it('does not add packages configured as noExternal to ssr.external', () => {
    const result = adapter().config({
      resolve: { noExternal: ['@tanstack/start**', '@tanstack/react-start**', '@archimancy/runtime-aws'] },
    }, { command: 'build' });
    expect(result.ssr?.external).not.toContain('@tanstack/react-start');
    expect(result.ssr?.external).not.toContain('@archimancy/runtime-aws');
    expect(result.ssr?.external).toContain('@archimancy/runtime-kubernetes');
  });

  it('offers a focused callback transform for Vite and Vitest application modules', () => {
    const plugin = archimancyApplicationCallbacks({ include: ['src'] });
    plugin.configResolved({ root: '/workspace/product' });
    const source = [
      'const Records = { all() {} };',
      'Record.view(contract, async function records() { return Records.all(); });',
    ].join('\n');
    const transformed = plugin.transform(source, '/workspace/product/src/model.ts');
    expect(transformed?.code).toContain('archimancy.applicationCallbackSource');
    expect(transformed?.code).toContain('Records.all');
    expect(transformed?.map).toBeNull();
    expect(plugin.transform(source, '/workspace/product/test/model.ts')).toBeUndefined();
    expect(plugin.transform(source, '/workspace/product/src/model.generated.ts')).toBeUndefined();
    expect(plugin.transform(source, '/workspace/product/node_modules/example/model.ts')).toBeUndefined();
    expect(plugin.transform(source, '/outside/model.ts')).toBeUndefined();
  });

  it('fails closed when a callback include escapes the Vite workspace', () => {
    const plugin = archimancyApplicationCallbacks({ include: ['../shared'] });
    expect(() => plugin.configResolved({ root: '/workspace/product' })).toThrow(
      /include root must stay inside the Vite workspace/,
    );
  });

  it('preserves authored callback metadata in production SSR modules only', async () => {
    const plugin = adapter();
    plugin.config({}, { command: 'build' });
    await plugin.configResolved({
      root: fixtureRoot,
      build: { outDir: 'dist/server', ssr: true },
    });
    const source = [
      'const WorkspaceActivity = { snapshot() {} };',
      "application.workflow('workspace.digest.v1', contract, async () => WorkspaceActivity.snapshot());",
    ].join('\n');
    const modulePath = join(fixtureRoot, 'runtime-model.ts');
    const instrumented = plugin.transform(source, modulePath, { ssr: true });
    expect(instrumented).toContain('archimancy.applicationCallbackSource');
    expect(instrumented).toContain('WorkspaceActivity.snapshot');
    expect(plugin.transform(source, modulePath, { ssr: false })).toBeUndefined();
  });

  it('emits byte-identical SSR callback provenance from two clean workspace roots', async () => {
    const roots = await Promise.all([
      mkdtemp(join(tmpdir(), 'archimancy-vite-portable-a-')),
      mkdtemp(join(tmpdir(), 'archimancy-vite-portable-b-')),
    ]);
    try {
      const outputs = await Promise.all(roots.map(async (root) => {
        const application = join(root, 'src/application.ts');
        const route = join(root, 'src/routes/workspace.ts');
        const source = [
          `const AuthoredLocation = { file: ${JSON.stringify(route)}, sourceFile: ${JSON.stringify(route)} };`,
          `const AuthoredAlias = { file: ${JSON.stringify(route)}, sourceFile: ${JSON.stringify(route)} };`,
          `const AuthoredNested = { location: { file: ${JSON.stringify(route)}, sourceFile: ${JSON.stringify(route)} } };`,
          "Object.defineProperty({}, Symbol.for('archimancy.handlerSourceModule'), { value: { ...AuthoredAlias } });",
          'application.reconcile(contract, async () => AuthoredLocation);',
          '',
        ].join('\n');
        await mkdir(dirname(route), { recursive: true });
        await writeFile(join(root, 'package.json'), '{"name":"portable-vite-fixture","private":true}\n');
        await writeFile(application, 'export {};\n');
        await writeFile(route, source);
        const plugin = archimancyVite({ application: 'src/application.ts' });
        plugin.config({}, { command: 'build' });
        await plugin.configResolved({ root, build: { outDir: 'dist/server', ssr: true } });
        return { output: plugin.transform(source, route, { ssr: true }), route };
      }));
      const outputA = outputs[0]?.output;
      const outputB = outputs[1]?.output;
      expect(outputA).toContain(`file: ${JSON.stringify(outputs[0]?.route)}`);
      expect(outputA).toContain(`sourceFile: ${JSON.stringify(outputs[0]?.route)}`);
      expect(outputB).toContain(`file: ${JSON.stringify(outputs[1]?.route)}`);
      expect(outputB).toContain(`sourceFile: ${JSON.stringify(outputs[1]?.route)}`);
      expect(outputA).toContain('file: "src/routes/workspace.ts"');
      expect(outputB).toContain('file: "src/routes/workspace.ts"');
      expect(outputA?.match(new RegExp(escapeRegularExpression(roots[0] ?? ''), 'g'))).toHaveLength(6);
      expect(outputB?.match(new RegExp(escapeRegularExpression(roots[1] ?? ''), 'g'))).toHaveLength(6);
      expect(outputA?.replaceAll(roots[0] ?? '', '<authored-root>')).toBe(
        outputB?.replaceAll(roots[1] ?? '', '<authored-root>'),
      );
    } finally {
      await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
    }
  });

  it('injects a selection-scoped Builder toolbar only into supervised development HTML', () => {
    const names = ['ARCHIMANCY_DEV_PORTAL_ORIGIN', 'ARCHIMANCY_DEV_BRIDGE_TOKEN', 'ARCHIMANCY_DEV_REVISION'] as const;
    const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    try {
      process.env.ARCHIMANCY_DEV_PORTAL_ORIGIN = 'http://127.0.0.1:3418';
      process.env.ARCHIMANCY_DEV_BRIDGE_TOKEN = 'selection-capability';
      process.env.ARCHIMANCY_DEV_REVISION = 'sha256:revision';
      const development = adapter();
      development.config({}, { command: 'serve' });
      const transformed = development.transformIndexHtml('<html><body><main>Product</main></body></html>');
      expect(transformed).toContain('data-archimancy-development-only="true"');
      expect(transformed).toContain("'/v1/selections'");
      expect(transformed).toContain("'/v1/bridge-context'");
      expect(transformed).toContain('capturedAtRevision:bridgeContext.revision');
      expect(transformed).toContain('selection-capability');
      expect(transformed).not.toContain('sessionToken');

      const production = adapter();
      production.config({}, { command: 'build' });
      expect(production.transformIndexHtml('<html><body>Product</body></html>')).toBe('<html><body>Product</body></html>');
    } finally {
      for (const name of names) {
        const value = previous[name];
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  });

  it('hydrates framework-owned local runtime values for serve without overriding explicit environment', async () => {
    const names = [
      'ARCHIMANCY_APPLICATION_NAME',
      'ARCHIMANCY_NAMESPACE',
      'ARCHIMANCY_PROFILE_VARIANT',
      'ARCHIMANCY_CURSOR_SECRET',
      'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
      'ARCHIMANCY_OBJECT_STORAGE_ENABLED',
      'ARCHIMANCY_OBJECT_STORAGE_BUCKET',
      'ARCHIMANCY_OBJECT_STORAGE_REGION',
      'ARCHIMANCY_INSTALLATION_SPEC',
    ] as const;
    const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
    try {
      for (const name of names) delete process.env[name];
      process.env.ARCHIMANCY_CURSOR_SECRET = 'explicit-cursor-secret-that-is-long-enough';
      const plugin = adapter();
      plugin.config({}, { command: 'serve' });
      await plugin.configResolved({
        root: fixtureRoot,
        build: { outDir: 'dist/client' },
      });
      await plugin.buildStart();
      expect(process.env.ARCHIMANCY_APPLICATION_NAME).toBe('vite-facade-fixture');
      expect(process.env.ARCHIMANCY_NAMESPACE).toBe('vite-facade-fixture-system');
      expect(process.env.ARCHIMANCY_PROFILE_VARIANT).toBe('starter');
      expect(process.env.ARCHIMANCY_CURSOR_SECRET).toBe(
        'explicit-cursor-secret-that-is-long-enough',
      );
      expect(process.env.ARCHIMANCY_INTERNAL_OPERATION_SECRET).toHaveLength(64);
      expect(process.env.ARCHIMANCY_OBJECT_STORAGE_ENABLED).toBe('false');
    } finally {
      for (const name of names) {
        const value = previous[name];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  }, 120_000);

  it('preserves explicit profile and installation inputs across repeated environment hooks', () => {
    const names = ['ARCHIMANCY_PROFILE_VARIANT', 'ARCHIMANCY_INSTALLATION_SPEC'] as const;
    const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
    try {
      delete process.env.ARCHIMANCY_PROFILE_VARIANT;
      delete process.env.ARCHIMANCY_INSTALLATION_SPEC;
      const plugin = adapter();
      // A first framework pass may establish safe starter defaults before the
      // authored instance/profile is loaded by the host.
      plugin.config({}, { command: 'serve' });
      expect(process.env.ARCHIMANCY_PROFILE_VARIANT).toBe('starter');
      expect(process.env.ARCHIMANCY_INSTALLATION_SPEC).toBe('{}');
      process.env.ARCHIMANCY_PROFILE_VARIANT = 'developer';
      process.env.ARCHIMANCY_INSTALLATION_SPEC = JSON.stringify({
        name: 'neutral-app',
        profile: 'developer',
        providers: { workflows: { endpoint: 'http://127.0.0.1:8080' } },
      });
      plugin.config({}, { command: 'serve' });
      expect(process.env.ARCHIMANCY_PROFILE_VARIANT).toBe('developer');
      expect(process.env.ARCHIMANCY_INSTALLATION_SPEC).toContain('"profile":"developer"');
      expect(process.env.ARCHIMANCY_INSTALLATION_SPEC).toContain('http://127.0.0.1:8080');
    } finally {
      for (const name of names) {
        const value = previous[name];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('materializes the authored profile during the real Vite serve hook', async () => {
    const names = ['ARCHIMANCY_PROFILE_VARIANT', 'ARCHIMANCY_INSTALLATION_SPEC'] as const;
    const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
    try {
      process.env.ARCHIMANCY_PROFILE_VARIANT = 'starter';
      process.env.ARCHIMANCY_INSTALLATION_SPEC = '{}';
      const plugin = archimancyVite({ application: profileApplication, profile: 'starter', installationSpec: {} });
      plugin.config({}, { command: 'serve' });
      await plugin.configResolved({ root: fixtureRoot, build: { outDir: 'dist/profile-client' } });
      await expect(readFile(join(fixtureRoot, '.archimancy/application-facade.json'), 'utf8')).resolves.toContain(
        'profile-selected-celld-proof',
      );
    } finally {
      for (const name of names) {
        const value = previous[name];
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  }, 120_000);

  it('materializes explicit configuration through isolated profile discovery and rejects missing input', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-configured-'));
    try {
      const application = join(fixtureRoot, 'configured-application.ts');
      const configured = archimancyVite({
        application, profile: 'configured',
        configuration: { VITE_FIXTURE_REGISTRY_ORIGIN: 'https://registry.example.test' },
      });
      configured.config({}, { command: 'build' });
      await configured.configResolved({ root, build: { outDir: 'dist/configured-client' } });
      await expect(configured.buildStart()).resolves.toBeUndefined();
      const missing = archimancyVite({ application, profile: 'configured' });
      missing.config({}, { command: 'build' });
      await missing.configResolved({ root, build: { outDir: 'dist/configured-client' } });
      await expect(missing.buildStart()).rejects.toThrow(/Required application configuration VITE_FIXTURE_REGISTRY_ORIGIN is not set/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('keeps profile authority scoped to each independent plugin instance', () => {
    const previous = {
      profile: process.env.ARCHIMANCY_PROFILE_VARIANT,
      installation: process.env.ARCHIMANCY_INSTALLATION_SPEC,
    };
    try {
      process.env.ARCHIMANCY_PROFILE_VARIANT = 'starter';
      process.env.ARCHIMANCY_INSTALLATION_SPEC = '{}';
      const profiled = archimancyVite({ profile: 'developer', installationSpec: { profile: 'developer' } });
      const unprofiled = archimancyVite();
      const concurrent = [profiled, unprofiled].map(plugin => {
        plugin.config({}, { command: 'serve' });
        return plugin;
      });
      expect(concurrent).toHaveLength(2);
      expect(process.env.ARCHIMANCY_PROFILE_VARIANT).toBe('starter');
      expect(process.env.ARCHIMANCY_INSTALLATION_SPEC).toBe('{}');
    } finally {
      if (previous.profile === undefined) delete process.env.ARCHIMANCY_PROFILE_VARIANT;
      else process.env.ARCHIMANCY_PROFILE_VARIANT = previous.profile;
      if (previous.installation === undefined) delete process.env.ARCHIMANCY_INSTALLATION_SPEC;
      else process.env.ARCHIMANCY_INSTALLATION_SPEC = previous.installation;
    }
  });

  it('discovers the ApplicationGraph and generates facades without source regex parsing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-discovery-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    await copyApplicationFixture(root, 'application.ts', 'identity.ts');
    const plugin = adapter();
    expect(plugin.config({ root }, { command: 'serve' })).toMatchObject({
      ssr: { external: expect.arrayContaining([
        '@archimancy/runtime-aws',
        '@archimancy/runtime-hatchet',
        '@archimancy/runtime-kubernetes',
      ]) },
      optimizeDeps: { exclude: expect.arrayContaining([
        '@archimancy/runtime-aws',
        '@archimancy/runtime-hatchet',
        '@archimancy/runtime-kubernetes',
      ]) },
    });
    const generatedRoot = join(root, '.archimancy/generated');
    await mkdir(generatedRoot, { recursive: true });
    await writeFile(join(generatedRoot, 'stale.generated.ts'), 'throw new Error("stale");\n');
    await writeFile(join(generatedRoot, 'adapter-owned.generated.ts'), 'export const adapter = true;\n');
    await writeFile(join(generatedRoot, 'archimancy-vite-files.json'), '["stale.generated.ts"]\n');
    await plugin.configResolved({ root, build: { outDir: 'dist/client' } });
    await expect(readFile(join(generatedRoot, 'gateway.generated.ts'), 'utf8')).resolves.toContain(
      "from '@archimancy/server/kubernetes-gateway'",
    );
    await plugin.buildStart();
    const importer = join(root, 'routes/index.tsx');
    const context = { resolve: async () => ({ id: join(root, 'application.ts') }) };
    expect(await plugin.resolveId.call(context, '#/application', importer, { ssr: false })).toBe('\0archimancy:browser-facade');
    expect(await plugin.resolveId.call(context, '#/application', importer, { ssr: true })).toBe('\0archimancy:server-facade');
    const source = plugin.load('\0archimancy:browser-facade') ?? '';
    expect(source).toContain('GuestBookEntry');
    expect(source).toContain('"create": createApplicationMutationOperation');
    expect(source).toContain('export const CreateEntry = GuestBookEntry["create"]');
    expect(source).toContain('"published": createApplicationQueryOperation');
    expect(source).toContain('export const GuestBookEntryPublished = GuestBookEntry["published"]');
    expect(source).toContain('export const PublishedEntries = GuestBookEntry["published"]');
    expect(source).not.toContain('@archimancy/archimancy');
    const manifest = JSON.parse(await readFile(join(root, '.archimancy/application-facade.json'), 'utf8'));
    expect(manifest.models).toEqual([
      expect.objectContaining({
        name: 'GuestBookEntry',
        operations: [
          expect.objectContaining({
            id: 'GuestBookEntry.create',
            name: 'create',
            exportNames: ['CreateEntry'],
          }),
          expect.objectContaining({
            id: 'GuestBookEntry.published',
            name: 'published',
            exportNames: ['PublishedEntries'],
          }),
        ],
      }),
    ]);
    const gateway = await readFile(join(generatedRoot, 'gateway.generated.ts'), 'utf8');
    expect(gateway).toContain("from '@archimancy/server/kubernetes-gateway'");
    expect(gateway).toContain('"GuestBookEntry.create"');
    expect(gateway).toContain('query:GuestBookEntry.published');
    const generatedFiles = await readdir(generatedRoot);
    expect(generatedFiles).not.toContain('stale.generated.ts');
    expect(generatedFiles).toContain('adapter-owned.generated.ts');
    const identityFile = generatedFiles.find((file) => file.startsWith('identity-'));
    expect(identityFile).toBeDefined();
    const identitySource = await readFile(join(generatedRoot, identityFile ?? ''), 'utf8');
    expect(identitySource).toContain('fixtureAdmission');
    expect(identitySource).toContain(join(root, 'identity'));
  }, 60_000);

  it('bootstraps a clean hosted facade and invalidates every source-driven rebuild', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-fresh-facade-'));
    const fixture = await readFile(
      join(fixtureRoot, 'fresh-browser-facade-application.ts'),
      'utf8',
    );
    const applicationPath = join(root, 'application.ts');
    const browserPath = join(root, 'browser.ts');
    try {
      await symlink(
        resolve(fixtureRoot, '../../../../node_modules'),
        join(root, 'node_modules'),
        'dir',
      );
      await writeFile(applicationPath, fixture);
      await writeFile(browserPath, [
        "import { CreateEntry, PublicRecords, PublicStatus, RecentRecord } from './application';",
        'void [CreateEntry, PublicRecords, PublicStatus, RecentRecord];',
        '',
      ].join('\n'));

      const plugin = adapter({
        application: 'application.ts',
        compositionName: 'freshBrowserFacadeApplication',
      });
      plugin.config({}, { command: 'build' });
      await plugin.configResolved({
        root,
        build: { outDir: 'dist/client' },
      });
      await plugin.buildStart();
      const firstFacade = await readFile(
        join(root, '.archimancy/application-facade.json'),
        'utf8',
      );
      const firstBrowserFacade = plugin.load('\0archimancy:browser-facade') ?? '';
      for (const exported of [
        'CreateEntry',
        'PublicRecords',
        'PublicStatus',
        'RecentRecord',
      ]) {
        expect(firstFacade).toContain(`"${exported}"`);
        expect(firstBrowserFacade).toContain(`export const ${exported}`);
      }
      expect(firstFacade).not.toContain('InternalRecord');
      expect(firstBrowserFacade).not.toContain('InternalRecord');
      const importer = join(root, 'browser.ts');
      const context = {
        resolve: async () => ({ id: applicationPath }),
      };
      expect(await plugin.resolveId.call(
        context,
        './application',
        importer,
        { ssr: false },
      )).toBe('\0archimancy:browser-facade');
      await plugin.generateBundle.handler({}, {
        'assets/browser.js': {
          type: 'chunk',
          fileName: 'assets/browser.js',
          code: firstBrowserFacade,
          modules: { [browserPath]: {} },
        },
      });
      await writeFile(
        join(root, '.archimancy/generated/consumer-owned.ts'),
        'export const consumerOwned = true;\n',
      );
      const browserArtifact = await readFile(
        join(root, '.archimancy/web-artifacts/browser.json'),
        'utf8',
      );
      await plugin.buildStart.call({
        environment: { config: { consumer: 'server' } },
      });
      const unchangedFacade = await readFile(
        join(root, '.archimancy/application-facade.json'),
        'utf8',
      );
      expect(unchangedFacade).toBe(firstFacade);
      expect(plugin.load('\0archimancy:browser-facade')).toContain(
        'export const PublicRecords',
      );
      await expect(readFile(
        join(root, '.archimancy/web-artifacts/browser.json'),
        'utf8',
      )).resolves.toBe(browserArtifact);
      await plugin.generateBundle.handler({ dir: 'dist/server' }, {
        'server.mjs': {
          type: 'chunk',
          fileName: 'server.mjs',
          isEntry: true,
          code: firstBrowserFacade,
          modules: { [browserPath]: {} },
        },
      });
      const serverArtifact = await readFile(
        join(root, '.archimancy/web-artifacts/server.json'),
        'utf8',
      );

      const revised = fixture
        .replace('export const RecentRecord =', 'export const RenamedRecord =')
        .replace(
          'export const freshBrowserFacadeApplication =',
          'export const RecordsAgain = PublicRecords;\n\nexport const freshBrowserFacadeApplication =',
        );
      await writeFile(applicationPath, revised);
      await plugin.buildStart.call({
        environment: { config: { consumer: 'client' } },
      });
      const rebuiltFacade = plugin.load('\0archimancy:browser-facade') ?? '';
      expect(rebuiltFacade).toContain('export const RenamedRecord');
      expect(rebuiltFacade).toContain('export const RecordsAgain');
      expect(rebuiltFacade).not.toContain('export const RecentRecord');
      await expect(readFile(
        join(root, '.archimancy/generated/consumer-owned.ts'),
        'utf8',
      )).resolves.toContain('consumerOwned');
      await expect(readFile(
        join(root, '.archimancy/web-artifacts/server.json'),
        'utf8',
      )).resolves.toBe(serverArtifact);
      await expect(readFile(
        join(root, '.archimancy/web-artifacts/browser.json'),
        'utf8',
      )).rejects.toMatchObject({ code: 'ENOENT' });

      await writeFile(applicationPath, 'export const broken = ;\n');
      await expect(plugin.buildStart()).rejects.toThrow(
        /could not discover the ApplicationGraph/,
      );
      expect(() => plugin.load('\0archimancy:browser-facade')).toThrow(
        /requested before ApplicationGraph discovery completed/,
      );
      for (const invalidated of [
        '.archimancy/application-facade.json',
        '.archimancy/generated/archimancy-vite-files.json',
      ]) {
        await expect(readFile(join(root, invalidated), 'utf8')).resolves.toBeTruthy();
      }
      await expect(readFile(join(root, '.archimancy/web-artifacts/browser.json'), 'utf8'))
        .rejects.toMatchObject({ code: 'ENOENT' });
      expect((await readdir(join(root, '.archimancy/generated')))
        .filter((name) => name.includes('.tmp-'))).toEqual([]);
      await expect(readFile(
        join(root, '.archimancy/generated/consumer-owned.ts'),
        'utf8',
      )).resolves.toContain('consumerOwned');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 90_000);

  // Three discovery workers share this test's deadline.
  it('keeps local scheduling in serve and out of the production web artifact', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-schedules-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    await copyApplicationFixture(root, 'schedule-application.ts');
    const gateway = join(root, '.archimancy/generated/gateway.generated.ts');
    const production = adapter({ application: 'schedule-application.ts', profile: 'local' });
    production.config({ root }, { command: 'build' });
    await production.configResolved({ root, build: { outDir: 'dist/server', ssr: true } });
    await production.buildStart();
    const productionSource = await readFile(gateway, 'utf8').catch(() => '');
    expect(productionSource).not.toContain('workflow-start.tenant.rebuild.v1');
    expect(productionSource).not.toContain('startScheduledWorkflow');
    expect(productionSource).not.toContain('installLocalApplicationScheduleRuntime');
    expect(productionSource).not.toContain('/__archimancy/v1/internal/schedules/occurrences');

    const development = adapter({ application: 'schedule-application.ts', profile: 'local' });
    development.config({ root }, { command: 'serve' });
    await development.configResolved({ root, build: { outDir: 'dist/server', ssr: true } });
    await development.buildStart();
    const developmentSource = await readFile(gateway, 'utf8');
    expect(developmentSource).toContain('workflow-start.tenant.rebuild.v1');
    expect(developmentSource).toContain('startScheduledWorkflow');
    expect(developmentSource).toContain('tenant.rebuild.v1');
    expect(developmentSource).toContain("purpose: 'archimancy.workflow-gateway-admission/v1'");
    expect(developmentSource).toContain('installLocalApplicationScheduleRuntime');
    expect(developmentSource).not.toContain('/__archimancy/v1/internal/schedules/occurrences');
    const previousEndpoint = process.env.ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT;
    try {
      process.env.ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT = 'http://127.0.0.1:45123';
      const supervised = adapter({ application: 'schedule-application.ts', profile: 'local' });
      supervised.config({ root }, { command: 'serve' });
      await supervised.configResolved({ root, build: { outDir: 'dist/server', ssr: true } });
      await supervised.buildStart();
      const supervisedSource = await readFile(gateway, 'utf8').catch(() => '');
      expect(supervisedSource).not.toContain('installLocalApplicationScheduleRuntime');
      expect(supervisedSource).not.toContain('startScheduledWorkflow');
    } finally {
      if (previousEndpoint === undefined) delete process.env.ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT;
      else process.env.ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT = previousEndpoint;
    }
  }, 120_000);

  it('emits immutable build metadata and rejects browser server-dependency capture', async () => {
    const plugin = adapter();
    expect(plugin.generateBundle).toMatchObject({
      order: 'post',
      handler: expect.any(Function),
    });
    expect(plugin.closeBundle).toMatchObject({
      order: 'post',
      sequential: true,
      handler: expect.any(Function),
    });
    await plugin.configResolved({ root: fixtureRoot, build: { outDir: 'dist/client' } });
    await plugin.buildStart();
    await plugin.generateBundle.handler({}, {
      'assets/app.js': { type: 'chunk', fileName: 'assets/app.js', code: 'export const app=true;', modules: { [`${fixtureRoot}/application.ts`]: {} } },
    });
    const artifact = JSON.parse(await readFile(join(fixtureRoot, '.archimancy/web-artifacts/browser.json'), 'utf8'));
    expect(artifact).toMatchObject({ apiVersion: 'archimancy.webArtifact/v1alpha1', target: 'browser' });
    await plugin.generateBundle.handler({ dir: join(fixtureRoot, 'node_modules/.nitro/vite/services/ssr') }, {
      'index.js': { type: 'chunk', fileName: 'index.js', code: 'export const server=true;', modules: { [`${fixtureRoot}/server.ts`]: {} } },
    });
    const serverArtifact = JSON.parse(await readFile(join(fixtureRoot, '.archimancy/web-artifacts/server.json'), 'utf8'));
    expect(serverArtifact).toMatchObject({ apiVersion: 'archimancy.webArtifact/v1alpha1', target: 'server' });
    expect(JSON.parse(await readFile(join(fixtureRoot, '.archimancy/web-artifacts/browser.json'), 'utf8'))).toEqual(artifact);
    await expect(plugin.generateBundle.handler({}, {
      'assets/app.js': {
        type: 'chunk',
        fileName: 'assets/app.js',
        code: '',
        modules: {
          [`${fixtureRoot}/node_modules/@archimancy/core/dist/canonical-json.js`]: {},
        },
      },
    })).resolves.toBeUndefined();
    await expect(plugin.generateBundle.handler({}, {
      'assets/app.js': {
        type: 'chunk',
        fileName: 'assets/app.js',
        code: '',
        modules: {
          [join(fixtureRoot, '../../../core/dist/canonical-json.js')]: {},
        },
      },
    })).resolves.toBeUndefined();
    await expect(plugin.generateBundle.handler({}, {
      'assets/app.js': {
        type: 'chunk',
        fileName: 'assets/app.js',
        code: '',
        modules: {
          [`${fixtureRoot}/node_modules/@archimancy/core/dist/index.js`]: {},
        },
      },
    })).rejects.toThrow(/server-only package @archimancy\/core/);
    await expect(plugin.generateBundle.handler({}, {
      'assets/app.js': { type: 'chunk', fileName: 'assets/app.js', code: '', modules: { [`${fixtureRoot}/node_modules/@kubernetes/client-node/dist/index.js`]: {} } },
    })).rejects.toThrow(/browser dependency-zone violation/);
    await expect(plugin.generateBundle.handler({}, {
      'assets/app.js': {
        type: 'chunk',
        fileName: 'assets/app.js',
        code: '',
        modules: {
          [join(fixtureRoot, '../../../ai/dist/operation-executor.js')]: {},
        },
      },
    })).rejects.toThrow(/server-only package @archimancy\/ai/);
  }, 60_000);

  it('runs an SSR bundle with a nested native loader and its original require branch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-native-loader-'));
    try {
      const { loader } = await installNativeFixture(root);
      const facade = join(root, 'node_modules', 'neutral-server-facade');
      const nestedLoader = join(facade, 'node_modules', nativeFixtureName);
      await mkdir(dirname(nestedLoader), { recursive: true });
      await rename(loader, nestedLoader);
      await writeFile(join(root, 'package.json'), JSON.stringify({
        name: 'neutral-ssr-app', type: 'module', dependencies: { 'neutral-server-facade': '1.0.0' },
      }));
      await writeFile(join(facade, 'package.json'), JSON.stringify({
        name: 'neutral-server-facade', version: '1.0.0', main: 'index.cjs',
        dependencies: { [nativeFixtureName]: '1.0.0' },
      }));
      await writeFile(join(facade, 'index.cjs'), `exports.value = require(${JSON.stringify(nativeFixtureName)}).value;`);
      await writeFile(join(root, 'entry.ts'), "import facade from 'neutral-server-facade'; console.log(facade.value);");
      // The existing graph fixture runs through the real adapter; the SSR entry
      // and its dependencies remain in this separate consumer installation.
      const plugin = archimancyVite({ application: 'application.ts' });
      await copyApplicationFixture(root, 'application.ts', 'identity.ts');
      await build({
        root, configFile: false, logLevel: 'silent', plugins: [plugin],
        ssr: { noExternal: true },
        build: { ssr: 'entry.ts', outDir: 'dist', rollupOptions: { output: { entryFileNames: 'entry.mjs' } } },
      });
      const emitted = join(root, 'dist', 'entry.mjs');
      await expect(readFile(emitted, 'utf8')).resolves.toMatch(/from ['"]neutral-server-facade['"]/);
      const { stdout } = await promisify(execFile)(process.execPath, [emitted]);
      expect(stdout.trim()).toBe(nativeFixtureValue);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('records bytes after later post plugins finish their output mutations', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-final-output-'));
    try {
      await writeFile(join(root, 'entry.ts'), [
        "import './style.css';",
        "export const phase = 'initial';",
        "export const load = () => import('./lazy.js');",
        '',
      ].join('\n'));
      await writeFile(join(root, 'lazy.ts'), 'export const lazy = true;\n');
      await writeFile(join(root, 'style.css'), '.fixture { color: rebeccapurple; }\n');
      const lateOutputPlugin: Plugin = {
        name: 'fixture-late-output',
        enforce: 'post',
        generateBundle: {
          order: 'post',
          handler(_options, bundle) {
            for (const output of Object.values(bundle)) {
              if (output.type === 'chunk') output.code += '\nexport const lateOutput = true;\n';
            }
          },
        },
        writeBundle: {
          order: 'post',
          async handler(options) {
            if (!options.dir) throw new Error('Fixture expected a Vite output directory.');
            await appendFile(join(options.dir, 'assets/entry.js'), '\nexport const writeBundleOutput = true;\n');
          },
        },
        async closeBundle() {
          await appendFile(join(root, 'dist/client/assets/entry.js'), '\nexport const closeBundleOutput = true;\n');
        },
      };
      await build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          archimancyVite({ application: join(fixtureRoot, 'application.ts') }),
          lateOutputPlugin,
        ],
        build: {
          emptyOutDir: true,
          outDir: 'dist/client',
          rollupOptions: {
            input: join(root, 'entry.ts'),
            output: { entryFileNames: 'assets/entry.js' },
          },
        },
      });
      const manifest = JSON.parse(await readFile(
        join(root, '.archimancy/web-artifacts/browser.json'),
        'utf8',
      )) as {
        readonly artifacts: readonly {
          readonly path: string;
          readonly bytes: number;
          readonly digest: string;
        }[];
      };
      const emitted = await Promise.all(manifest.artifacts.map(async (artifact) => {
        const content = await readFile(join(root, 'dist/client', artifact.path));
        expect(artifact.bytes).toBe(content.byteLength);
        expect(artifact.digest).toBe(createHash('sha256').update(content).digest('hex'));
        return content.toString('utf8');
      }));
      expect(emitted.join('\n')).toContain('lateOutput');
      expect(emitted.join('\n')).toContain('writeBundleOutput');
      expect(emitted.join('\n')).toContain('closeBundleOutput');
      expect(emitted.join('\n')).not.toContain('__VITE_PRELOAD__');
      expect(emitted.join('\n')).not.toContain('/*$vite$:1*/');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('checks the browser dependency zone after later post plugins finish', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-final-zone-'));
    try {
      await writeFile(join(root, 'entry.ts'), 'export const phase = "initial";\n');
      const lateOutputPlugin: Plugin = {
        name: 'fixture-late-forbidden-output',
        enforce: 'post',
        generateBundle: {
          order: 'post',
          handler(_options, bundle) {
            for (const output of Object.values(bundle)) {
              if (output.type === 'chunk') {
                const renderedModule = Object.values(output.modules)[0];
                if (renderedModule) {
                  output.modules[`${root}/node_modules/@kubernetes/client-node/dist/index.js`] = renderedModule;
                }
              }
            }
          },
        },
      };
      await expect(build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          archimancyVite({ application: join(fixtureRoot, 'application.ts') }),
          lateOutputPlugin,
        ],
        build: {
          emptyOutDir: true,
          outDir: 'dist/client',
          rollupOptions: {
            input: join(root, 'entry.ts'),
            output: { entryFileNames: 'assets/entry.js' },
          },
        },
      })).rejects.toThrow(/browser dependency-zone violation/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it.each([
    {
      mutation: 'replaced output with commented import syntax',
      fileName: 'entry.js',
      source: 'import /* dependency */ ("@kubernetes/client-node");\n',
    },
    {
      mutation: 'added output with an escaped import specifier',
      fileName: 'late.js',
      source: `${String.raw`import("@kubernetes/\x63lient-node");`}\n`,
    },
    {
      mutation: 'added output with a static template import specifier',
      fileName: 'template.js',
      source: 'import(`@kubernetes/client-node`);\n',
    },
    {
      mutation: 'added output with a static template require specifier',
      fileName: 'require.js',
      source: 'require(`@kubernetes/client-node`);\n',
    },
  ])('checks final JavaScript imports in $mutation', async ({ fileName, source }) => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-final-source-zone-'));
    try {
      await writeFile(join(root, 'entry.ts'), 'export const phase = "initial";\n');
      const lateDiskWriter: Plugin = {
        name: 'fixture-late-disk-forbidden-output',
        async closeBundle() {
          await writeFile(
            join(root, 'dist/client/assets', fileName),
            source,
          );
        },
      };
      await expect(build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          archimancyVite({ application: join(fixtureRoot, 'application.ts') }),
          lateDiskWriter,
        ],
        build: {
          emptyOutDir: true,
          outDir: 'dist/client',
          rollupOptions: {
            input: join(root, 'entry.ts'),
            output: { entryFileNames: 'assets/entry.js' },
          },
        },
      })).rejects.toThrow(
        new RegExp(
          `final output assets/${fileName.replace('.', '\\.')}`
          + ' imports server-only package @kubernetes/client-node',
          'u',
        ),
      );
      await expect(readFile(
        join(root, '.archimancy/web-artifacts/browser.json'),
        'utf8',
      )).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('does not treat import-like tutorial text as executable browser code', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-final-source-text-'));
    try {
      await writeFile(join(root, 'entry.ts'), 'export const phase = "initial";\n');
      const lateDiskWriter: Plugin = {
        name: 'fixture-late-disk-tutorial-output',
        async closeBundle() {
          await writeFile(
            join(root, 'dist/client/assets/tutorial.js'),
            'export const tutorial = \'Try import("@kubernetes/client-node") on the server.\';\n',
          );
        },
      };
      await expect(build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          archimancyVite({ application: join(fixtureRoot, 'application.ts') }),
          lateDiskWriter,
        ],
        build: {
          emptyOutDir: true,
          outDir: 'dist/client',
          rollupOptions: {
            input: join(root, 'entry.ts'),
            output: { entryFileNames: 'assets/entry.js' },
          },
        },
      })).resolves.toBeDefined();
      await expect(readFile(
        join(root, '.archimancy/web-artifacts/browser.json'),
        'utf8',
      )).resolves.toContain('assets/tutorial.js');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('validates every same-directory output bundle before recording shared bytes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-multiple-output-zone-'));
    try {
      const plugin = adapter();
      plugin.config({}, { command: 'build' });
      await plugin.configResolved({
        root,
        build: { outDir: 'dist/client' },
        plugins: [plugin],
      });
      const outputRoot = join(root, 'dist/client');
      await mkdir(join(outputRoot, 'assets'), { recursive: true });
      await writeFile(join(outputRoot, 'assets/entry.js'), 'export const phase = "final";\n');
      const rollupContext = {
        meta: { rollupVersion: '4.0.0' },
      };
      const renderedModule = { renderedExports: [], renderedLength: 0 };
      await plugin.generateBundle.handler.call(
        rollupContext,
        { dir: outputRoot },
        {
          'assets/first.js': {
            type: 'chunk',
            fileName: 'assets/first.js',
            code: '',
            modules: {
              [`${root}/entry.ts`]: renderedModule,
              [`${root}/node_modules/@kubernetes/client-node/dist/index.js`]: renderedModule,
            },
          },
        },
      );
      await plugin.generateBundle.handler.call(
        rollupContext,
        { dir: outputRoot },
        {
          'assets/second.js': {
            type: 'chunk',
            fileName: 'assets/second.js',
            code: '',
            modules: { [`${root}/entry.ts`]: renderedModule },
          },
        },
      );

      await expect(plugin.closeBundle.handler()).rejects.toThrow(
        /browser dependency-zone violation/u,
      );
      await expect(readFile(
        join(root, '.archimancy/web-artifacts/browser.json'),
        'utf8',
      )).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('admits every output before publishing any artifact manifest', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-atomic-output-zone-'));
    try {
      const plugin = adapter();
      plugin.config({}, { command: 'build' });
      await plugin.configResolved({
        root,
        build: { outDir: 'dist/client' },
        plugins: [plugin],
      });
      const outputRoot = join(root, 'dist/client');
      await mkdir(join(outputRoot, 'assets'), { recursive: true });
      await writeFile(join(outputRoot, 'assets/entry.js'), 'export const phase = "final";\n');
      const rollupContext = { meta: { rollupVersion: '4.0.0' } };
      const renderedModule = { renderedExports: [], renderedLength: 0 };
      await plugin.generateBundle.handler.call(
        rollupContext,
        { dir: outputRoot },
        {
          'assets/first.js': {
            type: 'chunk',
            fileName: 'assets/first.js',
            code: '',
            modules: { [`${root}/entry.ts`]: renderedModule },
          },
        },
      );
      await plugin.generateBundle.handler.call(
        rollupContext,
        { dir: outputRoot },
        {
          'assets/second.js': {
            type: 'chunk',
            fileName: 'assets/second.js',
            code: '',
            modules: {
              [`${root}/entry.ts`]: renderedModule,
              [`${root}/node_modules/@kubernetes/client-node/dist/index.js`]: renderedModule,
            },
          },
        },
      );

      await expect(plugin.closeBundle.handler()).rejects.toThrow(
        /browser dependency-zone violation/u,
      );
      await expect(readFile(
        join(root, '.archimancy/web-artifacts/browser.json'),
        'utf8',
      )).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('fails closed when a later post close hook can outlive final artifact custody', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-late-close-writer-'));
    try {
      await writeFile(join(root, 'entry.ts'), 'export const phase = "initial";\n');
      const lateCloseWriter: Plugin = {
        name: 'fixture-late-close-writer',
        closeBundle: {
          order: 'post',
          handler() {},
        },
      };
      await expect(build({
        root,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          archimancyVite({ application: join(fixtureRoot, 'application.ts') }),
          lateCloseWriter,
        ],
        build: {
          emptyOutDir: true,
          outDir: 'dist/client',
          rollupOptions: { input: join(root, 'entry.ts') },
        },
      })).rejects.toThrow(
        /cannot establish final artifact custody because Vite plugin fixture-late-close-writer/u,
      );

      const outputWriter = adapter();
      outputWriter.config({}, { command: 'build' });
      await expect(outputWriter.configResolved({
        root,
        build: {
          outDir: 'dist/client',
          rollupOptions: {
            output: { plugins: [lateCloseWriter] },
          },
        },
      })).rejects.toThrow(
        /cannot establish final artifact custody because Vite plugin fixture-late-close-writer/u,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('configures browser authority before generated operations and defers an absent nested server artifact to application compilation', async () => {
    const plugin = adapter({
      browserBaseUrl: '/internal/archimancy',
      browserAdapterModule: '@archimancy/react',
      serverArtifact: { outputDirectory: '.missing-output', entrypoint: 'server/index.mjs' },
    });
    await plugin.configResolved({ root: fixtureRoot, build: { outDir: 'dist/server', ssr: true } });
    await plugin.buildStart();
    const source = plugin.load('\0archimancy:browser-facade') ?? '';
    expect(source).toContain("import \"@archimancy/react\";");
    expect(source.indexOf('import "@archimancy/react";')).toBeLessThan(
      source.indexOf('export const GuestBookEntry'),
    );
    expect(source.indexOf('configureDefaultApplicationBrowserRuntime')).toBeLessThan(source.indexOf('export const GuestBookEntry'));
    expect(source).toContain("baseUrl: \"/internal/archimancy\"");
    await expect(plugin.closeBundle.handler()).resolves.toBeUndefined();
  }, 60_000);

  it('defaults browser facade baseUrl from discovered publicRoutes.basePath when options.browserBaseUrl is omitted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-public-routes-'));
    try {
      await symlink(resolve(fixtureRoot, '../../../../node_modules'), join(root, 'node_modules'), 'dir');
      await writeFile(
        join(root, 'application.ts'),
        `import { IdentityProvider, app } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

const itemsTable = pgTable('neutral_vite_items', { id: text('id').primaryKey() });
const application = app('neutral-vite-public-routes', {
  namespace: 'neutral-vite-public-routes',
  publicRoutes: { basePath: '/api', hideFrameworkRoutes: true, opaqueQuerySlugs: true },
});
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined));
const database = application.database.postgres('main', { schema: { itemsTable } });
const Item = application.model(itemsTable, { name: 'Item', database });
export const listItems = application.query('Item.list', {
  input: type({}),
  output: type({ items: 'string[]' }),
  database,
  reads: [Item],
  budgets: { maxRows: 10, maxResultBytes: 4096, timeoutMs: 1000 },
  authorize: () => true,
  run: async () => ({ items: [] }),
}).public({ anonymous: true, route: 'items' });
application.gateway('public', {
  visibility: 'public',
  queries: [listItems],
  deployment: {
    namespace: 'neutral-vite-public-routes',
    cursorSecret: { name: 'cursor', key: 'secret' },
    authenticate: async () => undefined,
  },
});
export const neutralVitePublicRoutesApplication = application;
`,
      );
      const plugin = adapter({
        application: 'application.ts',
        compositionName: 'neutralVitePublicRoutesApplication',
      });
      plugin.config({}, { command: 'build' });
      await plugin.configResolved({ root, build: { outDir: 'dist/client' } });
      await plugin.buildStart();
      const browserSource = plugin.load('\0archimancy:browser-facade') ?? '';
      expect(browserSource).toContain('configureDefaultApplicationBrowserRuntime({ baseUrl: "/api" });');
      expect(browserSource).toContain('"publicRoute":"items"');
      const serverSource = plugin.load('\0archimancy:server-facade') ?? '';
      expect(serverSource).toContain('"publicRoute":"items"');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('refuses generated-path collisions with consumer files before writing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-owned-collision-'));
    const fixture = await readFile(join(fixtureRoot, 'fresh-browser-facade-application.ts'), 'utf8');
    try {
      await symlink(resolve(fixtureRoot, '../../../../node_modules'), join(root, 'node_modules'), 'dir');
      await writeFile(join(root, 'application.ts'), fixture);
      const plugin = adapter({ application: 'application.ts', compositionName: 'freshBrowserFacadeApplication' });
      plugin.config({}, { command: 'build' });
      await plugin.configResolved({ root, build: { outDir: 'dist/client' } });
      await plugin.buildStart();
      const ownedPath = join(root, '.archimancy/generated/archimancy-vite-files.json');
      const owned = JSON.parse(await readFile(ownedPath, 'utf8')) as string[];
      const collision = owned[0];
      if (!collision) throw new Error('Fixture generated no owned file.');
      await rm(join(root, '.archimancy/generated', collision), { force: true });
      await writeFile(join(root, '.archimancy/generated', collision), 'consumer sentinel\n');
      await rm(ownedPath, { force: true });
      await expect(plugin.buildStart()).rejects.toThrow(/collides with an unowned consumer file/);
      await expect(readFile(join(root, '.archimancy/generated', collision), 'utf8')).resolves.toBe('consumer sentinel\n');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('re-discovers a source revision between Nitro configResolved and first buildStart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-first-build-revision-'));
    const fixture = await readFile(join(fixtureRoot, 'fresh-browser-facade-application.ts'), 'utf8');
    try {
      await symlink(resolve(fixtureRoot, '../../../../node_modules'), join(root, 'node_modules'), 'dir');
      const applicationPath = join(root, 'application.ts');
      await writeFile(applicationPath, fixture);
      const plugin = adapter({ application: 'application.ts', compositionName: 'freshBrowserFacadeApplication' });
      plugin.config({}, { command: 'serve' });
      await plugin.configResolved({ root, build: { outDir: 'dist/server', ssr: true } });
      await writeFile(applicationPath, fixture.replace(
        'export const freshBrowserFacadeApplication =',
        'export const AddedBeforeFirstBuild = PublicRecords;\n\nexport const freshBrowserFacadeApplication =',
      ));
      await plugin.buildStart();
      expect(plugin.load('\0archimancy:browser-facade')).toContain('export const AddedBeforeFirstBuild');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('does not snapshot a previous Nitro output while the current nested build is replacing hashed assets', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-nitro-snapshot-'));
    try {
      const output = join(root, '.output');
      const entrypoint = join(output, 'server/index.mjs');
      const manifest = join(root, '.archimancy/web-artifact.json');
      await mkdir(dirname(entrypoint), { recursive: true });
      await mkdir(dirname(manifest), { recursive: true });
      await writeFile(entrypoint, 'export const oldBuild = true;\n');
      await writeFile(manifest, '{"sentinel":"previous-build"}\n');
      await new Promise((resolve) => setTimeout(resolve, 5));

      // Constructing the adapter marks the beginning of the current build. The
      // entrypoint above is therefore stale and must not authorize a snapshot.
      const plugin: ArchimancyVitePlugin = archimancyVite({
        application: 'application.ts',
        serverArtifact: { outputDirectory: '.output', entrypoint: 'server/index.mjs' },
      });
      await plugin.configResolved({ root, build: { outDir: '.output/server', ssr: true } });
      await plugin.closeBundle.handler();
      expect(JSON.parse(await readFile(manifest, 'utf8'))).toEqual({ sentinel: 'previous-build' });

      await new Promise((resolve) => setTimeout(resolve, 5));
      await writeFile(entrypoint, 'export const currentBuild = true;\n');
      await plugin.closeBundle.handler();
      expect(JSON.parse(await readFile(manifest, 'utf8'))).toMatchObject({
        apiVersion: 'archimancy.webArtifact/v1alpha1',
        target: 'server',
        entrypoint: 'server/index.mjs',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('records a reproducible Nitro server artifact without wall-clock build metadata', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-nitro-reproducible-'));
    try {
      const output = join(root, '.output');
      const entrypoint = join(output, 'server/index.mjs');
      await mkdir(dirname(entrypoint), { recursive: true });
      const plugin: ArchimancyVitePlugin = archimancyVite({
        application: 'application.ts',
        serverArtifact: { outputDirectory: '.output', entrypoint: 'server/index.mjs' },
      });
      await plugin.configResolved({ root, build: { outDir: '.output/server', ssr: true } });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await writeFile(entrypoint, `//#region #nitro/virtual/public-assets-data
var public_assets_data_default = {
  "/z.js": {"mtime":"2026-07-20T12:34:56.789Z"},
  "/a.js": {"mtime":"2026-07-20T12:34:56.789Z"}
};
//#endregion
`);
      await writeFile(join(output, 'nitro.json'), '{"date":"2026-07-20T12:34:56.789Z"}\n');
      await plugin.closeBundle.handler();
      const first = await readFile(join(root, '.archimancy/web-artifacts/server.json'), 'utf8');
      const canonicalEntrypoint = await readFile(entrypoint, 'utf8');
      expect(canonicalEntrypoint).toContain('"mtime": "1970-01-01T00:00:00.000Z"');
      expect(canonicalEntrypoint.indexOf('"/a.js"')).toBeLessThan(canonicalEntrypoint.indexOf('"/z.js"'));
      expect(JSON.parse(first).artifacts).not.toContainEqual(expect.objectContaining({ path: 'nitro.json' }));

      await writeFile(entrypoint, `//#region #nitro/virtual/public-assets-data
var public_assets_data_default = {
  "/a.js": {"mtime":"2026-07-20T12:35:57.890Z"},
  "/z.js": {"mtime":"2026-07-20T12:35:57.890Z"}
};
//#endregion
`);
      await writeFile(join(output, 'nitro.json'), '{"date":"2026-07-20T12:35:57.890Z"}\n');
      await plugin.closeBundle.handler();
      expect(await readFile(join(root, '.archimancy/web-artifacts/server.json'), 'utf8')).toBe(first);

      // Nitro 3.0.1 emits `// #nitro/virtual/public-assets-data` without `#region`/`#endregion`.
      await writeFile(entrypoint, `// #nitro/virtual/public-assets-data
var public_assets_data_default = {
  "/z.js": {"mtime":"2026-07-20T12:36:58.999Z"},
  "/a.js": {"mtime":"2026-07-20T12:36:58.999Z"}
};
// #nitro/virtual/public-assets-node
`);
      await plugin.closeBundle.handler();
      const nitro3Entrypoint = await readFile(entrypoint, 'utf8');
      expect(nitro3Entrypoint).toContain('"mtime": "1970-01-01T00:00:00.000Z"');
      expect(nitro3Entrypoint.indexOf('"/a.js"')).toBeLessThan(nitro3Entrypoint.indexOf('"/z.js"'));
      expect(nitro3Entrypoint).toContain('// #nitro/virtual/public-assets-node');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('dereferences Nitro dependency-directory symlinks into the portable server artifact', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-nitro-dependencies-'));
    try {
      const output = join(root, '.output');
      const entrypoint = join(output, 'server/index.mjs');
      const packageRoot = join(output, 'server/node_modules/.nf3/runtime@1.0.0');
      await mkdir(packageRoot, { recursive: true });
      await writeFile(join(packageRoot, 'index.js'), 'export const runtime = true;\n');
      await mkdir(join(output, 'server/node_modules'), { recursive: true });
      await symlink('.nf3/runtime@1.0.0', join(output, 'server/node_modules/runtime'));
      const plugin: ArchimancyVitePlugin = archimancyVite({
        application: 'application.ts',
        serverArtifact: { outputDirectory: '.output', entrypoint: 'server/index.mjs' },
      });
      await plugin.configResolved({ root, build: { outDir: '.output/server', ssr: true } });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await mkdir(dirname(entrypoint), { recursive: true });
      await writeFile(entrypoint, 'export const server = true;\n');
      await plugin.closeBundle.handler();
      const manifest = JSON.parse(await readFile(join(root, '.archimancy/web-artifacts/server.json'), 'utf8')) as {
        readonly artifacts: readonly { readonly path: string }[];
      };
      expect(manifest.artifacts).toContainEqual(expect.objectContaining({
        path: 'server/node_modules/runtime/index.js',
      }));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

async function copyApplicationFixture(root: string, ...files: string[]): Promise<void> {
  const modules = join(root, 'node_modules');
  await mkdir(modules, { recursive: true });
  await symlink(resolve(fixtureRoot, '../../../../node_modules/@archimancy'), join(modules, '@archimancy'), 'dir');
  for (const file of files) await writeFile(join(root, file), await readFile(join(fixtureRoot, file)));
}

function escapeRegularExpression(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function adapter(options: Parameters<typeof archimancyVite>[0] = {}): ArchimancyVitePlugin {
  return archimancyVite({ application: 'application.ts', ...options });
}
