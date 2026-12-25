// typecast-file-boundary: the product module, the platform outputs file and the compile output are JSON or module values validated before use.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { LabelSelector } from '@archimancy/core';
import type { ApplicationAlchemyRemoteState, ApplicationAwsS3ProfileStateOptions } from '@archimancy/deployment-alchemy';
import { type ApplicationAwsDeploymentPlan, type ApplicationAwsPlatformOutputs, applicationEksProductObjectAccessAnnotation, digestApplicationDeploymentValue, isApplicationEksProductObjectAccess, parseKubernetesLabelSelector, readApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import {
  type ApplicationEksProductPlan,
  type ApplicationEksProductSpec,
  applicationAwsPlatformStateLocation,
  applicationEksProductWorkloadDatabases,
  compileApplicationEksProductPlan,
  readApplicationEksProductMachineHistory,
  selectApplicationEksProductProfile,
} from '@archimancy/deployment-compiler';
import type { ApplicationDeployStateOptions, ApplicationDeploymentCommandIo } from './application-deployment-command-contract.js';
import { resolveApplicationProjectRoot } from './application-build-package.js';
import { type StagedApplicationInstance, stageExplicitApplicationInstance } from './application-deployment-instance-files.js';
import { applicationEksProductWorkloadConnectionCeilings } from './eks-product-database-connections.js';

export interface ApplicationEksProductDeployOptions {
  /** Absolute path of the product definition module (package.json `archimancy.product`). */
  readonly module: string;
  readonly profile: string;
  readonly planOnly: boolean;
  /** The platform's published outputs document, as a local file. */
  readonly platformOutputs?: string;
  /** Independently authored product definitions that share declared machine clients. */
  readonly peerProducts?: readonly string[];
  /** The application entrypoint; its own compile supplies routes, images and each workload's database access. */
  readonly entrypoint?: string;
  /** An authored installation manifest for this product's namespace. */
  readonly instance?: string;
  /** Where the plan, the bindings and the application's compile are written. */
  readonly outDir: string;
  /** AWS CLI profile scoped to this product deploy; activates shared platform S3 state when `--state-bucket` is omitted. */
  readonly awsProfile?: string;
  /** Take the S3 writer lock from this named holder instead of refusing. */
  readonly breakLock?: string;
  /** Shared S3 state for product machine-identity history, the outer writer lock, and remote Alchemy preview/apply. */
  readonly state?: ApplicationDeployStateOptions;
  /** Skip rebuilding the application package; fails closed if cached `.output` metadata targets another product, environment, or namespace. */
  readonly skipAppBuild?: boolean;
  /**
   * Plan-only with an entrypoint and an instance: also write a consumer plan fixture here (the compiled
   * application's JSON outputs, the compiled product spec and its peers, the instance and the platform outputs), which
   * the framework's plan check replays with its current code.
   */
  readonly recordPlanFixture?: string;
}

/** Target identity recorded alongside a product web build under `.output/` to prevent cross-namespace reuse with `--skip-app-build`. */
export interface ApplicationEksProductWebBuildTarget {
  readonly product: string;
  readonly environment: string;
  readonly namespace: string;
}

/** Sidecar filename written inside `.output/` (outside `.output/public/`) when a product deploy builds the application. */
export const applicationEksProductWebBuildTargetFilename = '.archimancy-build-target.json';

function uniqueResolvedRoots(rootDirs: readonly string[]): readonly string[] {
  return [...new Set(rootDirs.map((dir) => resolve(dir)))];
}

function isNonEmptyTargetField(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Writes the product/environment/namespace build-target sidecar into every candidate root that already contains an `.output/` directory. */
export async function writeApplicationEksProductWebBuildTarget(
  rootDirs: readonly string[],
  target: ApplicationEksProductWebBuildTarget,
): Promise<readonly string[]> {
  const payload = `${JSON.stringify({
    schemaVersion: 1,
    product: target.product,
    environment: target.environment,
    namespace: target.namespace,
  }, null, 2)}\n`;
  const written: string[] = [];
  for (const root of uniqueResolvedRoots(rootDirs)) {
    const outputDir = join(root, '.output');
    const hasOutputDir = await stat(outputDir).then((entry) => entry.isDirectory(), () => false);
    if (!hasOutputDir) continue;
    const metadataPath = join(outputDir, applicationEksProductWebBuildTargetFilename);
    const next = `${metadataPath}.${randomUUID()}.tmp`;
    await writeFile(next, payload);
    await rename(next, metadataPath);
    written.push(metadataPath);
  }
  return written;
}

/**
 * Verifies any recorded `.output/.archimancy-build-target.json` matches the
 * target product, environment, and namespace before `--skip-app-build` reuses
 * cached build output. Absent sidecars remain allowed for legacy artifacts.
 */
export async function assertApplicationEksProductWebBuildTargetMatches(
  rootDirs: readonly string[],
  expected: ApplicationEksProductWebBuildTarget,
): Promise<void> {
  for (const root of uniqueResolvedRoots(rootDirs)) {
    const metadataPath = join(root, '.output', applicationEksProductWebBuildTargetFilename);
    let raw: string;
    try {
      raw = await readFile(metadataPath, 'utf8');
    } catch (error: unknown) {
      if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT') continue;
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(
        `APPLICATION_WEB_ARTIFACT_NAMESPACE_MISMATCH: cached web build metadata at ${metadataPath} is invalid JSON. Re-run without --skip-app-build to rebuild for namespace ${expected.namespace}.`,
      );
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(
        `APPLICATION_WEB_ARTIFACT_NAMESPACE_MISMATCH: cached web build metadata at ${metadataPath} is invalid. Re-run without --skip-app-build to rebuild for namespace ${expected.namespace}.`,
      );
    }
    const schemaVersion = Reflect.get(parsed, 'schemaVersion');
    const product = Reflect.get(parsed, 'product');
    const environment = Reflect.get(parsed, 'environment');
    const namespace = Reflect.get(parsed, 'namespace');
    if (
      schemaVersion !== 1
      || !isNonEmptyTargetField(product)
      || !isNonEmptyTargetField(environment)
      || !isNonEmptyTargetField(namespace)
    ) {
      throw new Error(
        `APPLICATION_WEB_ARTIFACT_NAMESPACE_MISMATCH: cached web build metadata at ${metadataPath} is invalid. Re-run without --skip-app-build to rebuild for namespace ${expected.namespace}.`,
      );
    }
    if (product !== expected.product || environment !== expected.environment || namespace !== expected.namespace) {
      throw new Error(
        `APPLICATION_WEB_ARTIFACT_NAMESPACE_MISMATCH: cached web build under ${join(root, '.output')} was built for ${product}/${environment} (namespace ${namespace}) while deploying to ${expected.product}/${expected.environment} (namespace ${expected.namespace}). Re-run without --skip-app-build to rebuild for the target namespace.`,
      );
    }
  }
}

/** Compiles the application's profile for Kubernetes with `ARCHIMANCY_PLATFORM_BINDINGS` set; returns its output folder. */
export type ApplicationEksProductCompile = (input: {
  readonly entrypoint: string;
  readonly profile: string;
  readonly outDir: string;
  readonly bindings: string;
  readonly buildTarget?: ApplicationEksProductWebBuildTarget;
  readonly installationSpecPath?: string;
}) => Promise<void>;

interface CompiledApplication {
  readonly manifest: string;
  readonly routes: readonly { readonly name: string; readonly hostnames: readonly string[]; readonly parents: readonly string[] }[];
  readonly images: readonly { readonly workload: string; readonly image: string }[];
  readonly podDisruptionBudgets: readonly {
    readonly name: string;
    readonly selectorLabels?: Readonly<Record<string, string>>;
    readonly selector: LabelSelector;
  }[];
  readonly deploymentPodLabels: readonly Readonly<Record<string, string>>[];
  readonly spec: ApplicationEksProductSpec;
}

type ApplicationEksProductApply = (input: {
  readonly entrypoint: string;
  readonly profile: string;
  readonly manifest: string;
  readonly instance: StagedApplicationInstance;
  readonly plan: ApplicationAwsDeploymentPlan;
  readonly bindings: string;
  readonly repositoryUri: string;
  readonly postgres: ApplicationAwsPlatformOutputs['services']['postgres'];
  readonly state?: ApplicationDeployStateOptions;
  readonly planOnly?: boolean;
}) => Promise<number>;

/**
 * Deterministic S3 state location for a product deployed onto a shared AWS
 * platform: prefers the platform's published `alchemyState` output when
 * present and falls back to the deterministic account-regional bucket name for
 * older published outputs documents.
 */
export function applicationAwsPlatformProductStateLocation(
  outputs: Pick<ApplicationAwsPlatformOutputs, 'platform' | 'alchemyState'>,
  spec: Pick<ApplicationEksProductSpec, 'product' | 'environment'>,
): { readonly bucket: string; readonly prefix: string } {
  if (outputs.alchemyState) {
    return {
      bucket: outputs.alchemyState.bucket,
      prefix: outputs.alchemyState.productPrefixTemplate
        .replaceAll('{product}', spec.product)
        .replaceAll('{environment}', spec.environment),
    };
  }
  const platformState = applicationAwsPlatformStateLocation({
    application: outputs.platform.name,
    accountId: outputs.platform.accountId,
    region: outputs.platform.region,
  });
  return {
    bucket: platformState.bucket,
    prefix: `products/${spec.product}/${spec.environment}`,
  };
}

/**
 * Resolves the shared S3 state configuration for a shared-platform product
 * deploy. Explicit `--state-bucket`/`--state-prefix` (or package config) wins;
 * otherwise any `--aws-profile`-scoped product deploy defaults automatically to
 * the platform's shared S3 state bucket keyed per product and environment.
 */
export function resolveApplicationEksProductDeployState(input: {
  readonly outputs: Pick<ApplicationAwsPlatformOutputs, 'platform' | 'alchemyState'>;
  readonly spec: Pick<ApplicationEksProductSpec, 'product' | 'environment'>;
  readonly state?: ApplicationDeployStateOptions;
  readonly awsProfile?: string;
  readonly breakLock?: string;
}): ApplicationDeployStateOptions | undefined {
  const awsProfile = input.state?.awsProfile ?? input.awsProfile;
  const breakLock = input.state?.breakLock ?? input.breakLock;
  if (input.state) {
    return {
      bucket: input.state.bucket,
      prefix: input.state.prefix,
      region: input.state.region ?? input.outputs.alchemyState?.region ?? input.outputs.platform.region,
      accountId: input.state.accountId ?? input.outputs.platform.accountId,
      ...(awsProfile ? { awsProfile } : {}),
      ...(breakLock ? { breakLock } : {}),
    };
  }
  if (!awsProfile) {
    if (breakLock !== undefined) {
      throw new Error('STATE_BREAK_LOCK_WITHOUT_STATE: --break-lock requires shared S3 state (--aws-profile for a platform product deploy, or --state-bucket and --state-prefix).');
    }
    return undefined;
  }
  const derived = applicationAwsPlatformProductStateLocation(input.outputs, input.spec);
  return {
    bucket: derived.bucket,
    prefix: derived.prefix,
    awsProfile,
    region: input.outputs.alchemyState?.region ?? input.outputs.platform.region,
    accountId: input.outputs.platform.accountId,
    ...(breakLock ? { breakLock } : {}),
  };
}

/** Loads platform outputs and the product profile to resolve S3 state for `archimancy state import`. */
export async function resolveApplicationEksProductStateFromFiles(input: {
  readonly module: string;
  readonly profile: string;
  readonly platformOutputs: string;
  readonly state?: ApplicationDeployStateOptions;
  readonly awsProfile?: string;
  readonly breakLock?: string;
}): Promise<ApplicationDeployStateOptions | undefined> {
  const [outputs, spec] = await Promise.all([
    readFile(input.platformOutputs, 'utf8').then(readApplicationAwsPlatformOutputs),
    loadProductSpec(input.module, input.profile),
  ]);
  return resolveApplicationEksProductDeployState({
    outputs,
    spec,
    ...(input.state ? { state: input.state } : {}),
    ...(input.awsProfile ? { awsProfile: input.awsProfile } : {}),
    ...(input.breakLock ? { breakLock: input.breakLock } : {}),
  });
}

/**
 * `archimancy deploy --profile <p>` for a product deployed onto a shared platform (package.json `archimancy.product`).
 * With `--plan-only` it reads the platform's published outputs from `--platform-outputs`, compiles the product plan
 * (namespace, External Secrets, database roles, object storage), compiles the application's own profile against the
 * plan's bindings (its routes, placement, images and each workload's database access, which the plan's role setup
 * grants) and prints them. Apply uses the same compiled application and product plan.
 */
export async function runApplicationEksProductDeploy(
  options: ApplicationEksProductDeployOptions,
  io: ApplicationDeploymentCommandIo,
  dependencies: {
    readonly compile?: ApplicationEksProductCompile;
    readonly apply?: ApplicationEksProductApply;
    readonly readText?: (path: string) => Promise<string>;
    readonly remoteState?: ApplicationAlchemyRemoteState;
    readonly createRemoteState?: (options: ApplicationAwsS3ProfileStateOptions) => ApplicationAlchemyRemoteState;
  } = {},
): Promise<number> {
  const readText = dependencies.readText ?? ((path: string) => readFile(path, 'utf8'));
  const spec = await loadProductSpec(options.module, options.profile);
  if (!options.planOnly && (!options.entrypoint || !dependencies.apply)) {
    io.stderr('PRODUCT_APPLY_SCOPE_REQUIRED: applying a product requires an application entrypoint, an explicit AWS profile and a Kubernetes context.');
    return 2;
  }
  if (options.recordPlanFixture && (!options.planOnly || !options.entrypoint || !options.instance)) {
    io.stderr('PRODUCT_PLAN_FIXTURE_SCOPE_REQUIRED: --record-plan-fixture records a plan-only deploy of the application entrypoint with an explicit --instance.');
    return 2;
  }
  if (!options.platformOutputs) {
    io.stderr('PRODUCT_PLATFORM_OUTPUTS_REQUIRED: provide the platform’s published outputs using --platform-outputs <file>.');
    return 2;
  }
  const outputs = readApplicationAwsPlatformOutputs(await readText(options.platformOutputs));
  const peers = await Promise.all((options.peerProducts ?? []).map(path => loadProductSpec(path, options.profile)));
  const stateRoot = resolve(io.cwd, '.archimancy', 'state', 'eks-products');
  const stateDigest = digestApplicationDeploymentValue({ cluster: outputs.cluster.arn, product: spec.product, environment: spec.environment });
  const stateKey = `product-${stateDigest.slice(7)}`;
  const stateFile = join(stateRoot, `${stateKey}.json`);
  const resolvedState = resolveApplicationEksProductDeployState({
    outputs,
    spec,
    ...(options.state ? { state: options.state } : {}),
    ...(options.awsProfile ? { awsProfile: options.awsProfile } : {}),
    ...(options.breakLock ? { breakLock: options.breakLock } : {}),
  });
  let remote = dependencies.remoteState;
  if (!remote && resolvedState) {
    if (!resolvedState.awsProfile) {
      throw new Error('STATE_AUTHORITY_MISSING: shared S3 product state requires --aws-profile. Nothing was changed.');
    }
    const createRemote = dependencies.createRemoteState ?? (await (async () => {
      // static-import-exception: load the S3 state adapter only when shared state and AWS authority are selected.
      const { applicationAwsS3RemoteStateForProfile } = await import('@archimancy/deployment-alchemy');
      return applicationAwsS3RemoteStateForProfile;
    })());
    remote = createRemote({
      bucket: resolvedState.bucket,
      prefix: resolvedState.prefix,
      awsProfile: resolvedState.awsProfile,
      region: resolvedState.region ?? outputs.platform.region,
      accountId: resolvedState.accountId ?? outputs.platform.accountId,
      ...(resolvedState.breakLock ? { breakLock: { owner: resolvedState.breakLock } } : {}),
      report: (line) => io.stdout(line),
    });
  }
  const run = () => compileAndDeployProduct(options, io, dependencies, outputs, spec, peers, stateKey, stateFile, resolvedState, remote);
  if (options.planOnly) return run();
  // static-import-exception: only an effects-enabled product deploy needs the existing Alchemy lease.
  const { DEFAULT_CLOUD_APPLICATION_ALCHEMY_LEASE_TTL_MS, withApplicationAlchemyDeploymentLease } = await import('@archimancy/deployment-alchemy');
  return withApplicationAlchemyDeploymentLease(
    {
      stateRoot,
      leaseTtlMs: DEFAULT_CLOUD_APPLICATION_ALCHEMY_LEASE_TTL_MS,
      ...(remote ? { leaseProvider: remote.leaseProvider } : {}),
    },
    { key: stateKey, digest: stateDigest },
    run,
  );
}

async function compileAndDeployProduct(
  options: ApplicationEksProductDeployOptions,
  io: ApplicationDeploymentCommandIo,
  dependencies: { readonly compile?: ApplicationEksProductCompile; readonly apply?: ApplicationEksProductApply },
  outputs: ApplicationAwsPlatformOutputs,
  spec: ApplicationEksProductSpec,
  peers: readonly ApplicationEksProductSpec[],
  stateKey: string,
  stateFile: string,
  resolvedState?: ApplicationDeployStateOptions,
  remote?: ApplicationAlchemyRemoteState,
): Promise<number> {
  const remoteStatePath = remote ? join(remote.storage.root, 'eks-products', `${stateKey}.json`) : undefined;
  let previous: ReturnType<typeof readApplicationEksProductMachineHistory>;
  if (remote && remoteStatePath) {
    const remoteText = await remote.storage.readText(remoteStatePath);
    if (remoteText === undefined) {
      const localHistory = await readFile(stateFile, 'utf8').then(readApplicationEksProductMachineHistory, (error: unknown) => {
        if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT') return [];
        throw error;
      });
      if (localHistory.length > 0) {
        const importHint = resolvedState
          ? `archimancy state import --state-bucket ${resolvedState.bucket} --state-prefix ${resolvedState.prefix}${resolvedState.awsProfile ? ` --aws-profile ${resolvedState.awsProfile}` : ''}${resolvedState.region ? ` --region ${resolvedState.region}` : ''}`
          : 'archimancy state import';
        throw new Error(
          `LOCAL_STATE_MIGRATION_REQUIRED: local product machine-identity history exists at ${stateFile}, `
          + `but shared remote state at ${remote.description} has no history yet. Import it first with \`${importHint}\`, then retry. Nothing was changed.`,
        );
      }
      previous = [];
    } else {
      previous = readApplicationEksProductMachineHistory(remoteText);
    }
  } else {
    previous = await readFile(stateFile, 'utf8').then(readApplicationEksProductMachineHistory, (error: unknown) => {
      if (error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT') return [];
      throw error;
    });
  }
  if (resolvedState) {
    io.stdout(`Shared Alchemy state: s3://${resolvedState.bucket}/${resolvedState.prefix}\n`);
  }
  const first = compileApplicationEksProductPlan(outputs, spec, peers, previous);
  const repositoryUri = outputs.retained.repositories.find(({ name }) => name === spec.repository)?.uri;
  if (!options.planOnly && !repositoryUri) throw new Error('PRODUCT_REGISTRY_REQUIRED: product apply requires a retained ECR repository.');
  const canRemotePreview = options.planOnly && Boolean(remote && dependencies.apply && repositoryUri);
  let application: CompiledApplication | undefined;
  let instance: StagedApplicationInstance | undefined;
  if (options.entrypoint) {
    if (spec.uses?.eventLog && first.bindings.eventLog?.kind !== spec.uses.eventLog) {
      throw new Error(`PRODUCT_PLATFORM_TENANT_NOT_PUBLISHED: no ${spec.uses.eventLog} event log tenant for ${spec.product}/${spec.environment}.`);
    }
    if (spec.uses?.actorRuntime && first.bindings.actorRuntime?.kind !== spec.uses.actorRuntime) {
      throw new Error(`PRODUCT_PLATFORM_TENANT_NOT_PUBLISHED: no ${spec.uses.actorRuntime} actor runtime tenant for ${spec.product}/${spec.environment}.`);
    }
    if (spec.uses?.workflowEngine && first.bindings.workflows?.kind !== spec.uses.workflowEngine) {
      throw new Error(`PRODUCT_PLATFORM_TENANT_NOT_PUBLISHED: no ${spec.uses.workflowEngine} workflow engine tenant for ${spec.product}/${spec.environment}.`);
    }
    if (!options.planOnly && options.skipAppBuild) {
      const projectRoot = await resolveApplicationProjectRoot(options.entrypoint);
      await assertApplicationEksProductWebBuildTargetMatches([projectRoot, io.cwd], {
        product: spec.product,
        environment: spec.environment,
        namespace: first.bindings.namespace,
      });
    }
    if (!dependencies.compile) throw new Error('PRODUCT_COMPILE_UNAVAILABLE: no application compiler is configured for the product plan.');
    const outDir = join(options.outDir, 'application');
    await dependencies.compile({
      entrypoint: options.entrypoint,
      profile: options.profile,
      outDir,
      bindings: JSON.stringify(first.bindings),
      buildTarget: {
        product: spec.product,
        environment: spec.environment,
        namespace: first.bindings.namespace,
      },
      ...(options.instance ? { installationSpecPath: options.instance } : {}),
    });
    application = await readCompiledApplication(outDir, spec);
    if (!options.planOnly || options.instance || canRemotePreview) {
      instance = await stageExplicitApplicationInstance(options.entrypoint, application.manifest, options.instance, first.bindings.namespace);
    }
  }
  const product: ApplicationEksProductPlan = application
    ? compileApplicationEksProductPlan(outputs, application.spec, peers, previous, {
        compiledPodDisruptionBudgets: application.podDisruptionBudgets,
        compiledDeploymentPodLabels: application.deploymentPodLabels,
      })
    : first;
  await mkdir(options.outDir, { recursive: true });
  await writeFile(join(options.outDir, 'product-plan.json'), `${JSON.stringify(product.plan, null, 2)}\n`);
  await writeFile(join(options.outDir, 'product-bindings.json'), `${JSON.stringify(product.bindings, null, 2)}\n`);
  io.stdout(renderApplicationEksProductPlanSummary(product, options.profile, application));
  io.stdout(`Wrote ${join(options.outDir, 'product-plan.json')} and product-bindings.json.\n`);
  if (options.recordPlanFixture && application && instance && options.entrypoint && options.platformOutputs) {
    // static-import-exception: the fixture recorder loads only when a plan fixture is requested.
    const { recordApplicationConsumerPlanFixture } = await import('./consumer-plan-fixture.js');
    await recordApplicationConsumerPlanFixture({
      out: options.recordPlanFixture, bundlePath: application.manifest, projectRoot: await resolveApplicationProjectRoot(options.entrypoint), profile: options.profile,
      instance, spec: application.spec, peers, machineHistory: previous, platformOutputs: options.platformOutputs,
    });
    io.stdout(`Recorded the consumer plan fixture at ${options.recordPlanFixture}.`);
  }
  if (options.planOnly) {
    if (canRemotePreview && application && instance && options.entrypoint && dependencies.apply && repositoryUri) {
      return dependencies.apply({
        entrypoint: options.entrypoint, profile: options.profile, manifest: application.manifest, instance,
        plan: product.plan, bindings: JSON.stringify(product.bindings), repositoryUri, postgres: outputs.services.postgres,
        ...(resolvedState ? { state: resolvedState } : {}),
        planOnly: true,
      });
    }
    io.stdout('Plan only: no cloud API was called.');
    return 0;
  }
  if (!application || !instance || !options.entrypoint || !dependencies.apply || !repositoryUri) throw new Error('PRODUCT_APPLY_NOT_PREPARED');
  // Reserve revisions before effects so interrupted applies cannot later reuse a retired credential.
  if (JSON.stringify(product.machineHistory) !== JSON.stringify(previous)) {
    const serialized = `${JSON.stringify(product.machineHistory)}\n`;
    if (remote && remoteStatePath) {
      await remote.storage.writeText(remoteStatePath, serialized);
    } else {
      const next = `${stateFile}.${randomUUID()}.tmp`;
      await writeFile(next, serialized, { mode: 0o600 });
      await rename(next, stateFile);
    }
  }
  return dependencies.apply({
    entrypoint: options.entrypoint, profile: options.profile, manifest: application.manifest, instance,
    plan: product.plan, bindings: JSON.stringify(product.bindings), repositoryUri, postgres: outputs.services.postgres,
    ...(resolvedState ? { state: resolvedState } : {}),
  });
}

async function loadProductSpec(path: string, profile: string): Promise<ApplicationEksProductSpec> {
  // static-import-exception: the project's package configuration and explicit peer paths choose these product definitions.
  const loaded: unknown = await import(pathToFileURL(path).href);
  return selectApplicationEksProductProfile(loaded && typeof loaded === 'object' ? Reflect.get(loaded, 'default') : undefined, profile);
}

async function readCompiledApplication(outDir: string, spec: ApplicationEksProductSpec): Promise<CompiledApplication> {
  const manifest = await findFile(outDir, 'typekro-composition.json');
  if (!manifest) throw new Error(`PRODUCT_COMPILE_OUTPUT_MISSING: the application's compile wrote no typekro-composition.json under ${outDir}.`);
  const folder = resolve(manifest, '..');
  // static-import-exception: the compiler loads only when the product plan includes the application's compile.
  const { readLocalWorkloadDatabaseAccess } = await import('@archimancy/compiler');
  const connections = await readLocalWorkloadDatabaseAccess(manifest, outDir, 'kubernetes');
  const plans = JSON.parse(await readFile(join(folder, 'application-implementation-plans.json'), 'utf8')) as {
    readonly plans: readonly { readonly implementations: readonly { readonly id: string; readonly configuration: unknown }[] }[];
  };
  const configuration = (id: string) => plans.plans.flatMap(({ implementations }) => implementations).find((implementation) => implementation.id === id)?.configuration;
  const bundle = JSON.parse(await readFile(manifest, 'utf8')) as { readonly spec?: { readonly migrations?: readonly { readonly digest: string }[] } };
  const migrationDigests = bundle.spec?.migrations?.map(({ digest }) => digest).sort() ?? [];
  const objects = kubernetesObjects(JSON.parse(await readFile(join(folder, 'resources.json'), 'utf8')));
  const objectWorkloads = objects.flatMap((workload) => {
    const annotation = workload.metadata?.annotations?.[applicationEksProductObjectAccessAnnotation];
    if (annotation === undefined) return [];
    const access: unknown = typeof annotation === 'string' ? JSON.parse(annotation) : undefined;
    if (!isApplicationEksProductObjectAccess(access) || workload.metadata?.namespace !== `${spec.product}-${spec.environment}`
      || workload.spec?.template?.spec?.serviceAccountName !== access.serviceAccount) {
      throw new Error('PRODUCT_OBJECT_SERVICE_ACCOUNT_REQUIRED: compiled object storage account does not match the selected workload.');
    }
    return [access];
  });
  // Each workload's connection ceiling to a product database becomes its login role's limit and counts against the
  // product's database connection budget.
  const databaseSecrets = new Set((spec.databases ?? []).map(({ id }) => `${spec.product}-db-${id}`));
  const ceilings = applicationEksProductWorkloadConnectionCeilings(objects, (name) => databaseSecrets.has(name));
  const sized = connections.map((connection) => {
    const ceiling = ceilings.get(connection.workloadName);
    return ceiling === undefined ? connection : { ...connection, connections: ceiling };
  });
  const selected = applicationEksProductWorkloadDatabases(spec, sized, configuration);
  const inboxAccounts = selected.inbox ? [...new Set(objects.flatMap((workload) => {
    const account = workload.metadata?.annotations?.['archimancy.com/eks-mail-inbox-service-account'];
    if (account === undefined) return [];
    if (typeof account !== 'string' || workload.metadata?.namespace !== `${spec.product}-${spec.environment}`
      || workload.spec?.template?.spec?.serviceAccountName !== account) {
      throw new Error('PRODUCT_MAIL_INBOX_SERVICE_ACCOUNT_REQUIRED: the compiled receiving account does not match its selected workload.');
    }
    return [account];
  }))] : [];
  if (selected.inbox && inboxAccounts.length !== 1)
    throw new Error('PRODUCT_MAIL_INBOX_WORKLOAD_UNRESOLVED: expected one compiled receiving workload account.');
  const inboxAccount = inboxAccounts[0];
  const productNamespace = `${spec.product}-${spec.environment}`;
  const podDisruptionBudgets = objects.flatMap((object) => {
    if (object.kind !== 'PodDisruptionBudget') return [];
    if (object.metadata?.namespace !== undefined && object.metadata.namespace !== productNamespace) return [];
    const selector = parseKubernetesLabelSelector(object.spec?.selector);
    if (!selector) return [];
    return [{
      name: String(object.metadata?.name ?? 'unknown'),
      ...(selector.matchLabels ? { selectorLabels: selector.matchLabels } : {}),
      selector,
    }];
  });
  const deploymentPodLabels = objects.flatMap((object) => {
    if (object.kind !== 'Deployment') return [];
    if (object.metadata?.namespace !== undefined && object.metadata.namespace !== productNamespace) return [];
    const labels = object.spec?.template?.metadata?.labels;
    if (!labels || typeof labels !== 'object' || Array.isArray(labels)) return [];
    const entries = Object.entries(labels);
    if (!entries.every(([, value]) => typeof value === 'string')) return [];
    return [Object.fromEntries(entries) as Record<string, string>];
  });
  return {
    manifest,
    spec: {
      ...selected,
      ...(selected.objects ? { objects: { ...selected.objects, workloads: objectWorkloads } } : {}),
      ...(selected.inbox && inboxAccount ? { inbox: { ...selected.inbox, workloadServiceAccount: inboxAccount } } : {}),
      ...(migrationDigests.length ? { migrationRevision: digestApplicationDeploymentValue(migrationDigests) } : {}),
    },
    routes: objects.filter(({ kind }) => kind === 'HTTPRoute').map((route) => ({
      name: String(route.metadata?.name),
      hostnames: (route.spec?.hostnames ?? []).map(String),
      parents: (route.spec?.parentRefs ?? []).map((parent: { namespace?: string; name?: string; sectionName?: string }) => `${parent.namespace}/${parent.name}#${parent.sectionName ?? ''}`),
    })),
    images: objects.filter(({ kind }) => kind === 'Deployment' || kind === 'StatefulSet' || kind === 'Job')
      .flatMap((workload) => (workload.spec?.template?.spec?.containers ?? []).map((container: { image?: string }) => ({ workload: String(workload.metadata?.name), image: String(container.image) }))),
    podDisruptionBudgets,
    deploymentPodLabels,
  };
}

// biome-ignore lint/suspicious/noExplicitAny: compiled Kubernetes objects are read as untyped JSON after kind checks.
type KubernetesObject = { readonly kind: string; readonly metadata?: {
  readonly name?: string; readonly namespace?: string; readonly annotations?: Readonly<Record<string, unknown>>;
}; readonly spec?: any };

/** Every object the compile emits, including the templates of its ResourceGraphDefinitions, once per kind and name. */
function kubernetesObjects(value: unknown): readonly KubernetesObject[] {
  const top = (Array.isArray(value) ? value : []) as readonly KubernetesObject[];
  const templates = top.flatMap((object) => object.kind === 'ResourceGraphDefinition'
    ? (object.spec?.resources ?? []).flatMap(({ template }: { readonly template?: KubernetesObject }) => (template ? [template] : []))
    : []);
  const seen = new Set<string>();
  return [...templates, ...top.filter(({ kind }) => kind !== 'ResourceGraphDefinition')].filter((object) => {
    const key = `${object.kind}/${object.metadata?.name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function findFile(root: string, name: string): Promise<string | undefined> {
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const path = join(root, entry.name);
    if (entry.isFile() && entry.name === name) return path;
    if (entry.isDirectory() && entry.name !== 'node_modules') {
      const found = await findFile(path, name);
      if (found) return found;
    }
  }
  return undefined;
}

/** What the product plan deploys, in plain lines for review. */
export function renderApplicationEksProductPlanSummary(product: ApplicationEksProductPlan, profile: string, application?: Pick<CompiledApplication, 'routes' | 'images'>): string {
  const { plan, bindings } = product;
  const lines = [
    `Product ${plan.application}, environment ${plan.environment}, profile ${profile}, on platform cluster in account ${plan.accountId}, region ${plan.region}.`,
    `Namespace ${bindings.namespace}; hostname ${bindings.hostname} on ${bindings.gateway.namespace}/${bindings.gateway.name} (${bindings.gateway.listener}).`,
    ...bindings.databases.flatMap((database) => [
      `Database ${database.id}: ${database.database} at ${database.host}:${database.port}; runtime connection ${database.connectionSecret.name} (migrations${database.workloads.length > 0 ? '' : ' and every workload'}).`,
      ...database.workloads.map((workload) => `  workload ${workload.workload}: role ${workload.role}, connection ${workload.connectionSecret.name}`),
    ]),
    ...bindings.secrets.map((secret) => `Secret ${secret.name} (${secret.keys.join(', ')}) from External Secrets.`),
    ...(bindings.machineIdentity?.grants.map(({ clientId, role }) => `Machine client ${clientId} receives role ${role}.`) ?? []),
    ...(bindings.machineIdentity?.clients.map(({ client, revision, producer, credential }) => `Machine client ${client} revision ${revision} uses ${producer} and projected Secret ${credential.name}.`) ?? []),
    ...product.machineHistory.filter(({ status }) => status === 'retired').map(({ producer, consumer, client, revision }) =>
      `Retired machine client ${producer}/${consumer}/${client} revision ${revision}.`),
    ...(bindings.objects ? [`Objects: bucket ${bindings.objects.bucket}, prefix ${bindings.objects.prefix}, through workload-scoped Pod Identity.`] : []),
    ...(bindings.eventLog ? [bindings.eventLog.kind === 'rivet'
      ? `EventLog (rivet): ${bindings.eventLog.endpoint}, namespace ${bindings.eventLog.namespace}, stream ${bindings.eventLog.stream}, pool ${bindings.eventLog.pool}, token Secret ${bindings.eventLog.tokenSecret.name}.`
      : `EventLog (jetstream): ${bindings.eventLog.server}, stream ${bindings.eventLog.stream}, subject prefix ${bindings.eventLog.subjectPrefix}, Secret ${bindings.eventLog.connectionSecret.name}.`] : []),
    ...(bindings.actorRuntime ? [`ActorRuntime (rivet): ${bindings.actorRuntime.endpoint}, namespace ${bindings.actorRuntime.namespace}, pool ${bindings.actorRuntime.pool}, token Secret ${bindings.actorRuntime.tokenSecret.name}.`] : []),
    ...(bindings.workflows ? [bindings.workflows.kind === 'rivet'
      ? `WorkflowEngine (rivet): ${bindings.workflows.endpoint}, namespace ${bindings.workflows.namespace}, pool ${bindings.workflows.pool}, token Secret ${bindings.workflows.tokenSecret.name}.`
      : `WorkflowEngine (hatchet): ${bindings.workflows.hostPort} (API ${bindings.workflows.apiUrl}), token Secret ${bindings.workflows.tokenSecret.name}.`] : []),
    ...(bindings.inbox ? [`Inbox: ${bindings.inbox.recipients.join(', ')} in ${bindings.inbox.region}, raw mail under ${bindings.inbox.prefix}.`] : []),
    `Placement: stateless workloads on spot capacity spread over zones; stateful parts on the stable nodes (${Object.entries(bindings.placement.stateful.nodeSelector).map(([key, value]) => `${key}=${value}`).join(', ')}).`,
    ...(application ? [
      ...application.routes.map((route) => `Route ${route.name}: ${route.hostnames.join(', ')} via ${route.parents.join(', ')}.`),
      ...application.images.map((image) => `Image ${image.workload}: ${image.image}`),
    ] : ['No application entrypoint: routes, images and workload database roles come from the application\'s own compile.']),
    `Plan resources: ${plan.resources.map(({ id, service, resourceType }) => `${id} (${service}/${resourceType})`).join(', ')}.`,
    '',
  ];
  return lines.join('\n');
}
