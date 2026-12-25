// typecast-file-boundary: Runtime JSON, Kubernetes Secret data, dynamic composition exports, and Alchemy outputs are discriminator-checked before typed deployment use.
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type {
  ApplicationContainerRegistryCredentialSecret,
  ApplicationContainerRegistryProvider,
  ResolvedApplicationContainerRegistry,
} from '@archimancy/archimancy/deployment-registry';
import { canonicalApplicationContainerRegistryOrigin } from '@archimancy/core';
import {
  type ApplicationAlchemyDeployment,
  type ApplicationAlchemyDeploymentOptions,
  type ApplicationAlchemyLease,
  type ApplicationAlchemyRemoteState,
  type ApplicationAlchemyStackIdentity,
  type ApplicationAwsS3ProfileStateOptions,
  applicationAlchemyStackIdentity,
  applicationAwsS3RemoteStateForProfile,
  assertUnsafeTeardownAcknowledged,
  createApplicationAlchemyGraphDeployment,
  nukeApplicationNamespaces,
  parseApplicationTeardownMode,
  withApplicationAlchemyDeploymentLease,
} from '@archimancy/deployment-alchemy';
export { assertUnsafeTeardownAcknowledged, nukeApplicationNamespaces, parseApplicationTeardownMode };
import {
  type ApplicationDeploymentGraph,
  decodeApplicationDeploymentGraph,
} from '@archimancy/deployment-contract';
import type { ApplicationDeployStateOptions } from './application-deployment-command-contract.js';
import {
  applicationEcrPassword,
  stampApplicationEcrLiveTag,
} from './application-ecr-publication.js';
import {
  type ApplicationContainerArtifactAttributes,
  type ApplicationContainerArtifactProps,
  type ApplicationContainerArtifactProviderOptions,
  type ApplicationContainerArtifactRegistry,
  formatActiveDeploymentImageTag,
} from '@archimancy/deployment-provider-oci';
import type { ApplicationTypeKroCompositionSource } from '@archimancy/deployment-typekro';
import type { KroCompatibleType } from 'typekro';
import { APPLICATION_DEPLOYMENT_TIMEOUT_MS } from './application-deployment-timeouts.js';
import {
  applicationDevelopmentAspects,
  applicationDevelopmentGraph,
} from './application-development-aspect.js';
import { makeKubernetesApiClient } from './kubernetes-api-client.js';

interface KubernetesSecretCredentialBinding {
  readonly version: 1;
  readonly kind: 'kubernetesSecretRegistryCredential';
  readonly context: string;
  readonly registry: string;
  readonly secret: ApplicationContainerRegistryCredentialSecret;
}

export interface GeneratedApplicationAlchemyDeploymentOptions<
  TSpec extends KroCompatibleType,
  TStatus extends KroCompatibleType,
> {
  readonly graphPath: string;
  readonly source: ApplicationTypeKroCompositionSource<TSpec, TStatus>;
  readonly spec: TSpec;
  readonly context: string;
  readonly registry: ResolvedApplicationContainerRegistry;
  readonly eksProduct?: ApplicationAlchemyDeploymentOptions['eksProduct'];
  /** Keep Alchemy state and the writer lock in S3, so more than one host can apply this installation. */
  readonly state?: ApplicationDeployStateOptions;
  readonly report?: (line: string) => void;
  readonly projectRoot: string;
  readonly owner?: string;
  /** @internal Operation-wide lifecycle lease held by the migration coordinator. */
  readonly lease?: ApplicationAlchemyLease;
  /** One-deployment TypeKro schema-migration acknowledgement. */
  readonly allowBreakingChanges?: boolean;
  /** Mount a closed source allowlist into the graph-owned ApplicationHost. */
  readonly development?: boolean;
  /** Bypass local and remote content-addressed image adoption and rebuild/push. */
  readonly forceRebuild?: boolean;
}

/**
 * Keeps provider-specific lease ownership behind the CLI's Alchemy adapter
 * instead of exposing the deployment implementation to command modules.
 */
export function withGeneratedApplicationAlchemyDeploymentLease<T>(
  input: {
    readonly stateRoot: string;
    readonly owner: string;
    readonly leaseTtlMs?: number;
  },
  stack: ApplicationAlchemyStackIdentity,
  operation: (lease: ApplicationAlchemyLease) => Promise<T>,
): Promise<T> {
  return withApplicationAlchemyDeploymentLease(input, stack, operation);
}

/**
 * CLI boundary for the portable deployment graph. Kubernetes credentials and
 * registry credentials are rebound in the operation host; neither is copied
 * into the graph or Alchemy state.
 */
export async function createGeneratedApplicationAlchemyDeployment<
  TSpec extends KroCompatibleType,
  TStatus extends KroCompatibleType,
>(
  options: GeneratedApplicationAlchemyDeploymentOptions<TSpec, TStatus>,
): Promise<ApplicationAlchemyDeployment> {
  const compiledGraph = await readApplicationDeploymentGraph(options.graphPath);
  assertDeploymentConnection(compiledGraph, options.context);
  const graph = options.development
    ? applicationDevelopmentGraph(compiledGraph)
    : compiledGraph;
  // static-import-exception: the Bun CLI loads the Node Kubernetes client only after entering deployment execution.
  const kubernetes = await import('@kubernetes/client-node');
  // static-import-exception: provider discovery shares the same operation-host Kubernetes identity.
  const kubernetesProvider = await import('@archimancy/deployment-provider-kubernetes');
  // Alchemy builds a fresh client per identity and drift read; without one shared credential
  // each read starts its own exec-credential plugin process and starves under host load.
  kubernetesProvider.installSharedKubernetesExecCredentials();
  const kubeConfig = new kubernetes.KubeConfig();
  kubeConfig.loadFromDefault();
  kubeConfig.setCurrentContext(options.context);
  // Resolve eagerly so an unknown context fails before Alchemy creates state.
  const currentCluster = kubeConfig.getCurrentCluster();
  const currentUser = kubeConfig.getCurrentUser();
  if (!currentCluster || !currentUser) {
    throw new Error(`Kubernetes context ${options.context} does not resolve a cluster and user.`);
  }
  if (options.eksProduct) {
    const { plan, awsProfile } = options.eksProduct;
    const target = plan.resources.find(resource => resource.service === 'eks' && resource.resourceType === 'cluster-reference')?.configuration;
    const exec = currentUser.exec;
    const args: readonly string[] = exec?.args ?? [];
    const env: readonly { readonly name: string; readonly value: string }[] = exec?.env ?? [];
    const argument = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
    const profile = argument('--profile') ?? env.find(({ name }) => name === 'AWS_PROFILE')?.value;
    if (currentCluster.server !== target?.endpoint || currentCluster.caData !== target?.certificateAuthorityData
      || exec?.command !== 'aws' || !args.includes('get-token') || args.includes('--role-arn')
      || argument('--cluster-name') !== target?.clusterName || profile !== awsProfile) {
      throw new Error('PRODUCT_CONTEXT_MISMATCH: the selected context must use the published EKS cluster and explicit AWS profile.');
    }
  }
  if (options.development) {
    assertApplicationDevelopmentSharedFilesystem({
      context: options.context,
      server: currentCluster.server,
    });
  }
  const artifactRegistry = applicationAlchemyArtifactRegistry(
    options.registry,
    options.context,
    Boolean(options.eksProduct),
  );
  const developmentAspects = options.development
    ? await applicationDevelopmentAspects(graph, options.projectRoot)
    : undefined;
  const infrastructureSafety = await kubernetesProvider.createApplicationKubernetesInfrastructureSafetyCapability({
    kubeConfig,
    connectionDigest: graph.metadata.identity.connection.digest,
  });
  const localStateRoot = resolve(options.projectRoot, '.archimancy', 'state', 'alchemy');
  const remoteState = options.state ? resolveApplicationAlchemyRemoteState(options) : undefined;
  if (remoteState && options.state) {
    const stack = applicationAlchemyStackIdentity(graph.metadata.identity, graph.metadata.strategy);
    await assertRemoteAlchemyStateNotShadowedByLocalState({
      localStateRoot,
      remoteState,
      stackKey: stack.key,
      state: options.state,
      ...(options.eksProduct ? { eksProduct: options.eksProduct } : {}),
    });
  }
  return createApplicationAlchemyGraphDeployment({
    graph,
    source: options.source,
    spec: options.spec,
    stateRoot: localStateRoot,
    ...(remoteState ? { remoteState } : {}),
    // The Alchemy stage is the stable installation lifecycle. Profile changes
    // are planned inside that same state graph rather than creating an
    // unrelated stack that cannot diff or migrate the prior provider.
    stage: 'installation',
    owner: options.owner ?? `archimancy-cli:${process.pid}`,
    ...(options.lease ? { lease: options.lease } : {}),
    artifactRegistry,
    infrastructureSafety,
    externalControllerKubeConfig: kubeConfig,
    artifactProvider: applicationAlchemyArtifactProvider(options.eksProduct, options.forceRebuild),
    ...(options.eksProduct ? { eksProduct: options.eksProduct } : {}),
    harborProvider: {
      resolveCredential: (reference, context) =>
        resolveApplicationRegistryCredential(reference, context, options.registry.origin ?? ''),
    },
    factory: {
      namespace: graph.metadata.identity.controlPlaneNamespace,
      kubeConfig,
      alchemyKubeConfig: { source: { kind: 'default' } },
      waitForReady: true,
      timeout: APPLICATION_DEPLOYMENT_TIMEOUT_MS,
      ...(developmentAspects ? { aspects: developmentAspects } : {}),
      ...(options.allowBreakingChanges
        ? { allowBreakingChanges: true }
        : {}),
    },
  });
}

const knownSharedFilesystemDevelopmentContexts = new Set([
  'orbstack',
  'docker-desktop',
  'rancher-desktop',
]);

/**
 * Fails before deployment when hostPath-based source mounting cannot be
 * justified.
 *
 * A Kubernetes API endpoint on localhost is insufficient evidence: kind and
 * similar clusters expose a local API while their node filesystem is isolated.
 * Maintained desktop distributions are admitted by identity; other compatible
 * local clusters require an explicit operation-host acknowledgement.
 */
export function assertApplicationDevelopmentSharedFilesystem(input: {
  readonly context: string;
  readonly server: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}): void {
  const context = input.context.trim().toLowerCase();
  const environment = input.environment ?? process.env;
  if (
    knownSharedFilesystemDevelopmentContexts.has(context)
    || context.startsWith('orbstack-')
    || environment.ARCHIMANCY_DEVELOPMENT_SHARED_FILESYSTEM === '1'
  ) {
    return;
  }
  throw new Error(
    `Development source mounting cannot prove that Kubernetes context ${input.context} shares host paths with its nodes (${input.server}). Use OrbStack, Docker Desktop, or Rancher Desktop, or set ARCHIMANCY_DEVELOPMENT_SHARED_FILESYSTEM=1 only for a compatible local cluster.`,
  );
}

export async function readApplicationDeploymentGraph(
  path: string,
): Promise<ApplicationDeploymentGraph> {
  return decodeApplicationDeploymentGraph(await readFile(path, 'utf8'));
}

export function applicationDeploymentInstallationSpec(
  graph: ApplicationDeploymentGraph,
): Readonly<Record<string, unknown>> {
  const root = graph.nodes.find(
    (node) => node.id === 'kubernetes.application',
  );
  if (root?.kind !== 'kubernetesComposition') {
    throw new Error('Application deployment graph has no kubernetes.application root.');
  }
  const spec = root.spec.installationSpec;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error('Application deployment graph root has no concrete installationSpec.');
  }
  // typecast: the readonly JSON-array branch is rejected above; deployment
  // typecast: graph decoding already proved every nested value is portable JSON.
  return spec as Readonly<Record<string, unknown>>;
}

export function applicationAlchemyArtifactRegistry(
  resolved: ResolvedApplicationContainerRegistry,
  context: string,
  retainedEcr = false,
): ApplicationContainerArtifactRegistry {
  if (resolved.provider.kind === 'orbstack-container-registry') {
    return { type: 'orbstack' };
  }
  if (resolved.provider.kind === 'ecr') {
    if (retainedEcr && resolved.origin && resolved.repositoryPrefix) {
      return { type: 'oci', registry: resolved.origin, fixedRepository: resolved.repositoryPrefix, credentialBinding: 'aws-ecr' };
    }
    throw new Error('ContainerRegistry.ecr(...) is materialized by the native AWS deployment plan and cannot be used as an OCI endpoint registry.');
  }
  if (!resolved.origin) {
    throw new Error('Remote ContainerRegistry has no deployment-host publication origin.');
  }
  const provider = resolved.provider;
  const credentialBinding = provider.pushCredentials
    ? encodeKubernetesSecretCredentialBinding({
        version: 1,
        kind: 'kubernetesSecretRegistryCredential',
        context,
        registry: resolved.origin,
        secret: provider.pushCredentials,
      })
    : undefined;
  const tls = applicationAlchemyRegistryTls(provider);
  const deploymentRegistry =
    resolved.pullOrigin && resolved.pullOrigin !== resolved.origin
      ? resolved.pullOrigin
      : undefined;
  if (provider.kind === 'harbor-container-registry') {
    const deploymentProject = concreteRepositoryPrefix(
      resolved.deploymentRepositoryPrefix,
      resolved.repositoryPrefix ?? provider.project,
    );
    return {
      type: 'harbor',
      registry: resolved.origin,
      project: resolved.repositoryPrefix ?? provider.project,
      ...(deploymentRegistry ? { deploymentRegistry } : {}),
      ...(deploymentProject &&
      deploymentProject !== resolved.repositoryPrefix
        ? { deploymentProject }
        : {}),
      ...(credentialBinding ? { credentialBinding } : {}),
      ...(tls ? { tls } : {}),
    };
  }
  return {
    type: 'oci',
    registry: resolved.origin,
    ...(resolved.repositoryPrefix
      ? { repositoryPrefix: resolved.repositoryPrefix }
      : {}),
    ...(deploymentRegistry ? { deploymentRegistry } : {}),
    ...(resolved.deploymentRepositoryPrefix &&
    resolved.deploymentRepositoryPrefix !== resolved.repositoryPrefix
      ? {
          deploymentRepositoryPrefix:
            resolved.deploymentRepositoryPrefix,
        }
      : {}),
    ...(credentialBinding ? { credentialBinding } : {}),
    ...(tls ? { tls } : {}),
  };
}

function concreteRepositoryPrefix(
  value: string | undefined,
  fallback: string | undefined,
): string | undefined {
  if (!value || value.includes('${')) return fallback;
  return value;
}

/**
 * Builds the `onArtifactPublished` hook for shared EKS product deploys so BOTH
 * content-addressed skip-if-present (`adopted: true`) and freshly pushed (`adopted: false`)
 * workload images stamp/refresh `live-<env>-<workload>` in ECR with
 * `ensureLiveTagMutability: true` (`IMMUTABLE_WITH_EXCLUSION` for `live-*`).
 */
export function createEksProductArtifactLiveTagHook(
  eksProduct: NonNullable<GeneratedApplicationAlchemyDeploymentOptions<KroCompatibleType, KroCompatibleType>['eksProduct']>,
  options?: {
    readonly stampLiveTag?: typeof stampApplicationEcrLiveTag;
    readonly onWarning?: (message: string) => void;
  },
): NonNullable<ApplicationContainerArtifactProviderOptions['onArtifactPublished']> {
  const stamp = options?.stampLiveTag ?? stampApplicationEcrLiveTag;
  const warn = options?.onWarning ?? ((message: string) => { process.stderr.write(`${message}\n`); });
  return async (
    artifact: ApplicationContainerArtifactAttributes,
    props: ApplicationContainerArtifactProps,
    signal: AbortSignal,
  ): Promise<void> => {
    if (props.registry.type !== 'oci' || props.registry.credentialBinding !== 'aws-ecr') {
      return;
    }
    const refDigest = artifact.publishedImmutableReference.includes('@')
      ? artifact.publishedImmutableReference.slice(artifact.publishedImmutableReference.lastIndexOf('@') + 1)
      : undefined;
    const digest = artifact.digest ?? refDigest;
    if (!digest || !/^sha256:[a-f0-9]{64}$/u.test(digest)) {
      return;
    }
    // Prefer deploymentNodeId so workloads sharing one fixed ECR repository /
    // imageName each get their own live-<env>-<deploymentNodeId> tag instead
    // of clobbering a single shared pointer.
    const workload = props.deploymentNodeId.trim() || props.imageName.trim();
    const liveTag = formatActiveDeploymentImageTag(eksProduct.plan.environment, workload);
    const result = await stamp({
      repositoryUri: artifact.repository,
      tag: liveTag,
      digest: digest as `sha256:${string}`,
      region: eksProduct.plan.region,
      ...(eksProduct.awsProfile ? { profile: eksProduct.awsProfile } : {}),
      ensureLiveTagMutability: true,
      signal,
    });
    if (result.status === 'immutable-conflict' && result.message) {
      warn(result.message);
    }
  };
}

export function applicationAlchemyArtifactProvider(
  eksProduct?: GeneratedApplicationAlchemyDeploymentOptions<KroCompatibleType, KroCompatibleType>['eksProduct'],
  forceRebuild?: boolean,
): ApplicationContainerArtifactProviderOptions {
  return {
    ...(forceRebuild ? { forceRebuild: true } : {}),
    resolveCredential: async (encoded, signal) => {
      if (encoded === 'aws-ecr' && eksProduct) {
        const password = await applicationEcrPassword({ region: eksProduct.plan.region, profile: eksProduct.awsProfile, ...(signal ? { signal } : {}) });
        return { username: 'AWS', password };
      }
      return resolveKubernetesSecretCredential(decodeKubernetesSecretCredentialBinding(encoded));
    },
    ...(eksProduct ? { onArtifactPublished: createEksProductArtifactLiveTagHook(eksProduct) } : {}),
  };
}

function applicationAlchemyRegistryTls(
  provider: Exclude<
    ApplicationContainerRegistryProvider,
    { readonly kind: 'orbstack-container-registry' | 'ecr' }
  >,
): {
  readonly caFile?: string;
  readonly insecure?: boolean;
  readonly plainHttp?: boolean;
} | undefined {
  const endpoint = provider.endpoint;
  if (endpoint.kind === 'origin' && typeof endpoint.origin !== 'string') {
    throw new Error('ContainerRegistry origin configuration must be materialized before Alchemy TLS selection.');
  }
  const plainHttp =
    endpoint.kind === 'kubernetes-node-port'
      ? endpoint.protocol === 'http'
      : typeof endpoint.origin === 'string' && canonicalApplicationContainerRegistryOrigin(endpoint.origin).startsWith('http://');
  const tls = {
    ...(provider.tls?.caFile ? { caFile: provider.tls.caFile } : {}),
    ...(provider.tls?.insecure === true ? { insecure: true } : {}),
    ...(provider.tls?.plainHttp === true || plainHttp
      ? { plainHttp: true }
      : {}),
  };
  return Object.keys(tls).length > 0 ? tls : undefined;
}

function assertDeploymentConnection(
  graph: ApplicationDeploymentGraph,
  context: string,
): void {
  if (
    graph.metadata.identity.connection.provider !== 'kubernetes' ||
    graph.metadata.identity.connection.cluster !== context
  ) {
    throw new Error(
      `Deployment graph targets ${graph.metadata.identity.connection.provider}/${graph.metadata.identity.connection.cluster}, not explicit Kubernetes context ${context}. Recompile the deployment graph for the selected context.`,
    );
  }
}

function encodeKubernetesSecretCredentialBinding(
  binding: KubernetesSecretCredentialBinding,
): string {
  return `kubernetes-secret:${Buffer.from(JSON.stringify(binding), 'utf8').toString('base64url')}`;
}

function decodeKubernetesSecretCredentialBinding(
  value: string,
): KubernetesSecretCredentialBinding {
  const prefix = 'kubernetes-secret:';
  if (!value.startsWith(prefix)) {
    throw new Error(`Unsupported registry credential binding ${value}.`);
  }
  let candidate: unknown;
  try {
    candidate = JSON.parse(
      Buffer.from(value.slice(prefix.length), 'base64url').toString('utf8'),
    );
  } catch (cause) {
    throw new Error('Registry credential binding is not valid encoded JSON.', {
      cause,
    });
  }
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    Reflect.get(candidate, 'version') !== 1 ||
    Reflect.get(candidate, 'kind') !==
      'kubernetesSecretRegistryCredential' ||
    typeof Reflect.get(candidate, 'context') !== 'string' ||
    typeof Reflect.get(candidate, 'registry') !== 'string'
  ) {
    throw new Error('Registry credential binding has an invalid contract.');
  }
  const secret = Reflect.get(candidate, 'secret');
  if (
    !secret ||
    typeof secret !== 'object' ||
    Reflect.get(secret, 'apiVersion') !== 'v1' ||
    Reflect.get(secret, 'kind') !== 'Secret' ||
    typeof Reflect.get(secret, 'namespace') !== 'string' ||
    typeof Reflect.get(secret, 'name') !== 'string'
  ) {
    throw new Error('Registry credential binding has an invalid Secret reference.');
  }
  // typecast: the complete non-secret credential-binding envelope and Secret
  // typecast: discriminator fields are checked above; optional key names are validated at resolution.
  return candidate as KubernetesSecretCredentialBinding;
}

async function resolveKubernetesSecretCredential(
  binding: KubernetesSecretCredentialBinding,
): Promise<{ readonly username: string; readonly password: string }> {
  // static-import-exception: registry credentials are resolved ephemerally only while a remote artifact operation is running.
  const kubernetes = await import('@kubernetes/client-node');
  const kubeConfig = new kubernetes.KubeConfig();
  kubeConfig.loadFromDefault();
  kubeConfig.setCurrentContext(binding.context);
  const value = await makeKubernetesApiClient(
    kubeConfig,
    kubernetes.CoreV1Api,
  ).readNamespacedSecret({
    namespace: binding.secret.namespace,
    name: binding.secret.name,
  });
  const data = value.data ?? {};
  if (binding.secret.dockerConfigJsonKey) {
    const encoded = data[binding.secret.dockerConfigJsonKey];
    if (!encoded) {
      throw new Error(
        `Registry credential Secret ${binding.secret.namespace}/${binding.secret.name} has no ${binding.secret.dockerConfigJsonKey} key.`,
      );
    }
    return credentialFromDockerConfig(
      JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as unknown,
      binding.registry,
    );
  }
  const username = binding.secret.username ?? decodeSecretKey(
    data,
    binding.secret.usernameKey ?? 'username',
    binding.secret,
  );
  const password = decodeSecretKey(
    data,
    binding.secret.passwordKey ?? 'password',
    binding.secret,
  );
  if (!username || !password) {
    throw new Error(
      `Registry credential Secret ${binding.secret.namespace}/${binding.secret.name} resolved an empty username or password.`,
    );
  }
  return { username, password };
}

/** Operation-host Secret resolution shared by generated deployments and live provider qualification. */
export function resolveApplicationRegistryCredential(
  secret: ApplicationContainerRegistryCredentialSecret,
  context: string,
  registry: string,
): Promise<{ readonly username: string; readonly password: string }> {
  return resolveKubernetesSecretCredential({
    version: 1,
    kind: 'kubernetesSecretRegistryCredential',
    context,
    registry,
    secret,
  });
}

function decodeSecretKey(
  data: Readonly<Record<string, string>>,
  key: string,
  secret: ApplicationContainerRegistryCredentialSecret,
): string {
  const encoded = data[key];
  if (!encoded) {
    throw new Error(
      `Registry credential Secret ${secret.namespace}/${secret.name} has no ${key} key.`,
    );
  }
  return Buffer.from(encoded, 'base64').toString('utf8');
}

function credentialFromDockerConfig(
  value: unknown,
  registry: string,
): { readonly username: string; readonly password: string } {
  const auths =
    value && typeof value === 'object' ? Reflect.get(value, 'auths') : undefined;
  if (!auths || typeof auths !== 'object') {
    throw new Error('Registry docker config has no auths object.');
  }
  const host = new URL(
    registry.includes('://') ? registry : `https://${registry}`,
  ).host;
  const entries = Object.entries(auths as Readonly<Record<string, unknown>>);
  const match = entries.find(([key]) => {
    try {
      return new URL(key.includes('://') ? key : `https://${key}`).host === host;
    } catch {
      return key === host;
    }
  });
  const credential = match?.[1];
  if (!credential || typeof credential !== 'object') {
    throw new Error(`Registry docker config has no credential for ${host}.`);
  }
  const username = Reflect.get(credential, 'username');
  const password = Reflect.get(credential, 'password');
  if (typeof username === 'string' && typeof password === 'string') {
    return { username, password };
  }
  const auth = Reflect.get(credential, 'auth');
  if (typeof auth === 'string') {
    const decoded = Buffer.from(auth, 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    if (separator > 0) {
      return {
        username: decoded.slice(0, separator),
        password: decoded.slice(separator + 1),
      };
    }
  }
  throw new Error(`Registry docker config credential for ${host} is incomplete.`);
}

/** Shared state in S3 under the product's platform authority, or the workload's explicit profile and region. */
export function resolveApplicationAlchemyRemoteState(
  options: Pick<GeneratedApplicationAlchemyDeploymentOptions<KroCompatibleType, KroCompatibleType>, 'state' | 'eksProduct' | 'report'>,
  createRemoteState: (options: ApplicationAwsS3ProfileStateOptions) => ApplicationAlchemyRemoteState = applicationAwsS3RemoteStateForProfile,
): ApplicationAlchemyRemoteState {
  const state = options.state;
  if (!state) throw new Error('Shared state was not selected.');
  const plan = options.eksProduct?.plan;
  const awsProfile = options.eksProduct?.awsProfile ?? state.awsProfile;
  const region = plan?.region ?? state.region;
  if (!awsProfile || !region) {
    throw new Error('STATE_AUTHORITY_MISSING: shared S3 state needs --aws-profile and --region for a workload deploy. Nothing was changed.');
  }
  const accountId = plan?.accountId ?? state.accountId;
  return createRemoteState({
    bucket: state.bucket,
    prefix: state.prefix,
    awsProfile,
    region,
    ...(accountId ? { accountId } : {}),
    ...(state.breakLock ? { breakLock: { owner: state.breakLock } } : {}),
    ...(options.report ? { report: options.report } : {}),
  });
}

/**
 * Refuses to run against an empty shared S3 state prefix when unmigrated local
 * Alchemy state exists on disk for the same stack, preventing accidental fresh
 * creation or drift before `archimancy state import` copies local state into S3.
 */
export async function assertRemoteAlchemyStateNotShadowedByLocalState(input: {
  readonly localStateRoot: string;
  readonly remoteState: ApplicationAlchemyRemoteState;
  readonly stackKey: string;
  readonly state: ApplicationDeployStateOptions;
  readonly eksProduct?: ApplicationAlchemyDeploymentOptions['eksProduct'];
}): Promise<void> {
  const localStackDir = join(input.localStateRoot, 'alchemy-state', input.stackKey);
  if (!(await directoryHasAlchemyStateFiles(localStackDir))) return;
  const remoteStackDir = join(input.remoteState.storage.root, 'alchemy-state', input.stackKey);
  const remoteStages = await input.remoteState.storage.listDirectories(remoteStackDir);
  for (const stage of remoteStages) {
    const remoteFiles = await input.remoteState.storage.listFiles(join(remoteStackDir, stage));
    if (remoteFiles.some(isAlchemyStateJsonFile)) return;
  }
  const awsProfile = input.eksProduct?.awsProfile ?? input.state.awsProfile;
  const region = input.eksProduct?.plan.region ?? input.state.region;
  const importHint = `archimancy state import --state-bucket ${input.state.bucket} --state-prefix ${input.state.prefix}`
    + `${awsProfile ? ` --aws-profile ${awsProfile}` : ''}${region ? ` --region ${region}` : ''}`;
  throw new Error(
    `LOCAL_STATE_MIGRATION_REQUIRED: local Alchemy state exists at ${localStackDir} for stack ${input.stackKey}, `
    + `but shared S3 state at ${input.remoteState.description} has no state for this stack yet. `
    + `Import it first with \`${importHint}\`, then retry. Nothing was changed.`,
  );
}

function isAlchemyStateJsonFile(name: string): boolean {
  return name.endsWith('.json') && !name.includes('.backup.') && !name.includes('.tmp.');
}

async function directoryHasAlchemyStateFiles(stackDirectory: string): Promise<boolean> {
  const stages = await readdir(stackDirectory, { withFileTypes: true }).catch(() => []);
  for (const entry of stages) {
    if (!entry.isDirectory()) continue;
    const files = await readdir(join(stackDirectory, entry.name)).catch(() => []);
    if (files.some(isAlchemyStateJsonFile)) return true;
  }
  return false;
}
