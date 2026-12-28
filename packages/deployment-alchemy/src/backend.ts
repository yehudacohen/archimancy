// typecast-file-boundary: Alchemy Output values are converted only at this backend adapter boundary.
import {
  type ApplicationArtifactDeploymentNode,
  type ApplicationAwsDeploymentPlan,
  type ApplicationAwsPlatformOutputs,
  type ApplicationClusterInfrastructureAuthorizedTransition,
  type ApplicationClusterInfrastructureDiscoveryReceipt,
  type ApplicationClusterInfrastructureDiscoveryRequest,
  type ApplicationClusterInfrastructureExpectedTransition,
  type ApplicationDeploymentGraph,
  type ApplicationDeploymentNode,
  applicationDeploymentNodeRequiresClusterInfrastructureClaim,
  digestApplicationDeploymentGraph,
  validateApplicationAwsDeploymentPlan,
  validateApplicationDeploymentGraph,
} from "@archimancy/deployment-contract";
import { fromIni } from "@aws-sdk/credential-providers";
import {
  ApplicationHarborProject,
  type ApplicationHarborProjectAttributes,
  type ApplicationHarborProjectProviderOptions,
  applicationHarborProjectProvider,
} from "@archimancy/deployment-provider-harbor";
import {
  ApplicationExternalController,
  type ApplicationExternalControllerProviderOptions,
  ApplicationGeneratedSecret,
  type ApplicationGeneratedSecretAttributes,
  type ApplicationKubernetesInfrastructureSafetyCapability,
  applicationExternalControllerProvider,
  applicationGeneratedSecretProvider,
  assertApplicationKubernetesInfrastructureSafetyCapability,
  readApplicationKubernetesResource,
  readApplicationKubernetesResourceIfPresent,
} from "@archimancy/deployment-provider-kubernetes";
import {
  ApplicationContainerArtifact,
  type ApplicationContainerArtifactAttributes,
  type ApplicationContainerArtifactProviderOptions,
  type ApplicationContainerArtifactRegistry,
  applicationContainerArtifactProvider,
} from "@archimancy/deployment-provider-oci";
import {
  type AdaptedTypeKroDeployment,
  celldFleetCrdReadiness,
  celldOperatorDeploymentReadiness,
  type TypeKroDeclarationGroup,
} from "@archimancy/deployment-typekro";
import { apply as applyAlchemyPlan } from "alchemy/Apply";
import { destroy as destroyAlchemyStack } from "alchemy/Destroy";
import * as Output from "alchemy/Output";
import * as Plan from "alchemy/Plan";
import {
  destroy as destroyAlchemyResource,
  retain as retainAlchemyResource,
} from "alchemy/RemovalPolicy";
import { evalStack, Stack } from "alchemy/Stack";
import * as Cause from 'effect/Cause';
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  type AlchemyArtifactBinding,
  KroResource,
  type KroResourceEffectHooks,
  type KubernetesEffectDecision,
  type KubernetesEffectMutation,
  materializeAlchemyResources,
} from "typekro/alchemy";
import { applicationReaggregateFailure } from './application-failure-diagnostics.js';
import { diffApplicationRevisions, type ApplicationRevisionChange } from './application-revision.js';
import {
  artifactBaseId,
  artifactNodes,
  artifactPrerequisites,
  artifactProps,
} from "./artifact-resources.js";
import { applicationAwsNativeProviders, materializeApplicationAwsNativeResources } from "./aws-native-resources.js";
import { applicationAwsCallerAccount, assertApplicationAwsMachineCredentialRevisions } from "./aws-platform-deployment.js";
import { assertApplicationAwsTypeKroCompositionsRegistered, materializeApplicationAwsTypeKroComposition } from "./aws-typekro-composition.js";
import {
  DEFAULT_CLOUD_APPLICATION_ALCHEMY_LEASE_TTL_MS,
  withDeploymentLease,
} from "./deployment-lease.js";
import { deploymentApplicationRevision, readDeploymentApplicationRevision } from './deployment-application-revision.js';
import {
  type ApplicationTeardownMode,
  declarationIsRetainedInSafeTeardown,
  isStatefulKubernetesResourceKind,
  summarizeApplicationTeardown,
} from "./teardown.js";
import { assertApplicationAlchemyDestroyCompleted } from "./destroy-state.js";
import { splitEksProductMigrations } from "./eks-product-migration-order.js";
import { orderBackendBeforeWebWorkloads } from "./eks-product-rollout-order.js";
import { bindEksProductSetupJobArtifacts } from "./eks-product-setup-jobs.js";
import { externalCelldOperatorNodes, externalCelldOperatorProps } from './external-celld-operator.js';
import {
  assertGeneratedSecretHostEnvironmentAvailable,
  generatedSecretNodes,
  generatedSecretProps,
} from "./generated-secrets.js";
import { assertExecutableGraphCoverage } from "./graph-coverage.js";
import {
  ApplicationOperationCatalogActivationIntentState,
  applicationOperationCatalogActivationIntentProvider,
  operationCatalogActivationIntentNodes,
  operationCatalogActivationIntentProps,
} from "./operation-catalog-activation-intent.js";
import {
  harborProjectNodes,
  harborProjectProps,
} from "./harbor-resources.js";
import {
  type ApplicationAlchemyStackIdentity,
  applicationAlchemyStackIdentity,
} from "./identity.js";
import {
  assertApplicationAlchemyStackIdentityAvailable,
  claimApplicationAlchemyStackIdentity,
  releaseApplicationAlchemyStackIdentity,
} from "./identity-registry.js";
import type { ApplicationAlchemyLease, ApplicationAlchemyLeaseIdentity } from "./lease.js";
import { openApplicationPostgresRetainedMigrationDatabase, reconcileApplicationPostgresRetainedMigrationDeployment } from './postgres-retained-migration-executor.js';
import {
  ApplicationOperationCatalogActivation,
  activateApplicationOperationCatalog,
  applicationOperationCatalogActivationProvider,
  operationCatalogActivationNodes,
  operationCatalogActivationProps,
} from './operation-catalog-activation.js';
import {
  ApplicationRetainedMigrationArtifactBinding,
  applicationRetainedMigrationArtifactBindingProvider,
} from './retained-migration-artifact-binding.js';
import { runApplicationAlchemyEffect } from "./runtime.js";
import type { ApplicationAlchemyRemoteState } from "./remote-state.js";
import { applicationAlchemyState, applicationAlchemyStateService } from "./state.js";
import { typeKroMaterializationComponents } from "./typekro-components.js";
import { guardProductDataDelete } from './product-data-delete-guard.js';
import { createTypeKroApplyRollback } from './typekro-apply-rollback.js';
import {
  orderedTypeKroGroups,
  type StableDiffOutputRegistry,
  trackStableDiffOutputs,
  typeKroGroupPrerequisites,
  typeKroProviderForRevision,
  withOrderingOnlyPrerequisites,
} from "./typekro-ordering.js";
import { typeKroCompositionOutputBinding } from "./typekro-output-binding.js";

export interface ApplicationAlchemyDeploymentOptions {
  readonly graph: ApplicationDeploymentGraph;
  readonly adapted: AdaptedTypeKroDeployment;
  readonly stateRoot: string;
  /**
   * State, identity claim and writer lock in a shared store, so more than one
   * host can apply this installation; `stateRoot` then holds nothing of the deployment.
   */
  readonly remoteState?: ApplicationAlchemyRemoteState;
  readonly stage?: string;
  readonly owner?: string;
  readonly leaseTtlMs?: number;
  /** @internal Operation-wide lease supplied by deployment migration. */
  readonly lease?: ApplicationAlchemyLease;
  readonly profile?: string;
  readonly adopt?: boolean;
  readonly dev?: boolean;
  readonly artifactRegistry?: ApplicationContainerArtifactRegistry;
  /** Infrastructure owned by this installation on an existing shared EKS platform. */
  readonly eksProduct?: {
    readonly plan: ApplicationAwsDeploymentPlan;
    readonly awsProfile: string;
    readonly postgres: Pick<ApplicationAwsPlatformOutputs['services']['postgres'], 'namespace' | 'service' | 'port' | 'caCertificate'>;
  };
  readonly artifactProvider?: ApplicationContainerArtifactProviderOptions;
  readonly harborProvider?: ApplicationHarborProjectProviderOptions;
  /** @internal Read-only Kubernetes observation substitution for source regressions. */
  readonly externalControllerRead?: ApplicationExternalControllerProviderOptions['readResource'];
  /** Selected operation-host Kubernetes connection, shared with TypeKro and infrastructure safety. */
  readonly externalControllerKubeConfig?: ApplicationExternalControllerProviderOptions['kubeConfig'];
  /** Nominal operation-host capability used to fence Kubernetes effects. */
  readonly infrastructureSafety?: ApplicationKubernetesInfrastructureSafetyCapability;
  /** @internal TypeKro cleanup invoked only after the backend's destroy gate. */
  readonly beforeDestroy?: (
    authorizeEffect: (expectation?: InfrastructureEffectExpectation) => Promise<ApplicationClusterInfrastructureAuthorizedTransition | undefined>,
    mode: ApplicationTeardownMode,
  ) => Promise<void>;
}

export interface InfrastructureEffectExpectation {
  readonly nodeId: string;
  readonly transition: ApplicationClusterInfrastructureExpectedTransition;
}

export interface ApplicationAlchemyPlanChange {
  readonly id: string;
  readonly type: string;
  readonly action: "create" | "update" | "replace" | "noop" | "delete";
}

export interface ApplicationAlchemyPlanResult {
  readonly stack: ApplicationAlchemyStackIdentity;
  readonly stage: string;
  readonly changes: readonly ApplicationAlchemyPlanChange[];
  /** Desired node delta since the last completed apply, when recorded. */
  readonly revisionChanges?: readonly ApplicationRevisionChange[];
  readonly declarationCount: number;
  readonly deploymentEvidenceDigest: string;
  readonly planIdentityDigest: string;
}

export interface ApplicationAlchemyApplyResult {
  readonly stack: ApplicationAlchemyStackIdentity;
  readonly stage: string;
  readonly declarationCount: number;
  readonly deploymentEvidenceDigest: string;
  readonly planIdentityDigest: string;
  readonly artifacts: readonly ApplicationContainerArtifactAttributes[];
  readonly revisionChanges?: readonly ApplicationRevisionChange[];
  /**
   * Alchemy transaction completion is intentionally distinct from live
   * Kubernetes/Application readiness.
   */
  readonly transaction: "applied";
}

export interface ApplicationAlchemyDestroyOptions {
  readonly mode?: ApplicationTeardownMode;
}

export interface ApplicationAlchemyDestroyResult {
  readonly stack: ApplicationAlchemyStackIdentity;
  readonly stage: string;
  readonly mode: ApplicationTeardownMode;
  readonly preserved: readonly string[];
  readonly transaction: "destroyed";
}

export interface ApplicationAlchemyDeployment {
  readonly stack: ApplicationAlchemyStackIdentity;
  readonly stage: string;
  plan(): Promise<ApplicationAlchemyPlanResult>;
  apply(): Promise<ApplicationAlchemyApplyResult>;
  destroy(options?: ApplicationAlchemyDestroyOptions): Promise<ApplicationAlchemyDestroyResult>;
}

export function createApplicationAlchemyDeployment(
  options: ApplicationAlchemyDeploymentOptions,
): ApplicationAlchemyDeployment {
  const validation = validateApplicationDeploymentGraph(options.graph);
  if (!validation.valid) {
    throw new Error(`Cannot create an Alchemy deployment from an unsafe ApplicationDeploymentGraph:\n${validation.diagnostics
      .filter(({ severity }) => severity === 'error')
      .map(({ code, message }) => `- [${code}] ${message}`)
      .join('\n')}`);
  }
  if (options.eksProduct) {
    const { plan, awsProfile } = options.eksProduct;
    const cluster = plan.resources.filter(resource => resource.service === 'eks' && resource.resourceType === 'cluster-reference');
    if (!awsProfile.trim() || !plan.accountId || cluster.length !== 1 || cluster[0]?.lifecycle.ownership !== 'external'
      || plan.application !== options.graph.metadata.identity.application || options.graph.metadata.strategy !== 'direct') {
      throw new Error('PRODUCT_DEPLOYMENT_SCOPE_INVALID: the product plan must name the selected application and its external EKS cluster.');
    }
    const invalid = validateApplicationAwsDeploymentPlan(plan).find(diagnostic => diagnostic.severity === 'error');
    if (invalid) throw new Error(`${invalid.code}: ${invalid.message}`);
    assertApplicationAwsTypeKroCompositionsRegistered(plan);
  }
  const productAuthority = options.eksProduct && {
    accountId: options.eksProduct.plan.accountId ?? '',
    region: options.eksProduct.plan.region,
    environment: process.env,
    credentials: fromIni({ profile: options.eksProduct.awsProfile }),
  };
  const verifyProductAuthority = async () => {
    if (!productAuthority || !options.eksProduct) return;
    if (await applicationAwsCallerAccount(productAuthority) !== productAuthority.accountId) {
      throw new Error('PRODUCT_AWS_ACCOUNT_MISMATCH: the selected AWS profile is in a different account from the published platform.');
    }
    await assertApplicationAwsMachineCredentialRevisions(productAuthority, options.eksProduct.plan);
  };
  assertExecutableGraphCoverage(options.graph);
  assertInfrastructureReceiptCoverage(options);
  if (
    options.graph.metadata.identity.application !==
    options.adapted.root.semanticPlan.composition
  ) {
    throw new Error(
      `Alchemy deployment graph application ${options.graph.metadata.identity.application} does not match TypeKro composition ${options.adapted.root.semanticPlan.composition}.`,
    );
  }
  const stack = applicationAlchemyStackIdentity(
    options.graph.metadata.identity,
    options.graph.metadata.strategy,
  );
  const stage = safeStage(options.stage ?? "installation");
  const planIdentityDigest = digestApplicationDeploymentGraph(options.graph);
  const stateLocation = options.remoteState?.storage ?? options.stateRoot;
  const state = applicationAlchemyState({ root: stateLocation });
  const stateService = applicationAlchemyStateService({ root: stateLocation });
  const leaseOptions = options.remoteState
    ? {
        ...options,
        leaseProvider: options.remoteState.leaseProvider,
        leaseTtlMs: options.leaseTtlMs ?? DEFAULT_CLOUD_APPLICATION_ALCHEMY_LEASE_TTL_MS,
      }
    : options;
  // A preview of state in a shared store takes no lock: it writes nothing, and must work while another host applies.
  const withPlanLease = <T>(operation: (lease: ApplicationAlchemyLease<ApplicationAlchemyLeaseIdentity>) => Promise<T>): Promise<T> =>
    options.remoteState
      ? operation({ identity: stack, owner: "plan-only", token: "plan-only", acquiredAt: new Date().toISOString(), heartbeat: async () => undefined, release: async () => undefined })
      : withDeploymentLease(leaseOptions, stack, operation);
  const revision = deploymentApplicationRevision(options.graph);
  const readAppliedOutput = () => Effect.runPromise(stateService.getOutput({ stack: stack.key, stage }));
  const revisionChanges = (output: unknown) => {
    const previous = readDeploymentApplicationRevision(output);
    return previous ? { revisionChanges: diffApplicationRevisions(previous, revision.nodes) } : {};
  };
  const runtime = {
    state,
    ...(options.profile ? { profile: options.profile } : {}),
    ...(options.adopt !== undefined ? { adopt: options.adopt } : {}),
    ...(options.dev !== undefined ? { dev: options.dev } : {}),
  };
  const artifacts = artifactNodes(options.graph);
  const retainedMigrationArtifacts = artifacts.filter(isRetainedPostgresMigrationArtifact);
  const containerArtifacts = artifacts.filter(artifact => !isRetainedPostgresMigrationArtifact(artifact));
  if (retainedMigrationArtifacts.length > 0 && !options.externalControllerKubeConfig) {
    throw new Error('Retained PostgreSQL migration execution requires the selected operation-host Kubernetes connection.');
  }
  const harborProjects = harborProjectNodes(options.graph);
  const generatedSecrets = generatedSecretNodes(options.graph);
  const activationIntents = operationCatalogActivationIntentNodes(options.graph);
  const catalogActivations = operationCatalogActivationNodes(options.graph);
  if (catalogActivations.length > 0 && !options.externalControllerKubeConfig) {
    throw new Error('Operation catalog activation requires the selected operation-host Kubernetes connection.');
  }
  const externalCelldOperators = externalCelldOperatorNodes(options.graph);
  if (externalCelldOperators.length > 0
    && !options.externalControllerKubeConfig && !options.externalControllerRead) {
    throw new Error('External Celld operator observation requires the selected operation-host Kubernetes connection.');
  }
  const infrastructureReceipts = new Map(
    options.adapted.infrastructureReceipts.map((receipt) => [receipt.nodeId, receipt]),
  );
  const receiptLock = createInfrastructureReceiptLock();
  const verifyInfrastructure = (expectation?: InfrastructureEffectExpectation) =>
    receiptLock.run(() => verifyInfrastructureReceipts(options, infrastructureReceipts, expectation));
  const safetyEffect = () => Effect.tryPromise({
    try: () => verifyInfrastructure(),
    catch: (cause) => cause instanceof Error ? cause : new Error('Kubernetes infrastructure safety verification failed.'),
  });
  if (containerArtifacts.length > 0 && !options.artifactRegistry) {
    throw new Error(
      `Application deployment contains ${containerArtifacts.length} container artifact node(s), but no artifactRegistry was configured.`,
    );
  }
  const declarationInfrastructure = infrastructureDeclarationExpectations(options.adapted);
  const kubeConfig = options.externalControllerKubeConfig;
  const liveRead = kubeConfig
    ? (resource: Parameters<typeof readApplicationKubernetesResourceIfPresent>[1]) =>
      readApplicationKubernetesResourceIfPresent(kubeConfig, resource, AbortSignal.timeout(30_000), 30_000)
    : undefined;
  const nodesById = new Map(options.graph.nodes.map((node) => [node.id, node]));
  const declarationOwners = new Map([options.adapted.root, ...options.adapted.direct].flatMap(group =>
    group.declarations.map(({ id }) => [id, group.deploymentNodeId] as const)));
  const stackEffect = (
    operation: 'plan' | 'apply' | 'destroy',
    lease: ApplicationAlchemyLease<ApplicationAlchemyLeaseIdentity>,
    changes?: readonly ApplicationRevisionChange[],
    rollback?: ReturnType<typeof createTypeKroApplyRollback>,
    teardownMode: ApplicationTeardownMode = 'safe',
  ) => {
    const kroHooks = {
      guardsResource: (id: string) => declarationInfrastructure.has(id),
      observesResource: () => true,
      beforeKubernetesEffect: async (props: KroEffectProps, mutation: KubernetesEffectMutation, context?: { readonly id: string }) => {
        if (options.eksProduct) {
          const skipped = await guardProductDataDelete(mutation, liveRead);
          if (skipped) return skipped;
        }
        if (
          operation === 'destroy' &&
          teardownMode === 'safe' &&
          mutation.method === 'delete' &&
          isStatefulKubernetesResourceKind(mutation.resource.kind)
        ) {
          throw new Error(
            `SAFE_TEARDOWN_STATEFUL_DELETE_REFUSED: cannot delete stateful resource ${mutation.resource.kind}/${mutation.resource.metadata?.name ?? '<unnamed>'} in --mode safe.`,
          );
        }
        const authorized = await authorizeInfrastructureMutation(
          declarationInfrastructure, receiptLock, lease, operation, context?.id, props, mutation,
          (expectation) => verifyInfrastructureReceipts(options, infrastructureReceipts, expectation),
          liveRead,
        );
        return authorized ?? rollback?.beforeEffect(context?.id, mutation);
      },
    };
    const eksProduct = options.eksProduct;
    const changed = changes && new Set(changes.map(change => change.id));
    const stableDiffOutputs: StableDiffOutputRegistry = new Map();
    const providers = Layer.mergeAll(
      typeKroProviderForRevision(kroHooks, changed && (id => {
        const owner = declarationOwners.get(id);
        return owner !== undefined && !changed.has(owner);
      }), liveRead, stableDiffOutputs),
      trackStableDiffOutputs(
        ApplicationContainerArtifact,
        applicationContainerArtifactProvider(options.artifactProvider),
        stableDiffOutputs,
      ),
      trackStableDiffOutputs(
        ApplicationGeneratedSecret,
        applicationGeneratedSecretProvider(),
        stableDiffOutputs,
      ),
      trackStableDiffOutputs(
        ApplicationOperationCatalogActivationIntentState,
        applicationOperationCatalogActivationIntentProvider(),
        stableDiffOutputs,
      ),
      trackStableDiffOutputs(
        ApplicationRetainedMigrationArtifactBinding,
        applicationRetainedMigrationArtifactBindingProvider({
          reconcile: async (deploymentNodeId) => {
            const artifact = retainedMigrationArtifacts.find(candidate => candidate.id === deploymentNodeId);
            if (!artifact || !options.externalControllerKubeConfig) {
              throw new Error(`Retained PostgreSQL migration artifact ${deploymentNodeId} has no selected executor binding.`);
            }
            return reconcileApplicationPostgresRetainedMigrationDeployment({
              artifact,
              kubeConfig: options.externalControllerKubeConfig,
              lease,
              ...(eksProduct ? { privateService: eksProduct.postgres } : {}),
            });
          },
        }),
        stableDiffOutputs,
      ),
      trackStableDiffOutputs(
        ApplicationOperationCatalogActivation,
        applicationOperationCatalogActivationProvider({
          activate: async (props) => {
            const node = catalogActivations[0];
            const kubeConfig = options.externalControllerKubeConfig;
            if (!node || catalogActivations.length !== 1 || !kubeConfig) {
              throw new Error('Operation catalog activation has no single selected deployment node and connection.');
            }
            return activateApplicationOperationCatalog({
              node,
              props,
              openDatabase: async (databaseArtifactId) => {
                const artifact = retainedMigrationArtifacts.find(candidate => candidate.id === databaseArtifactId);
                if (!artifact) throw new Error(`Operation catalog activation database ${databaseArtifactId} has no retained migration.`);
                return openApplicationPostgresRetainedMigrationDatabase({
                  artifact, kubeConfig, connections: 4,
                  ...(eksProduct ? { privateService: eksProduct.postgres } : {}),
                });
              },
              assertLeaseCurrent: async () => {
                if (!lease.assertCurrent) throw new Error('Operation catalog activation requires the current deployment lease.');
                await lease.assertCurrent();
              },
            });
          },
        }),
        stableDiffOutputs,
      ),
      applicationExternalControllerProvider({
        crdReadiness: celldFleetCrdReadiness,
        controllerReadiness: celldOperatorDeploymentReadiness,
        ...(options.externalControllerKubeConfig ? { kubeConfig: options.externalControllerKubeConfig } : {}),
        ...(options.externalControllerRead ? { readResource: options.externalControllerRead } : {}),
      }),
      applicationHarborProjectProvider(
        options.harborProvider ?? {
          resolveCredential: async (reference) => {
            throw new Error(
              `Harbor credential ${reference.namespace}/${reference.name} has no runtime resolver.`,
            );
          },
        },
      ),
      ...(productAuthority ? [applicationAwsNativeProviders(productAuthority) as never] : []),
    );
    return Stack(
      stack.key,
      // typecast: TypeKro's materializer currently exposes an
      // typecast: kroProvider closes TypeKro's currently unknown Effect requirement.
      { providers, state } as never,
      // typecast: Stack's pinned Effect environment is closed by the providers above.
      Effect.gen(function* () {
        yield* safetyEffect();
        const grants = eksProduct?.plan.resources.find(({ id }) => id === 'product.database-grants');
        const setupJobs = eksProduct?.plan.resources.find(({ id }) => id === 'product.setup-jobs');
        const foundation = eksProduct ? yield* materializeApplicationAwsNativeResources(eksProduct.plan, {
          awsProfile: eksProduct.awsProfile,
          ...(grants || setupJobs ? { deferResourceIds: new Set([grants?.id, setupJobs?.id].filter((id): id is string => id !== undefined)) } : {}),
        }) : undefined;
        const foundationHandles = Object.values(Output.upstreamAny(foundation?.resources ?? {}));
        const guardedKroResource = ((id: string, props: unknown) =>
          Effect.flatMap(safetyEffect(), () => {
            const ownerNodeId = declarationOwners.get(id);
            const ownerNode = ownerNodeId ? nodesById.get(ownerNodeId) : undefined;
            const resource = KroResource(id, props as never);
            const rawResource = portableRecord(portableRecord(props)?.resource);
            const kind = typeof rawResource?.kind === 'string' ? rawResource.kind : undefined;
            if (
              operation === 'destroy' &&
              teardownMode === 'safe' &&
              declarationIsRetainedInSafeTeardown(
                { props: { ...(kind ? { resource: { kind } } : {}) } },
                ownerNode,
              )
            ) {
              return resource.pipe(retainAlchemyResource());
            }
            return resource;
          })) as typeof KroResource;
        const bindings: Record<string, AlchemyArtifactBinding> = {};
        const artifactOutputs: ApplicationContainerArtifactAttributes[] = [];
        const artifactResources = new Map<
          string,
          ApplicationContainerArtifactAttributes
        >();
        const harborOutputs = new Map<
          string,
          ApplicationHarborProjectAttributes
        >();
        const namespaceDeclarationIds = new Set(
          options.adapted.direct
            .filter((group) => {
              const node = options.graph.nodes.find(
                (candidate) => candidate.id === group.deploymentNodeId,
              );
              return (
                node?.kind === "kubernetesDirect" &&
                node.infrastructure?.class === "namespace"
              );
            })
            .flatMap((group) =>
              group.declarations.map((declaration) => declaration.id),
            ),
        );
        const namespaceDeclarations = options.adapted.declarations.filter(
          (declaration) => namespaceDeclarationIds.has(declaration.id),
        );
        let namespaceResources: Record<string, unknown> = {};
        if (eksProduct) {
          const declaredNamespace = portableRecord(eksProduct.plan.resources.find(resource => resource.id === 'product.tenant')?.configuration.spec)?.namespace;
          if (namespaceDeclarations.some(({ props }) => props.resource.metadata?.name !== declaredNamespace)) {
            throw new Error('PRODUCT_NAMESPACE_MISMATCH: the compiled application declares a namespace outside the product plan.');
          }
        }
        if (!foundation && namespaceDeclarations.length > 0) {
          yield* safetyEffect();
          namespaceResources = yield* materializeAlchemyResources(
            guardedKroResource,
            namespaceDeclarations,
            { artifacts: bindings },
          );
        }
        const namespaceHandles = [...Object.values(namespaceResources), ...foundationHandles];
        const groupResources = new Map<string, readonly unknown[]>();
        for (const group of options.adapted.direct) {
          if (
            group.declarations.some((declaration) =>
              namespaceDeclarationIds.has(declaration.id),
            )
          ) {
            groupResources.set(
              group.deploymentNodeId,
              group.declarations
                .map((declaration) => namespaceResources[declaration.id])
                .filter((resource) => resource !== undefined),
            );
          }
        }
        const generatedSecretOutputs = new Map<
          string,
          ApplicationGeneratedSecretAttributes
        >();
        for (const secret of generatedSecrets) {
          yield* safetyEffect();
          const props = generatedSecretProps(
            secret,
            options.graph,
            namespaceHandles,
          );
          const declaration = ApplicationGeneratedSecret(secret.id, props);
          const resource = yield* (
            operation === 'destroy' && teardownMode === 'safe'
              ? retainAlchemyResource()(declaration)
              : props.deletionPolicy === "delete"
                ? destroyAlchemyResource()(declaration)
                : retainAlchemyResource()(declaration)
          );
          bindings[secret.id] = {
            resource,
            outputs: {
              name: resource.name,
              namespace: resource.namespace,
            },
          };
          generatedSecretOutputs.set(
            secret.id,
            resource as unknown as ApplicationGeneratedSecretAttributes,
          );
        }
        for (const node of activationIntents) {
          const declaration = ApplicationOperationCatalogActivationIntentState(
            node.id,
            operationCatalogActivationIntentProps(node),
          );
          const resource = yield* destroyAlchemyResource()(declaration);
          bindings[node.id] = { resource, outputs: { sequence: resource.sequence } };
        }
        for (const node of externalCelldOperators) {
          yield* safetyEffect();
          const declaration = ApplicationExternalController(node.id, externalCelldOperatorProps(node));
          const resource = yield* retainAlchemyResource()(declaration);
          bindings[node.id] = { resource, outputs: { ready: resource.ready } };
        }
        const kubernetes: Record<string, unknown> = {
          ...namespaceResources,
        };
        const orderedGroups = orderedTypeKroGroups(options.graph, options.adapted);
        const groupIds = new Set(orderedGroups.map((group) => group.deploymentNodeId));
        const requiredBeforeHarbor = new Set<string>();
        const visitHarborPrerequisites = (nodeId: string): void => {
          for (const prerequisite of typeKroGroupPrerequisites(options.graph, nodeId)) {
            if (!groupIds.has(prerequisite) || requiredBeforeHarbor.has(prerequisite)) continue;
            requiredBeforeHarbor.add(prerequisite);
            visitHarborPrerequisites(prerequisite);
          }
        };
        for (const project of harborProjects) visitHarborPrerequisites(project.id);
        const materializeGroup = (group: TypeKroDeclarationGroup) => Effect.gen(function* () {
          if (groupResources.has(group.deploymentNodeId)) return;
          const prerequisiteHandles = typeKroGroupPrerequisites(
            options.graph,
            group.deploymentNodeId,
          ).flatMap((nodeId) => {
            const groupHandles = groupResources.get(nodeId);
            if (groupHandles) return groupHandles;
            const binding = bindings[nodeId];
            return binding ? [binding.resource] : [];
          });
          const resources: Record<string, unknown> = {};
          const materializeDeclarations = (declarations: TypeKroDeclarationGroup['declarations'], prerequisites: readonly unknown[]) => Effect.gen(function* () {
            for (const component of typeKroMaterializationComponents(declarations)) {
              yield* safetyEffect();
              const componentPrerequisites = [
                ...prerequisites,
                ...component.orderingOnlyDeclarationIds.map((id) => {
                  const resource = resources[id];
                  if (!resource) {
                    throw new Error(`TypeKro ordering-only dependency ${id} was not materialized before its consumer component.`);
                  }
                  return resource;
                }),
              ];
              const componentResources = yield* materializeAlchemyResources(
                guardedKroResource,
                withOrderingOnlyPrerequisites(component.declarations, componentPrerequisites),
                { artifacts: bindings },
              );
              Object.assign(resources, componentResources);
            }
          });
          const prerequisites = [...foundationHandles, ...prerequisiteHandles];
          if (foundation && grants && group.deploymentNodeId === 'kubernetes.application') {
            const { migrations, workloads } = splitEksProductMigrations(group.declarations);
            yield* materializeDeclarations(migrations, prerequisites);
            const migrationHandles = [...Object.values(resources), ...retainedMigrationArtifacts.flatMap(({ id }) => bindings[id] ? [bindings[id].resource] : [])];
            if (migrationHandles.length === 0) throw new Error('PRODUCT_MIGRATION_ORDER_UNSUPPORTED: database grants require an admitted migration.');
            const grantResources = yield* materializeApplicationAwsTypeKroComposition(grants, foundation.resources, {}, true, migrationHandles);
            const grantHandles = Object.values(Output.upstreamAny(grantResources));
            yield* materializeDeclarations(
              orderBackendBeforeWebWorkloads(workloads),
              [...prerequisites, ...grantHandles],
            );
            Object.assign(kubernetes, grantResources);
          } else {
            yield* materializeDeclarations(
              group.deploymentNodeId === 'kubernetes.application'
                ? orderBackendBeforeWebWorkloads(group.declarations)
                : group.declarations,
              prerequisites,
            );
          }
          Object.assign(kubernetes, resources);
          groupResources.set(group.deploymentNodeId, Object.values(resources));
          const outputBinding = typeKroCompositionOutputBinding(
            options.graph,
            group,
            resources,
            bindings,
          );
          if (outputBinding) bindings[group.deploymentNodeId] = outputBinding;
        });
        const requiredBeforeRetainedMigrations = new Set<string>();
        const visitRetainedMigrationPrerequisites = (nodeId: string): void => {
          for (const prerequisite of typeKroGroupPrerequisites(options.graph, nodeId)) {
            if (!groupIds.has(prerequisite) || requiredBeforeRetainedMigrations.has(prerequisite)) continue;
            requiredBeforeRetainedMigrations.add(prerequisite);
            visitRetainedMigrationPrerequisites(prerequisite);
          }
        };
        for (const artifact of retainedMigrationArtifacts) visitRetainedMigrationPrerequisites(artifact.id);
        for (const group of orderedGroups) {
          if (requiredBeforeRetainedMigrations.has(group.deploymentNodeId)) yield* materializeGroup(group);
        }
        for (const artifact of retainedMigrationArtifacts) {
          const digest = requiredRetainedMigrationArtifactString(
            artifact.spec.postgresMigrationDigest,
            artifact.id,
            'postgresMigrationDigest',
          );
          const immutableReference = requiredRetainedMigrationArtifactString(
            artifact.spec.sourceDescriptor.logicalReference,
            artifact.id,
            'sourceDescriptor.logicalReference',
          );
          const prerequisites = typeKroGroupPrerequisites(options.graph, artifact.id).flatMap((nodeId) => {
            const groupHandles = groupResources.get(nodeId);
            if (groupHandles) return groupHandles;
            const binding = bindings[nodeId];
            return binding ? [binding.resource] : [];
          });
          const resource = yield* retainAlchemyResource()(
            ApplicationRetainedMigrationArtifactBinding(artifact.id, {
              deploymentNodeId: artifact.id,
              digest,
              immutableReference,
              prerequisites: [...foundationHandles, ...prerequisites],
            }),
          );
          bindings[artifact.id] = { resource, outputs: {
            immutableReference: resource.immutableReference,
            digest: resource.digest,
          } };
        }
        for (const node of catalogActivations) {
          const intent = activationIntents[0];
          const intentBinding = intent ? bindings[intent.id] : undefined;
          if (!intent || activationIntents.length !== 1 || !intentBinding) {
            throw new Error('Operation catalog activation requires the deploy activation intent.');
          }
          const props = operationCatalogActivationProps(
            node,
            // typecast: Alchemy resolves the intent Output before the provider receives its string.
            intentBinding.outputs.sequence as unknown as string,
            [],
          );
          const resource = yield* retainAlchemyResource()(ApplicationOperationCatalogActivation(node.id, {
            ...props,
            prerequisites: props.databases.map(database => {
              const migration = bindings[database];
              if (!migration || !retainedMigrationArtifacts.some(artifact => artifact.id === database)) {
                throw new Error(`Operation catalog activation database ${database} has no retained migration in this deploy.`);
              }
              return migration.resource;
            }),
          }));
          bindings[node.id] = { resource, outputs: { sequence: resource.sequence } };
        }
        for (const group of orderedGroups) {
          if (requiredBeforeHarbor.has(group.deploymentNodeId)) yield* materializeGroup(group);
        }
        for (const project of harborProjects) {
          yield* safetyEffect();
          const prerequisiteHandles = typeKroGroupPrerequisites(options.graph, project.id)
            .flatMap((nodeId) => {
              const handles = groupResources.get(nodeId);
              if (handles?.length) return handles;
              const binding = bindings[nodeId];
              if (binding) return [binding.resource];
              const prerequisite = options.graph.nodes.find((node) => node.id === nodeId);
              if (prerequisite?.provider.interface === "HarborInstallation"
                && prerequisite.lifecycle.ownership !== "external") {
                throw new Error(
                  `Harbor project ${project.id} requires its owned installation ${nodeId} to materialize before the project.`,
                );
              }
              return [];
            });
          const props = harborProjectProps(
            project,
            options.graph,
            options.artifactRegistry,
            [...namespaceHandles, ...prerequisiteHandles],
          );
          const declaration = ApplicationHarborProject(
            project.id,
            props,
          );
          const resource = yield* (
            operation === 'destroy' && teardownMode === 'safe'
              ? retainAlchemyResource()(declaration)
              : props.deletionPolicy === "delete"
                ? destroyAlchemyResource()(declaration)
                : retainAlchemyResource()(declaration)
          );
          // typecast: Alchemy resolves resource Outputs before returning from
          // typecast: deploy; the map is used only to create dependency inputs.
          harborOutputs.set(
            project.id,
            resource as unknown as ApplicationHarborProjectAttributes,
          );
        }
        for (const artifact of containerArtifacts) {
          yield* safetyEffect();
          const baseArtifactId = artifactBaseId(artifact);
          const baseArtifact = baseArtifactId
            ? artifactResources.get(baseArtifactId)
            : undefined;
          if (baseArtifactId && !baseArtifact) {
            throw new Error(
              `Artifact ${artifact.id} requires base artifact ${baseArtifactId}, but it has not been materialized.`,
            );
          }
          const publishedBaseImage = baseArtifact
            ? compatiblePublishedBuildReference(baseArtifact)
            : undefined;
          const resource = yield* ApplicationContainerArtifact(
            artifact.id,
            {
              ...artifactProps(
                artifact,
                options.artifactRegistry,
                // typecast: artifactProps creates the provider's resolved
                // typecast: props shape; Alchemy evaluates this Output before
                // typecast: the provider receives its string build argument.
                publishedBaseImage as unknown as string | undefined,
              ),
              prerequisites: artifactPrerequisites(
                options.graph,
                artifact.id,
                harborOutputs,
                artifactResources,
              ),
            },
          );
          artifactResources.set(
            artifact.id,
            resource as unknown as ApplicationContainerArtifactAttributes,
          );
          bindings[artifact.id] = {
            resource,
            outputs: {
              immutableReference: resource.immutableReference,
              taggedReference: resource.taggedReference,
              digest: resource.digest,
            },
          };
          // typecast: inside a Stack, Alchemy represents resource attributes as
          // typecast: Outputs; deployAlchemyStack resolves them before returning.
          artifactOutputs.push(
            resource as unknown as ApplicationContainerArtifactAttributes,
          );
        }
        for (const group of orderedGroups) yield* materializeGroup(group);
        if (foundation && setupJobs) {
          // Once per deploy, after every workload has rolled out: the Jobs wait for all of the product's objects.
          const setupResources = yield* materializeApplicationAwsTypeKroComposition(
            bindEksProductSetupJobArtifacts(setupJobs, artifacts),
            // typecast: a built artifact's resource handle carries its outputs as properties, which the composition reads by name.
            { ...foundation.resources, ...Object.fromEntries(artifacts.flatMap(({ id }) => bindings[id] ? [[id, bindings[id].resource]] : [])) } as never,
            {}, true, Object.values(Output.upstreamAny(kubernetes)),
          );
          Object.assign(kubernetes, setupResources);
        }
        return {
          artifacts: artifactOutputs,
          revision,
          generatedSecrets: [...generatedSecretOutputs.values()],
          namespaces: namespaceResources,
          kubernetes,
        };
      }) as never,
    );
  };
  return {
    stack,
    stage,
    plan: () =>
      withPlanLease(async (lease) => {
        await verifyProductAuthority();
        await verifyInfrastructure();
        await assertApplicationAlchemyStackIdentityAvailable(stateLocation, stack);
        const revisionDelta = revisionChanges(await readAppliedOutput());
        // typecast: evalStack's generic output is erased by the
        // typecast: the pinned runtime erases evalStack output; this callback returns Plan.Plan.
        const plan = (await runApplicationAlchemyEffect(
          evalStack(
            stackEffect('plan', lease, revisionDelta.revisionChanges),
            (compiled) => Plan.make(compiled),
            {
              stage,
              ...(options.dev !== undefined ? { dev: options.dev } : {}),
            },
          ),
          runtime,
        )) as Plan.Plan;
        return {
          stack,
          stage,
          changes: summarizePlan(plan),
          ...revisionDelta,
          declarationCount: options.adapted.declarationCount,
          deploymentEvidenceDigest: options.adapted.evidenceDigest,
          planIdentityDigest,
        };
      }),
    apply: () =>
      withDeploymentLease(leaseOptions, stack, async (lease) => {
        await verifyProductAuthority();
        await verifyInfrastructure();
        assertGeneratedSecretHostEnvironmentAvailable(generatedSecrets);
        await claimApplicationAlchemyStackIdentity(stateLocation, stack);
        const previous = await readAppliedOutput();
        const revisionDelta = revisionChanges(previous);
        const config = options.externalControllerKubeConfig;
        const migrationChanged = revisionDelta.revisionChanges?.some(({ id }) =>
          retainedMigrationArtifacts.some(artifact => artifact.id === id)
          || artifacts.some(artifact => artifact.id === id && artifact.spec.artifactType === 'migration'));
        const byId = new Map(options.graph.nodes.map(node => [node.id, node]));
        const rollback = config && revisionDelta.revisionChanges && !migrationChanged ? createTypeKroApplyRollback({
          previousOutput: previous,
          owns: id => {
            const owner = declarationOwners.get(id);
            return owner !== undefined && !declarationInfrastructure.has(id) && byId.get(owner)?.lifecycle.ownership === 'application';
          },
          assertCurrent: () => lease.assertCurrent?.() ?? lease.heartbeat(),
          read: resource => readApplicationKubernetesResource(config, resource, AbortSignal.timeout(30_000), 30_000),
        }) : undefined;
        const output = (await runApplicationAlchemyEffect(
          evalStack(stackEffect('apply', lease, revisionDelta.revisionChanges, rollback), compiled => Effect.gen(function* () {
            const plan = yield* Plan.make(compiled);
            rollback?.capture(plan);
            return yield* applyAlchemyPlan(plan).pipe(Effect.catchCause(cause => {
              if (!rollback || Cause.hasInterrupts(cause)) return Effect.failCause(cause);
              const original = Cause.squash(cause);
              const restore = Effect.gen(function* () {
                const inverse = yield* Effect.tryPromise({
                  try: () => rollback.inverse(async fqn => {
                    const row = await Effect.runPromise(stateService.get({ stack: stack.key, stage, fqn }));
                    return row?.kind === 'action' ? undefined : row;
                  }),
                  catch: failure => failure,
                });
                if (!inverse) return false;
                yield* Effect.tryPromise(() => verifyInfrastructure());
                yield* applyAlchemyPlan(inverse);
                return true;
              });
              return restore.pipe(
                Effect.catchCause(failure => Effect.fail(applicationReaggregateFailure([original, Cause.squash(failure)],
                  [], 'Kubernetes apply and scoped workload rollback failed.'))),
                Effect.flatMap(restored => restored
                  ? Effect.fail(new Error('KUBERNETES_APPLY_WORKLOAD_REVISIONS_RESTORED', { cause: original }))
                  : Effect.failCause(cause)),
              );
            }));
          }), { stage, ...(options.dev !== undefined ? { dev: options.dev } : {}) }),
          runtime,
        )) as {
          readonly artifacts: readonly ApplicationContainerArtifactAttributes[];
        };
        await verifyInfrastructure();
        return {
          stack,
          stage,
          declarationCount: options.adapted.declarationCount,
          deploymentEvidenceDigest: options.adapted.evidenceDigest,
          planIdentityDigest,
          artifacts: output.artifacts,
          ...revisionDelta,
          transaction: "applied",
        };
      }),
    destroy: (destroyOptions?: ApplicationAlchemyDestroyOptions) =>
      withDeploymentLease(leaseOptions, stack, async (lease) => {
        if (options.eksProduct) throw new Error('PRODUCT_DESTROY_UNAVAILABLE: product deploy does not take custody of platform resources.');
        const mode: ApplicationTeardownMode = destroyOptions?.mode ?? 'safe';
        const summary = summarizeApplicationTeardown(options.graph, options.adapted, mode);
        await verifyInfrastructure();
        await options.beforeDestroy?.((expectation) =>
          verifyInfrastructure(expectation), mode);
        await verifyInfrastructure();
        await claimApplicationAlchemyStackIdentity(stateLocation, stack);
        await runApplicationAlchemyEffect(
          destroyAlchemyStack({
            stack: stackEffect('destroy', lease, undefined, undefined, mode),
            stage,
            ...(options.dev !== undefined ? { dev: options.dev } : {}),
          }),
          runtime,
        );
        await verifyInfrastructure();
        await assertApplicationAlchemyDestroyCompleted({
          stateRoot: stateLocation,
          stack: stack.key,
          stage,
        });
        await releaseApplicationAlchemyStackIdentity(stateLocation, stack);
        return { stack, stage, mode, preserved: summary.preserved, transaction: "destroyed" };
      }),
  };
}

function infrastructureNodes(graph: ApplicationDeploymentGraph): readonly ApplicationDeploymentNode[] {
  return graph.nodes.filter(applicationDeploymentNodeRequiresClusterInfrastructureClaim);
}

function isRetainedPostgresMigrationArtifact(
  artifact: ApplicationArtifactDeploymentNode,
): boolean {
  return artifact.spec.artifactType === 'migration'
    && (artifact.spec.postgresMigration?.schemaVersion === 'archimancy.postgresMigration/v1alpha5'
      || artifact.spec.postgresMigration?.schemaVersion === 'archimancy.postgresMigration/v1alpha6')
    && artifact.spec.sourceDescriptor.format === 'drizzlePostgresV7';
}

function requiredRetainedMigrationArtifactString(
  value: unknown,
  artifactId: string,
  field: string,
): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Retained migration artifact ${artifactId} lacks ${field}.`);
  }
  return value;
}

function assertInfrastructureReceiptCoverage(options: ApplicationAlchemyDeploymentOptions): void {
  const nodes = infrastructureNodes(options.graph);
  if (nodes.length === 0) {
    if (options.adapted.infrastructureReceipts.length > 0) {
      throw new Error('TypeKro supplied provider infrastructure receipts for a graph with no cluster infrastructure.');
    }
    return;
  }
  assertApplicationKubernetesInfrastructureSafetyCapability(options.infrastructureSafety);
  const expected = nodes.map(({ id }) => id).sort();
  const actual = options.adapted.infrastructureReceipts.map(({ nodeId }) => nodeId).sort();
  if (new Set(actual).size !== actual.length || JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Alchemy infrastructure receipt coverage does not match the deployment graph: expected ${expected.join(', ')}; received ${actual.join(', ')}.`);
  }
}

async function verifyInfrastructureReceipts(
  options: ApplicationAlchemyDeploymentOptions,
  receipts: Map<string, ApplicationClusterInfrastructureDiscoveryReceipt>,
  expectation?: InfrastructureEffectExpectation,
): Promise<ApplicationClusterInfrastructureAuthorizedTransition | undefined> {
  const safety = options.infrastructureSafety;
  if (!safety) return undefined;
  assertApplicationKubernetesInfrastructureSafetyCapability(safety);
  let target: {
    readonly request: ApplicationClusterInfrastructureDiscoveryRequest;
    readonly receipt: ApplicationClusterInfrastructureDiscoveryReceipt;
  } | undefined;
  for (const node of infrastructureNodes(options.graph)) {
    const claim = node.clusterInfrastructure?.[0];
    const group = options.adapted.direct.find(({ deploymentNodeId }) => deploymentNodeId === node.id);
    const receipt = receipts.get(node.id);
    if (!claim || node.clusterInfrastructure?.length !== 1 || !group || !receipt) {
      throw new Error(`Cluster infrastructure ${node.id} lacks an exact claim, TypeKro declaration group, or discovery receipt.`);
    }
    const resources = group.declarations.map((declaration) => {
      const props = portableRecord(declaration.props);
      const resource = portableRecord(props?.resource);
      if (!resource) throw new Error(`TypeKro declaration ${declaration.id} has no discoverable Kubernetes resource.`);
      return resource;
    });
    const request: ApplicationClusterInfrastructureDiscoveryRequest = {
      graphIdentity: options.graph.metadata.identity,
      node,
      claim,
      resourceType: claim.resourceType,
      identity: claim.identity,
      compatibilityDigest: claim.compatibilityDigest,
      resources,
    };
    if (expectation?.nodeId === node.id) {
      target = { request, receipt };
      continue;
    }
    // Renewal authenticates even an expired signed observation, re-reads the
    // selected cluster, and admits only an unchanged view or the prior exact
    // authorized transition. It carries no effect authority of its own.
    receipts.set(node.id, await safety.renew(request, receipt));
  }
  if (!expectation) return undefined;
  if (!target) {
    throw new Error(`Cluster infrastructure ${expectation.nodeId} has no renewed claim for mutation.`);
  }
  // Renew the target only after every other claim, then authorize it as the
  // last cluster observation before the effect. An earlier renewal could
  // expire while a later claim is being read.
  const renewedTarget = await safety.renew(target.request, target.receipt);
  receipts.set(expectation.nodeId, renewedTarget);
  const authorized = await safety.authorize(target.request, renewedTarget, expectation.transition);
  receipts.set(expectation.nodeId, authorized);
  if (!authorized.expectedTransition) {
    throw new Error(`Cluster infrastructure ${expectation.nodeId} did not return a signed mutation transition.`);
  }
  return authorized.expectedTransition;
}

/** @internal Exact backend renewal path used by the focused operation-host regression. */
export const verifyInfrastructureReceiptsForTest = verifyInfrastructureReceipts;

interface InfrastructureDeclarationExpectation {
  readonly nodeId: string;
  readonly resource: Readonly<Record<string, unknown>>;
  readonly executionRecord: string;
}

function infrastructureDeclarationExpectations(
  adapted: AdaptedTypeKroDeployment,
): ReadonlyMap<string, InfrastructureDeclarationExpectation> {
  const result = new Map<string, InfrastructureDeclarationExpectation>();
  for (const group of adapted.direct) {
    if (!adapted.infrastructureReceipts.some(({ nodeId }) => nodeId === group.deploymentNodeId)) continue;
    for (const declaration of group.declarations) {
      const resource = portableRecord(declaration.props.resource);
      const executionRecord = declaration.props.artifactExecutionRecord;
      if (!resource || typeof executionRecord !== 'string' || !executionRecord) {
        throw new Error(`Infrastructure declaration ${declaration.id} lacks a canonical direct execution record.`);
      }
      if ([...result.values()].some((entry) => entry.executionRecord === executionRecord)) {
        throw new Error(`Infrastructure declaration ${declaration.id} repeats a canonical direct execution record.`);
      }
      result.set(declaration.id, { nodeId: group.deploymentNodeId, resource, executionRecord });
    }
  }
  return result;
}

function createInfrastructureReceiptLock() {
  let tail = Promise.resolve();
  let firstFailure: unknown;
  let failed = false;
  const rememberFailure = (cause: unknown): unknown => {
    if (!failed) {
      firstFailure = cause;
      failed = true;
    }
    return firstFailure;
  };
  const acquire = async (): Promise<() => void> => {
    const previous = tail;
    let release = () => {};
    tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    if (failed) {
      release();
      throw firstFailure;
    }
    return release;
  };
  return {
    acquire,
    rememberFailure,
    /**
     * Declared Namespaces whose signed teardown this deployment has admitted. TypeKro then deletes the
     * Namespace's own contents (PersistentVolumeClaims) under the Namespace's UID lease to finish it.
     */
    deletingNamespaces: new Set<string>(),
    async run<T>(operation: () => Promise<T>): Promise<T> {
      const release = await acquire();
      try { return await operation(); }
      catch (cause) { throw rememberFailure(cause); }
      finally { release(); }
    },
  };
}

type KroEffectProps = Parameters<NonNullable<KroResourceEffectHooks['beforeKubernetesEffect']>>[0];

async function authorizeInfrastructureMutation(
  declarations: ReadonlyMap<string, InfrastructureDeclarationExpectation>,
  lock: ReturnType<typeof createInfrastructureReceiptLock>,
  lease: ApplicationAlchemyLease<ApplicationAlchemyLeaseIdentity>,
  operation: 'plan' | 'apply' | 'destroy',
  declarationId: string | undefined,
  props: KroEffectProps,
  mutation: KubernetesEffectMutation,
  authorize: (expectation: InfrastructureEffectExpectation) => Promise<ApplicationClusterInfrastructureAuthorizedTransition | undefined>,
  readLive?: (resource: { readonly apiVersion: string; readonly kind: string; readonly name: string; readonly namespace?: string }) => Promise<unknown>,
): Promise<KubernetesEffectDecision> {
  const release = await lock.acquire();
  try {
    if (!declarationId) {
      throw new Error('TypeKro did not supply the stable Alchemy resource identity for a Kubernetes effect.');
    }
    const declared = declarations.get(declarationId);
    if (!declared) {
      const collidingClaim = matchingInfrastructureDeclaration(declarations, mutation.resource)
        ?? matchingInfrastructureDeclaration(declarations, props.resource);
      if (collidingClaim) {
        throw new Error(`Unclaimed TypeKro declaration ${declarationId} overlaps claimed Kubernetes infrastructure.`);
      }
      release();
      return undefined;
    }
    const actual = matchingInfrastructureDeclaration(declarations, mutation.resource);
    if (operation === 'destroy' && mutation.method === 'delete' && !actual
      && declared.executionRecord === props.artifactExecutionRecord
      && infrastructureResourceIdentity(declared.resource) === infrastructureResourceIdentity(props.resource)) {
      const namespace = containingDeclaredNamespace(declared, mutation.resource);
      if (namespace !== undefined && lock.deletingNamespaces.has(namespace)) {
        // An unclaimed object inside a Namespace whose teardown is admitted goes with it; TypeKro's own
        // UID-preconditioned delete finishes the Namespace sooner than its controller would. The Namespace
        // declaration is guarded, so TypeKro needs a decision: bind the delete to the live incumbent.
        return await containedTeardownDecision(mutation.resource, namespace, readLive, release);
      }
    }
    if (declared.executionRecord !== props.artifactExecutionRecord
      || actual !== declared
      || infrastructureResourceIdentity(declared.resource) !== infrastructureResourceIdentity(props.resource)) {
      throw new Error('TypeKro changed an infrastructure resource identity before its Kubernetes effect.');
    }
    if (operation === 'plan') throw new Error('An Alchemy plan cannot mutate Kubernetes infrastructure.');
    if (operation === 'apply' && mutation.method === 'delete') {
      throw new Error('Infrastructure apply cannot delete an incumbent through replacement or rollback.');
    }
    await lease.heartbeat();
    await lease.assertCurrent?.();
    const transition = await authorize(
      infrastructureEffectExpectation(
        declared.nodeId,
        [declared.resource],
        mutation.method === 'delete' ? 'absent' : 'present',
      ),
    );
    const authorized = transition?.resources[0];
    if (transition?.resources.length !== 1 || !authorized) {
      throw new Error('An infrastructure Kubernetes effect requires one signed transition.');
    }
    if (authorized.priorPresence === 'absent') {
      if (mutation.method === 'delete') return { skip: 'already-absent', release };
      if (mutation.method !== 'create' && mutation.method !== 'patch') {
        throw new Error(`Infrastructure ${mutation.method} cannot create an absent resource.`);
      }
      return { precondition: { operation: 'create' }, release };
    }
    if (mutation.method === 'create') {
      throw new Error('Infrastructure create cannot replace an incumbent resource.');
    }
    if (mutation.method === 'delete') {
      const namespace = declaredNamespaceName(declared.resource);
      if (namespace !== undefined) lock.deletingNamespaces.add(namespace);
    }
    return {
      precondition: {
        operation: 'update',
        uid: requiredTransitionField(authorized.priorUid, 'UID'),
        resourceVersion: requiredTransitionField(authorized.priorResourceVersion, 'resourceVersion'),
      },
      release,
    };
  } catch (cause) {
    const firstFailure = lock.rememberFailure(cause);
    release();
    throw firstFailure;
  }
}

/** @internal Focused operation-host regression uses the production lock and effect gate. */
export const createInfrastructureReceiptLockForTest = createInfrastructureReceiptLock;
/** @internal Focused operation-host regression uses the production effect gate. */
export const authorizeInfrastructureMutationForTest = authorizeInfrastructureMutation;

function matchingInfrastructureDeclaration(
  declarations: ReadonlyMap<string, InfrastructureDeclarationExpectation>,
  resource: unknown,
): InfrastructureDeclarationExpectation | undefined {
  const identity = infrastructureResourceIdentity(resource);
  if (!identity) return undefined;
  const matches = [...declarations.values()].filter((declaration) =>
    infrastructureResourceIdentity(declaration.resource) === identity);
  if (matches.length > 1) throw new Error(`Infrastructure identity ${identity} has multiple declarations.`);
  return matches[0];
}

/** A fresh UID/resourceVersion permit for an unclaimed object removed with its Namespace. */
async function containedTeardownDecision(
  resource: unknown,
  namespace: string,
  readLive: ((resource: { readonly apiVersion: string; readonly kind: string; readonly name: string; readonly namespace?: string }) => Promise<unknown>) | undefined,
  release: () => void,
): Promise<KubernetesEffectDecision> {
  const record = portableRecord(resource);
  const name = portableRecord(record?.metadata)?.name;
  if (typeof record?.apiVersion !== 'string' || typeof record.kind !== 'string' || typeof name !== 'string') {
    throw new Error(`A Namespace ${namespace} teardown effect requires an exact contained resource identity.`);
  }
  if (!readLive) {
    throw new Error(`Namespace ${namespace} teardown has no live Kubernetes reader to bind its contents.`);
  }
  const live = portableRecord(await readLive({ apiVersion: record.apiVersion, kind: record.kind, name, namespace }));
  if (!live) return { skip: 'already-absent', release };
  const metadata = portableRecord(live.metadata);
  return {
    precondition: {
      operation: 'update',
      uid: requiredTransitionField(typeof metadata?.uid === 'string' ? metadata.uid : undefined, 'UID'),
      resourceVersion: requiredTransitionField(
        typeof metadata?.resourceVersion === 'string' ? metadata.resourceVersion : undefined,
        'resourceVersion',
      ),
    },
    release,
  };
}

/** The name of a declared core Namespace, or undefined for any other resource. */
function declaredNamespaceName(resource: unknown): string | undefined {
  const record = portableRecord(resource);
  const name = portableRecord(record?.metadata)?.name;
  return record?.apiVersion === 'v1' && record.kind === 'Namespace' && typeof name === 'string' ? name : undefined;
}

/** The declared Namespace that contains a namespaced resource, when the declaration is that Namespace. */
function containingDeclaredNamespace(declared: InfrastructureDeclarationExpectation, resource: unknown): string | undefined {
  const namespace = declaredNamespaceName(declared.resource);
  const contained = portableRecord(portableRecord(resource)?.metadata)?.namespace;
  return namespace !== undefined && contained === namespace ? namespace : undefined;
}

function infrastructureResourceIdentity(resource: unknown): string | undefined {
  const record = portableRecord(resource);
  const metadata = portableRecord(record?.metadata);
  const apiVersion = record?.apiVersion;
  const kind = record?.kind;
  const name = metadata?.name;
  if (typeof apiVersion !== 'string' || typeof kind !== 'string' || typeof name !== 'string') {
    return undefined;
  }
  return [apiVersion, kind, name, typeof metadata?.namespace === 'string' ? metadata.namespace : ''].join('\u0000');
}

function requiredTransitionField(value: string | undefined, field: string): string {
  if (!value?.trim()) throw new Error(`Infrastructure mutation transition lacks incumbent ${field}.`);
  return value;
}

function infrastructureEffectExpectation(
  nodeId: string,
  resources: readonly Readonly<Record<string, unknown>>[],
  expectedPresence: 'absent' | 'present',
): InfrastructureEffectExpectation {
  return {
    nodeId,
    transition: {
      resources: resources.map((resource) => {
        const metadata = portableRecord(resource.metadata);
        const namespace = typeof metadata?.namespace === 'string' ? metadata.namespace : undefined;
        return {
          apiVersion: String(resource.apiVersion),
          kind: String(resource.kind),
          name: String(metadata?.name),
          ...(namespace ? { namespace } : {}),
          expectedPresence,
        };
      }),
    },
  };
}

function portableRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : undefined;
}

function compatiblePublishedBuildReference(
  artifact: ApplicationContainerArtifactAttributes,
) {
  // Deployment references and Dockerfile FROM references have subtly
  // different requirements on a local engine. Kubernetes can run an OrbStack
  // image by its digest-only image ID, but BuildKit interprets that same value
  // as docker.io/library/sha256:<digest>. Resolve all aliases inside Alchemy and
  // retain the tag solely as the build address when the immutable identity is
  // local-only. The resulting child artifact is still deployed by its own
  // immutable output.
  return Output.map(
    Output.all(
      Output.asOutput(artifact.publishedImmutableReference),
      Output.asOutput(artifact.publishedTaggedReference),
      Output.asOutput(artifact.immutableReference),
      Output.asOutput(artifact.taggedReference),
    ),
    ([publishedImmutable, publishedTagged, immutable, tagged]) =>
      selectPublishedBuildReference(
        publishedImmutable,
        publishedTagged,
        immutable,
        tagged,
      ),
  );
}

export function selectPublishedBuildReference(
  publishedImmutable: unknown,
  publishedTagged: unknown,
  immutable: unknown,
  tagged: unknown,
): string {
  const preferredImmutable = firstNonEmptyString(
    publishedImmutable,
    immutable,
  );
  if (preferredImmutable && !isLocalImageId(preferredImmutable)) {
    return preferredImmutable;
  }
  const buildAddress = firstNonEmptyString(publishedTagged, tagged);
  if (buildAddress) return buildAddress;
  if (preferredImmutable) {
    throw new Error(
      `Local immutable image identity ${preferredImmutable} has no tagged build address.`,
    );
  }
  throw new Error(
    "Container artifact has neither a published nor deployment build reference.",
  );
}

export function selectPublishedImmutableReference(
  published: unknown,
  immutable: unknown,
): string {
  if (typeof published === "string" && published.trim()) return published;
  if (typeof immutable === "string" && immutable.trim()) return immutable;
  throw new Error(
    "Container artifact has neither a published nor deployment immutable reference.",
  );
}

function firstNonEmptyString(...values: readonly unknown[]): string | undefined {
  return values.find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
}

function isLocalImageId(reference: string): boolean {
  return /^sha256:[a-f0-9]{64}$/.test(reference);
}

function summarizePlan(plan: Plan.Plan): readonly ApplicationAlchemyPlanChange[] {
  const changes: ApplicationAlchemyPlanChange[] = [];
  for (const [id, node] of Object.entries(plan.resources)) {
    changes.push({
      id,
      type: node.resource.Type,
      action: node.action,
    });
  }
  for (const [id, node] of Object.entries(plan.deletions)) {
    if (!node) continue;
    changes.push({
      id,
      type: node.resource.Type,
      action: "delete",
    });
  }
  return changes.sort(
    (left, right) =>
      left.id.localeCompare(right.id) || left.action.localeCompare(right.action),
  );
}

function safeStage(value: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(value) || value === "." || value === "..") {
    throw new Error(`Alchemy stage ${value} is invalid.`);
  }
  return value;
}
