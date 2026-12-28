// typecast-file-boundary: Generator configuration and package metadata are validated before typed template materialization.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdir,
  readdir,
  readFile,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applicationAgenticStartDefinition } from './definition.js';
import {
  type ApplicationAgenticStartModule,
  applicationAgenticStartModules,
  resolveApplicationAgenticStartModules,
} from './start-modules.js';

const agenticStartNitroVersion =
  'npm:nitro-nightly@3.0.1-20260715-190547-7af4fee3';

export interface ApplicationStartCommand {
  readonly executable: string;
  readonly arguments: readonly string[];
  readonly cwd: string;
}

/** A complete example overlay, kept one flag away from the lean default. */
export type ApplicationAgenticStartExample = 'product' | 'research';

/**
 * What a generated application carries. Without an example, the lean shell
 * plus exactly the selected modules is rendered. Retained modules were
 * removed while their data disposition is still pending: only their schema
 * file and package entries are kept, so no migration drops their tables.
 */
export interface ApplicationAgenticStartSelection {
  readonly example?: ApplicationAgenticStartExample;
  readonly modules?: readonly string[];
  readonly retainedModules?: readonly string[];
}

/** Tracked, reviewable generated-source ownership receipt. */
export const applicationAgenticStartLineagePath = '.archimancy-start.json';

export interface ApplicationStartProgress {
  readonly phase:
    | 'scaffold'
    | 'templates'
    | 'dependencies'
    | 'migrations'
    | 'routes'
    | 'validation';
  readonly message: string;
}

export interface CreateApplicationAgenticStartOptions {
  readonly targetDirectory: string;
  readonly projectName?: string;
  readonly archimancyVersion?: string;
  readonly install?: boolean;
  readonly context?: string;
  /** A complete example overlay; omit it for the lean shell. */
  readonly example?: ApplicationAgenticStartExample;
  /** Agentic Start module ids recorded in the tracked `modules` field. */
  readonly modules?: readonly string[];
  readonly progress?: (progress: ApplicationStartProgress) => void;
  readonly run?: (command: ApplicationStartCommand) => Promise<void>;
}

export interface CreatedApplicationAgenticStart {
  readonly targetDirectory: string;
  readonly projectName: string;
  readonly example?: ApplicationAgenticStartExample;
  readonly modules: readonly string[];
  readonly files: readonly string[];
  readonly upstream: {
    readonly package: '@tanstack/cli';
    readonly version: string;
  };
}

export async function createApplicationAgenticStart(
  options: CreateApplicationAgenticStartOptions,
): Promise<CreatedApplicationAgenticStart> {
  const targetDirectory = resolve(options.targetDirectory);
  const projectName = normalizedProjectName(
    options.projectName ?? basename(targetDirectory),
  );
  const parent = dirname(targetDirectory);
  const run = options.run ?? runCommand;
  const example = options.example;
  const selection = applicationAgenticStartSelection({
    ...(example ? { example } : {}),
    modules: options.modules ?? [],
  });
  const modules = selection.modules ?? [];
  const progress = options.progress ?? (() => undefined);
  const upstream = applicationAgenticStartDefinition.generator.upstream;
  progress({
    phase: 'scaffold',
    message: `Scaffolding the pinned TanStack Start ${upstream.version} application`,
  });
  await run({
    executable: 'bunx',
    arguments: [
      `${upstream.package}@${upstream.version}`,
      'create',
      projectName,
      '--target-dir',
      targetDirectory,
      '--blank',
      '--package-manager',
      'bun',
      '--no-git',
      '--no-install',
      '-y',
    ],
    cwd: parent,
  });
  await assertOfficialScaffold(targetDirectory);
  progress({
    phase: 'templates',
    message: example
      ? `Applying the Archimancy Agentic ${example} templates`
      : `Applying the Archimancy Agentic Start shell${modules.length > 0 ? ` with ${modules.join(', ')}` : ''}`,
  });
  const packageVersion = options.archimancyVersion
    ?? `^${applicationAgenticStartDefinition.compatibility.archimancy}`;
  const templates = await renderApplicationAgenticStartTemplates(
    projectName,
    selection,
  );
  for (const [path, source] of Object.entries(templates)) {
    const output = resolve(targetDirectory, path);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, source);
  }
  await updateGeneratedPackage(
    targetDirectory,
    projectName,
    packageVersion,
    options.context,
    selection,
  );
  const managedPackage = renderApplicationAgenticStartManagedPackage(
    projectName,
    selection,
    packageVersion,
    options.context,
  );
  const fileDigests = Object.fromEntries(
    Object.entries({ ...templates, 'package.json': managedPackage }).map(
      ([path, source]) => [path, applicationStartTemplateDigest(source)],
    ),
  );
  const templateRevision = applicationStartTemplateRevision(fileDigests);
  const lineagePath = resolve(
    targetDirectory,
    applicationAgenticStartLineagePath,
  );
  await mkdir(dirname(lineagePath), { recursive: true });
  await writeFile(lineagePath, `${JSON.stringify({
    apiVersion: 'archimancy.startLineage/v1alpha3',
    start: applicationAgenticStartDefinition.name,
    startVersion: applicationAgenticStartDefinition.version,
    generatorVersion: applicationAgenticStartDefinition.version,
    projectName,
    ...(example ? { example } : {}),
    modules,
    appliedModules: modules,
    packageVersion,
    ...(options.context?.trim() ? { context: options.context.trim() } : {}),
    templateRevision,
    files: fileDigests,
    upstream: {
      package: applicationAgenticStartDefinition.generator.upstream.package,
      version: applicationAgenticStartDefinition.generator.upstream.version,
    },
    tanstackStart: applicationAgenticStartDefinition.compatibility.tanstackStart,
  }, null, 2)}\n`);
  if (options.install !== false) {
    progress({
      phase: 'dependencies',
      message: 'Installing pinned application dependencies',
    });
    await run({
      executable: 'bun',
      arguments: ['install'],
      cwd: targetDirectory,
    });
    progress({
      phase: 'migrations',
      message: 'Generating the initial Drizzle migration',
    });
    await run({
      executable: 'bun',
      arguments: ['run', 'db:generate'],
      cwd: targetDirectory,
    });
    progress({
      phase: 'routes',
      message: 'Generating the TanStack route tree',
    });
    await run({
      executable: 'bun',
      arguments: ['run', 'generate-routes'],
      cwd: targetDirectory,
    });
  }
  progress({
    phase: 'validation',
    message: 'Validating the generated project contract',
  });
  return {
    targetDirectory,
    projectName,
    ...(example ? { example } : {}),
    modules,
    files: [
      applicationAgenticStartLineagePath,
      ...Object.keys(templates),
      'package.json',
    ],
    upstream: {
      package: upstream.package,
      version: upstream.version,
    },
  };
}

export function applicationStartTemplateRevision(
  files: Readonly<Record<string, string>>,
): string {
  return applicationStartTemplateDigest(JSON.stringify(
    Object.fromEntries(Object.entries(files).sort(([left], [right]) =>
      left.localeCompare(right))),
  ));
}

async function runCommand(command: ApplicationStartCommand): Promise<void> {
  await new Promise<void>((resolveCommand, rejectCommand) => {
    // @environment user CI: Passed to the tools `create-archimancy --start agentic` runs; defaults to `1`.
    // @environment user DO_NOT_TRACK: Passed to the tools `create-archimancy --start agentic` runs; defaults to `1`.
    const child = spawn(command.executable, [...command.arguments], {
      cwd: command.cwd,
      env: {
        ...process.env,
        CI: process.env.CI ?? '1',
        DO_NOT_TRACK: process.env.DO_NOT_TRACK ?? '1',
      },
      stdio: 'inherit',
    });
    child.once('error', rejectCommand);
    child.once('exit', (code, signal) => {
      if (code === 0) {
        resolveCommand();
        return;
      }
      rejectCommand(new Error(
        `${command.executable} ${command.arguments.join(' ')} failed${
          signal ? ` with signal ${signal}` : ` with exit code ${code ?? 1}`
        }.`,
      ));
    });
  });
}

async function assertOfficialScaffold(targetDirectory: string): Promise<void> {
  const packagePath = resolve(targetDirectory, 'package.json');
  const routePath = resolve(targetDirectory, 'src/routes/index.tsx');
  const rootRoutePath = resolve(targetDirectory, 'src/routes/__root.tsx');
  const routerPath = resolve(targetDirectory, 'src/router.tsx');
  try {
    await Promise.all([
      stat(packagePath),
      stat(routePath),
      stat(rootRoutePath),
      stat(routerPath),
    ]);
  } catch {
    throw new Error(
      'The pinned official TanStack CLI did not produce the expected Start file-router scaffold.',
    );
  }
  const packageJson = JSON.parse(await readFile(packagePath, 'utf8')) as {
    readonly dependencies?: Readonly<Record<string, string>>;
  };
  if (!packageJson.dependencies?.['@tanstack/react-start']) {
    throw new Error(
      'The upstream scaffold is not a TanStack Start application.',
    );
  }
}

async function updateGeneratedPackage(
  targetDirectory: string,
  projectName: string,
  version: string,
  context: string | undefined,
  selection: ApplicationAgenticStartSelection,
): Promise<void> {
  const packagePath = resolve(targetDirectory, 'package.json');
  const manifest = JSON.parse(await readFile(packagePath, 'utf8')) as {
    name?: string;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    archimancy?: Record<string, string>;
    imports?: Record<string, string>;
    overrides?: Record<string, string>;
  };
  const managed = managedApplicationAgenticStartPackage(
    projectName,
    selection,
    version,
    context,
  );
  manifest.name = managed.name;
  manifest.scripts = {
    ...manifest.scripts,
    ...managed.scripts,
  };
  manifest.archimancy = { ...managed.archimancy };
  manifest.imports = { ...manifest.imports, ...managed.imports };
  manifest.dependencies = {
    ...manifest.dependencies,
    ...managed.dependencies,
  };
  manifest.devDependencies = {
    ...manifest.devDependencies,
    ...managed.devDependencies,
  };
  manifest.overrides = {
    ...manifest.overrides,
    ...managed.overrides,
  };
  await writeFile(packagePath, `${JSON.stringify(manifest, null, 2)}\n`);
}

interface ManagedApplicationAgenticStartPackage {
  readonly name: string;
  readonly scripts: Readonly<Record<string, string>>;
  readonly archimancy: Readonly<Record<string, string>>;
  readonly imports: Readonly<Record<string, string>>;
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly overrides: Readonly<Record<string, string>>;
}

function managedApplicationAgenticStartPackage(
  projectName: string,
  selection: ApplicationAgenticStartSelection,
  version: string,
  context?: string,
): ManagedApplicationAgenticStartPackage {
  return selection.example
    ? managedExamplePackage(projectName, selection.example, version, context)
    : managedLeanPackage(projectName, selection, version, context);
}

function managedScripts(): Readonly<Record<string, string>> {
  return Object.freeze({
    dev: 'vite',
    build: 'vite build',
    'generate-routes': 'tsr generate',
    typecheck: 'bun run generate-routes && tsc --noEmit',
    test: 'vitest run',
    lint: 'biome lint src test vite.config.ts vitest.config.ts',
    'app:check': 'archimancy build src/application.ts --typekro --composition-name application --profile starter --out-dir .archimancy/check',
    'db:check': 'drizzle-kit check',
    check: 'bun run typecheck && bun run lint && bun run test && bun run build && bun run app:check && bun run db:check',
    // drizzle-kit loads the schema through Node's CommonJS loader unless Bun
    // runs it; the schema's framework imports reach ESM-only packages.
    'db:generate': 'bun --bun drizzle-kit generate',
    doctor: 'archimancy doctor',
    plan: 'bun run build && archimancy plan --profile developer',
    deploy: 'bun run build && archimancy deploy --profile developer',
    'dev:cluster': 'bun run build && archimancy deploy --profile developer --development --instance kubernetes/application.yaml',
    'dev:live': 'bun run build && archimancy deploy --profile developer --development --instance kubernetes/application.developer.yaml',
    status: 'archimancy status',
    destroy: 'archimancy destroy',
  });
}

function managedArchimancySettings(context?: string): Readonly<Record<string, string>> {
  return Object.freeze({
    entrypoint: 'src/application.ts',
    compositionName: 'application',
    instance: 'kubernetes/application.yaml',
    outDir: '.archimancy/deploy',
    ...(context?.trim() ? { context: context.trim() } : {}),
  });
}

/**
 * The lean shell's package entries: the TanStack Start shell, the Start
 * profiles and the runtime adapters they bind, plus the packages that the
 * selected (or retained) modules' own source imports. No feature package is
 * listed for a module that is not selected.
 */
function managedLeanPackage(
  projectName: string,
  selection: ApplicationAgenticStartSelection,
  version: string,
  context?: string,
): ManagedApplicationAgenticStartPackage {
  const modulePackages = [
    ...resolveApplicationAgenticStartModules(selection.modules ?? []),
    ...retainedStartModules(selection),
  ].flatMap(({ packages }) => packages);
  return Object.freeze({
    name: projectName,
    scripts: managedScripts(),
    archimancy: managedArchimancySettings(context),
    imports: Object.freeze({}),
    overrides: Object.freeze({
      '@effect/platform-node-shared': '4.0.0-rc.110',
    }),
    // Sorted, so adding or removing a module changes only its own entries.
    dependencies: sortedRecord({
      '@tanstack/react-router': applicationAgenticStartDefinition.compatibility.tanstackRouter,
      '@tanstack/react-start': applicationAgenticStartDefinition.compatibility.tanstackStart,
      '@archimancy/archimancy': version,
      '@archimancy/client': version,
      '@archimancy/core': version,
      '@archimancy/react': version,
      '@archimancy/start-agentic': version,
      '@archimancy/tanstack-start': version,
      ...Object.fromEntries(archimancyRuntimePackages.map(name => [name, version])),
      ...Object.fromEntries(
        [...new Set(modulePackages)].sort().map(name => [name, version]),
      ),
      arktype: '2.2.1',
      'drizzle-orm': '^0.45.1',
      postgres: '3.4.9 || 3.4.11 || 3.4.12',
    }),
    devDependencies: sortedRecord({
      '@tanstack/router-cli': applicationAgenticStartDefinition.compatibility.tanstackRouterCli,
      '@archimancy/cli': version,
      '@archimancy/vite': version,
      '@biomejs/biome': '^2.2.2',
      '@tailwindcss/vite': '4.3.3',
      'drizzle-kit': '0.31.10',
      nitro: agenticStartNitroVersion,
      typescript: '^5.3.0',
      vitest: '^3.2.4',
      tailwindcss: '4.3.3',
    }),
  });
}

function sortedRecord(
  record: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  return Object.freeze(Object.fromEntries(
    Object.entries(record).sort(([left], [right]) => left.localeCompare(right)),
  ));
}

/** Runtime adapters for the providers the Start profiles bind. */
const archimancyRuntimePackages = Object.freeze([
  '@archimancy/runtime',
  '@archimancy/runtime-ai',
  '@archimancy/runtime-aws',
  '@archimancy/runtime-celld',
  '@archimancy/runtime-duckdb',
  '@archimancy/runtime-hatchet',
  '@archimancy/runtime-kubernetes',
  '@archimancy/runtime-nats',
  '@archimancy/runtime-otel',
  '@archimancy/runtime-postgres',
  '@archimancy/runtime-rivet',
  '@archimancy/runtime-contract',
  '@archimancy/runtime-s3',
]);

function managedExamplePackage(
  projectName: string,
  example: ApplicationAgenticStartExample,
  version: string,
  context?: string,
): ManagedApplicationAgenticStartPackage {
  const maintainedDependencies = {
    '@archimancy/approvals': version,
    '@archimancy/artifacts': version,
    '@archimancy/documents': version,
    '@archimancy/agents': version,
    '@archimancy/knowledge': version,
    '@archimancy/integrations': version,
    '@archimancy/billing': version,
    '@archimancy/billing-stripe': version,
    '@archimancy/conversations': version,
    '@archimancy/client': version,
    '@archimancy/core': version,
    '@archimancy/data-lifecycle': version,
    '@archimancy/evals': version,
    '@archimancy/identity': version,
    '@archimancy/identity-ory': version,
    '@archimancy/notifications': version,
    '@archimancy/notifications-smtp': version,
    '@archimancy/research': version,
    '@archimancy/web-search': version,
    '@archimancy/web-search-searxng': version,
    '@archimancy/web-retrieval-http': version,
    '@archimancy/runtime': version,
    '@archimancy/runtime-ai': version,
    '@archimancy/runtime-aws': version,
    '@archimancy/runtime-celld': version,
    '@archimancy/runtime-duckdb': version,
    '@archimancy/runtime-hatchet': version,
    '@archimancy/runtime-kubernetes': version,
    '@archimancy/runtime-nats': version,
    '@archimancy/runtime-otel': version,
    '@archimancy/runtime-postgres': version,
    '@archimancy/runtime-rivet': version,
    '@archimancy/runtime-contract': version,
    '@archimancy/runtime-s3': version,
    '@archimancy/usage': version,
  };
  return Object.freeze({
    name: projectName,
    scripts: managedScripts(),
    archimancy: managedArchimancySettings(context),
    imports: Object.freeze({
      '#components/*': './src/components/*.tsx',
      '#lib/*': './src/lib/*.ts',
      '#hooks/*': './src/hooks/*.ts',
    }),
    // Effect's prerelease caret range can otherwise select a newer shared
    // platform package that imports APIs absent from the pinned Effect RC.
    overrides: Object.freeze({
      '@effect/platform-node-shared': '4.0.0-rc.110',
    }),
    dependencies: Object.freeze({
      '@tanstack/react-router': applicationAgenticStartDefinition.compatibility.tanstackRouter,
      '@tanstack/react-start': applicationAgenticStartDefinition.compatibility.tanstackStart,
      '@archimancy/ai': version,
      '@archimancy/ai-tanstack': version,
      '@archimancy/archimancy': version,
      '@archimancy/operations': version,
      '@archimancy/operations-ui': version,
      '@archimancy/react': version,
      '@archimancy/start-agentic': version,
      '@archimancy/tanstack-start': version,
      ...maintainedDependencies,
      ...(example === 'research'
        ? {
          '@archimancy/runtime-opensearch': version,
          '@archimancy/search': version,
        }
        : {}),
      '@tanstack/ai': '0.45.1',
      '@tanstack/ai-persistence': '0.1.5',
      '@tanstack/ai-react': applicationAgenticStartDefinition.compatibility.tanstackAIReact,
      arktype: '2.2.1',
      'class-variance-authority': '0.7.1',
      clsx: '2.1.1',
      'drizzle-orm': '^0.45.1',
      'lucide-react': '1.31.0',
      postgres: '3.4.9 || 3.4.11 || 3.4.12',
      'radix-ui': '1.6.7',
      'react-markdown': '10.1.0',
      'remark-gfm': '4.0.1',
      'tailwind-merge': '3.6.0',
      'tw-animate-css': '1.4.0',
    }),
    devDependencies: Object.freeze({
      '@tanstack/router-cli': applicationAgenticStartDefinition.compatibility.tanstackRouterCli,
      '@archimancy/cli': version,
      '@archimancy/testing': version,
      '@archimancy/vite': version,
      '@biomejs/biome': '^2.2.2',
      '@tailwindcss/vite': '4.3.3',
      'drizzle-kit': '0.31.10',
      nitro: agenticStartNitroVersion,
      shadcn: '4.18.0',
      typescript: '^5.3.0',
      vitest: '^3.2.4',
      tailwindcss: '4.3.3',
    }),
  });
}

export function renderApplicationAgenticStartManagedPackage(
  projectName: string,
  selection: ApplicationAgenticStartSelection,
  version: string,
  context?: string,
): string {
  return `${JSON.stringify(
    managedApplicationAgenticStartPackage(projectName, selection, version, context),
    null,
    2,
  )}\n`;
}

/**
 * Projects an application's package.json onto the entries the Start manages
 * for a selection. Pass the previously applied selection as well when the
 * module selection changes, so entries of a removed module are still compared
 * (and can then be removed) rather than silently dropped from the comparison.
 */
export function projectApplicationAgenticStartManagedPackage(
  source: string,
  selection: ApplicationAgenticStartSelection,
  previous?: ApplicationAgenticStartSelection,
): string {
  const parsed = JSON.parse(source) as Record<string, unknown>;
  const name = typeof parsed.name === 'string' ? parsed.name : 'invalid-project';
  const shapes = [selection, ...(previous ? [previous] : [])].map(item =>
    managedApplicationAgenticStartPackage(
      name,
      item,
      '__managed_version__',
      '__managed_context__',
    ));
  const lean = !selection.example;
  const keys = (section: keyof ManagedApplicationAgenticStartPackage, sorted = false) => {
    const union = [...new Set(shapes.flatMap(shape => Object.keys(shape[section])))];
    return sorted ? union.sort((left, right) => left.localeCompare(right)) : union;
  };
  const select = (value: unknown, keys: readonly string[]) => {
    const record = value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
    return Object.fromEntries(keys.filter(key => typeof record[key] === 'string').map(key => [key, record[key]]));
  };
  const projected = {
    name: typeof parsed.name === 'string' ? parsed.name : '',
    scripts: select(parsed.scripts, keys('scripts')),
    archimancy: select(parsed.archimancy, keys('archimancy')),
    imports: select(parsed.imports, keys('imports')),
    overrides: select(parsed.overrides, keys('overrides')),
    dependencies: select(parsed.dependencies, keys('dependencies', lean)),
    devDependencies: select(parsed.devDependencies, keys('devDependencies', lean)),
  };
  return `${JSON.stringify(projected, null, 2)}\n`;
}

function normalizedProjectName(value: string): string {
  const normalized = value.trim().toLowerCase().replaceAll(/[^a-z0-9-]/gu, '-');
  if (!/^[a-z][a-z0-9-]*$/u.test(normalized)) {
    throw new Error(
      `Agentic Start project name ${JSON.stringify(value)} must contain a lower-case package name.`,
    );
  }
  return normalized;
}

/**
 * Validates and normalizes a selection. An example overlay is complete on its
 * own and takes no modules; the lean shell takes catalog modules. A retained
 * module is one that was removed while its data is kept.
 */
export function applicationAgenticStartSelection(
  selection: ApplicationAgenticStartSelection,
): ApplicationAgenticStartSelection {
  const modules = selection.modules ?? [];
  const retainedModules = selection.retainedModules ?? [];
  if (selection.example) {
    if (modules.length > 0 || retainedModules.length > 0) {
      throw new Error(
        `The ${selection.example} example is a complete overlay and takes no Agentic Start modules. Modules apply to the lean shell.`,
      );
    }
    return Object.freeze({ example: selection.example, modules: [] });
  }
  const resolved = resolveApplicationAgenticStartModules(modules).map(({ id }) => id);
  for (const id of retainedModules) {
    if (!applicationAgenticStartModules[id]?.schema) {
      throw new Error(`Agentic Start module ${JSON.stringify(id)} owns no tables and cannot be retained.`);
    }
    if (resolved.includes(id)) {
      throw new Error(`Agentic Start module ${JSON.stringify(id)} is both selected and retained.`);
    }
  }
  return Object.freeze({
    modules: Object.freeze(resolved),
    ...(retainedModules.length > 0
      ? { retainedModules: Object.freeze([...retainedModules].sort()) }
      : {}),
  });
}

function retainedStartModules(
  selection: ApplicationAgenticStartSelection,
): readonly ApplicationAgenticStartModule[] {
  return (selection.retainedModules ?? []).map((id) => {
    const module = applicationAgenticStartModules[id];
    if (!module?.schema) {
      throw new Error(`Agentic Start module ${JSON.stringify(id)} owns no tables and cannot be retained.`);
    }
    return module;
  });
}

/**
 * Renders the maintained overlay without running the upstream scaffold or any
 * application code. The read-only update checker uses this data-only boundary
 * to compare a generated project with the current Start release.
 */
export async function renderApplicationAgenticStartTemplates(
  projectName: string,
  requested: ApplicationAgenticStartSelection,
): Promise<Readonly<Record<string, string>>> {
  const selection = applicationAgenticStartSelection(requested);
  const files = selection.example
    ? await readTemplateDirectory(templateDirectory(selection.example))
    : await leanTemplateFiles(selection);
  const kind = applicationKind(projectName);
  const rendered = Object.fromEntries(
    Object.entries(files).map(([path, source]) => {
      const projectSource = source
        .replaceAll('ArchimancyTemplateProject', kind)
        .replaceAll('archimancy-template-project', projectName);
      // The checked-in template is nested below Archimancy's own Biome root, but
      // the generated application must be a self-contained project when it is
      // created outside this monorepo. Materialize that ownership boundary at
      // generation time so neither environment depends on ambient config.
      return [
        path,
        path === 'biome.json'
          ? projectSource.replace('"root": false', '"root": true')
          : projectSource,
      ];
    }),
  );
  return Object.freeze(rendered);
}

function templateDirectory(name: string): string {
  return fileURLToPath(new URL(`./templates/${name}/`, import.meta.url));
}

/**
 * The lean shell, each selected module's own files, the schema file of each
 * retained module, and the three entry files rendered from the selection. A
 * path owned twice is refused rather than silently overwritten.
 */
async function leanTemplateFiles(
  selection: ApplicationAgenticStartSelection,
): Promise<Record<string, string>> {
  const selected = resolveApplicationAgenticStartModules(selection.modules ?? []);
  const retained = retainedStartModules(selection);
  const files: Record<string, string> = {};
  const owners = new Map<string, string>();
  const claim = (owner: string, entries: Readonly<Record<string, string>>) => {
    for (const [path, source] of Object.entries(entries)) {
      const existing = owners.get(path);
      if (existing) {
        throw new Error(
          `Agentic Start ${owner} and ${existing} both own ${path}.`,
        );
      }
      owners.set(path, owner);
      files[path] = source;
    }
  };
  claim('the lean shell', await readTemplateDirectory(templateDirectory('lean')));
  for (const module of selected) {
    claim(
      `module ${module.id}`,
      await readTemplateDirectory(templateDirectory(`modules/${module.id}`)),
    );
  }
  for (const module of retained) {
    const schema = module.schema;
    if (!schema) continue;
    const moduleFiles = await readTemplateDirectory(
      templateDirectory(`modules/${module.id}`),
    );
    const source = moduleFiles[schema.file];
    if (source === undefined) {
      throw new Error(`Agentic Start module ${module.id} has no schema file ${schema.file}.`);
    }
    claim(`retained module ${module.id}`, { [schema.file]: source });
  }
  claim('the module selection', {
    'src/application.ts': renderApplicationEntry(selected),
    'src/database-schema.ts': renderDatabaseSchema([...selected, ...retained]),
    'src/navigation.ts': renderNavigation(selected),
  });
  return files;
}

function renderApplicationEntry(
  modules: readonly ApplicationAgenticStartModule[],
): string {
  const exports = modules.flatMap(({ application }) =>
    application
      ? [`export { ${application.exports.join(', ')} } from '${application.from}';`]
      : []);
  return [
    '// Rendered from the Agentic Start module selection in .archimancy-start.json.',
    '// Put the application\'s own exports in src/product.ts.',
    "import { application } from './app';",
    '// The Start profiles are part of every application graph, so a selected',
    '// assembly profile compiles even before any module uses a provider.',
    "import './providers';",
    '',
    ...exports,
    "export * from './product';",
    'export { application };',
    '',
  ].join('\n');
}

function renderDatabaseSchema(
  modules: readonly ApplicationAgenticStartModule[],
): string {
  const exports = modules
    .flatMap(({ schema }) => schema ? [schema] : [])
    .map(schema => schema.exports === 'all'
      ? `export * from '${schema.from}';`
      : `export { ${schema.exports.join(', ')} } from '${schema.from}';`);
  return [
    '// Rendered from the Agentic Start module selection in .archimancy-start.json.',
    '// A removed module keeps its schema here until its data disposition is approved.',
    '// Put the application\'s own tables in src/product-schema.ts.',
    ...exports,
    "export * from './product-schema';",
    '',
  ].join('\n');
}

function renderNavigation(
  modules: readonly ApplicationAgenticStartModule[],
): string {
  const entries = modules.flatMap(({ navigation }) => navigation);
  return [
    '// Rendered from the Agentic Start module selection in .archimancy-start.json.',
    '// Put the application\'s own entries in src/product-navigation.ts.',
    "import type { LinkProps } from '@tanstack/react-router';",
    "import { productNavigation } from './product-navigation';",
    '',
    '/** A navigation entry; `to` must name a route of this application. */',
    'export interface NavigationEntry {',
    "  readonly to: NonNullable<LinkProps['to']>;",
    '  readonly label: string;',
    '}',
    '',
    'export const navigation: readonly NavigationEntry[] = [',
    ...entries.map(({ to, label }) => `  { to: '${to}', label: '${label}' },`),
    '  ...productNavigation,',
    '];',
    '',
  ].join('\n');
}

export function applicationStartTemplateDigest(source: string): string {
  return `sha256:${createHash('sha256').update(source).digest('hex')}`;
}

async function readTemplateDirectory(
  root: string,
  directory = root,
): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      Object.assign(files, await readTemplateDirectory(root, path));
    } else if (entry.isFile()) {
      files[relative(root, path).replace(/\.tmpl$/u, '')] = await readFile(
        path,
        'utf8',
      );
    }
  }
  return files;
}

function applicationKind(projectName: string): string {
  return projectName
    .split('-')
    .filter(Boolean)
    .map((segment) => segment[0]?.toUpperCase() + segment.slice(1))
    .join('');
}
