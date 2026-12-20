// typecast-file-boundary: Vite exposes environment-specific plugin/output generics that are narrowed to the build hooks used here.
import { createHash } from 'node:crypto';
import { constants, existsSync, lstatSync, realpathSync } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  applicationQueryValidationArtifactProtocol,
  type ApplicationFacadeManifest,
  type DiscoveredApplicationGraph,
  applicationFacadeManifest,
  applicationFacadeReexportPartitions,
  discoverApplicationGraphWithExports,
  generatedApplicationFacadeSource,
  generatedApplicationFetchGatewayModules,
  instrumentApplicationCallbackRegistrations,
  instrumentApplicationRuntimeModule,
  localWebAuthorityDeclarationDigest, localWebBuildProfileEnvironment, localWebBuildRootEnvironment,
  nativeServerRuntimeExternals,
} from '@archimancy/compiler';
import { type PluginOption, parseAst } from 'vite';
import { localDevelopmentListener } from './local-development-listener.js';

export interface ArchimancyViteOptions {
  readonly application?: string;
  readonly compositionName?: string;
  /** Authored assembly profile for this adapter instance. */
  readonly profile?: string;
  /** Authored installation values for this adapter instance. */
  readonly installationSpec?: Readonly<Record<string, unknown>>;
  /** Explicit non-secret values for the selected providers' typed configuration bindings. */
  readonly configuration?: Readonly<Record<string, string | undefined>>;
  readonly artifactManifest?: string;
  /** Same-origin by default; configure when browser route loaders use a mounted or external gateway path. */
  readonly browserBaseUrl?: string;
  /**
   * Optional framework adapter imported by the generated browser facade before
   * operation handles are created. Framework-neutral Vite leaves this unset.
   */
  readonly browserAdapterModule?: string;
  /** Records a framework adapter's final server bundle after its nested build completes. */
  readonly serverArtifact?: { readonly outputDirectory: string; readonly entrypoint: string };
  /**
   * Development server only: the loopback origin of an already running application that serves every Archimancy
   * request (defaults to `ARCHIMANCY_DEV_APPLICATION_ORIGIN`). Discovery keeps the selected profile and installation
   * but needs no configuration value: this server never runs a handler, so a value it was not given is materialized
   * as a type-valid placeholder. Builds ignore it.
   */
  readonly developmentApplicationOrigin?: string;
}

interface ViteOutputChunkLike {
  readonly type: 'chunk';
  readonly fileName: string;
  readonly isEntry?: boolean;
  readonly code: string;
  readonly modules: Readonly<Record<string, unknown>>;
  readonly imports?: readonly string[];
  readonly dynamicImports?: readonly string[];
}

interface ViteOutputAssetLike {
  readonly type: 'asset';
  readonly fileName: string;
  readonly source: string | Uint8Array;
}

type ViteOutputLike = ViteOutputChunkLike | ViteOutputAssetLike;

interface ArchimancyResolvedViteConfig {
  readonly root: string;
  readonly build: {
    readonly outDir: string;
    readonly ssr?: boolean | string;
    readonly rollupOptions?: { readonly output?: unknown };
  };
  readonly plugins?: readonly unknown[];
}

interface ArchimancyViteUserConfig {
  readonly root?: string;
  readonly resolve?: { readonly noExternal?: ViteNoExternalSetting };
  readonly ssr?: { readonly target?: 'node' | 'webworker'; readonly noExternal?: ViteNoExternalSetting };
  readonly environments?: Readonly<Record<string, { readonly resolve?: { readonly noExternal?: ViteNoExternalSetting } } | undefined>>;
}

/** The configuration the adapter adds to the application's Vite configuration. */
export interface ArchimancyViteConfigContribution {
  readonly server?: ReturnType<typeof localDevelopmentListener>;
  readonly envDir?: false;
  readonly build?: { readonly outDir: string };
  readonly ssr: { readonly external: readonly string[] };
  readonly optimizeDeps: { readonly exclude: readonly string[] };
}

export interface ArchimancyVitePlugin {
  readonly name: '@archimancy/vite';
  readonly enforce: 'pre';
  config(config: ArchimancyViteUserConfig, environment: { readonly command: 'build' | 'serve' }): ArchimancyViteConfigContribution;
  configResolved(config: ArchimancyResolvedViteConfig): Promise<void>;
  buildStart(): Promise<void>;
  resolveId(this: { resolve(source: string, importer?: string, options?: { readonly skipSelf?: boolean; readonly ssr?: boolean }): Promise<{ readonly id: string; readonly external?: boolean | 'absolute' | 'relative' } | null> }, source: string, importer?: string, options?: { readonly ssr?: boolean }): Promise<string | undefined>;
  load(id: string): string | undefined;
  transform(source: string, id: string, options?: { readonly ssr?: boolean }): string | undefined;
  transformIndexHtml(html: string): string;
  readonly generateBundle: {
    readonly order: 'post';
    handler(this: unknown, options: { readonly dir?: string }, bundle: Readonly<Record<string, ViteOutputLike>>): Promise<void>;
  };
  readonly closeBundle: {
    readonly order: 'post';
    readonly sequential: true;
    handler(): Promise<void>;
  };
}

export interface ArchimancyApplicationCallbacksVitePlugin {
  readonly name: '@archimancy/vite-application-callbacks';
  readonly enforce: 'pre';
  configResolved(config: { readonly root: string }): void;
  transform(source: string, id: string): { readonly code: string; readonly map: null } | undefined;
}

export interface ArchimancyApplicationCallbacksOptions {
  /** Workspace-relative application-authoring roots. Defaults to the Vite root. */
  readonly include?: readonly string[];
}

const forbiddenBrowserPackages = [
  '@archimancy/archimancy',
  '@archimancy/ai',
  '@archimancy/compiler',
  '@archimancy/core',
  '@archimancy/runtime',
  '@archimancy/runtime-contract',
  '@archimancy/operations',
  '@archimancy/sdk',
  '@archimancy/server',
  '@archimancy/testing',
  '@archimancy/typekro-adapter',
  '@archimancy/typetainer',
  '@kubernetes/client-node',
  'typekro',
  'drizzle-orm/node-postgres',
  'drizzle-orm/postgres-js',
  'postgres',
  '@hatchet-dev/typescript-sdk',
  'node:fs',
  'node:child_process',
] as const;

const externalServerRuntimePackages = [
  '@archimancy/runtime-aws',
  '@archimancy/runtime-hatchet',
  '@archimancy/runtime-kubernetes',
] as const;

type ViteNoExternalSetting = boolean | string | RegExp | readonly (string | RegExp)[] | undefined;

function matchesViteNoExternalPattern(packageName: string, pattern: string | RegExp): boolean {
  if (pattern instanceof RegExp) return pattern.test(packageName);
  if (pattern.endsWith('**')) {
    return packageName.startsWith(pattern.slice(0, -2));
  }
  if (pattern.endsWith('*')) {
    return packageName.startsWith(pattern.slice(0, -1));
  }
  return packageName === pattern || packageName.startsWith(`${pattern}/`);
}

function isConfiguredViteNoExternal(
  packageName: string,
  settings: readonly ViteNoExternalSetting[],
): boolean {
  for (const setting of settings) {
    // Blanket `noExternal: true` still keeps explicit native loaders external;
    // only named/pattern noExternal entries (such as TanStack Start's SSR
    // server packages) override derived SSR externals.
    if (typeof setting === 'boolean' || !setting) continue;
    if (typeof setting === 'string' || setting instanceof RegExp) {
      if (matchesViteNoExternalPattern(packageName, setting)) return true;
      continue;
    }
    if (setting.some((entry) => matchesViteNoExternalPattern(packageName, entry))) return true;
  }
  return false;
}

let atomicWriteSequence = 0;
let cachedCompilerPackageAnchor: string | null | undefined;

function compilerPackageAnchor(): string | undefined {
  if (cachedCompilerPackageAnchor === undefined) {
    try {
      cachedCompilerPackageAnchor = createRequire(import.meta.url).resolve('@archimancy/compiler');
    } catch {
      cachedCompilerPackageAnchor = null;
    }
  }
  return cachedCompilerPackageAnchor ?? undefined;
}

function isCompilerManagedRuntimeSpecifier(source: string): boolean {
  return source.startsWith('@archimancy/') || source === 'postgres' || source.startsWith('postgres/');
}

function resolveCompilerManagedRuntimeSpecifier(source: string): string | undefined {
  const anchor = compilerPackageAnchor();
  if (!anchor) return undefined;
  try {
    return createRequire(anchor).resolve(source);
  } catch {
    return undefined;
  }
}

/**
 * Applies the compiler-owned callback transform to application modules that
 * Vite or Vitest evaluates directly. It deliberately does not discover a
 * graph, replace an entrypoint, or touch dependencies/generated output.
 */
export function archimancyApplicationCallbacks(
  options: ArchimancyApplicationCallbacksOptions = {},
): ArchimancyApplicationCallbacksVitePlugin {
  let root = process.cwd();
  let includedRoots = [root];
  return {
    name: '@archimancy/vite-application-callbacks',
    enforce: 'pre',
    configResolved(config) {
      root = resolve(config.root);
      includedRoots = (options.include ?? ['.']).map((entry) => {
        const included = resolve(root, entry);
        if (!pathIsInside(root, included)) {
          throw new Error(
            `Archimancy callback transform include root must stay inside the Vite workspace: ${entry}`,
          );
        }
        return included;
      });
    },
    transform(source, id) {
      const file = cleanResolvedId(id);
      if (!isWorkspaceCallbackSource(root, includedRoots, file)) return undefined;
      const moduleIdentity = relative(root, file).replaceAll('\\', '/');
      const instrumented = instrumentApplicationCallbackRegistrations(
        source,
        file,
        true,
        moduleIdentity,
        true,
      );
      return instrumented === source
        ? undefined
        : { code: instrumented, map: null };
    },
  };
}

/** Pure Vite adapter: discovers graph metadata, partitions facades, and records immutable artifacts without deploying. */
export function archimancyVite(options: ArchimancyViteOptions = {}): ArchimancyVitePlugin & PluginOption {
  const publication = localWebBuildPublicationDirectory();
  let buildStartedAt = Date.now();
  let root = process.cwd();
  let outDir = 'dist';
  let application = resolve(root, options.application ?? 'src/application.ts');
  let developmentServer = false;
  const managedDevelopmentEnvironment = new Set<string>();
  let facade: ApplicationFacadeManifest | undefined;
  let discoveredGraph: DiscoveredApplicationGraph['graph'] | undefined;
  const moduleFacades = new Map<string, string>();
  type FacadePartition = ReadonlyMap<string, readonly { readonly name: string; readonly facadeName: string }[]>;
  const facadePartitions = new Map<'browser' | 'server', Promise<FacadePartition>>();
  let generatedRuntimeModules: ReadonlySet<string> = new Set();
  let hasGeneratedGateway = false;
  let localWebAuthorityDeclaration: string | undefined;
  let publishedFacadeBindings: readonly { readonly name: string; readonly facadeName: string }[] = [];
  let discovery: Promise<void> | undefined;
  let configurationDiscovery = false;
  let resolvedConfig: ArchimancyResolvedViteConfig | undefined;
  const pendingOutputs: {
    readonly outputOptions: { readonly dir?: string };
    readonly bundle: Readonly<Record<string, ViteOutputLike>>;
  }[] = [];
  type PreparedOutput = {
    readonly outputDirectory: string;
    readonly target: 'browser' | 'server';
    readonly files: readonly ViteOutputLike[];
    readonly entrypoint?: string;
  };
  // @environment user ARCHIMANCY_DEV_APPLICATION_ORIGIN: Development server only: the loopback origin, such as
  //   `http://127.0.0.1:3000`, of a running application that serves every Archimancy request. Used when the
  //   `developmentApplicationOrigin` option of the Vite or TanStack Start plugin is not set.
  const forwardsToRunningApplication = () => developmentServer
    && Boolean((options.developmentApplicationOrigin ?? process.env.ARCHIMANCY_DEV_APPLICATION_ORIGIN)?.trim());
  const browserFacadeId = '\0archimancy:browser-facade';
  const serverFacadeId = '\0archimancy:server-facade';
  const plugin: ArchimancyVitePlugin = {
    name: '@archimancy/vite',
    enforce: 'pre',
    config(config, environment) {
      developmentServer = environment.command === 'serve';
      if (developmentServer) {
        // Nitro may import the generated gateway before Vite reaches
        // buildStart. Seed only framework-owned, non-production values here;
        // graph discovery replaces the adapter-owned identity below.
        installApplicationViteDevelopmentEnvironment(
          basename(process.cwd()),
          process.cwd(),
          managedDevelopmentEnvironment,
        );
      }
      // Provider runtimes remain package-level server capabilities. Keeping
      // them external prevents one target-portable gateway from embedding
      // every provider SDK in an unrelated web artifact. Native loaders use
      // the same installed package evidence as generated compiler runtimes.
      const nativeExternals = config.ssr?.target === 'webworker' ? [] : nativeServerRuntimeExternals(
        resolve(config.root ?? process.cwd(), options.application ?? 'src/application.ts'),
      );
      const noExternalSettings: readonly ViteNoExternalSetting[] = [
        config.resolve?.noExternal,
        config.ssr?.noExternal,
        config.environments?.ssr?.resolve?.noExternal,
      ];
      // Never override an explicit framework/user noExternal declaration (for
      // example TanStack Start's SSR server packages) with ssr.external: Vite 8
      // gives resolve.external precedence over resolve.noExternal, which would
      // defer virtual SSR manifest resolution out of the ssr environment.
      const external = [...new Set([...externalServerRuntimePackages, ...nativeExternals])]
        .filter((pkg) => !isConfiguredViteNoExternal(pkg, noExternalSettings));
      return {
        ...(developmentServer ? { server: localDevelopmentListener(process.env) } : {}),
        ...(publication && !developmentServer ? { envDir: false, build: {
          outDir: join(publication, 'vite', viteServerBuild(config) ? 'server' : 'browser'),
        } } : {}),
        ssr: { external },
        optimizeDeps: { exclude: [...external] },
      };
    },
    async configResolved(config) {
      resolvedConfig = config;
      root = config.root;
      outDir = config.build.outDir;
      application = resolve(root, options.application ?? 'src/application.ts');
      assertFinalOutputHookAuthority(config.plugins, plugin);
      assertNoOutputPluginOutlivesArtifactCustody(config.build.rollupOptions?.output);
      // Nitro resolves its configured handlers while Vite is constructing the
      // development server, before buildStart is guaranteed to run. Generate
      // the gateway at the first hook where the final application root is known
      // so a clean workspace cannot briefly serve a handler with a missing
      // sibling import.
      if (developmentServer) {
        configurationDiscovery = true;
        discovery ??= discoverAndGenerate();
        await discovery;
      }
    },
    async buildStart(this: unknown) {
      // A later configResolved hook can still alter Rollup output plugins.
      // Recheck the retained final config at the first build lifecycle hook.
      assertFinalOutputHookAuthority(resolvedConfig?.plugins, plugin);
      assertNoOutputPluginOutlivesArtifactCustody(
        resolvedConfig?.build.rollupOptions?.output,
      );
      if (configurationDiscovery && discovery) {
        configurationDiscovery = false;
        await discovery;
        discovery = undefined;
      }
      buildStartedAt = Date.now();
      pendingOutputs.length = 0;
      const artifactTarget = viteBuildArtifactTarget(this);
      const current = discoverAndGenerate(artifactTarget);
      discovery = current;
      try {
        await current;
      } finally {
        if (discovery === current) discovery = undefined;
      }
    },
    async resolveId(source, importer, resolveOptions) {
      if (source === browserFacadeId || source === serverFacadeId || moduleFacades.has(source)) return source;
      if (!importer || source.startsWith('\0')) return undefined;
      const viteResolved = await this.resolve(source, importer, { ...resolveOptions, skipSelf: true });
      if (
        (!viteResolved || (viteResolved.id === source && !viteResolved.external))
        && generatedRuntimeModules.has(cleanResolvedId(importer))
        && isCompilerManagedRuntimeSpecifier(source)
      ) {
        const compilerResolved = resolveCompilerManagedRuntimeSpecifier(source);
        if (compilerResolved) return compilerResolved;
      }
      const resolved = viteResolved ? cleanResolvedId(viteResolved.id) : resolveImport(source, importer);
      if (resolved === application) return resolveOptions?.ssr ? serverFacadeId : browserFacadeId;
      if (!facade || resolved === undefined || !isWorkspaceCallbackSource(root, [root], resolved)) return undefined;
      // Compiler-owned callback factories may import ordinary server helpers.
      // They are not UI imports. Only the exact successfully published current
      // generated module set gets this distinction, never a path-prefix claim.
      if (resolveOptions?.ssr && generatedRuntimeModules.has(cleanResolvedId(importer))) return undefined;
      const target = resolveOptions?.ssr ? 'server' : 'browser';
      let partitions = facadePartitions.get(target);
      if (!partitions) {
        partitions = applicationFacadeReexportPartitions({
          entrypoint: application,
          publishedBindings: publishedFacadeBindings,
          readSource: async file => file === application || isWorkspaceCallbackSource(root, [root], file)
            ? readFacadeModuleSource(file) : undefined,
          resolveSource: async (specifier, from) => {
            const found = await this.resolve(specifier, from, { ...resolveOptions, skipSelf: true });
            const file = found ? cleanResolvedId(found.id) : resolveImport(specifier, from);
            return file !== undefined && isWorkspaceCallbackSource(root, [root], file) ? file : undefined;
          },
        }).then(rows => new Map(rows.map(row => [row.file, row.exports])));
        facadePartitions.set(target, partitions);
      }
      const exports = (await partitions).get(resolved);
      if (!exports?.length) return undefined;
      const identity = createHash('sha256').update(relative(root, resolved).replaceAll('\\', '/')).digest('hex');
      const id = '\0archimancy:module-facade:' + target + ':' + identity;
      const selected = target === 'server' ? serverFacadeId : browserFacadeId;
      moduleFacades.set(id, exports.map(value => 'export { ' + JSON.stringify(value.facadeName)
        + ' as ' + JSON.stringify(value.name) + ' } from ' + JSON.stringify(selected) + ';').join('\n'));
      return id;
    },
    load(id) {
      const moduleFacade = moduleFacades.get(id);
      if (moduleFacade !== undefined) return moduleFacade;
      if (id !== browserFacadeId && id !== serverFacadeId) return undefined;
      if (!facade) throw new Error('Archimancy Vite facade was requested before ApplicationGraph discovery completed.');
      const browserBaseUrl = options.browserBaseUrl ?? discoveredGraph?.metadata.publicRoutes?.basePath;
      return generatedApplicationFacadeSource(
        facade,
        id === serverFacadeId ? 'server' : 'browser',
        {
          ...(browserBaseUrl
            ? { browserBaseUrl }
            : {}),
          ...(options.browserAdapterModule
            ? { browserAdapterModule: options.browserAdapterModule }
            : {}),
        },
      );
    },
    transform(source, id, transformOptions) {
      if (!transformOptions?.ssr || id.startsWith('\0')) return undefined;
      const sourceFile = cleanResolvedId(id);
      const instrumented = instrumentApplicationRuntimeModule(
        application,
        sourceFile,
        source,
        {
          includeMaintainedPackages: false,
          sourceMetadataFile: portableWorkspaceSourcePath(root, sourceFile),
        },
      );
      return instrumented === source ? undefined : instrumented;
    },
    transformIndexHtml(html) {
      if (!developmentServer) return html;
      // @environment runtime ARCHIMANCY_DEV_PORTAL_ORIGIN: set by `archimancy dev` for the Vite server it starts.
      const portalOrigin = process.env.ARCHIMANCY_DEV_PORTAL_ORIGIN?.trim();
      // @environment runtime ARCHIMANCY_DEV_BRIDGE_TOKEN: set by `archimancy dev` for the Vite server it starts.
      const bridgeToken = process.env.ARCHIMANCY_DEV_BRIDGE_TOKEN?.trim();
      // @environment runtime ARCHIMANCY_DEV_REVISION: set by `archimancy dev` for the Vite server it starts.
      const revision = process.env.ARCHIMANCY_DEV_REVISION?.trim();
      if (!portalOrigin || !bridgeToken || !revision) return html;
      return injectDevelopmentToolbar(html, { portalOrigin, bridgeToken, revision });
    },
    generateBundle: {
      // Keep the live bundle object until closeBundle. Later generateBundle and
      // writeBundle hooks are allowed to mutate it or its on-disk files; neither
      // artifact custody nor dependency-zone admission is authoritative until
      // those phases have completed.
      order: 'post',
      async handler(this: unknown, outputOptions, bundle) {
        // Structural unit callers do not have a Rollup plugin context. Keep
        // their pure bundle-level contract synchronous while real builds defer
        // authority until the completed on-disk output boundary.
        if (!isRollupPluginContext(this)) {
          await publishOutput(await prepareOutput(outputOptions, bundle, false));
          return;
        }
        pendingOutputs.push({ outputOptions, bundle });
      },
    },
    closeBundle: {
      // This is the final supported output boundary. Default/pre close hooks
      // run before it; a later order:"post" close hook is rejected during
      // config resolution because no Vite/Rollup hook can observe its writes.
      order: 'post',
      // closeBundle is otherwise a parallel Rollup hook. A sequential barrier
      // waits for every prior close hook before reading final output bytes.
      sequential: true,
      async handler() {
        const outputs = pendingOutputs.splice(0);
        const preparedOutputs: PreparedOutput[] = [];
        for (const { outputOptions, bundle } of outputs) {
          preparedOutputs.push(await prepareOutput(outputOptions, bundle, true));
        }
        // Admission covers the complete output set. Publishing any accepted
        // manifest before a later output has passed would leave a stale
        // success receipt when that later output fails closed.
        for (const prepared of preparedOutputs) {
          await publishOutput(prepared);
        }

        if (!options.serverArtifact) return;
        const nitroRoot = resolve(root, options.serverArtifact.outputDirectory);
        const entrypoint = resolve(nitroRoot, options.serverArtifact.entrypoint);
        // Multi-environment frameworks invoke closeBundle before their nested server
        // build as well as after it. The application compiler owns the definitive
        // missing-artifact diagnostic once the framework build has completed.
        if (!existsSync(entrypoint)) return;
        const entrypointStat = await stat(entrypoint).catch(() => undefined);
        // A prior build's entrypoint can still exist when the browser closeBundle
        // hook runs. Capturing that tree races the nested Nitro build as it replaces
        // hashed client assets, producing a manifest that briefly names absent files.
        // Only the entrypoint written by this build authorizes the final snapshot.
        if (!entrypointStat || entrypointStat.mtimeMs < buildStartedAt) return;
        const files = await Promise.all((await recursiveFiles(nitroRoot))
          // Nitro build metadata contains a wall-clock timestamp and is not
          // required by the deployed Node server. Excluding it keeps the OCI
          // application artifact about executable/runtime inputs only.
          .filter((path) => relative(nitroRoot, path) !== 'nitro.json')
          .map(async (path) => {
            const fileName = relative(nitroRoot, path);
            const source = fileName === options.serverArtifact?.entrypoint
              ? await canonicalizeNitroEntrypoint(path)
              : await readFile(path);
            return { type: 'asset' as const, fileName, source };
          }));
        await writeArtifactManifest(root, application,
          publication ? relative(publication, nitroRoot) || '.' : options.serverArtifact.outputDirectory,
          publication ? undefined : options.artifactManifest, 'server', files, options.serverArtifact.entrypoint,
          { hasGeneratedGateway, publication, localWebAuthorityDeclaration });
      },
    },
  };
  return plugin as ArchimancyVitePlugin & PluginOption;

  async function prepareOutput(
    outputOptions: { readonly dir?: string },
    bundle: Readonly<Record<string, ViteOutputLike>>,
    readCompletedOutput: boolean,
  ): Promise<PreparedOutput> {
    const bundleFiles = Object.values(bundle);
    const browser = isBrowserOutput(outputOptions, bundleFiles);
    if (browser) assertBrowserDependencyZone(bundleFiles);
    const outputRoot = outputOptions.dir
      ? resolve(root, outputOptions.dir)
      : resolve(root, outDir);
    const target = browser ? 'browser' : 'server';
    const files = readCompletedOutput
      ? await Promise.all((await recursiveFiles(outputRoot))
          .filter((path) => path !== artifactManifestPath(publication ?? root, publication ? undefined : options.artifactManifest, target))
          .filter((path) => browser || !path.endsWith('.css'))
          .map(async (path) => ({
            type: 'asset' as const,
            fileName: relative(outputRoot, path),
            source: await readFile(path),
          })))
      : bundleFiles
          .filter((file) => browser || !(file.type === 'asset' && file.fileName.endsWith('.css')))
          .sort((left, right) => left.fileName.localeCompare(right.fileName));
    if (browser) assertBrowserOutputSourceZone(files);
    const outputDirectory = relative(publication ?? root, outputRoot) || '.';
    const entrypoint = browser
      ? undefined
      : bundleFiles.find(
          (file): file is ViteOutputChunkLike => file.type === 'chunk' && Boolean(file.isEntry),
        )?.fileName
        ?? bundleFiles.find(
          (file): file is ViteOutputChunkLike => file.type === 'chunk',
        )?.fileName;
    return {
      outputDirectory,
      target,
      files,
      ...(entrypoint ? { entrypoint } : {}),
    };
  }

  async function publishOutput(prepared: PreparedOutput): Promise<void> {
    await writeArtifactManifest(
      root,
      application,
      prepared.outputDirectory,
      publication ? undefined : options.artifactManifest,
      prepared.target,
      prepared.files,
      prepared.entrypoint,
      { hasGeneratedGateway, publication, localWebAuthorityDeclaration },
    );
  }

  async function discoverAndGenerate(
    artifactTarget?: 'browser' | 'server',
  ): Promise<void> {
    await invalidateGeneratedState(developmentServer ? undefined : artifactTarget ?? 'all');
    await readFile(application, 'utf8').catch((cause) => {
      throw new Error(`Archimancy Vite could not read application entrypoint ${application}: ${cause instanceof Error ? cause.message : String(cause)}`);
    });
    const profile = (publication ? process.env[localWebBuildProfileEnvironment] : options.profile)?.trim() || undefined;
    const installationSpec = options.installationSpec;
    const discovered = await discoverApplicationGraphWithExports(
      application,
      options.compositionName,
      {
        hosted: true,
        isolation: 'worker',
        ...(profile ? { profile } : {}),
        ...(installationSpec ? { installationSpec } : {}),
        ...(options.configuration === undefined ? {} : { configuration: options.configuration }),
        ...(publication ? { ignorePrebuiltWebArtifacts: true as const, configurationResolution: 'role-bootstrap-shape' as const } : {}),
        // A Vite development server can use the shape when the running app
        // owns its calls. A captured server uses its actual selected values.
        ...(forwardsToRunningApplication() ? { configurationResolution: 'shape' as const } : {}),
      },
    );
    if (!discovered.ok) throw new Error(`Archimancy Vite could not discover the ApplicationGraph: ${discovered.error.message}`);
    if (developmentServer) {
      installApplicationViteDevelopmentEnvironment(
        discovered.value.graph.metadata.name,
        root,
        managedDevelopmentEnvironment,
      );
    }
    const nextFacade = applicationFacadeManifest(discovered.value.graph, {
      operationExports: discovered.value.operationExports,
      modelExports: discovered.value.modelExports,
      signalExports: discovered.value.signalExports,
      agentExports: discovered.value.agentExports,
      objectStoreExports: discovered.value.objectStoreExports,
      actorExports: discovered.value.actorExports,
    });
    const generatedRoot = resolve(root, '.archimancy/generated');
    const ownedFilesPath = resolve(generatedRoot, 'archimancy-vite-files.json');
    const authority = publication
      ? localWebAuthorityDeclarationDigest(discovered.value.graph, discovered.value.selectedImplementationPlan?.profile)
      : undefined;
    // @environment runtime ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT: written by the Local supervisor for a supervised
    //   application.
    const gateway = generatedApplicationFetchGatewayModules(discovered.value.graph, {
      modelExports: discovered.value.modelExports,
      actorExports: discovered.value.actorExports,
      ...(authority ? { localWebAuthorityDeclaration: authority } : {}),
      // A supervised app has a dedicated control worker. Standalone Vite owns
      // its embedded scheduler only when no managed endpoint was supplied.
      localDevelopmentSchedules: developmentServer && !process.env.ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT,
    });
    const files = gateway?.files ?? {};
    hasGeneratedGateway = gateway !== undefined;
    localWebAuthorityDeclaration = gateway ? authority : undefined;
    const currentFiles = Object.keys(files).sort();
    const metadataPath = resolve(root, '.archimancy/application-facade.json');
    const previous = await readFile(ownedFilesPath, 'utf8')
      .then((value) => JSON.parse(value) as unknown)
      .catch(() => []);
    const previousFiles = Array.isArray(previous)
      ? previous.filter((value): value is string => typeof value === 'string')
      : [];
    const previousOwnedContents = await readFile(ownedFilesPath, 'utf8').catch(() => undefined);
    const previousMetadataContents = await readFile(metadataPath, 'utf8').catch(() => undefined);
    const previousGeneratedContents = new Map<string, string>();
    for (const path of previousFiles) {
      const target = ownedGeneratedPath(generatedRoot, path);
      const content = await readFile(target, 'utf8').catch((cause) => {
        throw new Error(`Archimancy could not snapshot previously owned generated file ${path}: ${cause instanceof Error ? cause.message : String(cause)}`);
      });
      previousGeneratedContents.set(path, content);
    }
    // Discovery is allowed to replace files previously recorded as compiler
    // owned. Any pre-existing path outside that ownership set belongs to the
    // consumer and must be rejected before the first write.
    for (const path of currentFiles) {
      const target = ownedGeneratedPath(generatedRoot, path);
      if (!existsSync(target) || previousFiles.includes(path)) continue;
      throw new Error(`Archimancy Vite generated path collides with an unowned consumer file: ${path}`);
    }
    await mkdir(generatedRoot, { recursive: true });
    await mkdir(dirname(metadataPath), { recursive: true });
    try {
      const generatedWrites = await Promise.allSettled(
        Object.entries(files).map(async ([path, source]) => {
          const target = ownedGeneratedPath(generatedRoot, path);
          await mkdir(dirname(target), { recursive: true });
          await writeFileAtomically(target, source);
        }),
      );
      const failedWrite = generatedWrites.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      if (failedWrite) throw failedWrite.reason;
      await writeFileAtomically(
        ownedFilesPath,
        `${JSON.stringify(currentFiles, null, 2)}\n`,
      );
      await writeFileAtomically(
        metadataPath,
        `${JSON.stringify(nextFacade, null, 2)}\n`,
      );
      await Promise.all(previousFiles
        .filter((path) => !currentFiles.includes(path))
        .map((path) => rm(ownedGeneratedPath(generatedRoot, path), { force: true })));
      publishedFacadeBindings = selectedFacadeBindings(nextFacade, discovered.value);
      generatedRuntimeModules = new Set(currentFiles.map(path => ownedGeneratedPath(generatedRoot, path)));
      facadePartitions.clear(); moduleFacades.clear();
      facade = nextFacade;
      discoveredGraph = discovered.value.graph;
    } catch (cause) {
      await Promise.all([
        // Remove every path touched by the failed revision before restoring
        // the complete prior generated snapshot. This prevents a successful
        // sibling write from surviving beside restored old manifests.
        ...currentFiles
          .map((path) => rm(ownedGeneratedPath(generatedRoot, path), { recursive: true, force: true })),
        ...[...previousGeneratedContents.entries()].map(async ([path, content]) => {
          const target = ownedGeneratedPath(generatedRoot, path);
          await mkdir(dirname(target), { recursive: true });
          await writeFileAtomically(target, content);
        }),
        ...(previousOwnedContents === undefined
          ? [rm(ownedFilesPath, { recursive: true, force: true })]
          : [writeFileAtomically(ownedFilesPath, previousOwnedContents)]),
        ...(previousMetadataContents === undefined
          ? [rm(metadataPath, { recursive: true, force: true })]
          : [writeFileAtomically(metadataPath, previousMetadataContents)]),
      ]);
      throw cause;
    }
  }

  async function invalidateGeneratedState(
    artifactTarget?: 'browser' | 'server' | 'all',
  ): Promise<void> {
    facade = undefined;
    discoveredGraph = undefined;
    localWebAuthorityDeclaration = undefined;
    facadePartitions.clear(); moduleFacades.clear();
    generatedRuntimeModules = new Set(); publishedFacadeBindings = [];
    if (publication) return;
    const artifactPaths = artifactTarget
      ? options.artifactManifest
        ? [resolve(root, options.artifactManifest)]
        : artifactTarget === 'browser'
          ? [resolve(root, '.archimancy/web-artifacts/browser.json')]
          : artifactTarget === 'server'
            ? [
                resolve(root, '.archimancy/web-artifacts/server.json'),
                resolve(root, '.archimancy/web-artifact.json'),
              ]
            : [
                resolve(root, '.archimancy/web-artifacts/browser.json'),
                resolve(root, '.archimancy/web-artifacts/server.json'),
                resolve(root, '.archimancy/web-artifact.json'),
              ]
      : [];
    // Keep the previous generated snapshot until discovery has succeeded. A
    // failed source read or graph discovery must not erase the last usable
    // facade or any file that happens to share its directory.
    await Promise.all(artifactPaths.map((path) => rm(path, { force: true })));
  }
}

function injectDevelopmentToolbar(
  html: string,
  configuration: { readonly portalOrigin: string; readonly bridgeToken: string; readonly revision: string },
): string {
  const encoded = JSON.stringify(configuration).replaceAll('<', '\\u003c');
  const source = `<style id="archimancy-dev-toolbar-style">
#archimancy-dev-toolbar{position:fixed;right:16px;bottom:16px;z-index:2147483647;display:flex;gap:8px;padding:8px;border:1px solid #b6c8c0;border-radius:999px;background:#f8fffc;color:#123229;box-shadow:0 10px 30px #0b2a2130;font:600 13px/1.2 ui-sans-serif,system-ui,sans-serif}
#archimancy-dev-toolbar button{border:0;border-radius:999px;padding:8px 12px;background:#123229;color:#fff;cursor:pointer;font:inherit}#archimancy-dev-toolbar button[data-active=true]{background:#087f5b}#archimancy-dev-toolbar-status{align-self:center;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#315e50}
.archimancy-dev-inspect{outline:3px solid #28c891!important;outline-offset:3px!important;cursor:crosshair!important}
</style><div id="archimancy-dev-toolbar" data-archimancy-development-only="true"><button type="button" id="archimancy-dev-open">Builder</button><button type="button" id="archimancy-dev-inspect">Inspect</button><span id="archimancy-dev-toolbar-status" role="status">Ready</span></div><script type="module" id="archimancy-dev-toolbar-script">
const config=${encoded};const toolbar=document.querySelector('#archimancy-dev-toolbar');const inspect=document.querySelector('#archimancy-dev-inspect');const status=document.querySelector('#archimancy-dev-toolbar-status');let active=false;let hovered;
document.querySelector('#archimancy-dev-open')?.addEventListener('click',()=>window.open(config.portalOrigin+'/#builder','archimancy-builder'));
inspect?.addEventListener('click',()=>{active=!active;inspect.dataset.active=String(active);inspect.textContent=active?'Cancel':'Inspect';status.textContent=active?'Select an element':'Ready';if(!active&&hovered){hovered.classList.remove('archimancy-dev-inspect');hovered=undefined;}});
document.addEventListener('pointerover',(event)=>{if(!active)return;const target=event.target;if(!(target instanceof HTMLElement)||toolbar?.contains(target))return;if(hovered&&hovered!==target)hovered.classList.remove('archimancy-dev-inspect');hovered=target;target.classList.add('archimancy-dev-inspect');},true);
document.addEventListener('click',async(event)=>{if(!active)return;const target=event.target;if(!(target instanceof HTMLElement)||toolbar?.contains(target))return;event.preventDefault();event.stopPropagation();active=false;inspect.dataset.active='false';inspect.textContent='Inspect';target.classList.remove('archimancy-dev-inspect');const text=(target.innerText||target.textContent||'').trim().slice(0,4000);const provenance=target.closest('[data-archimancy-provenance]')?.getAttribute('data-archimancy-provenance');status.textContent='Sending selection…';try{const contextResponse=await fetch(config.portalOrigin+'/v1/bridge-context',{headers:{'x-archimancy-bridge':config.bridgeToken,'x-archimancy-bridge-nonce':crypto.randomUUID()}});if(!contextResponse.ok)throw new Error('HTTP '+contextResponse.status);const bridgeContext=await contextResponse.json();const response=await fetch(config.portalOrigin+'/v1/selections',{method:'POST',headers:{'content-type':'application/json','x-archimancy-bridge':config.bridgeToken,'x-archimancy-bridge-nonce':crypto.randomUUID()},body:JSON.stringify({id:'selection_'+crypto.randomUUID(),capturedAtRevision:bridgeContext.revision,route:{pathname:location.pathname,searchKeys:[...new URLSearchParams(location.search).keys()].slice(0,64)},element:{role:target.getAttribute('role')||undefined,accessibleName:target.getAttribute('aria-label')||undefined,boundedText:text||undefined,componentInstanceId:provenance||undefined},text:text?{boundedValue:text,redaction:'none'}:undefined,sourceHints:provenance?[{provenanceId:provenance,confidence:'exact'}]:[]})});if(!response.ok)throw new Error('HTTP '+response.status);status.textContent='Selection attached';window.open(config.portalOrigin+'/#builder','archimancy-builder');}catch(error){status.textContent=error instanceof Error?error.message:'Selection failed';}},true);
</script>`;
  return html.includes('</body>') ? html.replace('</body>', `${source}</body>`) : `${html}${source}`;
}

function installApplicationViteDevelopmentEnvironment(
  applicationName: string,
  root: string,
  managed: Set<string>,
): void {
  const namespace = applicationName
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56)
    .replace(/-+$/g, '');
  if (!namespace) {
    throw new Error(
      `Archimancy Vite cannot derive a local Kubernetes namespace from application ${JSON.stringify(applicationName)}.`,
    );
  }
  const localSecret = (purpose: string) => createHash('sha256')
    .update(`archimancy:vite-development:${purpose}:${root}:${applicationName}`)
    .digest('hex');
  const defaults = {
    ARCHIMANCY_APPLICATION_NAME: applicationName,
	ARCHIMANCY_DEPLOYMENT_TARGET: 'local',
	ARCHIMANCY_ENVIRONMENT_ID: 'vite-development',
	ARCHIMANCY_SCHEDULE_STATE_PATH: resolve(root, '.archimancy/local/vite/schedules.json'),
    ARCHIMANCY_NAMESPACE: `${namespace}-system`,
    ARCHIMANCY_PROFILE_VARIANT: 'starter',
    ARCHIMANCY_CURSOR_SECRET: localSecret('cursor'),
    ARCHIMANCY_INTERNAL_OPERATION_SECRET: localSecret('internal-operation'),
    ARCHIMANCY_OBJECT_STORAGE_ENABLED: 'false',
    // The generated object runtime is constructed eagerly, while the disabled
    // binding rejects every object operation before provider I/O. These values
    // are deliberately non-secret and cannot name a production bucket.
    ARCHIMANCY_OBJECT_STORAGE_BUCKET: 'archimancy-local-disabled',
    ARCHIMANCY_OBJECT_STORAGE_REGION: 'local',
    ARCHIMANCY_INSTALLATION_SPEC: '{}',
  } as const;
  for (const [name, value] of Object.entries(defaults)) {
    // Profile and installation inputs are authored assembly policy. Preserve
    // them whenever the caller supplied a value, even if this hook runs again
    // after an earlier framework-default pass marked the name as managed.
    const authoredAssemblyInput =
      name === 'ARCHIMANCY_PROFILE_VARIANT' || name === 'ARCHIMANCY_INSTALLATION_SPEC';
    if ((managed.has(name) && !authoredAssemblyInput) || !process.env[name]?.trim()) {
      process.env[name] = value;
      managed.add(name);
    }
  }
}

async function canonicalizeNitroEntrypoint(path: string): Promise<Buffer> {
  const source = await readFile(path, 'utf8');
  // Nitro snapshots public-asset mtimes into the server entrypoint for HTTP
  // Last-Modified handling. Those mtimes change on every otherwise identical
  // build. A fixed valid timestamp preserves the HTTP contract and makes the
  // emitted application image reproducible.
  const stableAssetOrder = canonicalizeNitroPublicAssets(source);
  const canonical = stableAssetOrder.replace(
    /("mtime"\s*:\s*")\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z(")/g,
    '$11970-01-01T00:00:00.000Z$2',
  );
  if (canonical !== source) await writeFile(path, canonical);
  return Buffer.from(canonical);
}

function canonicalizeNitroPublicAssets(source: string): string {
  if (!source.includes('#nitro/virtual/public-assets-data')) return source;
  const match = /((?:\/\/#region |\/\/ )#nitro\/virtual\/public-assets-data\n)var public_assets_data_default = (\{[\s\S]*?\n\});(\n\/\/#endregion)?/.exec(source);
  if (!match?.[1] || !match[2]) throw new Error('Archimancy could not canonicalize Nitro public-asset metadata.');
  const [, prefix, jsonBody, suffix = ''] = match;
  const parsed = JSON.parse(jsonBody) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Archimancy expected Nitro public-asset metadata to be an object.');
  }
  const sorted = Object.fromEntries(
    Object.entries(parsed as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)),
  );
  return source.replace(match[0], `${prefix}var public_assets_data_default = ${JSON.stringify(sorted, null, '\t')};${suffix}`);
}

function ownedGeneratedPath(root: string, path: string): string {
  const target = resolve(root, path);
  const relativePath = relative(root, target);
  if (!relativePath || relativePath.startsWith('..') || relativePath.startsWith('/') || relativePath.startsWith('\\')) {
    throw new Error(`Archimancy refused generated path outside ${root}: ${path}`);
  }
  return target;
}

function isRollupPluginContext(value: unknown): boolean {
  if (!value || typeof value !== 'object' || !('meta' in value)) return false;
  const meta = value.meta;
  return Boolean(
    meta
    && typeof meta === 'object'
    && 'rollupVersion' in meta
    && typeof meta.rollupVersion === 'string',
  );
}

function assertFinalOutputHookAuthority(
  plugins: readonly unknown[] | undefined,
  archimancyPlugin: object,
): void {
  if (!plugins) return;
  const ownIndex = plugins.indexOf(archimancyPlugin);
  if (ownIndex < 0) return;
  for (const candidate of plugins.slice(ownIndex + 1)) {
    if (candidate && typeof candidate === 'object') assertNotPostCloseWriter(candidate);
  }
}

function assertNoOutputPluginOutlivesArtifactCustody(output: unknown): void {
  const outputs = Array.isArray(output) ? output : [output];
  for (const candidate of outputs) {
    if (!candidate || typeof candidate !== 'object' || !('plugins' in candidate)) continue;
    for (const plugin of flattenPluginOptions(candidate.plugins)) {
      assertNotPostCloseWriter(plugin);
    }
  }
}

function flattenPluginOptions(value: unknown): readonly object[] {
  if (Array.isArray(value)) return value.flatMap(flattenPluginOptions);
  return value && typeof value === 'object' ? [value] : [];
}

function assertNotPostCloseWriter(candidate: object): void {
  if (!('closeBundle' in candidate)) return;
  const closeBundle = candidate.closeBundle;
  if (
    !closeBundle
    || typeof closeBundle !== 'object'
    || !('order' in closeBundle)
    || closeBundle.order !== 'post'
  ) return;
  const name = 'name' in candidate && typeof candidate.name === 'string'
    ? candidate.name
    : '<anonymous-plugin>';
  throw new Error(
    `Archimancy cannot establish final artifact custody because Vite plugin ${name}`
    + ' registers a later closeBundle hook with order:"post". Move the hook before'
    + ' @archimancy/vite or make the writer use generateBundle/writeBundle/default closeBundle order.',
  );
}

function artifactManifestPath(
  root: string,
  configuredPath: string | undefined,
  target: 'browser' | 'server',
): string {
  return resolve(root, configuredPath ?? `.archimancy/web-artifacts/${target}.json`);
}

function viteServerBuild(config: unknown): boolean {
  const build: unknown = config && typeof config === 'object' ? Reflect.get(config, 'build') : undefined;
  const ssr: unknown = build && typeof build === 'object' ? Reflect.get(build, 'ssr') : undefined;
  return ssr === true || typeof ssr === 'string';
}

/** The Local build owns a fresh, private publication directory. */
export function localWebBuildPublicationDirectory(): string | undefined {
  const root = process.env[localWebBuildRootEnvironment];
  if (root === undefined) return undefined;
  if (!isAbsolute(root) || resolve(root) !== root) throw new Error('ARCHIMANCY_BUILD_OUTPUT_INVALID');
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700 || realpathSync(root) !== root) {
    throw new Error('ARCHIMANCY_BUILD_OUTPUT_INVALID');
  }
  return root;
}

async function writeArtifactManifest(
  root: string,
  application: string,
  output: string,
  configuredPath: string | undefined,
  target: 'browser' | 'server',
  files: readonly ViteOutputLike[],
  explicitEntrypoint: string | undefined,
  flags: { readonly hasGeneratedGateway: boolean; readonly publication: string | undefined; readonly localWebAuthorityDeclaration: string | undefined },
): Promise<void> {
  const { hasGeneratedGateway, publication, localWebAuthorityDeclaration } = flags;
  if (publication && (isAbsolute(output) || output === '..' || output.startsWith('../'))) throw new Error('ARCHIMANCY_BUILD_OUTPUT_INVALID');
  const artifacts = files.map((file) => ({
    path: file.fileName,
    bytes: outputBytes(file),
    digest: createHash('sha256').update(outputContent(file)).digest('hex'),
  }));
  const entrypoint = explicitEntrypoint ?? (target === 'server'
    ? files.find((file) => file.type === 'chunk' && file.isEntry)?.fileName
      ?? files.find((file) => file.type === 'chunk')?.fileName
    : undefined);
  const digest = createHash('sha256').update(JSON.stringify(artifacts)).digest('hex');
  const serverDirectory = target === 'server' && entrypoint ? dirname(entrypoint) : undefined;
  const provesLocalListener = hasGeneratedGateway && serverDirectory !== undefined && files.some(file => {
    if (serverDirectory !== '.' && !file.fileName.startsWith(serverDirectory + '/')) return false;
    if (!/\.[cm]?js$/u.test(file.fileName)) return false;
    const content = outputContent(file);
    const source = typeof content === 'string' ? content : Buffer.from(content.buffer, content.byteOffset, content.byteLength);
    return source.includes('ARCHIMANCY_LOCAL_LISTENER_CHECK') && source.includes('x-archimancy-local-listener-check');
  });
  const path = artifactManifestPath(publication ?? root, configuredPath, target);
  await mkdir(dirname(path), { recursive: true });
  const manifest = {
    apiVersion: 'archimancy.webArtifact/v1alpha1', queryValidationProtocol: applicationQueryValidationArtifactProtocol,
    application: relative(root, application),
    output,
    target,
    digest: `sha256:${digest}`,
    ...(entrypoint ? { entrypoint } : {}),
    ...(provesLocalListener ? { listenerHandoff: 'loopback-http' } : {}),
    ...(target === 'server' && localWebAuthorityDeclaration ? { localWebAuthorityDeclaration } : {}),
    artifacts,
  };
  const content = `${JSON.stringify(manifest, null, 2)}\n`;
  await writeFileAtomically(path, content);
  if (!configuredPath && target === 'server') {
    await writeFileAtomically(resolve(publication ?? root, '.archimancy/web-artifact.json'), content);
  }
}

async function writeFileAtomically(path: string, content: string | Uint8Array): Promise<void> {
  const temporary = `${path}.tmp-${process.pid}-${atomicWriteSequence++}`;
  try {
    await writeFile(temporary, content);
    await rename(temporary, path);
  } catch (cause) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw cause;
  }
}

/** Bounded descriptor read for new source-partition metadata. This is a
 * current source observation, not an executable-source or adoption receipt. */
async function readFacadeModuleSource(file: string): Promise<string> {
  const maximum = 1_048_576;
  const before = await lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || before.size > maximum) {
    throw new Error('APPLICATION_FACADE_REEXPORT_SOURCE_CUSTODY');
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino
      || opened.size > maximum) throw new Error('APPLICATION_FACADE_REEXPORT_SOURCE_CHANGED');
    const bytes = Buffer.alloc(maximum + 1);
    let length = 0;
    for (;;) {
      const result = await handle.read(bytes, length, bytes.length - length, length);
      length += result.bytesRead;
      if (length > maximum) throw new Error('APPLICATION_FACADE_REEXPORT_SOURCE_CAPACITY');
      if (result.bytesRead === 0) break;
    }
    const after = await handle.stat(), pathAfter = await lstat(file);
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs
      || pathAfter.dev !== opened.dev || pathAfter.ino !== opened.ino) {
      throw new Error('APPLICATION_FACADE_REEXPORT_SOURCE_CHANGED');
    }
    return bytes.subarray(0, length).toString('utf8');
  } finally { await handle.close(); }
}

/** Join actual discovered handle kind/semantic identity to its emitted facade
 * binding. Generated logical names alone cannot promote an authored constant
 * (or a different handle that happens to have the same spelling). */
function selectedFacadeBindings(
  manifest: ApplicationFacadeManifest,
  discovered: DiscoveredApplicationGraph,
): readonly { readonly name: string; readonly facadeName: string }[] {
  const selected: { name: string; facadeName: string }[] = [];
  const operations = [
    ...manifest.operations,
    ...manifest.models.flatMap(model => model.operations),
    ...manifest.objectStores.flatMap(store => store.operations),
  ];
  for (const value of discovered.operationExports) {
    if (operations.some(operation => operation.id === value.operationId && operation.exportNames?.includes(value.name))) {
      selected.push({ name: value.name, facadeName: value.name });
    }
  }
  for (const value of discovered.modelExports) {
    const model = manifest.models.find(candidate => candidate.name === value.modelName);
    if (model) selected.push({ name: value.name, facadeName: model.name });
  }
  for (const value of discovered.objectStoreExports) {
    if (manifest.objectStores.some(store => store.name === value.objectStoreName && store.exportNames.includes(value.name))) {
      selected.push({ name: value.name, facadeName: value.name });
    }
  }
  for (const value of discovered.signalExports) {
    if (manifest.signals.some(signal => signal.id === value.signalId && signal.exportNames.includes(value.name))) {
      selected.push({ name: value.name, facadeName: value.name });
    }
  }
  for (const value of discovered.agentExports) {
    if (manifest.agents.some(agent => agent.name === value.agentName && agent.exportNames.includes(value.name))) {
      selected.push({ name: value.name, facadeName: value.name });
    }
  }
  for (const value of discovered.actorExports) {
    if (manifest.actors.some(actor => actor.id === value.actorId && actor.exportNames.includes(value.name))) {
      selected.push({ name: value.name, facadeName: value.name });
    }
  }
  return selected;
}

function resolveImport(source: string, importer: string): string | undefined {
  if (!source.startsWith('.')) return undefined;
  const base = resolve(dirname(importer), source);
  const candidates = extname(base) ? [base] : [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.jsx`, resolve(base, 'index.ts'), resolve(base, 'index.tsx')];
  return candidates.find((candidate) => existsSync(candidate));
}

function cleanResolvedId(id: string): string {
  const clean = id.split('?', 1)[0] ?? id;
  return clean.startsWith('/@fs/') ? clean.slice('/@fs'.length) : clean;
}

/**
 * Runtime metadata is part of emitted server chunks. Keep source provenance
 * useful to an application author without making a clean build depend on the
 * physical checkout path that Vite used to resolve the module.
 */
function portableWorkspaceSourcePath(root: string, file: string): string {
  const workspacePath = relative(root, file).replaceAll('\\', '/');
  return workspacePath.length > 0 && !workspacePath.startsWith('../') && !workspacePath.startsWith('/')
    ? workspacePath
    : basename(file);
}

function isWorkspaceCallbackSource(
  root: string,
  includedRoots: readonly string[],
  file: string,
): boolean {
  if (file.includes('/node_modules/')) return false;
  if (!/\.[cm]?[jt]sx?$/u.test(file)) return false;
  if (/\.generated\.[cm]?[jt]sx?$/u.test(file)) return false;
  const workspacePath = relative(root, file);
  const segments = workspacePath.split(/[\\/]/u);
  return workspacePath.length > 0
    && !workspacePath.startsWith('..')
    && !workspacePath.startsWith('/')
    && !workspacePath.startsWith('\\')
    && includedRoots.some((included) => pathIsInside(included, file))
    && !segments.some((segment) =>
      segment === 'dist'
      || segment === 'build'
      || segment === '.output'
      || segment === '.archimancy'
      || segment === '.package-build');
}

function pathIsInside(parent: string, candidate: string): boolean {
  const path = relative(parent, candidate);
  return path.length === 0
    || (!path.startsWith('..')
      && !path.startsWith('/')
      && !path.startsWith('\\'));
}

async function recursiveFiles(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return recursiveFiles(path);
    if (entry.isSymbolicLink()) {
      const target = await stat(path).catch(() => undefined);
      if (!target) {
        throw new Error(`Archimancy server artifact contains a broken symbolic link at ${path}.`);
      }
      // Nitro's dependency tracer uses directory symlinks for its flattened
      // package graph. Artifact manifests contain portable files rather than
      // host-specific links, so dereference those directories at their public
      // import path.
      if (target.isDirectory()) return recursiveFiles(path);
    }
    return [path] as readonly string[];
  }));
  return files.flat().sort();
}

function viteBuildArtifactTarget(
  context: unknown,
): 'browser' | 'server' | undefined {
  if (!context || typeof context !== 'object' || !('environment' in context)) {
    return undefined;
  }
  const environment = context.environment;
  if (!environment || typeof environment !== 'object' || !('config' in environment)) {
    return undefined;
  }
  const config = environment.config;
  if (!config || typeof config !== 'object' || !('consumer' in config)) {
    return undefined;
  }
  return config.consumer === 'client'
    ? 'browser'
    : config.consumer === 'server'
      ? 'server'
      : undefined;
}

function isBrowserOutput(outputOptions: { readonly dir?: string }, files: readonly ViteOutputLike[]): boolean {
  const directory = outputOptions.dir?.replaceAll('\\', '/');
  if (directory?.includes('/.output/server') || directory?.endsWith('/server') || directory?.endsWith('/ssr') || directory === 'ssr') return false;
  return !files.some((file) => file.fileName.endsWith('.mjs') || file.fileName.startsWith('_libs/') || file.fileName.startsWith('_ssr/'));
}

function assertBrowserDependencyZone(files: readonly ViteOutputLike[]): void {
  for (const file of files) {
    if (file.type !== 'chunk') continue;
    for (const forbidden of forbiddenBrowserPackages) {
      const moduleIds = Object.keys(file.modules);
      const offending = moduleIds.filter((moduleId) =>
        isForbiddenBrowserModule(moduleId, forbidden));
      if (offending.length > 0) {
        const local = moduleIds
          .filter((moduleId) =>
            moduleId.includes('/src/')
            || moduleId.includes('/packages/'))
          .slice(0, 20);
        const importers = files
          .filter((candidate): candidate is ViteOutputChunkLike =>
            candidate.type === 'chunk'
            && Boolean(
              candidate.imports?.includes(file.fileName)
              || candidate.dynamicImports?.includes(file.fileName)
            ))
          .map((candidate) => candidate.fileName);
        const importerDetails = files
          .filter((candidate): candidate is ViteOutputChunkLike =>
            candidate.type === 'chunk'
            && importers.includes(candidate.fileName))
          .map((candidate) => {
            const relevant = Object.keys(candidate.modules)
              .filter((moduleId) =>
                moduleId.includes('/examples/')
                || moduleId.includes('/packages/')
                || moduleId.includes('/node_modules/.bun/typekro@'))
              .slice(0, 20);
            return `${candidate.fileName}[${relevant.join(', ')}]`;
          });
        const traces = browserChunkImportTraces(files, file.fileName)
          .slice(0, 5)
          .map((trace) => trace.join(' -> '));
        throw new Error(
          `Archimancy browser dependency-zone violation: ${file.fileName} contains server-only package ${forbidden}.`
          + ` Offending modules: ${offending.join(', ')}.`
          + ` Importing chunks: ${importers.join(', ') || 'none'}.`
          + ` Importer modules: ${importerDetails.join('; ') || 'none'}.`
          + ` Import traces: ${traces.join('; ') || 'none'}.`
          + ` Local chunk modules: ${local.join(', ')}.`,
        );
      }
    }
  }
}

function assertBrowserOutputSourceZone(files: readonly ViteOutputLike[]): void {
  for (const file of files) {
    if (!/\.(?:c|m)?js$/u.test(file.fileName)) continue;
    const content = outputContent(file);
    const source = typeof content === 'string'
      ? content
      : new TextDecoder().decode(content);
    for (const specifier of executableImportSpecifiers(file.fileName, source)) {
      const forbidden = forbiddenBrowserPackages.find((candidate) =>
        isForbiddenBrowserSpecifier(specifier, candidate));
      if (!forbidden) continue;
      throw new Error(
        `Archimancy browser dependency-zone violation: final output ${file.fileName}`
        + ` imports server-only package ${forbidden}.`,
      );
    }
  }
}

function executableImportSpecifiers(fileName: string, source: string): readonly string[] {
  let program: unknown;
  try {
    program = parseAst(source);
  } catch (cause) {
    throw new Error(
      `Archimancy could not parse final JavaScript output ${fileName}:`
      + ` ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
  const specifiers: string[] = [];
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    const node = value as Readonly<Record<string, unknown>>;
    const type = node.type;
    if (
      type === 'ImportDeclaration'
      || type === 'ExportNamedDeclaration'
      || type === 'ExportAllDeclaration'
      || type === 'ImportExpression'
    ) {
      const specifier = literalString(node.source);
      if (specifier !== undefined) specifiers.push(specifier);
    } else if (
      type === 'CallExpression'
      && isIdentifierNamed(node.callee, 'require')
      && Array.isArray(node.arguments)
    ) {
      const specifier = literalString(node.arguments[0]);
      if (specifier !== undefined) specifiers.push(specifier);
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const nested of child) visit(nested);
      } else {
        visit(child);
      }
    }
  };
  visit(program);
  return specifiers;
}

function literalString(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const node = value as Readonly<Record<string, unknown>>;
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (
    node.type !== 'TemplateLiteral'
    || !Array.isArray(node.expressions)
    || node.expressions.length !== 0
    || !Array.isArray(node.quasis)
    || node.quasis.length !== 1
  ) return undefined;
  const quasi = node.quasis[0];
  if (!quasi || typeof quasi !== 'object') return undefined;
  const quasiValue = (quasi as Readonly<Record<string, unknown>>).value;
  if (!quasiValue || typeof quasiValue !== 'object') return undefined;
  const cooked = (quasiValue as Readonly<Record<string, unknown>>).cooked;
  return typeof cooked === 'string' ? cooked : undefined;
}

function isIdentifierNamed(value: unknown, name: string): boolean {
  if (!value || typeof value !== 'object') return false;
  const node = value as Readonly<Record<string, unknown>>;
  return node.type === 'Identifier' && node.name === name;
}

function isForbiddenBrowserSpecifier(
  specifier: string,
  forbidden: (typeof forbiddenBrowserPackages)[number],
): boolean {
  if (
    forbidden === '@archimancy/core'
    && browserSafeCoreSubpaths.has(specifier)
  ) return false;
  return specifier === forbidden || specifier.startsWith(`${forbidden}/`);
}

function browserChunkImportTraces(
  files: readonly ViteOutputLike[],
  target: string,
): readonly (readonly string[])[] {
  const chunks = files.filter(
    (file): file is ViteOutputChunkLike => file.type === 'chunk',
  );
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const parents = new Map<string, string[]>();
  for (const chunk of chunks) {
    for (const dependency of [
      ...(chunk.imports ?? []),
      ...(chunk.dynamicImports ?? []),
    ]) {
      const entries = parents.get(dependency) ?? [];
      entries.push(chunk.fileName);
      parents.set(dependency, entries);
    }
  }
  const traces: string[][] = [];
  const visit = (name: string, suffix: readonly string[], seen: Set<string>) => {
    if (seen.has(name) || traces.length >= 5) return;
    const chunk = byName.get(name);
    if (chunk?.isEntry) {
      traces.push([name, ...suffix]);
      return;
    }
    const next = parents.get(name) ?? [];
    if (next.length === 0) {
      traces.push([name, ...suffix]);
      return;
    }
    const visited = new Set(seen);
    visited.add(name);
    for (const parent of next) visit(parent, [name, ...suffix], visited);
  };
  visit(target, [], new Set());
  return traces;
}

function isForbiddenBrowserModule(
  moduleId: string,
  forbidden: (typeof forbiddenBrowserPackages)[number],
): boolean {
  const normalized = moduleId.replaceAll('\\', '/');
  if (
    forbidden === '@archimancy/core'
    && isBrowserSafeCoreModule(normalized)
  ) {
    return false;
  }
  if (
    normalized.includes(`/node_modules/${forbidden}/`)
    || normalized.includes(`/${forbidden}/`)
  ) {
    return true;
  }
  if (!forbidden.startsWith('@archimancy/')) return false;
  const workspacePackage = forbidden.slice('@archimancy/'.length);
  return normalized.includes(`/packages/${workspacePackage}/`);
}

/**
 * The `@archimancy/core` subpaths a browser bundle may contain: dependency-free
 * modules with no server reach. Each maps to its one dist (or workspace
 * source) module; the core root and every other subpath stay server-only.
 */
const browserSafeCoreSubpaths: ReadonlyMap<string, string> = new Map([
  ['@archimancy/core/canonical-json', 'canonical-json'],
  ['@archimancy/core/approval', 'application-approval-required'],
]);

const browserSafeCoreModules = [...browserSafeCoreSubpaths.values()].join('|');
const browserSafeCoreModulePattern = new RegExp(
  `/(?:node_modules/@archimancy/core|packages/core)/(?:dist/(?:${browserSafeCoreModules})\\.js|src/(?:${browserSafeCoreModules})\\.ts)(?:[?#].*)?$`,
  'u',
);

function isBrowserSafeCoreModule(moduleId: string): boolean {
  return browserSafeCoreModulePattern.test(moduleId);
}

function outputContent(file: ViteOutputLike): string | Uint8Array {
  return file.type === 'chunk' ? file.code : file.source;
}

function outputBytes(file: ViteOutputLike): number {
  const content = outputContent(file);
  return typeof content === 'string' ? new TextEncoder().encode(content).byteLength : content.byteLength;
}
