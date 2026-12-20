import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';
// typecast-file-boundary: TypeScript package manifests and compiler AST nodes
// are structurally checked before their narrow export/source views are used by
// the bundler's workspace-resolution boundary.
import { artifactReadFileSync as readFileSync, artifactRealpathSync as realpathSync, artifactAccess as access, artifactReadFile as readFile } from './artifact-build-witnesses.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Diagnostic, Result } from '@archimancy/core';
import { applicationSecretValuePatterns, isApplicationSecretName, looksLikeApplicationSecretValue } from '@archimancy/deployment-contract';
import { canonicalSatelliteHostInterfaces } from '@archimancy/runtime-contract';
import type { Plugin } from 'esbuild';
import ts from 'typescript';
import { generatedRuntimeNodePaths } from '../node-module-resolution.js';
import { build } from './observed-esbuild.js';

export interface HandlerBundleRequest {
  readonly entrypoint: string;
  readonly outDir: string;
  readonly portability?: HandlerBundlePortabilityPolicy;
  readonly portabilitySourceRoot?: string;
}

export interface HandlerBundlePortabilityPolicy {
  readonly allowFilesystemAccess?: boolean;
  readonly allowEnvironmentAccess?: boolean;
  readonly allowNetworkAccess?: boolean;
  readonly allowDynamicImport?: boolean;
  readonly sourceMaps?: { readonly emit: boolean };
}

export interface HandlerBundleResult {
  readonly javascriptBundlePath: string;
  readonly sourceMapPath?: string;
  readonly metafilePath: string;
  readonly wasmBackend: 'componentize-js';
  readonly diagnostics: readonly Diagnostic[];
}

export interface HandlerBundler {
  bundle(request: HandlerBundleRequest): Promise<Result<HandlerBundleResult>>;
}

const sourceWorkspaceRoot = fileURLToPath(new URL('../../../..', import.meta.url));

export async function bundleHandlerEntrypoint(request: HandlerBundleRequest): Promise<Result<HandlerBundleResult>> {
  const javascriptBundlePath = join(request.outDir, 'handler.js');
  const sourceMapPath = `${javascriptBundlePath}.map`;
  const metafilePath = join(request.outDir, 'handler.esbuild-meta.json');

  try {
    await mkdir(request.outDir, { recursive: true });
    const portabilityDiagnostics = await validateEntrypointPortability(request);
    if (portabilityDiagnostics.length > 0) {
      return portabilityError(portabilityDiagnostics[0]?.sourceLocation?.file ?? request.entrypoint, portabilityDiagnostics[0]?.message ?? 'Handler entrypoint violates the portability policy.');
    }

    const result = await build({
      entryPoints: [request.entrypoint],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      conditions: ['browser'],
      mainFields: ['browser', 'module', 'main'],
      target: 'es2022',
      nodePaths: [...generatedRuntimeNodePaths()],
      minify: true,
      keepNames: true,
      legalComments: 'none',
      external: ['archimancy:handler/capabilities', 'archimancy:handler/kubernetes', ...canonicalSatelliteHostInterfaces],
      outfile: javascriptBundlePath,
      metafile: true,
      sourcemap: request.portability?.sourceMaps?.emit ?? true,
      sourcesContent: false,
      write: true,
      plugins: [kubernetesClientWasmPlugin(), nativeRuntimePackagePlugin('kubernetes'), archimancyWorkspaceSourcePlugin()],
    });

    const bundledDiagnostics = await validateBundledInputPortability(result.metafile.inputs, request);
    if (bundledDiagnostics.length > 0) {
      return portabilityError(bundledDiagnostics[0]?.sourceLocation?.file ?? request.entrypoint, bundledDiagnostics[0]?.message ?? 'Bundled handler source violates the portability policy.');
    }

    await writeFile(metafilePath, `${JSON.stringify(result.metafile, null, 2)}\n`);

    return { ok: true, value: { javascriptBundlePath, ...(request.portability?.sourceMaps?.emit === false ? {} : { sourceMapPath }), metafilePath, wasmBackend: 'componentize-js', diagnostics: [] } };
  } catch (cause) {
    return {
      ok: false,
      error: {
        code: 'BUNDLE_INVALID',
        message: cause instanceof Error ? cause.message : 'esbuild failed to bundle handler entrypoint.',
        severity: 'error',
        context: { sourceFile: request.entrypoint },
        recovery: { summary: 'Check that handler imports are portable and resolvable by esbuild for the WASM component target.' },
      },
    };
  }
}

/**
 * Keep the generated Kubernetes APIs inside WASM while replacing the package's
 * Node-only kubeconfig and node-fetch entrypoints with explicit host-safe code.
 * Unsupported root exports remain absent and therefore fail during bundling.
 */
export function kubernetesClientWasmPlugin(): Plugin {
  const namespace = 'archimancy-kubernetes-client-wasm';
  return {
    name: namespace,
    setup(build) {
      build.onResolve({ filter: /^@kubernetes\/client-node$/ }, () => ({
        path: 'client-node',
        namespace,
      }));
      build.onResolve({ filter: /^(?:node:)?url$/ }, () => ({ path: 'url', namespace }));
      build.onResolve({ filter: /^node-fetch$/ }, () => ({ path: 'node-fetch', namespace }));
      build.onResolve({ filter: /^undici$/ }, () => ({ path: 'undici', namespace }));
      // @environment runtime ARCHIMANCY_WORKSPACE_ROOT: set by the CLI's Node build runner.
      build.onLoad({ filter: /^client-node$/, namespace }, () => ({
        loader: 'js',
        // The Bun CLI bundles the compiler into a temporary Node runner, so
        // import.meta.url no longer points into the compiler package there.
        // Resolve generated client modules from the explicit workspace root
        // that runner provides; direct compiler consumers retain the stable
        // package-relative fallback.
        resolveDir: process.env.ARCHIMANCY_WORKSPACE_ROOT ?? sourceWorkspaceRoot,
        contents: kubernetesClientWasmFacadeSource(),
      }));
      build.onLoad({ filter: /^url$/, namespace }, () => ({
        loader: 'js',
        contents: 'export const URL = globalThis.URL; export const URLSearchParams = globalThis.URLSearchParams; export default { URL, URLSearchParams };',
      }));
      build.onLoad({ filter: /^node-fetch$/, namespace }, () => ({
        loader: 'js',
        contents: 'export default (...args) => globalThis.fetch(...args); export const Headers = globalThis.Headers; export const Request = globalThis.Request; export const Response = globalThis.Response;',
      }));
      build.onLoad({ filter: /^undici$/, namespace }, () => ({
        loader: 'js',
        contents: 'export const fetch = (...args) => globalThis.fetch(...args); export const Headers = globalThis.Headers; export const Request = globalThis.Request; export const Response = globalThis.Response; export default { fetch, Headers, Request, Response };',
      }));
    },
  };
}

function kubernetesClientWasmFacadeSource(): string {
  return `
import { ObjectCoreV1Api as CoreV1Api, ObjectAppsV1Api as AppsV1Api, ObjectCustomObjectsApi as CustomObjectsApi } from '@kubernetes/client-node/dist/gen/types/ObjectParamAPI.js';
import { ServerConfiguration } from '@kubernetes/client-node/dist/gen/servers.js';
import { IsomorphicFetchHttpLibrary } from '@kubernetes/client-node/dist/gen/http/isomorphic-fetch.js';

export { CoreV1Api, AppsV1Api, CustomObjectsApi };

export class KubeConfig {
  constructor() {
    this.options = undefined;
  }

  loadFromOptions(options) {
    if (!options || !Array.isArray(options.clusters) || !Array.isArray(options.users) || !Array.isArray(options.contexts)) {
      throw new Error('archimancy-kubernetes-wasm-config-invalid: KubeConfig.loadFromOptions requires clusters, users, contexts, and currentContext.');
    }
    this.options = options;
  }

  getCurrentCluster() {
    return this.resolve().cluster;
  }

  getCurrentUser() {
    return this.resolve().user;
  }

  getCurrentContext() {
    return this.options?.currentContext;
  }

  makeApiClient(Api) {
    const { cluster, user } = this.resolve();
    if (cluster.caData || cluster.caFile || user.certData || user.keyData || user.certFile || user.keyFile) {
      throw new Error('archimancy-kubernetes-wasm-trust-unsupported: Inline CA and client-certificate material are not passed through JavaScript. Configure endpoint trust and workload identity at the WASI HTTP host boundary.');
    }
    if (!cluster.server || !/^https?:\\/\\//.test(cluster.server)) {
      throw new Error('archimancy-kubernetes-wasm-endpoint-invalid: The selected Kubernetes cluster requires an explicit HTTP(S) server.');
    }
    const token = user.token;
    if (token !== undefined && typeof token !== 'string') {
      throw new Error('archimancy-kubernetes-wasm-identity-invalid: An explicitly configured guest bearer token must be a string. Omit it when the WASI HTTP host owns workload identity.');
    }
    const authMethods = {};
    if (token) authMethods.BearerToken = {
      applySecurityAuthentication(context) {
        context.setHeaderParam('authorization', 'Bearer ' + token);
      },
    };
    const configuration = {
      baseServer: new ServerConfiguration(cluster.server.replace(/\\/$/, ''), {}),
      httpApi: new IsomorphicFetchHttpLibrary(),
      middleware: [],
      authMethods,
    };
    return new Api(configuration);
  }

  resolve() {
    if (!this.options) {
      throw new Error('archimancy-kubernetes-wasm-config-missing: Call KubeConfig.loadFromOptions before creating a client.');
    }
    const context = this.options.contexts.find((candidate) => candidate.name === this.options.currentContext);
    if (!context) {
      throw new Error('archimancy-kubernetes-wasm-context-missing: currentContext does not name a declared context.');
    }
    const cluster = this.options.clusters.find((candidate) => candidate.name === context.cluster);
    const user = this.options.users.find((candidate) => candidate.name === context.user);
    if (!cluster || !user) {
      throw new Error('archimancy-kubernetes-wasm-context-invalid: The selected context must reference a declared cluster and user.');
    }
    return { cluster, user };
  }
}
`.trimStart();
}

export function archimancyWorkspaceSourcePlugin(): Plugin {
  const workspaceRoot = process.env.ARCHIMANCY_WORKSPACE_ROOT ?? sourceWorkspaceRoot;
  const packageAliases = new Map<string, string>([
    ['@archimancy/runtime', resolve(workspaceRoot, 'packages/runtime/src/index.ts')],
    ['@archimancy/runtime/signed-envelope', resolve(workspaceRoot, 'packages/runtime/src/signed-envelope.ts')],
    ['@archimancy/runtime/node-integrity', resolve(workspaceRoot, 'packages/runtime/src/node-integrity.ts')],
    ['@archimancy/archimancy', resolve(workspaceRoot, 'packages/archimancy/src/index.ts')],
    ['@archimancy/archimancy/processor-runtime', resolve(workspaceRoot, 'packages/archimancy/src/processor-runtime.ts')],
    ['@archimancy/archimancy/event-log-runtime', resolve(workspaceRoot, 'packages/archimancy/src/event-log-runtime.ts')],
    ['@archimancy/archimancy/event-log-refusal', resolve(workspaceRoot, 'packages/archimancy/src/event-log-refusal.ts')],
    ['@archimancy/archimancy/provider-telemetry-runtime', resolve(workspaceRoot, 'packages/archimancy/src/application-provider-telemetry-runtime.ts')],
    ['@archimancy/archimancy/telemetry-runtime', resolve(workspaceRoot, 'packages/archimancy/src/application-telemetry-runtime.ts')],
    ['@archimancy/archimancy/lakehouse-runtime', resolve(workspaceRoot, 'packages/archimancy/src/lakehouse-runtime.ts')],
    ['@archimancy/archimancy/lakehouse-iceberg-runtime', resolve(workspaceRoot, 'packages/archimancy/src/application-lakehouse-iceberg.ts')],
    ['@archimancy/archimancy/postgres-runtime-contract', resolve(workspaceRoot, 'packages/archimancy/src/postgres-runtime-contract.ts')],
    ['@archimancy/archimancy/reactive-runtime', resolve(workspaceRoot, 'packages/archimancy/src/reactive-runtime.ts')],
    ['@archimancy/archimancy/schema-validation-runtime', resolve(workspaceRoot, 'packages/archimancy/src/schema-validation-runtime.ts')],
    ['@archimancy/archimancy/query-runtime', resolve(workspaceRoot, 'packages/archimancy/src/query-runtime.ts')],
    ['@archimancy/archimancy/command-gateway-runtime', resolve(workspaceRoot, 'packages/archimancy/src/command-gateway-runtime.ts')],
    ['@archimancy/archimancy/subscription-runtime', resolve(workspaceRoot, 'packages/archimancy/src/subscription-runtime.ts')],
    ['@archimancy/archimancy/projection-worker-runtime', resolve(workspaceRoot, 'packages/archimancy/src/projection-worker-runtime.ts')],
    ['@archimancy/runtime-s3', resolve(workspaceRoot, 'packages/runtime-s3/src/index.ts')],
    ['@archimancy/runtime-aws/kinesis', resolve(workspaceRoot, 'packages/runtime-aws/src/kinesis.ts')],
    ['@archimancy/runtime-aws/lakehouse', resolve(workspaceRoot, 'packages/runtime-aws/src/lakehouse.ts')],
    ['@archimancy/runtime-aws/schedule', resolve(workspaceRoot, 'packages/runtime-aws/src/schedule.ts')],
    ['@archimancy/runtime-aws/bootstrap', resolve(workspaceRoot, 'packages/runtime-aws/src/bootstrap.ts')],
    ['@archimancy/runtime-aws', resolve(workspaceRoot, 'packages/runtime-aws/src/index.ts')],
    ['@archimancy/runtime-otel', resolve(workspaceRoot, 'packages/runtime-otel/src/index.ts')],
    ['@archimancy/runtime-duckdb', resolve(workspaceRoot, 'packages/runtime-duckdb/src/index.ts')],
    ['@archimancy/runtime-duckdb/iceberg', resolve(workspaceRoot, 'packages/runtime-duckdb/src/iceberg-engine.ts')],
    ['@archimancy/runtime-rivet/actor-runtime', resolve(workspaceRoot, 'packages/runtime-rivet/src/actor-runtime.ts')],
    ['@archimancy/runtime-rivet/event-log', resolve(workspaceRoot, 'packages/runtime-rivet/src/event-log.ts')],
    ['@archimancy/runtime-rivet/event-consumer', resolve(workspaceRoot, 'packages/runtime-rivet/src/event-consumer.ts')],
    ['@archimancy/runtime-rivet/command-processor', resolve(workspaceRoot, 'packages/runtime-rivet/src/command-processor.ts')],
    ['@archimancy/runtime-rivet/workflow-runtime', resolve(workspaceRoot, 'packages/runtime-rivet/src/workflow-runtime.ts')],
    ['@archimancy/runtime-rivet/workflow-worker', resolve(workspaceRoot, 'packages/runtime-rivet/src/workflow-worker.ts')],
    ['@archimancy/runtime-rivet/scheduler', resolve(workspaceRoot, 'packages/runtime-rivet/src/scheduler.ts')],
    ['@archimancy/runtime-rivet', resolve(workspaceRoot, 'packages/runtime-rivet/src/index.ts')],
    ['@archimancy/archimancy/stream-worker-runtime', resolve(workspaceRoot, 'packages/archimancy/src/stream-worker-runtime.ts')],
    ['@archimancy/archimancy/http-effect-runtime', resolve(workspaceRoot, 'packages/archimancy/src/http-effect-runtime.ts')],
    ['@archimancy/archimancy/schedule', resolve(workspaceRoot, 'packages/archimancy/src/application-schedule.ts')],
    ['@archimancy/archimancy/structured-generation', resolve(workspaceRoot, 'packages/archimancy/src/structured-generation.ts')],
    ['@archimancy/archimancy/structured-generation-runtime', resolve(workspaceRoot, 'packages/archimancy/src/structured-generation-runtime.ts')],
    ['@archimancy/archimancy/task-operation-runtime', resolve(workspaceRoot, 'packages/archimancy/src/task-operation-runtime.ts')],
    ['@archimancy/archimancy/task-query-runtime', resolve(workspaceRoot, 'packages/archimancy/src/task-query-runtime.ts')],
    ['@archimancy/archimancy/workflow-runtime-resolvers', resolve(workspaceRoot, 'packages/archimancy/src/workflow-runtime-resolvers.ts')],
    ['@archimancy/archimancy/event-loop-health-probe', resolve(workspaceRoot, 'packages/archimancy/src/event-loop-health-probe.ts')],
    ['@archimancy/archimancy/workflow-runtime', resolve(workspaceRoot, 'packages/archimancy/src/workflow-runtime.ts')],
    ['@archimancy/archimancy/workflow-gateway-binding', resolve(workspaceRoot, 'packages/archimancy/src/workflow-gateway-binding.ts')],
    ['@archimancy/archimancy/schedule-state-runtime', resolve(workspaceRoot, 'packages/archimancy/src/application-schedule-state-runtime.ts')],
    ['@archimancy/archimancy/actor-authority-runtime', resolve(workspaceRoot, 'packages/archimancy/src/application-actor-authority-runtime.ts')],
    ['@archimancy/runtime-hatchet', resolve(workspaceRoot, 'packages/runtime-hatchet/src/index.ts')],
    ['@archimancy/runtime-nats/event-log', resolve(workspaceRoot, 'packages/runtime-nats/src/event-log.ts')],
    ['@archimancy/runtime-nats/command-processor', resolve(workspaceRoot, 'packages/runtime-nats/src/command-processor.ts')],
    ['@archimancy/runtime-nats/event-consumer', resolve(workspaceRoot, 'packages/runtime-nats/src/event-consumer.ts')],
    ['@archimancy/runtime-nats', resolve(workspaceRoot, 'packages/runtime-nats/src/index.ts')],
    ['@archimancy/runtime-kubernetes', resolve(workspaceRoot, 'packages/runtime-kubernetes/src/index.ts')],
    ['@archimancy/runtime-kubernetes/schedule', resolve(workspaceRoot, 'packages/runtime-kubernetes/src/schedule.ts')],
    ['@archimancy/runtime-postgres/schedule-occurrence', resolve(workspaceRoot, 'packages/runtime-postgres/src/schedule-occurrence.ts')],
    ['@archimancy/runtime-postgres/schedule-state', resolve(workspaceRoot, 'packages/runtime-postgres/src/schedule-state.ts')],
    ['@archimancy/runtime-postgres/query-runtime', resolve(workspaceRoot, 'packages/runtime-postgres/src/query-runtime.ts')],
    ['@archimancy/runtime-postgres/sql', resolve(workspaceRoot, 'packages/runtime-postgres/src/sql.ts')],
    ['@archimancy/runtime-postgres', resolve(workspaceRoot, 'packages/runtime-postgres/src/index.ts')],
    ['@archimancy/runtime-opensearch', resolve(workspaceRoot, 'packages/runtime-opensearch/src/index.ts')],
    ['@archimancy/runtime-ai', resolve(workspaceRoot, 'packages/runtime-ai/src/index.ts')],
    ['@archimancy/ai', resolve(workspaceRoot, 'packages/ai/src/index.ts')],
    ['@archimancy/ml/runtime', resolve(workspaceRoot, 'packages/ml/src/runtime.ts')],
    ['@archimancy/ml', resolve(workspaceRoot, 'packages/ml/src/index.ts')],
    ['@archimancy/ai-tanstack', resolve(workspaceRoot, 'packages/ai-tanstack/src/index.ts')],
    ['@archimancy/web-search/source-runtime', resolve(workspaceRoot, 'packages/web-search/src/source-runtime.ts')],
    ['@archimancy/web-search', resolve(workspaceRoot, 'packages/web-search/src/index.ts')],
    ['@archimancy/web-retrieval-http/runtime', resolve(workspaceRoot, 'packages/web-retrieval-http/src/runtime.ts')],
    ['@archimancy/web-retrieval-http', resolve(workspaceRoot, 'packages/web-retrieval-http/src/index.ts')],
    ['@archimancy/research/runtime', resolve(workspaceRoot, 'packages/research/src/runtime.ts')],
    ['@archimancy/research/postgres', resolve(workspaceRoot, 'packages/research/src/postgres.ts')],
    ['@archimancy/research', resolve(workspaceRoot, 'packages/research/src/index.ts')],
    ['@archimancy/approvals/gate', resolve(workspaceRoot, 'packages/approvals/src/gate.ts')],
    ['@archimancy/approvals', resolve(workspaceRoot, 'packages/approvals/src/index.ts')],
    ['@archimancy/approvals/schema', resolve(workspaceRoot, 'packages/approvals/src/schema.ts')],
    ['@archimancy/artifacts', resolve(workspaceRoot, 'packages/artifacts/src/index.ts')],
    ['@archimancy/artifacts/schema', resolve(workspaceRoot, 'packages/artifacts/src/schema.ts')],
    ['@archimancy/conversations', resolve(workspaceRoot, 'packages/conversations/src/index.ts')],
    ['@archimancy/conversations/schema', resolve(workspaceRoot, 'packages/conversations/src/schema.ts')],
    ['@archimancy/conversations/runtime', resolve(workspaceRoot, 'packages/conversations/src/runtime.ts')],
    ['@archimancy/data-lifecycle', resolve(workspaceRoot, 'packages/data-lifecycle/src/index.ts')],
    ['@archimancy/data-lifecycle/schema', resolve(workspaceRoot, 'packages/data-lifecycle/src/schema.ts')],
    ['@archimancy/definitions', resolve(workspaceRoot, 'packages/definitions/src/index.ts')],
    ['@archimancy/definitions/neutrality', resolve(workspaceRoot, 'packages/definitions/src/neutrality.ts')],
    ['@archimancy/billing', resolve(workspaceRoot, 'packages/billing/src/index.ts')],
    ['@archimancy/billing/schema', resolve(workspaceRoot, 'packages/billing/src/schema.ts')],
    ['@archimancy/billing-stripe', resolve(workspaceRoot, 'packages/billing-stripe/src/index.ts')],
    ['@archimancy/webhook-schemes', resolve(workspaceRoot, 'packages/webhook-schemes/src/index.ts')],
    ['@archimancy/webhook-schemes/conformance', resolve(workspaceRoot, 'packages/webhook-schemes/src/conformance.ts')],
    ['@archimancy/webhook-schemes/hmac-signature', resolve(workspaceRoot, 'packages/webhook-schemes/src/hmac-signature.ts')],
    ['@archimancy/notifications', resolve(workspaceRoot, 'packages/notifications/src/index.ts')],
    ['@archimancy/notifications/schema', resolve(workspaceRoot, 'packages/notifications/src/schema.ts')],
    ['@archimancy/notifications/runtime', resolve(workspaceRoot, 'packages/notifications/src/runtime.ts')],
    ['@archimancy/notifications/request-runtime', resolve(workspaceRoot, 'packages/notifications/src/request-runtime.ts')],
    ['@archimancy/notifications/status-runtime', resolve(workspaceRoot, 'packages/notifications/src/status-runtime.ts')],
    ['@archimancy/notifications-smtp', resolve(workspaceRoot, 'packages/notifications-smtp/src/index.ts')],
    ['@archimancy/start-agentic', resolve(workspaceRoot, 'packages/start-agentic/src/index.ts')],
    ['@archimancy/start-agentic/identity-runtime', resolve(workspaceRoot, 'packages/start-agentic/src/identity-runtime.ts')],
    ['@archimancy/start-agentic/payments-runtime', resolve(workspaceRoot, 'packages/start-agentic/src/payments-runtime.ts')],
    ['@archimancy/start-agentic/notifications-runtime', resolve(workspaceRoot, 'packages/start-agentic/src/notifications-runtime.ts')],
    ['@archimancy/evals', resolve(workspaceRoot, 'packages/evals/src/index.ts')],
    ['@archimancy/evals/schema', resolve(workspaceRoot, 'packages/evals/src/schema.ts')],
    ['@archimancy/usage', resolve(workspaceRoot, 'packages/usage/src/index.ts')],
    ['@archimancy/usage/schema', resolve(workspaceRoot, 'packages/usage/src/schema.ts')],
    ['@archimancy/operations-ui', resolve(workspaceRoot, 'packages/operations-ui/src/index.ts')],
    ['@archimancy/operations-ui/react', resolve(workspaceRoot, 'packages/operations-ui/src/react.ts')],
    ['@archimancy/operations-ui/redaction', resolve(workspaceRoot, 'packages/operations-ui/src/redaction.ts')],
    ['@archimancy/operations-ui/schema', resolve(workspaceRoot, 'packages/operations-ui/src/schema.ts')],
    ['@archimancy/client', resolve(workspaceRoot, 'packages/client/src/index.ts')],
    ['@archimancy/identity', resolve(workspaceRoot, 'packages/identity/src/index.ts')],
    ['@archimancy/identity/server', resolve(workspaceRoot, 'packages/identity/src/server.ts')],
    ['@archimancy/identity-ory', resolve(workspaceRoot, 'packages/identity-ory/src/index.ts')],
    ['@archimancy/mcp', resolve(workspaceRoot, 'packages/mcp/src/index.ts')],
    ['@archimancy/mcp/agent-interface', resolve(workspaceRoot, 'packages/mcp/src/agent-interface.ts')],
    ['@archimancy/mcp/server', resolve(workspaceRoot, 'packages/mcp/src/server.ts')],
    ['@archimancy/mcp/postgres', resolve(workspaceRoot, 'packages/mcp/src/postgres.ts')],
    ['@archimancy/operations', resolve(workspaceRoot, 'packages/operations/src/index.ts')],
    ['@archimancy/core', resolve(workspaceRoot, 'packages/core/src/index.ts')],
    ['@archimancy/sdk', resolve(workspaceRoot, 'packages/sdk/src/index.ts')],
    ['@archimancy/sdk/schema-runtime', resolve(workspaceRoot, 'packages/sdk/src/schema-runtime.ts')],
    ['@archimancy/testing', resolve(workspaceRoot, 'packages/testing/src/index.ts')],
    ['@archimancy/compiler', resolve(workspaceRoot, 'packages/compiler/src/index.ts')],
    ['@archimancy/runtime-contract', resolve(workspaceRoot, 'packages/runtime-contract/src/index.ts')],
    ['@archimancy/typekro-adapter', resolve(workspaceRoot, 'packages/typekro-adapter/src/index.ts')],
    ['@archimancy/typekro-adapter/targets', resolve(workspaceRoot, 'packages/typekro-adapter/src/operation-targets.ts')],
    ['@archimancy/typetainer', resolve(workspaceRoot, 'packages/typetainer/src/index.ts')],
  ]);
  const packageExportSourceCache = new Map<string, Promise<string | undefined>>();

  return {
    name: 'archimancy-workspace-source',
    setup(build) {
      // One build's package export reads; a kept context's rebuild reads again.
      build.onStart(() => { packageExportSourceCache.clear(); });
      build.onResolve({ filter: /^@archimancy\// }, async (args) => {
        const alias = packageAliases.get(args.path);
        if (alias && await fileExists(alias)) {
          return { path: alias };
        }
        const packageExportSource = await cachedWorkspacePackageExportSource(
          args.path,
          workspaceRoot,
          packageExportSourceCache,
          build.initialOptions.conditions ?? [],
        );
        if (packageExportSource) {
          return { path: packageExportSource };
        }
        return undefined;
      });
      build.onResolve({ filter: /^postgres$/ }, async () => {
        const source = resolve(workspaceRoot, 'node_modules/postgres/src/index.js');
        return await fileExists(source) ? { path: source } : undefined;
      });

      build.onResolve({ filter: /^(?:@[^/]+\/)?[^./][^:]*$/ }, (args) => {
        if (!args.importer.endsWith('handler-dispatcher.generated.ts') || args.path.startsWith('@archimancy/') || args.path === '@kubernetes/client-node') return undefined;
        try {
          const segments = args.path.split('/');
          const packageName = args.path.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0] ?? args.path;
          // Resolve Bun's workspace symlink before selecting the package entry.
          // Keeping the visible symlink path makes esbuild search for transitive
          // dependencies beside the symlink instead of inside Bun's isolated
          // package graph (for example @aws-sdk/client-s3 -> @smithy/core).
          const packageRoot = realpathSync(
            join(workspaceRoot, 'node_modules', ...packageName.split('/')),
          );
          // typecast: package.json module/browser/main fields are validated by the string checks below before choosing an esbuild entrypoint.
          const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { readonly module?: string; readonly browser?: string; readonly main?: string };
          const moduleEntry = typeof manifest.module === 'string' ? manifest.module : undefined;
          const browserEntry = typeof manifest.browser === 'string' ? manifest.browser : undefined;
          const mainEntry = typeof manifest.main === 'string' ? manifest.main : undefined;
          return { path: resolve(packageRoot, moduleEntry ?? browserEntry ?? mainEntry ?? 'index.js') };
        } catch {
          return undefined;
        }
      });

      build.onResolve({ filter: /^\/.*\.[cm]?[tj]s$/ }, async (args) => {
        if (await fileExists(args.path)) {
          return { path: args.path };
        }
        return undefined;
      });

      build.onResolve({ filter: /^\.\.?\/.*\.js$/ }, async (args) => {
        if (args.importer.includes(`${workspaceRoot}/packages/`)) {
          const tsCandidate = resolve(args.resolveDir, args.path.replace(/\.js$/, '.ts'));
          if (await fileExists(tsCandidate)) {
            return { path: tsCandidate };
          }
        }

        const packedPackageSource = await workspaceSourceForPackedPackageImport(
          args.importer,
          args.path,
          workspaceRoot,
        );
        if (packedPackageSource) {
          return { path: packedPackageSource };
        }
        return undefined;
      });
    },
  };
}

async function cachedWorkspacePackageExportSource(
  importPath: string,
  workspaceRoot: string,
  cache: Map<string, Promise<string | undefined>>,
  conditions: readonly string[],
): Promise<string | undefined> {
  const cached = cache.get(importPath);
  if (cached) {
    return cached;
  }
  const pending = workspacePackageExportSource(importPath, workspaceRoot, conditions);
  cache.set(importPath, pending);
  return pending;
}

async function workspacePackageExportSource(
  importPath: string,
  workspaceRoot: string,
  conditions: readonly string[],
): Promise<string | undefined> {
  const match = /^@archimancy\/([^/]+)(?:\/(.+))?$/.exec(importPath);
  if (!match) {
    return undefined;
  }

  const packageName = match[1];
  const subpath = match[2];
  if (!packageName) {
    return undefined;
  }

  const packageRoot = resolve(workspaceRoot, 'packages', packageName);
  try {
    const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as {
      readonly exports?: unknown;
    };
    const exportKey = subpath ? `./${subpath}` : '.';
    const exportTarget = packageExportTarget(manifest.exports, exportKey, conditions);
    if (exportTarget) {
      const source = await workspaceSourceForExportTarget(packageRoot, exportTarget);
      if (source) {
        return source;
      }
    }
  } catch {
    return undefined;
  }

  return undefined;
}

function packageExportTarget(exportsValue: unknown, exportKey: string, conditions: readonly string[]): string | undefined {
  if (typeof exportsValue === 'string') {
    return exportKey === '.' ? exportsValue : undefined;
  }
  if (!exportsValue || typeof exportsValue !== 'object' || Array.isArray(exportsValue)) {
    return undefined;
  }

  const record = exportsValue as Readonly<Record<string, unknown>>;
  const selected = Object.keys(record).some((key) => key.startsWith('.'))
    ? record[exportKey]
    : exportKey === '.'
      ? record
      : undefined;
  return conditionalPackageExportTarget(selected, conditions);
}

/** The first target among the build's own conditions, then the defaults this plugin has always selected. */
function conditionalPackageExportTarget(value: unknown, conditions: readonly string[]): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Readonly<Record<string, unknown>>;
  for (const condition of [...conditions, 'browser', 'import', 'module', 'default']) {
    const target = conditionalPackageExportTarget(record[condition], conditions);
    if (target) {
      return target;
    }
  }
  return undefined;
}

async function workspaceSourceForExportTarget(
  packageRoot: string,
  exportTarget: string,
): Promise<string | undefined> {
  if (!exportTarget.startsWith('./')) {
    return undefined;
  }
  const normalizedTarget = exportTarget.slice(2);
  const sourceRelative = normalizedTarget.startsWith('dist/')
    ? normalizedTarget.slice('dist/'.length)
    : normalizedTarget.startsWith('src/')
      ? normalizedTarget.slice('src/'.length)
      : normalizedTarget;
  return firstExistingTypeScriptSource(resolve(packageRoot, 'src', sourceRelative));
}

async function workspaceSourceForPackedPackageImport(
  importer: string,
  importPath: string,
  workspaceRoot: string,
): Promise<string | undefined> {
  const normalizedImporter = importer.split(sep).join('/');
  const marker = '/node_modules/@archimancy/';
  const markerIndex = normalizedImporter.lastIndexOf(marker);
  if (markerIndex === -1) {
    return undefined;
  }
  const packageRelativeImporter = normalizedImporter.slice(markerIndex + marker.length);
  const slashIndex = packageRelativeImporter.indexOf('/');
  if (slashIndex === -1) {
    return undefined;
  }
  const packageName = packageRelativeImporter.slice(0, slashIndex);
  const packedPackageRoot = normalizedImporter.slice(0, markerIndex + marker.length + slashIndex);
  const packedDistRoot = resolve(packedPackageRoot, 'dist');
  const resolvedPackedImport = resolve(dirname(importer), importPath);
  const relativeToDist = relative(packedDistRoot, resolvedPackedImport);
  if (
    !relativeToDist ||
    relativeToDist.startsWith(`..${sep}`) ||
    relativeToDist === '..' ||
    isAbsolute(relativeToDist)
  ) {
    return undefined;
  }
  return firstExistingTypeScriptSource(
    resolve(workspaceRoot, 'packages', packageName, 'src', relativeToDist),
  );
}

async function firstExistingTypeScriptSource(compiledPath: string): Promise<string | undefined> {
  const candidates = /\.[cm]?js$/.test(compiledPath)
    ? [
        compiledPath.replace(/\.mjs$/, '.mts').replace(/\.cjs$/, '.cts').replace(/\.js$/, '.ts'),
        compiledPath.replace(/\.[cm]?js$/, '.tsx'),
      ]
    : [compiledPath];
  for (const candidate of candidates) {
    if (await fileExists(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function validateEntrypointPortability(request: HandlerBundleRequest): Promise<readonly Diagnostic[]> {
  return validateLocalSourceGraphPortability(request.entrypoint, request.portabilitySourceRoot ?? dirname(request.entrypoint), request.portability ?? {});
}

async function validateLocalSourceGraphPortability(entrypoint: string, sourceRoot: string, policy: HandlerBundlePortabilityPolicy): Promise<readonly Diagnostic[]> {
  const diagnostics: Diagnostic[] = [];
  const visited = new Set<string>();

  const visit = async (sourceFile: string): Promise<void> => {
    const normalizedSourceFile = resolve(sourceFile);
    if (visited.has(normalizedSourceFile)) {
      return;
    }
    visited.add(normalizedSourceFile);

    const source = await readFile(normalizedSourceFile, 'utf8');
    diagnostics.push(...validateSourcePortability(source, normalizedSourceFile, policy));
    for (const specifier of localModuleSpecifiers(source, normalizedSourceFile)) {
      const resolved = await resolveLocalModule(specifier, normalizedSourceFile, sourceRoot);
      if (resolved) {
        await visit(resolved);
      }
    }
  };

  await visit(entrypoint);
  return diagnostics;
}

async function validateBundledInputPortability(inputs: Record<string, unknown>, request: HandlerBundleRequest): Promise<readonly Diagnostic[]> {
  const diagnostics: Diagnostic[] = [];

  for (const input of Object.keys(inputs)) {
    try {
      const resolved = await readMetafileInput(input, request);
      const { source, sourceFile } = resolved;
      if (isWithinSourceRoot(sourceFile, request.portabilitySourceRoot ?? dirname(request.entrypoint)) || sourceFile === request.entrypoint) {
        diagnostics.push(...validateSourcePortability(source, sourceFile, request.portability ?? {}));
      }
    } catch {
      // esbuild metafiles can contain virtual or external inputs; only local readable files are policy-scanned here.
    }
  }

  return diagnostics;
}

async function readMetafileInput(input: string, request: HandlerBundleRequest): Promise<{ readonly sourceFile: string; readonly source: string }> {
  const candidates = [
    isAbsolute(input) ? input : resolve(input),
    resolve(dirname(request.entrypoint), input),
    resolve(request.outDir, input),
  ];

  for (const candidate of [...new Set(candidates)]) {
    try {
      return { sourceFile: candidate, source: await readFile(candidate, 'utf8') };
    } catch {
      // Try the next plausible esbuild metafile path interpretation.
    }
  }

  throw new Error(`Unable to read bundled input ${input}`);
}

function validateSourcePortability(source: string, sourceFile: string, policy: HandlerBundlePortabilityPolicy): readonly Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const sourceAst = ts.createSourceFile(sourceFile, source, ts.ScriptTarget.Latest, true, scriptKindForSourceFile(sourceFile));

  const visit = (node: ts.Node): void => {
    if (!policy.allowDynamicImport && isDynamicImport(node)) {
      diagnostics.push(diagnosticForNode(sourceAst, sourceFile, node, 'Dynamic import is not portable in handler source.'));
    }

    if (!policy.allowDynamicImport && isDynamicRequire(node)) {
      diagnostics.push(diagnosticForNode(sourceAst, sourceFile, node, 'Dynamic require is not portable in handler source.'));
    }

    if (!policy.allowEnvironmentAccess && isProcessEnvAccess(node)) {
      diagnostics.push(
        diagnosticForNode(
          sourceAst,
          sourceFile,
          node,
          'Environment access must be represented as deployment configuration or a declared capability.'
        )
      );
    }

    if (!policy.allowEnvironmentAccess && (isUnsupportedProcessAccess(node) || isNodeGlobalAssumption(node))) {
      diagnostics.push(
        diagnosticForNode(
          sourceAst,
          sourceFile,
          node,
          'Node.js process globals are not portable in handler source; represent environment-specific state as deployment configuration or declared capabilities.'
        )
      );
    }

    if (!policy.allowFilesystemAccess && importsAnyModule(node, FILESYSTEM_MODULES)) {
      diagnostics.push(diagnosticForNode(sourceAst, sourceFile, node, 'Filesystem access is not portable in handler source.'));
    }

    if (!policy.allowFilesystemAccess && containsLocalCredentialPath(node)) {
      diagnostics.push(diagnosticForNode(sourceAst, sourceFile, node, 'Local credential paths must not be captured in handler artifacts; pass secrets by reference through Kubernetes Secret refs or declared capabilities.'));
    }

    if (!policy.allowNetworkAccess && (importsAnyModule(node, NETWORK_MODULES) || isRawNetworkApiUse(node))) {
      diagnostics.push(diagnosticForNode(sourceAst, sourceFile, node, 'Raw network access other than fetch must go through a declared capability.'));
    }

    if (importsAnyModule(node, UNSUPPORTED_NATIVE_MODULES)) {
      diagnostics.push(diagnosticForNode(sourceAst, sourceFile, node, 'Node.js native modules are not portable in handler source unless represented by an explicit capability.'));
    }

    if (containsHardcodedSecretMaterial(node)) {
      diagnostics.push(diagnosticForNode(sourceAst, sourceFile, node, 'Likely secret material must not be embedded in handler artifacts; pass secrets by reference through Kubernetes Secret refs or declared capabilities.'));
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceAst);

  return diagnostics;
}

function localModuleSpecifiers(source: string, sourceFile: string): readonly string[] {
  const specifiers: string[] = [];
  const sourceAst = ts.createSourceFile(sourceFile, source, ts.ScriptTarget.Latest, true, scriptKindForSourceFile(sourceFile));
  const visit = (node: ts.Node): void => {
    const moduleSpecifier = moduleSpecifierText(node) ?? requireModuleSpecifierText(node);
    if (moduleSpecifier !== undefined) {
      specifiers.push(moduleSpecifier);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceAst);
  return specifiers;
}

async function resolveLocalModule(specifier: string, importer: string, sourceRoot: string): Promise<string | undefined> {
  if (!specifier.startsWith('.') && !isAbsolute(specifier)) {
    return undefined;
  }
  const unresolved = specifier.startsWith('.') ? resolve(dirname(importer), specifier) : resolve(specifier);
  if (!isWithinSourceRoot(unresolved, sourceRoot)) {
    return undefined;
  }
  const candidates = [
    unresolved,
    `${unresolved}.ts`,
    `${unresolved}.tsx`,
    `${unresolved}.js`,
    `${unresolved}.mjs`,
    `${unresolved}.cjs`,
    join(unresolved, 'index.ts'),
    join(unresolved, 'index.tsx'),
    join(unresolved, 'index.js'),
  ];
  for (const candidate of candidates) {
    try {
      await readFile(candidate, 'utf8');
      return candidate;
    } catch {
      // Try the next TypeScript/JavaScript module resolution candidate.
    }
  }
  return undefined;
}

function isWithinSourceRoot(sourceFile: string, sourceRoot: string): boolean {
  const fromRoot = relative(resolve(sourceRoot), resolve(sourceFile));
  return fromRoot === '' || (!fromRoot.startsWith('..') && !isAbsolute(fromRoot));
}

function portabilityError(sourceFile: string, message: string): Result<never> {
  return {
    ok: false,
    error: {
      code: 'BUNDLE_INVALID',
      message,
      severity: 'error',
      context: { sourceFile },
      recovery: { summary: 'Declare an explicit capability or enable the corresponding portability policy exception.' },
    },
  };
}

const FILESYSTEM_MODULES = new Set(['fs', 'fs/promises', 'node:fs', 'node:fs/promises']);
const NETWORK_MODULES = new Set(['http', 'https', 'net', 'tls', 'dns', 'node:http', 'node:https', 'node:net', 'node:tls', 'node:dns']);
const UNSUPPORTED_NATIVE_MODULES = new Set([
  'assert',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'crypto',
  'dgram',
  'module',
  'os',
  'path',
  'perf_hooks',
  'process',
  'readline',
  'repl',
  'stream',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'worker_threads',
  'zlib',
  'node:assert',
  'node:buffer',
  'node:child_process',
  'node:cluster',
  'node:console',
  'node:crypto',
  'node:dgram',
  'node:module',
  'node:os',
  'node:path',
  'node:perf_hooks',
  'node:process',
  'node:readline',
  'node:repl',
  'node:stream',
  'node:tty',
  'node:url',
  'node:util',
  'node:v8',
  'node:vm',
  'node:worker_threads',
  'node:zlib',
]);
const LOCAL_CREDENTIAL_PATH_PATTERNS = [
  /(?:^|[/\\])\.aws[/\\]credentials(?:$|[/\\])/i,
  /(?:^|[/\\])\.azure(?:$|[/\\])/i,
  /(?:^|[/\\])\.docker[/\\]config\.json$/i,
  /(?:^|[/\\])\.env(?:\.[^/\\]+)?$/i,
  /(?:^|[/\\])\.config[/\\]gcloud[/\\]application_default_credentials\.json$/i,
  /(?:^|[/\\])\.kube[/\\]config$/i,
  /(?:^|[/\\])\.netrc$/i,
  /(?:^|[/\\])\.npmrc$/i,
  /(?:^|[/\\])\.ssh(?:$|[/\\])/i,
  /^file:\/\/(?:Users|home)\//i,
  /^[/\\](?:Users|home)\//i,
  /^[A-Za-z]:\\Users\\/i,
  /^~[/\\]/,
];

function scriptKindForSourceFile(sourceFile: string): ts.ScriptKind {
  if (sourceFile.endsWith('.tsx')) {
    return ts.ScriptKind.TSX;
  }
  if (sourceFile.endsWith('.jsx')) {
    return ts.ScriptKind.JSX;
  }
  if (sourceFile.endsWith('.js') || sourceFile.endsWith('.mjs') || sourceFile.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function isDynamicImport(node: ts.Node): boolean {
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
}

function isDynamicRequire(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 'require') {
    return false;
  }
  const [specifier] = node.arguments;
  return node.arguments.length !== 1 || !specifier || !ts.isStringLiteral(specifier);
}

function isProcessEnvAccess(node: ts.Node): boolean {
  return (
    (ts.isPropertyAccessExpression(node) && node.expression.getText() === 'process' && node.name.text === 'env') ||
    (ts.isElementAccessExpression(node) &&
      node.expression.getText() === 'process' &&
      ts.isStringLiteral(node.argumentExpression) &&
      node.argumentExpression.text === 'env')
  );
}

function isUnsupportedProcessAccess(node: ts.Node): boolean {
  if (ts.isPropertyAccessExpression(node) && node.expression.getText() === 'process') {
    return node.name.text !== 'env';
  }
  if (ts.isElementAccessExpression(node) && node.expression.getText() === 'process') {
    return !ts.isStringLiteral(node.argumentExpression) || node.argumentExpression.text !== 'env';
  }
  if (ts.isIdentifier(node) && node.text === 'process') {
    return !isAllowedProcessIdentifierReference(node);
  }
  return false;
}

function isAllowedProcessIdentifierReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === 'env') {
    return true;
  }
  return ts.isElementAccessExpression(parent) && parent.expression === node && ts.isStringLiteral(parent.argumentExpression) && parent.argumentExpression.text === 'env';
}

function isNodeGlobalAssumption(node: ts.Node): boolean {
  return ts.isIdentifier(node) && (node.text === '__dirname' || node.text === '__filename' || node.text === 'Buffer');
}

function importsAnyModule(node: ts.Node, blockedModules: ReadonlySet<string>): boolean {
  const moduleSpecifier = moduleSpecifierText(node);
  if (moduleSpecifier !== undefined) {
    return blockedModules.has(moduleSpecifier);
  }

  const requireModule = requireModuleSpecifierText(node);
  return requireModule !== undefined && blockedModules.has(requireModule);
}

function moduleSpecifierText(node: ts.Node): string | undefined {
  if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
    return node.moduleSpecifier.text;
  }
  if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
    return node.moduleSpecifier.text;
  }
  return undefined;
}

function requireModuleSpecifierText(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== 'require') {
    return undefined;
  }
  const [specifier] = node.arguments;
  if (
    node.arguments.length === 1 &&
    specifier &&
    ts.isStringLiteral(specifier)
  ) {
    return specifier.text;
  }
  return undefined;
}

function containsLocalCredentialPath(node: ts.Node): boolean {
  if (isStaticModuleSpecifier(node)) {
    return false;
  }
  const value = stringLiteralText(node);
  return value !== undefined && LOCAL_CREDENTIAL_PATH_PATTERNS.some((pattern) => pattern.test(value));
}

function isStaticModuleSpecifier(node: ts.Node): boolean {
  return (
    (ts.isStringLiteral(node) && ts.isImportDeclaration(node.parent) && node.parent.moduleSpecifier === node) ||
    (ts.isStringLiteral(node) && ts.isExportDeclaration(node.parent) && node.parent.moduleSpecifier === node)
  );
}

function containsHardcodedSecretMaterial(node: ts.Node): boolean {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return applicationSecretValuePatterns.some((pattern) => pattern.test(node.text));
  }
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
    return containsSensitiveNamedString(node.name.text, node.initializer);
  }
  if (ts.isPropertyAssignment(node)) {
    return containsSensitiveNamedString(propertyNameText(node.name), node.initializer);
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return containsSensitiveNamedString(assignmentTargetName(node.left), node.right);
  }
  return false;
}

function containsSensitiveNamedString(name: string | undefined, expression: ts.Expression | undefined): boolean {
  const value = expression ? stringLiteralText(expression) : undefined;
  return Boolean(name && value && isApplicationSecretName(name) && looksLikeApplicationSecretValue(value));
}

function stringLiteralText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return undefined;
}

function propertyNameText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return undefined;
}

function assignmentTargetName(node: ts.Expression): string | undefined {
  if (ts.isIdentifier(node)) {
    return node.text;
  }
  if (ts.isPropertyAccessExpression(node)) {
    return node.name.text;
  }
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return undefined;
}

function isRawNetworkApiUse(node: ts.Node): boolean {
  return (
    (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'WebSocket') ||
    (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'WebSocket')
  );
}

function diagnosticForNode(sourceAst: ts.SourceFile, sourceFile: string, node: ts.Node, message: string): Diagnostic {
  const position = sourceAst.getLineAndCharacterOfPosition(node.getStart(sourceAst));
  return {
    severity: 'error',
    code: 'BUNDLE_INVALID',
    message,
    sourceLocation: { file: sourceFile, line: position.line + 1, column: position.character + 1 },
  };
}

