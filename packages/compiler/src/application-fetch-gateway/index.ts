// typecast-file-boundary: Generated graph nodes are discriminated by kind before compiler-specific fields are materialized.
import { generatedSharedPostgresClient, generatedSharedPostgresImport } from '../generated-postgres-pool.js';
import { applicationWorkflowGatewayEndpoint, workflowEngineWorkerNamespace } from "../application-workflows/gateway-callers.js";
import { kubernetesName as normalizeKubernetesName } from "../kubernetes-naming.js";
import { generatedMainModuleEnteredSource, generatedRequiredEnvSource } from "../generated-worker-prelude.js";
import { createHash } from "node:crypto";
import type {
	ApplicationActorNode,
	ApplicationAIAgentNode,
	ApplicationCallableProviderBinding,
	ApplicationCrdNode,
	ApplicationGatewayNode,
	ApplicationGraph,
	ApplicationJobNode,
	ApplicationLakehousePublicationNode,
	ApplicationObjectStoreNode,
	ApplicationProfiledCallbackContract,
	ApplicationProviderNode,
	ApplicationQueryNode,
	ApplicationScheduleNode,
	ApplicationSerializedCallbackContract,
	ApplicationServerNode,
	ApplicationWorkloadAuthorityEnvelope,
} from "@archimancy/core";
import { applicationPublicPagePaths } from "@archimancy/core";
import { applicationOperationId, applicationScheduleControlIdentity, resolveApplicationPublicQuerySlug } from "@archimancy/core";
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { type ApplicationRuntimeEndpointDependency, applicationRuntimeArtifactId, applicationRuntimeEndpointEnvironmentName } from "@archimancy/deployment-contract";
import {
	absoluteDependencyImports,
	capturedApplicationInjectFacade,
	generatedCallbackFactoryModule,
} from "../application-callback-module.js";
import { generatedApplicationHttpRoutingModule } from '../application-http-routing.js';
import { applicationFetchGatewayIdentityAuthorityDatabaseEnvironment, applicationGraphUsesIdentityEvidence } from '../application-identity-evidence.js';
import { applicationGraphSelectsRivetActorRuntime } from '../application-actor-runtime-selection.js';
import { generatedApplicationInternalActorAuthorizationSource } from "../application-actor-invocation.js";
import {
	discoverApplicationLakehouseDatasets,
	discoverApplicationLakehouseQueries,
} from '../application-lakehouse-runtime-source.js';
import { applicationGraphStringValue } from "../application-installation-values.js";
import { generatedLocalWebAuthorityRead } from '../application-host/local-web-authority.js';
import { generatedLocalMcpApprovalRelay, generatedLocalMcpOAuthRoutes } from '../application-mcp/browser.js';
import { compileApplicationLocalMcpBrowserRoute } from '../application-mcp/planner.js';
import {
	applicationGraphHasObservabilityRuntime,
	generatedApplicationTelemetryImports,
	generatedApplicationTelemetryRuntimeSource,
} from "../application-observability-runtime-source.js";
import {
	compileApplicationOperationCatalog,
	compileApplicationWorkloadAuthority,
} from "../application-operations/index.js";
import { createGeneratedJsonConstantPool } from "../generated-json-constant-pool.js";
import { applicationPrivateIdentityRuntime } from '../application-private-identity.js';
import { assertFetchGatewayDoesNotCapturePrivateProvider } from '../application-provider-private-runtime.js';
import { assertGeneratedWorkerProviderOperation, generatedApplicationProviderOperationValue } from "../application-provider-telemetry-source.js";
import { applicationHatchetScheduleBindings } from "../application-schedule-hatchet.js";
import { applicationRivetScheduleBindings } from "../application-schedule-rivet.js";
import { type ApplicationWorkflowGatewayRuntimeBinding, requireApplicationWorkflowGatewayRuntimeBinding } from '../application-workflow-gateway-provider.js';
import {
	privateProviderBranchVariable,
	privateProviderConstructorModuleFile,
	privateProviderValidatorModuleFile,
} from '../application-workflows/provider-private-runtime.js';
import {
	generatedWorkflowPrivateProviderRuntime,
	privateProviderBindingSource,
	workflowPrivateProviderModules,
} from '../application-workflows/source.js';
import { compressedGeneratedJson, generatedCompressedJsonImports } from '../generated-compressed-json.js';

const applicationRuntimeNamespaceMarker = "__ARCHIMANCY_RUNTIME_NAMESPACE__";

export interface GeneratedApplicationFetchGatewayModules {
	readonly entrypoint: string;
	/** Semantic nodes instantiated by this gateway, excluding forwarded receivers. */
	readonly executionNodeIds: readonly string[];
	readonly files: Readonly<Record<string, string>>;
	readonly runtimeEndpoints?: readonly ApplicationRuntimeEndpointDependency[];
}

export interface GeneratedApplicationFetchGatewayOptions {
  /** Native compiler owner; null marks a discarded metadata-only projection. */
  readonly nativeCredentialArtifact?: Pick<ApplicationRuntimeArtifact, 'role' | 'nodeId'> | null;
  /** Existing compiler execution mode, never a provider choice or credential authority. */
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  readonly workflowGateway?: ApplicationWorkflowGatewayRuntimeBinding;
  /** Declared Local web publication whose launcher supplies the selected authority. */
  readonly localWebAuthorityDeclaration?: string;
	readonly modelExports?: readonly {
		readonly name: string;
		readonly modelName: string;
	}[];
	readonly actorExports?: readonly {
		readonly name: string;
		readonly actorId: string;
	}[];
	/** Emits only the schedule-control surface for a non-web application. */
	readonly surface?: "all" | "schedules";
	/**
	 * Includes the deterministic local scheduler in an all-surface gateway.
	 *
	 * Vite enables this only while serving the local development application.
	 * Production application artifacts delegate every schedule to the dedicated
	 * schedule-control workload instead of embedding scheduler providers in the
	 * web host.
	 */
	readonly localDevelopmentSchedules?: boolean;
	readonly scheduleHost?: {
		readonly name: string;
		readonly namespace: string;
		readonly port: number;
	};
	/**
	 * The generated module that runs the views schedule handlers capture, against the application database under each
	 * occurrence's admission. Only the schedule-control worker hosts it.
	 */
	readonly scheduleViews?: { readonly module: string };
}

/**
 * Generates a framework-neutral Fetch gateway from graph metadata.
 *
 * Each callback is isolated in its own module so transitive captures can be
 * bundled without helper-name collisions. The browser facade never imports
 * these modules.
 */
export function generatedApplicationFetchGatewayModules(
	graph: ApplicationGraph,
	options: GeneratedApplicationFetchGatewayOptions = {},
): GeneratedApplicationFetchGatewayModules | undefined {
	const jsonPool = createGeneratedJsonConstantPool();
	const emitJson = (value: unknown) => jsonPool.emit(value);
	const schedulesOnly = options.surface === "schedules";
	const includeSchedules = schedulesOnly || options.localDevelopmentSchedules !== false;
	const exportedModels = new Set(
		(options.modelExports ?? []).map((model) => model.modelName),
	);
	const publishedCommandIds = new Set(
		graph.nodes.flatMap((node) =>
			(node.kind === "model" || node.kind === "crd") &&
			exportedModels.has(node.name)
				? (node.common?.operations ?? [])
						.filter((operation) => operation.transport === "command")
						.map((operation) => operation.publicId)
				: [],
		),
	);
	const commandNodes = new Map(
		graph.nodes.flatMap((node) =>
			node.kind === "command" ? [[node.id, node] as const] : [],
		),
	);
	const httpReadQueryIds = new Set(graph.nodes.flatMap(node =>
		node.kind === 'query' && node.httpReads?.length ? [node.id] : []));
	const objectStores = schedulesOnly ? [] : graph.nodes.filter(
		(node): node is ApplicationObjectStoreNode => node.kind === "objectStore",
	);
	const publicRoutes = graph.metadata.publicRoutes;
	const publicBasePath = publicRoutes?.basePath;
	const hideFrameworkRoutes = publicRoutes?.hideFrameworkRoutes ?? Boolean(publicBasePath);
	const opaqueQuerySlugs = publicRoutes?.opaqueQuerySlugs ?? Boolean(publicBasePath);
	const objectPublicationMounts = objectStores
		.flatMap((store) => store.publicationPath ? [{ prefix: store.publicationPath, storeName: store.name }] : [])
		.sort((left, right) => right.prefix.length - left.prefix.length || left.prefix.localeCompare(right.prefix));
	const objectPublicationPaths = objectPublicationMounts.map(({ prefix }) => prefix);
	const publicationQueries = new Set(objectStores.flatMap(store => store.publicationQuery ? [store.publicationQuery.nodeId] : []));
	const remoteGateways = schedulesOnly ? [] : graph.nodes.filter(
		(node): node is ApplicationGatewayNode =>
			node.kind === "gateway" &&
			node.materialization === "generatedDeployment" &&
			(node.visibility !== "internal" ||
			node.queries.some(query => httpReadQueryIds.has(query.nodeId)) ||
				node.commands.some((command) => {
					const commandNode = commandNodes.get(command.command.nodeId);
					return commandNode
						? publishedCommandIds.has(commandNode.name)
						: false;
				})),
	);
	const objectStorageProviderNames = schedulesOnly ? [] : graph.nodes.flatMap((node) =>
		node.kind === "provider" && node.interface === "ObjectStorage"
			&& !node.config?.qualification
			? [node.name]
			: [],
	);
	const gatewayObservationSubjects = schedulesOnly ? [] : graph.nodes.flatMap((node) =>
		node.kind === "gateway" || node.kind === "server" || node.kind === "exposure"
			? [node.name]
			: [],
	);
	const agents = schedulesOnly ? [] : graph.nodes.filter(
		(node): node is ApplicationAIAgentNode => node.kind === "aiAgent",
	);
	const schedules = includeSchedules ? graph.nodes.filter(
		(node): node is ApplicationScheduleNode =>
			node.kind === "schedule"
			&& (!schedulesOnly || graph.nodes.some((provider) =>
				provider.id === node.scheduler.nodeId
					&& provider.kind === "provider"
					&& provider.interface === "Scheduler"
					&& (provider.implementation !== "target-selected"
						|| !provider.config?.qualification))),
	) : [];
	const scheduleProviders = new Map(
		graph.nodes.flatMap((node) =>
			node.kind === "provider" && node.interface === "Scheduler"
				? [[node.id, node] as const]
				: []),
	);
	for (const schedule of schedules) {
		if (!scheduleProviders.has(schedule.scheduler.nodeId)) {
			throw new Error(
				`Schedule ${schedule.definition.id} references missing Scheduler provider ${schedule.scheduler.nodeId}.`,
			);
		}
	}
	const hatchetScheduleBindings = schedulesOnly
		? applicationHatchetScheduleBindings(graph, options.executionTarget ?? 'kubernetes')
		: [];
	const rivetScheduleBindings = schedulesOnly
		? applicationRivetScheduleBindings(graph, options.executionTarget ?? 'kubernetes')
		: [];
	const kubernetesScheduleProviderIds = [...scheduleProviders.values()]
		.filter((provider) =>
			provider.implementation === "kubernetes-cronjob-scheduler"
				|| (provider.implementation === "target-selected"
					&& !provider.config?.qualification))
		.map(({ id }) => id)
		.sort();
	const durableScheduleTargets = schedules.filter(
		(schedule): schedule is ApplicationScheduleNode & { readonly target: Extract<NonNullable<ApplicationScheduleNode["target"]>, { readonly kind: "durableStart" }> } =>
			schedule.target?.kind === "durableStart",
	);
	const workflowScheduleTargets = durableScheduleTargets.filter(
		(schedule) => schedule.target.durable.kind === "workflow" || schedule.target.durable.kind === "task",
	);
	const jobScheduleTargets = durableScheduleTargets.filter(
		(schedule) => schedule.target.durable.kind === "job",
	);
	const actors = schedulesOnly ? [] : graph.nodes.filter(
		(node): node is ApplicationActorNode => node.kind === "actor",
	);
	const actorWorkflowTargets = [...new Map(
		actors.flatMap((actorNode) =>
			(actorNode.workflowBindings ?? []).map((binding) => [
				binding.contract.id,
				{
					contract: binding.contract.id,
					endpoint: applicationDurableWorkflowGatewayEndpoint(
						graph,
						binding.kind,
						binding.target.nodeId,
						`Actor ${actorNode.definition.id}.${binding.handler}`,
						options.scheduleHost,
					),
				},
			] as const),
		),
	).values()].sort((left, right) => left.contract.localeCompare(right.contract));
	// Schedule handlers that capture workflow or task handles reach them through the same private gateway.
	const scheduleWorkflowBindings = schedules.some((schedule) => schedule.handler && (schedule.workflowBindings?.length ?? 0) > 0);
	// Bound workflow and view handles act under the occurrence that invokes the handler.
	const scheduleHandleScope = schedules.some((schedule) => schedule.handler && scheduleBindsOccurrenceHandles(schedule));
	const needsWorkflowGateway = workflowScheduleTargets.length > 0 || actorWorkflowTargets.length > 0 || scheduleWorkflowBindings;
	const workflowGateway = options.workflowGateway ?? (needsWorkflowGateway
		? requireApplicationWorkflowGatewayRuntimeBinding(graph)
		: undefined);
	// RivetKit enters the bundle only when the graph selects ActorRuntime.rivet.
	const rivetActors = actors.length > 0 && applicationGraphSelectsRivetActorRuntime(graph);
	const publicActorIds = new Set((options.actorExports ?? []).map(({ actorId }) => actorId));
	const publicActors = actors.filter((actor) =>
		actor.publication?.boundary === "entrypoint-export" && publicActorIds.has(actor.definition.id),
	);
	const lakehousePublications = schedulesOnly ? [] : graph.nodes.filter(
		(node): node is ApplicationLakehousePublicationNode =>
			node.kind === "lakehousePublication",
	);
	const lakehouseDatasets = schedulesOnly
		? []
		: discoverApplicationLakehouseDatasets(graph, lakehousePublications, {
				includeStandalone: true,
			});
	const lakehouseQueries = discoverApplicationLakehouseQueries(graph);
	const directLakehouseDatasetKinds = new Set(
		lakehouseDatasets.filter(({ targets }) => targets === undefined).map(({ kind }) => kind),
	);
	const targetedLakehouseDatasetKinds = new Set(
		lakehouseDatasets.filter(({ targets }) => targets !== undefined).map(({ kind }) => kind),
	);
	const directLakehouseQueryKinds = new Set(
		lakehouseQueries.filter(({ targets }) => targets === undefined).map(({ kind }) => kind),
	);
	const targetedLakehouseQueryKinds = new Set(
		lakehouseQueries.filter(({ targets }) => targets !== undefined).map(({ kind }) => kind),
	);
	// A concrete provider selected by the v0.9 implementation plan is already
	// the runtime authority. Only retained v0.8 target branches consult their
	// compatibility selector, and they cannot suppress a direct binding.
	const lakehouseRuntimeActivation = (
		directKinds: ReadonlySet<string>,
		targetedKinds: ReadonlySet<string>,
		kind: string,
		targetExpression: string,
	) => directKinds.has(kind)
		? "true"
		: targetedKinds.has(kind)
			? targetExpression
			: "false";
	const lakehouseTargetPredicate = (
		directKinds: ReadonlySet<string>,
		targetedKinds: ReadonlySet<string>,
		kind: string,
		targetPredicate: string,
	) => targetedKinds.has(kind)
		? `(!candidate.targets || ${targetPredicate})`
		: directKinds.has(kind)
			? "!candidate.targets"
			: "false";
	const localLakehouseActivation = lakehouseRuntimeActivation(
		directLakehouseDatasetKinds,
		targetedLakehouseDatasetKinds,
		"duckdb-dataset",
		"process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'local'",
	);
	const objectStorageLakehouseActivation = lakehouseRuntimeActivation(
		directLakehouseDatasetKinds,
		targetedLakehouseDatasetKinds,
		"object-storage-dataset",
		"process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'kubernetes'",
	);
	const awsLakehouseActivation = lakehouseRuntimeActivation(
		directLakehouseDatasetKinds,
		targetedLakehouseDatasetKinds,
		"s3-dataset",
		"['aws', 'aws-local', 'kubernetes'].includes(process.env.ARCHIMANCY_DEPLOYMENT_TARGET ?? '')",
	);
	const icebergLakehouseActivation = lakehouseRuntimeActivation(
		directLakehouseDatasetKinds,
		targetedLakehouseDatasetKinds,
		"iceberg-dataset",
		"['local', 'aws', 'aws-local', 'kubernetes'].includes(process.env.ARCHIMANCY_DEPLOYMENT_TARGET ?? 'local')",
	);
	const localDatasetPredicate = lakehouseTargetPredicate(
		directLakehouseDatasetKinds,
		targetedLakehouseDatasetKinds,
		"duckdb-dataset",
		"candidate.targets.includes('local')",
	);
	const localQueryPredicate = lakehouseTargetPredicate(
		directLakehouseQueryKinds,
		targetedLakehouseQueryKinds,
		"duckdb-queries",
		"candidate.targets.includes('local')",
	);
	const objectStorageDatasetPredicate = lakehouseTargetPredicate(
		directLakehouseDatasetKinds,
		targetedLakehouseDatasetKinds,
		"object-storage-dataset",
		"candidate.targets.includes('kubernetes')",
	);
	const objectStorageQueryPredicate = lakehouseTargetPredicate(
		directLakehouseQueryKinds,
		targetedLakehouseQueryKinds,
		"object-storage-queries",
		"candidate.targets.includes('kubernetes')",
	);
	const awsDatasetPredicate = lakehouseTargetPredicate(
		directLakehouseDatasetKinds,
		targetedLakehouseDatasetKinds,
		"s3-dataset",
		"candidate.targets.includes(process.env.ARCHIMANCY_DEPLOYMENT_TARGET) || (process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'aws-local' && candidate.targets.includes('aws'))",
	);
	const awsQueryPredicate = lakehouseTargetPredicate(
		directLakehouseQueryKinds,
		targetedLakehouseQueryKinds,
		"athena-queries",
		"candidate.targets.includes(process.env.ARCHIMANCY_DEPLOYMENT_TARGET) || (process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'aws-local' && candidate.targets.includes('aws'))",
	);
	const icebergDatasetPredicate = lakehouseTargetPredicate(
		directLakehouseDatasetKinds,
		targetedLakehouseDatasetKinds,
		"iceberg-dataset",
		"candidate.targets.includes(process.env.ARCHIMANCY_DEPLOYMENT_TARGET ?? 'local') || (process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'aws-local' && candidate.targets.includes('aws'))",
	);
	const icebergQueryPredicate = lakehouseTargetPredicate(
		directLakehouseQueryKinds,
		targetedLakehouseQueryKinds,
		"iceberg-queries",
		"candidate.targets.includes(process.env.ARCHIMANCY_DEPLOYMENT_TARGET ?? 'local') || (process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'aws-local' && candidate.targets.includes('aws'))",
	);
	const hasObjectStorageLakehouse = lakehouseDatasets.some(
		(dataset) => dataset.kind === "object-storage-dataset",
	);
	const hasIcebergLakehouse = lakehouseDatasets.some(
		(dataset) => dataset.kind === "iceberg-dataset",
	);
	const hasAwsLakehouse = lakehouseDatasets.some(
		(dataset) => dataset.kind === "s3-dataset",
	) || lakehouseQueries.some(
		(query) => query.kind === "athena-queries",
	);
	const observability = !schedulesOnly && applicationGraphHasObservabilityRuntime(graph);
	const hasCallableProviderOperations = [...actors, ...schedules].some((node) =>
		(node.providerBindings ?? []).some((binding) => binding.operation));
	const agentTargets = applicationAgentGatewayTargets(graph, agents);
	const remoteRoutes = schedulesOnly
		? { routes: [], health: [] }
		: mergeRemoteRouteContracts(
			applicationRemoteGatewayRoutes(graph, remoteGateways, publicationQueries),
			applicationPublishedHttpRoutes(graph),
		);
	const hasRemoteQueries = remoteRoutes.routes.some(([route]) =>
		route.startsWith("query:"),
	);
	const routed = new Set(remoteRoutes.routes.map(([route]) => route));
	const publicationQueryIds = new Map<string, { readonly route: string; readonly audience: string }>();
	for (const id of publicationQueries) {
		const query = graph.nodes.find(node => node.id === id);
		const route = query?.kind === 'query' ? query.publicId ?? `${query.name}.${query.version}` : undefined;
		if (!route || !routed.has(`publication-query:${route}`)) {
			throw new Error(`Object publication query ${id} must belong to a generated internal gateway.`);
		}
		const authority = graph.nodes.find((node): node is ApplicationGatewayNode => node.kind === 'gateway'
			&& node.visibility === 'internal' && node.queries.some(candidate => candidate.nodeId === id));
		if (!authority) throw new Error(`Object publication query ${id} must belong to a generated internal gateway.`);
		publicationQueryIds.set(id, { route, audience: authority.id });
	}
	// A query or command assigned to a generated gateway executes there. Keeping
	// a duplicate local Kubernetes gateway in the web host would both bypass the
	// declared workload boundary and pull the Kubernetes SDK into an otherwise
	// lean SSR image even though the route is always forwarded first.
	const queries = schedulesOnly ? [] : graph.nodes.filter(
		(node): node is ApplicationQueryNode =>
			node.kind === "query" &&
			Boolean(node.kubernetes) &&
			!routed.has(`query:${node.publicId ?? `${node.name}.${node.version}`}`),
	);
	const commands = schedulesOnly ? [] : graph.nodes.filter(
		(node): node is ApplicationCrdNode =>
			node.kind === "crd" &&
			Boolean(node.create) &&
			!routed.has(`command:${node.name}.create`),
	);
	const identityCandidates = schedulesOnly ? [] : graph.nodes.filter(
		(node): node is ApplicationProviderNode =>
			node.kind === "provider" && node.interface === "IdentityProvider",
	);
	// Qualified providers remain in the graph as selectable profile/catalog
	// entries. The Fetch gateway consumes the one unqualified application
	// binding, which may itself be a profile-selection proxy. Counting both the
	// binding and its named source makes ordinary `inject(named)` wiring appear
	// ambiguous even though the application has one effective identity.
	const identity = identityCandidates.filter(
		(node) => !node.config?.qualification,
	);
	if (publicationQueries.size > 0 && identity.length !== 1) {
		throw new Error('Object publications require exactly one application identity provider.');
	}
	const identityAuthorityDatabaseEnvironment = schedulesOnly
		? undefined
		: applicationFetchGatewayIdentityAuthorityDatabaseEnvironment(graph);
	if (!schedulesOnly && applicationGraphUsesIdentityEvidence(graph) && !identityAuthorityDatabaseEnvironment) {
		throw new Error('IdentityProvider.fromEvidence requires canonical application authority in the Fetch host.');
	}
	const operationCatalog = identityAuthorityDatabaseEnvironment
		? compileApplicationOperationCatalog(graph)
		: undefined;
	const localMcpApprovals = !schedulesOnly && (options.executionTarget === undefined || options.executionTarget === 'local')
		&& graph.nodes.some(node => node.kind === 'mcpServer' && node.access?.localBrowser)
		? compileApplicationLocalMcpBrowserRoute(graph, operationCatalog ?? compileApplicationOperationCatalog(graph))
		: undefined;
	const authorityNode = graph.nodes.find(
		(node) => node.kind === "authorityManifest",
	);
	const authorityManifest = authorityNode?.kind === "authorityManifest"
		? authorityNode.manifest
		: undefined;
	const localAuthority = options.localWebAuthorityDeclaration;
	const hasApplicationSurface =
		queries.length > 0 ||
		commands.length > 0 ||
		remoteGateways.length > 0 ||
		remoteRoutes.routes.some(([route]) => route.startsWith("runtime:")) ||
		objectStores.length > 0 ||
			agents.length > 0 ||
			schedules.length > 0 ||
			actors.length > 0 ||
			lakehousePublications.length > 0;
	const requiresApplicationIdentity =
		queries.length > 0 ||
		commands.length > 0 ||
		remoteRoutes.routes.some(([route]) => route.startsWith("runtime:")) ||
		objectStores.length > 0 ||
		agents.length > 0 ||
		publicActors.length > 0;
	if (!hasApplicationSurface && identity.length === 0) return undefined;
	if (
		(requiresApplicationIdentity || identityCandidates.length > 0) &&
		identity.length !== 1
	)
		throw new Error(
			"Generated application Fetch gateway requires exactly one IdentityProvider provider.",
		);
	const hasManagedActorCallers = !schedulesOnly && graph.nodes.some((node) =>
		(node.kind === 'taskHandler' && (node.actors?.length ?? 0) > 0)
		|| (node.kind === 'aiAgent' && (node.actors?.length ?? 0) > 0)
		|| (node.kind === 'streamProcessor' && (node.actorBindings?.length ?? 0) > 0));
	if ((publicActors.length > 0 || hasManagedActorCallers) && (!operationCatalog || !identityAuthorityDatabaseEnvironment)) {
		throw new Error('Application actors require the canonical operation-authority database; actor admission cannot fall back to a shared internal credential.');
	}
	const actorWorkloadAuthority = actors.length > 0 && operationCatalog
		? compileApplicationWorkloadAuthority(graph, operationCatalog)
		: [];
	const files: Record<string, string> = {};
	const imports =
		queries.length > 0 || commands.length > 0
			? [
					"import { createArchimancyKubernetesGateway } from '@archimancy/server/kubernetes-gateway';",
					"import { createArchimancyLocalResourceClients } from '@archimancy/server/local-resource';",
				]
			: [];
	if (localMcpApprovals) {
		files['mcp-approval-relay.generated.ts'] = generatedLocalMcpApprovalRelay(localMcpApprovals.receiver, applicationPublicPagePaths(graph.metadata.publicRoutes).approvals);
		imports.push("import { handleLocalMcpApprovalPage } from './mcp-approval-relay.generated';");
		if (localMcpApprovals.external) {
			files['mcp-browser-oauth.generated.ts'] = generatedLocalMcpOAuthRoutes(localMcpApprovals);
			imports.push("import { createLocalMcpOAuthRoutes } from './mcp-browser-oauth.generated';");
		}
	}
	imports.push("import { createApplicationSchemaValidationFailure } from '@archimancy/archimancy/schema-validation-runtime';");
	if (hasRemoteQueries)
		imports.push(
			"import { proxyApplicationQueryMultiplex } from '@archimancy/archimancy/query-runtime';",
		);
	if (publicationQueries.size > 0)
		imports.push(
			"import { applicationHttpQueryAdmissionExpiry, signApplicationHttpQueryAdmission } from '@archimancy/archimancy/query-runtime';",
		);
	if (objectStores.length > 0 || hasObjectStorageLakehouse)
		imports.push(
			"import { createApplicationFetchGateway } from '@archimancy/archimancy/reactive-runtime';",
			"import { createS3ApplicationObjectStorageRuntime } from '@archimancy/runtime-s3';",
		);
	if (agents.length > 0)
		imports.push(
			"import { createApplicationAIAgentGateway } from '@archimancy/runtime-ai';",
		);
	if (
		queries.length > 0 ||
		commands.length > 0 ||
		objectStores.length > 0 ||
		agents.length > 0 ||
		schedules.length > 0
	)
		imports.push(
			"import { applicationAdmissionRejectionCodeV1, createApplicationAdmissionObservationV1 } from '@archimancy/core/admission';",
		);
	if (schedules.length > 0)
		imports.push(
			"import { executeApplicationScheduleAdmission, installApplicationScheduleRuntimeResolver, schedule } from '@archimancy/archimancy/schedule';",
			"import { applicationScheduleRuntimeHandler } from '@archimancy/archimancy/schedule-execution-runtime';",
			"import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';",
			"import { applicationAdmissionInvocationView, validateApplicationAdmissionContextV1WithoutReceipt } from '@archimancy/core';",
			"import { installLocalApplicationScheduleRuntime } from '@archimancy/archimancy/schedule-runtime-local';",
			"import { AsyncLocalStorage } from 'node:async_hooks';",
		);
	if (schedulesOnly && schedules.length > 0)
		imports.push(
			// The scheduler clients of a deployed target; a Local target loads neither (see targetScheduleRuntimeSource).
			...(options.executionTarget === 'local' ? [] : [
				"import { createAwsApplicationScheduleRuntime, startAwsApplicationScheduleQueueRunner } from '@archimancy/runtime-aws/schedule';",
				"import { createKubernetesApplicationScheduleRuntime } from '@archimancy/runtime-kubernetes/schedule';",
			]),
			"import { executeKubernetesApplicationScheduleAdmission } from '@archimancy/runtime-kubernetes/schedule';",
		);
	if (hatchetScheduleBindings.length > 0)
		imports.push(
			"import { createHatchetApplicationScheduleRuntime } from '@archimancy/runtime-hatchet';",
		);
	if (rivetScheduleBindings.length > 0)
		imports.push(
			"import { createRivetApplicationScheduleRuntime } from '@archimancy/runtime-rivet/scheduler';",
			"import { executePostgresApplicationScheduleAdmission } from '@archimancy/runtime-postgres/schedule-occurrence';",
			"import { createPostgresApplicationScheduleStateAuthority } from '@archimancy/runtime-postgres/schedule-state';",
		);
	if (durableScheduleTargets.length > 0 || actorWorkflowTargets.length > 0 || scheduleWorkflowBindings)
		imports.push(
			"import { validateApplicationAdmissionContextV1 } from '@archimancy/core';",
		);
	if (durableScheduleTargets.length > 0 || actorWorkflowTargets.length > 0 || actors.length > 0 || scheduleWorkflowBindings)
		imports.push(
			"import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime';",
		);
	if (scheduleWorkflowBindings)
		imports.push(
			"import { canonicalJsonV1String as scheduledWorkflowCanonicalJson } from '@archimancy/core';",
			"import { createHash as scheduledWorkflowHash } from 'node:crypto';",
			"import { normalizeSchema } from '@archimancy/sdk';",
		);
	if (needsWorkflowGateway && workflowGateway?.kind === 'kubernetes')
		imports.push("import { readFile } from 'node:fs/promises';");
	if (needsWorkflowGateway && workflowGateway?.kind === 'local')
    imports.push("import { resolveArchimancyLocalWorkflowGatewayEndpoint } from '@archimancy/server/local-resource';");
	if (actors.length > 0)
		imports.push(
			"import { actor, actorState, createApplicationActor, createApplicationActorTurnAuthority, executeApplicationActorAlarm, executeApplicationActorInvocation, executeApplicationActorRealtime, installApplicationActorInvocationAuthorityResolver, installApplicationActorRuntimeResolver, isApplicationCapabilityUnavailableError, stageApplicationManagedWorkflowStart, withApplicationActorTurnAuthority } from '@archimancy/archimancy/actor-runtime';",
			"import { applicationCausalPrincipalContext, canonicalJsonV1Value, validateApplicationAuthorizationReceipt } from '@archimancy/core';",
			"import { applicationOperationInputDigest } from '@archimancy/archimancy/operation-runtime';",
			"import { createPersistentLocalApplicationActorRuntime } from '@archimancy/archimancy/actor-runtime-local';",
			"import { createApplicationEventLogPublisherFromEnvironment } from '@archimancy/archimancy/event-log-runtime';",
			"import { createCelldApplicationActorRuntime, signCelldActorConnectionTicket } from '@archimancy/runtime-celld';",
			"import { normalizeSchema } from '@archimancy/sdk';",
		);
	if (publicActors.length > 0) imports.push("import { randomUUID } from 'node:crypto';");
	if (lakehousePublications.length > 0 || lakehouseDatasets.length > 0)
		imports.push(
			"import { createObjectStorageApplicationLakehouseRuntime, executeApplicationLakehousePublication, installApplicationLakehousePublicationRuntimeResolver, installApplicationLakehouseQueryRuntimeResolver } from '@archimancy/archimancy/lakehouse-runtime';",
			...(hasIcebergLakehouse ? ["import { createIcebergApplicationLakehouseRuntime, createIcebergRestCatalogClient, createIcebergS3ObjectStorage, createLocalDirectoryIcebergCatalog, createPolarsIcebergLakehouseEngine, createS3TablesIcebergRestCatalogClient } from '@archimancy/archimancy/lakehouse-iceberg-runtime';"] : []),
			...(actors.length > 0
				? []
				: ["import { normalizeSchema } from '@archimancy/sdk';"]),
		);
	if (actors.length > 0 || lakehousePublications.length > 0 || schedules.length > 0)
		imports.push("import { nodeConstantTimeTextEqual } from '@archimancy/runtime/node-integrity';");
	if (observability || hasCallableProviderOperations)
		imports.push(...generatedApplicationTelemetryImports({
			boundaryRunner: observability,
			carrierCapture: agents.length > 0 || (observability && hasRemoteQueries),
			carrierTransport: observability && hasRemoteQueries,
			providerOperationInstrumentation: hasCallableProviderOperations,
			runtimeIntegrityObserver: observability && (queries.length > 0 || commands.length > 0 || durableScheduleTargets.length > 0 || actorWorkflowTargets.length > 0 || actors.length > 0),
			runtimeImplementation: observability,
		}));
	if (identity.length === 1)
		imports.push(
			"import { createApplicationIdentitySessionHandler } from '@archimancy/identity/server';",
		);
	if (operationCatalog && identityAuthorityDatabaseEnvironment) {
		imports.push(
			generatedCompressedJsonImports,
			"import postgres from 'postgres';",
			generatedSharedPostgresImport,
			"import { createApplicationOperationAuthorityRuntime, admitApplicationProviderIdentityEvidence } from '@archimancy/operations';",
		);
	}
	const identityConfig = objectConfig(
		objectConfig(identity[0]?.config).identity,
	);
	const identityPrivateRuntime = identity[0]
		? applicationPrivateIdentityRuntime(
			graph,
			identity[0],
			applicationFetchGatewayNamespace(graph),
			'fetch.application-host.identity',
		)
		: undefined;
	if (identityPrivateRuntime) {
		Object.assign(files, workflowPrivateProviderModules({
			privateProviderEffects: identityPrivateRuntime.effects,
		}));
		imports.push(
			...identityPrivateRuntime.effects.providers.flatMap((provider) =>
				provider.branches.flatMap((branch) => branch.runtime || branch.callbackRuntime ? [
					`import { createConstructor as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'construct')} } from ${JSON.stringify(`./${privateProviderConstructorModuleFile(provider.provider.id, branch.variant)}`)};`,
					`import { createValidator as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'validate')} } from ${JSON.stringify(`./${privateProviderValidatorModuleFile(provider.provider.id, branch.variant)}`)};`,
				] : []),
			),
			"import { readFile } from 'node:fs/promises';",
		);
		if (!imports.includes("import postgres from 'postgres';")) {
			imports.push("import postgres from 'postgres';");
		}
	}
	const scheduleRuntimeEndpoints = new Map<string, ApplicationRuntimeEndpointDependency>();
	const scheduleSources = schedules.map((scheduleNode) => {
		const callback = scheduleNode.handler
			? graphScheduleCallback(files, imports, scheduleNode, scheduleNode.handler, [...(scheduleNode.feedBindings ?? []).map((binding) => {
				// A captured feed handle reaches the feed's worker, as a route's does, under the occurrence's admission.
				const feedNode = graph.nodes.find((node) => node.id === binding.feed.nodeId);
				if (feedNode?.kind !== "feed") throw new Error(`Schedule ${scheduleNode.id} captures feed ${binding.identifier}, but ${binding.feed.nodeId} is not exported from the entrypoint.`);
				const environmentName = applicationRuntimeEndpointEnvironmentName(feedNode.id);
				scheduleRuntimeEndpoints.set(feedNode.id, { nodeId: feedNode.id, environmentName });
				const statement = "import { createApplicationFeedRuntimeClient } from '@archimancy/archimancy/feed-runtime';";
				if (!imports.includes(statement)) imports.push(statement);
				return {
					path: binding.identifier,
					value: `Object.freeze({ kind: 'applicationFeed', ...createApplicationFeedRuntimeClient({ feed: ${JSON.stringify(feedNode.definition.id)}, endpoint: () => requiredEnv(${JSON.stringify(environmentName)}), internalSecret: () => requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET') }) })`,
				};
			}), ...scheduleWorkflowHandleBindings(graph, scheduleNode, emitJson, options.scheduleHost),
				...scheduleViewHandleBindings(graph, scheduleNode, imports, options.scheduleViews)])
			: scheduleNode.target?.kind === "feedPoll"
				? (() => {
					// The occurrence polls the feed through its worker, under the occurrence's admission, and continues a
					// running resync request after request instead of waiting for the next tick.
					const feedNodeId = scheduleNode.target.feed.nodeId;
					const feedNode = graph.nodes.find((node) => node.id === feedNodeId);
					if (feedNode?.kind !== "feed") throw new Error(`Schedule ${scheduleNode.id} polls missing feed ${feedNodeId}.`);
					const environmentName = applicationRuntimeEndpointEnvironmentName(feedNodeId);
					scheduleRuntimeEndpoints.set(feedNodeId, { nodeId: feedNodeId, environmentName });
					for (const statement of ["import { createApplicationFeedRuntimeClient } from '@archimancy/archimancy/feed-runtime';",
						"import { pollApplicationFeedOccurrence } from '@archimancy/archimancy/feed-runtime';"]) {
						if (!imports.includes(statement)) imports.push(statement);
					}
					return `async (context) => pollApplicationFeedOccurrence(createApplicationFeedRuntimeClient({ feed: ${JSON.stringify(feedNode.definition.id)}, endpoint: () => requiredEnv(${JSON.stringify(environmentName)}), internalSecret: () => requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'), admission: () => context.admission }), context.admission)`;
				})()
			: scheduleNode.target?.kind === "durableStart"
				? (() => {
					if (scheduleNode.target.durable.kind === "job") {
						const target = applicationScheduleJobControllerTarget(
							graph,
							scheduleNode,
							options.scheduleHost,
						);
						if (target.endpointEnvironmentName) {
							scheduleRuntimeEndpoints.set(target.providerNodeId, {
								nodeId: target.providerNodeId, environmentName: target.endpointEnvironmentName,
							});
						}
						if (scheduleNode.target.input.kind === "literal") {
							return `async (context) => startScheduledJob(${JSON.stringify({
								...target,
								input: scheduleNode.target.input.value,
							})}, context)`;
						}
						return `async (input, context) => startScheduledJob({ ...${JSON.stringify(target)}, input }, context)`;
					}
					const target = {
						contract: `${scheduleNode.target.contract.name}.${scheduleNode.target.contract.version}`,
						endpoint: applicationScheduleWorkflowGatewayEndpoint(
							graph,
							scheduleNode,
							options.scheduleHost,
						),
					};
					if (scheduleNode.target.input.kind === "literal") {
						return `async (context) => startScheduledWorkflow(${JSON.stringify({
							...target,
							input: scheduleNode.target.input.value,
						})}, context)`;
					}
					return `async (input, context) => startScheduledWorkflow({ ...${JSON.stringify(target)}, input }, context)`;
				})()
				: (() => { throw new Error(`Schedule ${scheduleNode.id} has neither a handler nor a supported execution target.`); })();
		const definition = scheduleNode.definition;
		const overlapBy = definition.overlapBy
			? graphCallback(
					files,
					imports,
					scheduleNode.id,
					"schedule-overlap-key",
					definition.overlapBy,
				)
			: undefined;
		const scheduleOptions = {
			id: definition.id,
			...(definition.input
				? {
					input: {
						kind: "jsonSchema",
						ref: { kind: "jsonSchema", exportName: `${definition.id}.input` },
						schema: definition.input.jsonSchema,
					},
				}
				: {}),
			...(definition.cron ? { cron: definition.cron } : {}),
			...(definition.every ? { every: definition.every } : {}),
			...(definition.at ? { at: definition.at } : {}),
			timezone: definition.timezone,
			overlap: definition.overlap,
			misfires: definition.misfires,
			maximumLateness: `${definition.maximumLatenessSeconds}s`,
			...(definition.maxRunAgeSeconds !== undefined ? { maxRunAge: `${definition.maxRunAgeSeconds}s` } : {}),
			...(definition.maximumCatchUp ? { maximumCatchUp: definition.maximumCatchUp } : {}),
			retry: { maxAttempts: definition.retry.maxAttempts, maximumAge: `${definition.retry.maximumAgeSeconds}s` },
			requirements: definition.requirements,
		};
		const revalidate = definition.authority
			? graphCallback(
					files,
					imports,
					scheduleNode.id,
					"schedule-authority-revalidate",
					definition.authority.revalidate,
				)
			: undefined;
		const callbackOptions = [
			...(overlapBy ? [`overlapBy: ${overlapBy}`] : []),
			...(revalidate ? [`authority: { runAs: 'principal', revalidate: ${revalidate} }`] : []),
		];
		const optionsSource = callbackOptions.length > 0
			? `{ ...${emitJson(scheduleOptions)}, ${callbackOptions.join(", ")} }`
			: emitJson(scheduleOptions);
		return `{ schedulerNodeId: ${JSON.stringify(scheduleNode.scheduler.nodeId)}, handle: schedule(${optionsSource}, ${callback}) }`;
	});
	const scheduleHost = schedules.length > 0
		? applicationScheduleHost(graph, options.scheduleHost)
		: undefined;
	const actorSources = actors.map((actorNode) => {
		const protocol = actorNode.definition.protocol.map((member) => {
			const input = member.input
				? `runtimeJsonSchema(${emitJson(member.input.jsonSchema)}, ${JSON.stringify(`${actorNode.definition.id}.${member.name}.input`)})`
				: undefined;
			if (member.kind === "command") {
				if (!input || !member.output) throw new Error(`Actor ${actorNode.id}.${member.name} has an incomplete command contract.`);
				return `${JSON.stringify(member.name)}: actor.command({ input: ${input}, output: runtimeJsonSchema(${emitJson(member.output.jsonSchema)}, ${JSON.stringify(`${actorNode.definition.id}.${member.name}.output`)}) })`;
			}
			if (!input) throw new Error(`Actor ${actorNode.id}.${member.name} has no input contract.`);
			const memberConstructor = member.kind === "message"
				? "message"
				: member.kind === "alarm"
					? "alarm"
					: member.kind === "broadcast"
						? "broadcast"
						: member.kind === "connectionMessage"
							? "connectionMessage"
							: member.kind;
			return `${JSON.stringify(member.name)}: actor.${memberConstructor}(${input})`;
		});
		const initialize = actorNode.initialize
			? graphActorCallback(
					files,
					imports,
					actorNode,
					"initialize",
					"actor-initialize",
					actorNode.initialize,
				)
			: undefined;
		const registrations = actorNode.handlers.map(({ member, callback }) => {
			const generated = graphActorCallback(
				files,
				imports,
				actorNode,
				member,
				`actor-${member}`,
				callback,
			);
			return `binding.on[${JSON.stringify(member)}](${generated});`;
		});
		const migrations = actorNode.definition.migrations.map(({ from, callback }) => {
			const generated = graphCallback(files, imports, actorNode.id, `actor-state-migration-${from}`, callback);
			return `${JSON.stringify(from)}: ${generated}`;
		});
		return `(() => {
  const binding = createApplicationActor(${JSON.stringify(actorNode.definition.id)}, {
    key: runtimeActorKeySchema(${emitJson(actorNode.definition.key.jsonSchema)}, ${JSON.stringify(`${actorNode.definition.id}.key`)}),
    state: actorState({
      version: ${actorNode.definition.stateVersion},
      schema: runtimeJsonSchema(${emitJson(actorNode.definition.state.jsonSchema)}, ${JSON.stringify(`${actorNode.definition.id}.state`)}),
      migrate: { ${migrations.join(", ")} },
    }),
    protocol: { ${protocol.join(", ")} },
  });
  ${initialize ? `binding.on.initialize(${initialize});` : ""}
  ${registrations.join("\n  ")}
  return binding;
})()`;
	});
	const publicActorContracts = publicActors.map((actorNode) => ({
		id: actorNode.definition.id,
		protocolRevision: `sha256:${createHash("sha256").update(JSON.stringify({
			stateVersion: actorNode.definition.stateVersion,
			migrationDigest: actorNode.definition.migrationDigest,
			protocol: actorNode.definition.protocol.map(({ name, kind, input, output }) => ({ name, kind, input: input?.jsonSchema, output: output?.jsonSchema })),
		})).digest("hex")}`,
		members: actorNode.definition.protocol.map(({ name, kind }) => ({ name, kind })),
	}));
	const lakehousePublicationSources = lakehousePublications.map((publication) => {
		const dataset = lakehouseDatasets.find(({ providerId }) =>
			providerId === publication.dataset.nodeId,
		);
		if (!dataset) {
			throw new Error(
				`Lakehouse publication ${publication.id} has no local dataset runtime contract.`,
			);
		}
		const transform = graphCallback(
			files,
			imports,
			publication.id,
			"lakehouse-transform",
			publication.transform,
		);
		const partition = publication.partition
			? graphCallback(
					files,
					imports,
					publication.id,
					"lakehouse-partition",
					publication.partition,
				)
			: undefined;
		return `runtimeLakehousePublication({ id: ${JSON.stringify(publication.sourceEventId)}, payload: runtimeJsonSchema(${JSON.stringify(publication.source.jsonSchema)}, ${JSON.stringify(`${publication.sourceEventId}.payload`)}) }, ${JSON.stringify(dataset.qualification)}, ${JSON.stringify(publication.row.jsonSchema)}, ${transform}${partition ? `, ${partition}` : ""})`;
	});
	const authenticationProfile = profiledCallbackConfig(
		identityConfig.authenticationProfile,
		"authentication",
	);
	const identityHttpProfile = profiledCallbackConfig(
		identityConfig.identityHttpProfile,
		"identityHttp",
	);
	const privateProviderInitializer = identityPrivateRuntime
		? generatedWorkflowPrivateProviderRuntime({
				privateProviderEffects: identityPrivateRuntime.effects,
				worker: { deployment: { taskSlots: 2 } },
			}, options.nativeCredentialArtifact !== undefined ? options.nativeCredentialArtifact : (options.surface === 'schedules'
        ? { role: 'reactive', nodeId: applicationScheduleControlIdentity(graph.metadata.name).nodeId } : undefined))
		: '';
	const privateIdentityAuthentication = identityPrivateRuntime
		? privateProviderBindingSource(
				{ privateProviderEffects: identityPrivateRuntime.effects },
				{ ...identityPrivateRuntime.binding, operation: { member: 'authenticate' } },
			)
		: undefined;
	const authenticate =
		identity.length === 1
			? privateIdentityAuthentication ?? (authenticationProfile
				? graphProfiledCallback(
						files,
						imports,
						identity[0]?.id ?? "IdentityProvider",
						"identity",
						authenticationProfile,
					)
				: graphCallback(
						files,
						imports,
						identity[0]?.id ?? "IdentityProvider",
						"identity",
						serializedCallbackConfig(
							identityConfig,
							"authentication",
						),
					))
			: undefined;
	const privateIdentityHttp = identityPrivateRuntime
		? privateProviderBindingSource(
				{ privateProviderEffects: identityPrivateRuntime.effects },
				{ ...identityPrivateRuntime.binding, operation: { member: 'handle' } },
			)
		: undefined;
	const identityHttp =
		identity.length === 1
			? privateIdentityHttp ?? (identityHttpProfile
				? graphProfiledCallback(
						files,
						imports,
						identity[0]?.id ?? "IdentityProvider",
						"identity-http",
						identityHttpProfile,
					)
				: stringConfig(identityConfig.identityHttpSource)
					? graphCallback(
							files,
							imports,
							identity[0]?.id ?? "IdentityProvider",
							"identity-http",
							serializedCallbackConfig(identityConfig, "identityHttp"),
						)
					: undefined)
			: undefined;
	const authenticateCallable = authenticate ? `(${authenticate})` : undefined;
	// Provider-evidence callbacks intentionally return pre-admission facts. Every
	// public Fetch surface must cross the same canonical authority boundary before
	// handing a principal to a runtime gateway; only already-admitted identity
	// implementations may use the callback directly.
	const admittedAuthenticationCallable = operationCatalog && identityAuthorityDatabaseEnvironment
		? "admitApplicationIdentity"
		: authenticateCallable;
	const identityHttpCallable = identityHttp ? `(${identityHttp})` : undefined;
	if (localMcpApprovals?.external && (!authenticateCallable || !applicationGraphUsesIdentityEvidence(graph))) {
		throw new Error('Local MCP external browser OAuth requires a provider-verified IdentityProvider.');
	}

	const querySources = queries.map((query) => {
		if (!query.kubernetes)
			throw new Error(
				`Application query ${query.id} lost its Kubernetes authority.`,
			);
		const callbacks = {
			authorize: graphCallback(files, imports, query.id, "authorize", {
				source: query.authorizationSource,
				...(query.authorizationDependencies
					? { dependencies: query.authorizationDependencies }
					: {}),
				...(query.authorizationLocation
					? { location: query.authorizationLocation }
					: {}),
				...(query.authorizationUnresolved
					? { unresolved: query.authorizationUnresolved }
					: {}),
			}),
			namespace: query.kubernetes.namespaceResolver
				? graphCallback(
						files,
						imports,
						query.id,
						"namespace",
						query.kubernetes.namespaceResolver,
					)
				: undefined,
			labelSelector: query.kubernetes.labelSelector
				? graphCallback(
						files,
						imports,
						query.id,
						"label-selector",
						query.kubernetes.labelSelector,
					)
				: undefined,
			fieldSelector: query.kubernetes.fieldSelector
				? graphCallback(
						files,
						imports,
						query.id,
						"field-selector",
						query.kubernetes.fieldSelector,
					)
				: undefined,
			filter: query.kubernetes.filter
				? graphCallback(
						files,
						imports,
						query.id,
						"filter",
						query.kubernetes.filter,
					)
				: undefined,
			compare: query.kubernetes.compare
				? graphCallback(
						files,
						imports,
						query.id,
						"compare",
						query.kubernetes.compare,
					)
				: undefined,
			project: graphCallback(
				files,
				imports,
				query.id,
				"project",
				query.kubernetes.project,
			),
			limit: query.kubernetes.limit
				? graphCallback(
						files,
						imports,
						query.id,
						"limit",
						query.kubernetes.limit,
					)
				: undefined,
		};
		const model = requiredCrd(graph, query.kubernetes.model.nodeId, query.id);
		const modelNative = query.kubernetes.invocation === "model-native";
		const requestCallback = (callback: string) => `${callback}(request)`;
		const inputCallback = (callback: string) =>
			modelNative
				? `${callback}(request.input, { input: request.input, context: request.context })`
				: requestCallback(callback);
		const valueCallback = (callback: string) =>
			modelNative
				? `${callback}(request.value, { input: request.input, context: request.context })`
				: requestCallback(callback);
		const compareCallback = (callback: string) =>
			modelNative
				? `${callback}(request.left, request.right, { input: request.input, context: request.context })`
				: requestCallback(callback);
		const fixedNamespace = query.kubernetes.namespace
			? applicationFetchGatewayNamespaceSource(query.kubernetes.namespace)
			: undefined;
		const allowedNamespace =
			query.kubernetes.resource.scope === "Namespaced"
				? (fixedNamespace ??
					(callbacks.namespace ? "requiredRuntimeNamespace()" : undefined))
				: undefined;
		if (query.kubernetes.resource.scope === "Namespaced" && !allowedNamespace) {
			throw new Error(
				`Application query ${query.id} must declare a fixed namespace or a namespace resolver bounded to the ApplicationHost namespace.`,
			);
		}
		return `{
      id: ${JSON.stringify(query.publicId ?? `${query.name}.${query.version}`)},
      model: ${JSON.stringify(model.name)},
      resource: ${emitJson(query.kubernetes.resource)},
      inputSchema: ${emitJson(query.input.jsonSchema)},
      outputSchema: ${emitJson(query.output.jsonSchema)},
      budgets: ${emitJson(query.budgets)},
      bounds: ${emitJson({ pageSize: query.kubernetes.pageSize, maxPages: query.kubernetes.maxPages, maxItems: query.kubernetes.maxItems })},
      ${allowedNamespace ? `allowedNamespaces: [${allowedNamespace}],` : ""}
      authorize: (request) => ${callbacks.authorize}(request),
      ${fixedNamespace ? `fixedNamespace: ${fixedNamespace},` : ""}
      ${callbacks.namespace ? `namespace: (request) => ${inputCallback(callbacks.namespace)},` : ""}
      ${callbacks.labelSelector ? `labelSelector: (request) => ${inputCallback(callbacks.labelSelector)},` : ""}
      ${callbacks.fieldSelector ? `fieldSelector: (request) => ${inputCallback(callbacks.fieldSelector)},` : ""}
      ${callbacks.filter ? `filter: (request) => ${valueCallback(callbacks.filter)},` : ""}
      ${callbacks.compare ? `compare: (request) => ${compareCallback(callbacks.compare)},` : ""}
      project: (request) => ${valueCallback(callbacks.project)},
      ${callbacks.limit ? `limit: (request) => ${inputCallback(callbacks.limit)},` : ""}
    }`;
	});
	const commandSources = commands.map((model) => {
		if (!model.create)
			throw new Error(
				`Kubernetes model ${model.id} lost its create authority.`,
			);
		const authorize = graphCallback(
			files,
			imports,
			model.id,
			"create-authorize",
			model.create.authorize,
		);
		const place = graphCallback(
			files,
			imports,
			model.id,
			"create-place",
			model.create.place,
		);
		return `{
      id: ${JSON.stringify(`${model.name}.create`)},
      model: ${JSON.stringify(model.name)},
      resource: ${emitJson(model.resource)},
      inputSchema: ${emitJson(model.create.input.jsonSchema)},
      ${model.resource.scope === "Namespaced" ? "allowedNamespaces: [requiredRuntimeNamespace()]," : ""}
      authorize: (request) => ${authorize}(request),
      place: (request) => ${place}(request),
    }`;
	});
const localGateway =
		authenticate && (queries.length > 0 || commands.length > 0)
			? `createArchimancyKubernetesGateway({
  ...(localResourceClients ?? {}),
  ...(localResourceClients ? {} : { inCluster: true }),
  authenticate: (request) => ${admittedAuthenticationCallable}(request),
  cursorSecret: requiredEnv('ARCHIMANCY_CURSOR_SECRET'),
  observeAdmission: observeRequestAdmission,
  ${observability ? 'observeRuntimeIntegrity: observeApplicationRuntimeIntegrityEnvelope,' : ''}
  ${observability ? `modelTelemetry: {
    run: (model, operation, instance, execute) => runApplicationTelemetryBoundary({ kind: 'model', identity: model, definition: operation, execution: 'model:' + instance, instance, relationship: 'synchronous' }, execute),
  },` : ''}
  ${observability ? `queryTelemetry: {
    run: (query, operation, execute) => runApplicationTelemetryBoundary({ kind: 'query', identity: query, definition: operation, relationship: 'synchronous' }, execute),
  },` : ''}
  commands: [${commandSources.join(",\n")}],
  queries: [${querySources.join(",\n")}],
  onError: (error, operation) => console.error('Archimancy Kubernetes application-host request failed', {
    ...operation,
    error,
  }),
})`
			: "undefined";
	const objectGateway =
		objectStores.length > 0 && authenticate
			? `createApplicationFetchGateway({
  identity: { kind: 'identity-provider', authenticate: (request) => ${admittedAuthenticationCallable}(request) },
  cursorSecret: requiredEnv('ARCHIMANCY_CURSOR_SECRET'),
  ${publicBasePath ? `basePath: ${JSON.stringify(publicBasePath)},` : ''}
  ${hideFrameworkRoutes ? 'hideFrameworkRoutes: true,' : ''}
  observeAdmission: observeRequestAdmission,
  objects: [${objectStores.map(store => objectStoreGatewaySource(store, publicationQueryIds.get(store.publicationQuery?.nodeId ?? ''))).join(",\n")}],
})`
			: "undefined";
const agentGateway =
		agents.length > 0 && authenticate
			? `createApplicationAIAgentGateway({
  application: ${JSON.stringify(graph.metadata.name)},
  secret: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
  targets: ${emitJson(agentTargets)}.map((target) => ({ ...target, baseUrl: materializeRemoteBaseUrl(target.baseUrl, target.endpointEnvironmentName) })),
  authenticate: async (request) => {
    const admission = await ${admittedAuthenticationCallable}(request);
    if (admission === undefined) return undefined;
    return { ...admission, trustedContext: admission.trustedContext ?? {} };
  },
  // Agent invocation is an authenticated application surface. Tool execution
  // remains independently constrained by service grants, workload envelopes,
  // and the per-run ExecutionPrincipal admitted by the agent runtime.
  authorize: ({ admission }) => admission.principal.audience.includes(${JSON.stringify(graph.metadata.name)}),
  ${observability ? 'captureTelemetry: () => captureApplicationTelemetryContext(),' : ''}
  observeAdmission: observeRequestAdmission,
  onError: (error) => console.error('Archimancy AI agent gateway admission failed', {
    name: error instanceof Error ? error.name : 'Error',
    message: error instanceof Error ? error.message : String(error),
  }),
})`
			: "undefined";
	const targetScheduleRuntimeSource = schedulesOnly && schedules.length > 0
		? `${options.executionTarget === 'local' ? `// A Local target schedules through the Local runtime: no AWS or Kubernetes scheduler client is bundled.
const awsScheduleRuntime = undefined;
const awsScheduleRunner = undefined;
const kubernetesScheduleProviderIds = new Set();
const kubernetesScheduleRuntime = undefined;
` : `const awsScheduleConfiguration = process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'aws' && defaultApplicationSchedules.length > 0
  ? {
      applicationId: process.env.ARCHIMANCY_APPLICATION_NAME ?? ${JSON.stringify(graph.metadata.name)},
      environmentId: process.env.ARCHIMANCY_ENVIRONMENT_ID ?? 'default',
      region: process.env.AWS_REGION,
      queueUrl: process.env.ARCHIMANCY_AWS_SCHEDULE_QUEUE_URL ?? '',
      queueArn: process.env.ARCHIMANCY_AWS_SCHEDULE_QUEUE_ARN ?? '',
      deadLetterQueueArn: process.env.ARCHIMANCY_AWS_SCHEDULE_DLQ_ARN ?? '',
      groupName: process.env.ARCHIMANCY_AWS_SCHEDULE_GROUP ?? '',
      executionRoleArn: process.env.ARCHIMANCY_AWS_SCHEDULE_ROLE_ARN ?? '',
      databaseUrl: process.env.ARCHIMANCY_SCHEDULE_DATABASE_URL ?? '',
    }
  : undefined;
const awsScheduleRuntime = awsScheduleConfiguration
  ? await createAwsApplicationScheduleRuntime(awsScheduleConfiguration, { admissionRunner: scheduleAdmissionRunner })
  : undefined;
const disposeAwsScheduleRuntime = awsScheduleRuntime
  ? installApplicationScheduleRuntimeResolver((schedulerNodeId) => schedulerNodeId === 'provider.scheduler' ? awsScheduleRuntime : undefined)
  : undefined;
void disposeAwsScheduleRuntime;
const awsScheduleRunner = awsScheduleConfiguration
  ? await startAwsApplicationScheduleQueueRunner({
      configuration: awsScheduleConfiguration,
      execute: async (admission, signal) => {
        const handle = defaultApplicationSchedules.find((candidate) => candidate.definition.id === admission.definitionId);
        if (!handle) throw new Error('AWS Scheduler admitted unknown definition ' + admission.definitionId + '.');
        return executeApplicationScheduleAdmission(handle, admission, signal, scheduleAdmissionRunner);
      },
      onError: (error) => {
        void observeScheduleAdmission('rejected', undefined, error);
        console.error(JSON.stringify({
          event: 'archimancy-aws-schedule-admission-failed',
          error: applicationAdmissionRejectionCodeV1(error),
        }));
      },
    })
  : undefined;
void awsScheduleRunner;
const kubernetesScheduleProviderIds = new Set(${JSON.stringify(kubernetesScheduleProviderIds)});
const kubernetesScheduleRuntime = process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'kubernetes' && kubernetesScheduleProviderIds.size > 0
  ? await createKubernetesApplicationScheduleRuntime({
      applicationId: process.env.ARCHIMANCY_APPLICATION_NAME ?? ${JSON.stringify(graph.metadata.name)},
      environmentId: process.env.ARCHIMANCY_ENVIRONMENT_ID ?? process.env.ARCHIMANCY_NAMESPACE ?? 'default',
      namespace: process.env.ARCHIMANCY_NAMESPACE ?? ${JSON.stringify(scheduleHost?.namespace ?? graph.metadata.namespace ?? 'default')},
      admissionEndpoint: ${JSON.stringify(scheduleHost?.admissionEndpoint ?? '')},
      authorizationSecretName: ${JSON.stringify(`${kubernetesName(graph.metadata.name)}-internal-operation`)},
      inCluster: true,
      serviceAccountName: ${JSON.stringify(scheduleHost?.serviceAccountName ?? kubernetesName(`${graph.metadata.name}-schedule-control`))},
      databaseUrl: process.env.ARCHIMANCY_SCHEDULE_DATABASE_URL ?? '',
      admissionRunner: scheduleAdmissionRunner,
    })
  : undefined;
const disposeKubernetesScheduleRuntime = kubernetesScheduleRuntime
  ? installApplicationScheduleRuntimeResolver((schedulerNodeId) => kubernetesScheduleProviderIds.has(schedulerNodeId) ? kubernetesScheduleRuntime : undefined)
  : undefined;
void disposeKubernetesScheduleRuntime;
`}${hatchetScheduleBindings.length > 0 ? `const hatchetScheduleRuntimeEntries = await Promise.all(${JSON.stringify(hatchetScheduleBindings)}.map(async (binding) => {
  const handles = applicationScheduleBindings
    .filter((entry) => entry.schedulerNodeId === binding.providerId)
    .map((entry) => entry.handle);
  if (handles.length !== binding.scheduleIds.length) {
    throw new Error('Hatchet Scheduler ' + binding.providerId + ' could not resolve its complete generated schedule set.');
  }
  const tlsStrategy = ${options.executionTarget === 'local' ? 'requiredEnv(binding.tlsEnvironment)' : 'process.env[binding.tlsEnvironment] ?? binding.tlsStrategy'};
  if (tlsStrategy !== 'tls' && tlsStrategy !== 'none') {
    throw new Error('Hatchet Scheduler ' + binding.providerId + ' has invalid TLS strategy ' + JSON.stringify(tlsStrategy) + '.');
  }
  const runtime = await createHatchetApplicationScheduleRuntime({
    applicationId: process.env.ARCHIMANCY_APPLICATION_NAME ?? ${JSON.stringify(graph.metadata.name)},
    environmentId: process.env.ARCHIMANCY_ENVIRONMENT_ID ?? process.env.ARCHIMANCY_NAMESPACE ?? 'default',
    schedulerNodeId: binding.providerId,
    knownDefinitionIds: applicationScheduleBindings.map((entry) => entry.handle.definition.id),
    databaseUrl: process.env.ARCHIMANCY_SCHEDULE_DATABASE_URL ?? '',
    ...(${options.executionTarget === 'local' ? '{ token: requiredEnv(binding.tokenEnvironment) }' : "process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'kubernetes' ? { tokenFile: binding.tokenFile } : { token: process.env[binding.tokenEnvironment] ?? process.env.HATCHET_CLIENT_TOKEN }"}),
    provider: {
      kind: 'hatchet-scheduler',
      workflowEngine: {
        kind: 'hatchet',
        hostPort: ${options.executionTarget === 'local' ? 'requiredEnv(binding.hostPortEnvironment)' : 'process.env[binding.hostPortEnvironment] ?? binding.hostPort'},
        apiUrl: ${options.executionTarget === 'local' ? 'requiredEnv(binding.apiUrlEnvironment)' : 'process.env[binding.apiUrlEnvironment] ?? binding.apiUrl'},
        tls: tlsStrategy === 'tls',
      },
    },
    admissionRunner: scheduleAdmissionRunner,
  }, handles);
  return [binding.providerId, runtime];
}));
const hatchetScheduleRuntimes = new Map(hatchetScheduleRuntimeEntries);
const disposeHatchetScheduleRuntime = hatchetScheduleRuntimes.size > 0
  ? installApplicationScheduleRuntimeResolver((schedulerNodeId) => hatchetScheduleRuntimes.get(schedulerNodeId))
  : undefined;
void disposeHatchetScheduleRuntime;` : ""}${rivetScheduleBindings.length > 0 ? `
const rivetScheduleRuntimeEntries = await Promise.all(${JSON.stringify(rivetScheduleBindings)}.map(async (binding) => {
  const handles = applicationScheduleBindings
    .filter((entry) => entry.schedulerNodeId === binding.providerId)
    .map((entry) => entry.handle);
  if (handles.length !== binding.scheduleIds.length) {
    throw new Error('Rivet Scheduler ' + binding.providerId + ' could not resolve its complete generated schedule set.');
  }
  const applicationId = process.env.ARCHIMANCY_APPLICATION_NAME ?? ${JSON.stringify(graph.metadata.name)};
  const environmentId = process.env.ARCHIMANCY_ENVIRONMENT_ID ?? process.env.ARCHIMANCY_NAMESPACE ?? 'default';
  const databaseUrl = process.env.ARCHIMANCY_SCHEDULE_DATABASE_URL ?? '';
  const endpoint = process.env[binding.endpointEnvironment] ?? binding.endpoint ?? process.env.ARCHIMANCY_RIVET_ENDPOINT;
  if (!endpoint) {
    throw new Error('Rivet Scheduler ' + binding.providerId + ' requires a Rivet engine endpoint (' + binding.endpointEnvironment + ').');
  }
  const namespace = process.env[binding.namespaceEnvironment] ?? binding.namespace;
  const pool = process.env[binding.poolEnvironment] ?? binding.pool;
  const token = optionalEnv(binding.tokenEnvironment) ?? optionalEnv('ARCHIMANCY_RIVET_TOKEN');
  const stateAuthority = createPostgresApplicationScheduleStateAuthority({
    databaseUrl,
    applicationId,
    environmentId,
  });
  const runtime = await createRivetApplicationScheduleRuntime({
    applicationId,
    environmentId,
    schedulerNodeId: binding.providerId,
    knownDefinitionIds: applicationScheduleBindings.map((entry) => entry.handle.definition.id),
    connection: {
      endpoint,
      namespace,
      pool,
      ...(token ? { token } : {}),
    },
    stateAuthority,
    ownsStateAuthority: true,
    occurrenceExecutor: ({ handle, admission, signal, admissionRunner }) =>
      executePostgresApplicationScheduleAdmission({
        databaseUrl,
        handle,
        admission,
        ...(signal ? { signal } : {}),
        ...(admissionRunner ? { admissionRunner } : {}),
      }),
    admissionRunner: scheduleAdmissionRunner,
  }, handles);
  return [binding.providerId, runtime];
}));
const rivetScheduleRuntimes = new Map(rivetScheduleRuntimeEntries);
const disposeRivetScheduleRuntime = rivetScheduleRuntimes.size > 0
  ? installApplicationScheduleRuntimeResolver((schedulerNodeId) => rivetScheduleRuntimes.get(schedulerNodeId))
  : undefined;
void disposeRivetScheduleRuntime;` : ""}

function generatedScheduleRuntimeFor(schedulerNodeId) {
  const runtime = (schedulerNodeId === 'provider.scheduler' ? awsScheduleRuntime : undefined)
    ?? (kubernetesScheduleProviderIds.has(schedulerNodeId) ? kubernetesScheduleRuntime : undefined)
    ${hatchetScheduleBindings.length > 0 ? '?? hatchetScheduleRuntimes.get(schedulerNodeId)' : ''}
    ${rivetScheduleBindings.length > 0 ? '?? rivetScheduleRuntimes.get(schedulerNodeId)' : ''};
  if (!runtime) throw Object.assign(new Error('Schedule management references an unavailable provider.'), { code: 'SCHEDULE_PROVIDER_UNAVAILABLE', status: 503 });
  return runtime;
}`
		: "";
	files["gateway.generated.ts"] = jsonPool.finalize(`${generatedMainModuleEnteredSource}
${[...new Set(imports)].join("\n")}
${jsonPool.declarationsPlaceholder}

${generatedRequiredEnvSource}

function optionalEnv(name) {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

${privateProviderInitializer}

${needsWorkflowGateway ? `const scheduledWorkflowAdmission = createSignedEnvelopeCodec({
  purpose: 'archimancy.workflow-gateway-admission/v1',
  keys: staticSignedEnvelopeKeyProvider({
    current: {
      id: 'application-internal-operation',
      key: signedEnvelopeUtf8Key(requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET')),
    },
  }),
  validatePayload: value => validateApplicationAdmissionContextV1(value),
  ${observability ? 'observe: observeApplicationRuntimeIntegrityEnvelope,' : ''}
  maximumEncodedBytes: 32_768,
  maximumLifetimeMs: 60_000,
});

async function scheduledWorkflowGatewayToken() {
  ${workflowGateway?.kind === 'local' ? "return requiredEnv('ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN');" : ''}
  ${workflowGateway?.kind === 'local' ? '' : `
  const value = (await readFile(
    requiredEnv('ARCHIMANCY_WORKFLOW_GATEWAY_TOKEN_FILE'),
    'utf8',
  )).trim();
  if (!value) throw new Error('Workflow gateway service-account token is empty.');
  return value;`}
}` : ''}

${needsWorkflowGateway && (workflowScheduleTargets.length > 0 || scheduleWorkflowBindings) ? `async function scheduledWorkflowGatewayRequest(endpoint, path, options = {}) {
  const base = ${workflowGateway?.kind === 'local' ? "resolveArchimancyLocalWorkflowGatewayEndpoint(endpoint, requiredEnv('ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS'))" : 'endpoint'};
  // Only an idempotent request is retried: a start carries its idempotency key, and reads are safe.
  const maximumAttempts = options.idempotencyKey || (options.method ?? 'GET') === 'GET' ? 3 : 1;
  let lastFailure;
  for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
    try {
      const response = await fetch(base + path, {
        method: options.method ?? 'GET',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer ' + await scheduledWorkflowGatewayToken(),
          ...(options.admissionHeader ? { 'x-archimancy-workflow-admission': await scheduledWorkflowAdmission.sign(options.admissionHeader, { expiresInMs: 60_000 }) } : {}),
          ...(options.body ? { 'content-type': 'application/json' } : {}),
          ...(options.idempotencyKey ? { 'idempotency-key': options.idempotencyKey } : {}),
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)])
          : AbortSignal.timeout(15_000),
      });
      const value = await response.json().catch(() => ({}));
      if (response.ok) return value;
      if (![502, 503, 504].includes(response.status) || attempt === maximumAttempts) {
        throw Object.assign(new Error(
          'Workflow gateway request failed with HTTP ' + response.status
            + ': ' + String(value?.error ?? 'request-failed'),
        ), { retryable: false });
      }
      lastFailure = new Error('Workflow gateway temporarily unavailable.');
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      if (error?.retryable === false) throw error;
      lastFailure = error;
      if (attempt === maximumAttempts) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(1_000, attempt * 100)));
  }
  throw lastFailure ?? new Error('Workflow gateway request failed.');
}

/** Admits one run of a workflow contract under a schedule occurrence; the gateway returns the run it keys. */
async function startScheduledWorkflowRun(endpoint, contract, input, idempotencyKey, context) {
  const value = await scheduledWorkflowGatewayRequest(
    endpoint,
    '/v1/workflows/' + encodeURIComponent(contract) + '/runs',
    {
      method: 'POST',
      idempotencyKey,
      signal: context.signal,
      body: {
        input,
        metadata: {
          idempotencyKey,
          correlationId: context.admission.correlationId,
          causationId: context.occurrenceId,
          ...(context.admission.trace?.traceparent
            ? { traceparent: context.admission.trace.traceparent }
            : {}),
          trustedContext: context.admission.trustedContext,
        },
        admission: await scheduledWorkflowAdmission.sign(
          context.admission,
          { expiresInMs: 60_000 },
        ),
      },
    },
  );
  if (!value || typeof value !== 'object' || typeof value.id !== 'string'
    || typeof value.admittedAt !== 'string') {
    throw new Error('Workflow gateway returned an invalid scheduled run reference.');
  }
  return value;
}` : ''}

${workflowScheduleTargets.length > 0 ? `async function startScheduledWorkflow(target, context) {
  const run = await startScheduledWorkflowRun(target.endpoint, target.contract, target.input, context.occurrenceId, context);
  return Object.freeze({
    workflow: target.contract,
    run: run.id,
    admittedAt: run.admittedAt,
    occurrenceId: context.occurrenceId,
  });
}` : ''}

${scheduleHandleScope ? `const scheduledHandleScope = new AsyncLocalStorage();

/** Runs a schedule handler with its occurrence in scope, so the workflow and view handles it captures act under it. */
function scheduledHandleCallback(callback) {
  return (...args) => {
    const context = args[args.length - 1];
    return scheduledHandleScope.run({ context, occurrences: new Map() }, () => callback(...args));
  };
}

function scheduledHandleOccurrence(label) {
  const scope = scheduledHandleScope.getStore();
  if (!scope) throw new Error(label + ' was called outside the schedule occurrence that captured it.');
  return scope;
}` : ''}

${scheduleWorkflowBindings ? `
function scheduledWorkflowValidator(jsonSchema, exportName) {
  const schema = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName }, schema: jsonSchema }, exportName);
  return (value) => {
    const result = schema.validate(value);
    if (!result.ok) throw createApplicationSchemaValidationFailure('Invalid ' + exportName + ': ' + result.error.message, result.error);
    return result.value;
  };
}

/**
 * A workflow or task handle a schedule handler captured. Each start is admitted by the private workflow gateway
 * under the running occurrence. An explicit idempotency key names the run as written; without one, the run is keyed
 * by the occurrence, the input and its call order, so a retried occurrence reaches the same runs.
 */
function scheduledWorkflowHandle(kind, contract, revision, inputJsonSchema, outputJsonSchema, endpoint) {
  const validateInput = scheduledWorkflowValidator(inputJsonSchema, contract + '.input');
  const validateOutput = scheduledWorkflowValidator(outputJsonSchema, contract + '.output');
  const occurrenceScope = () => scheduledHandleOccurrence('Workflow ' + contract);
  const runKey = (scope, input, metadata) => {
    if (typeof metadata?.idempotencyKey === 'string' && metadata.idempotencyKey.trim()) return metadata.idempotencyKey;
    const ordinal = (scope.occurrences.get(contract) ?? 0) + 1;
    scope.occurrences.set(contract, ordinal);
    const digest = scheduledWorkflowHash('sha256').update(scheduledWorkflowCanonicalJson(input)).digest('hex');
    return scope.context.occurrenceId + ':' + contract + ':' + digest + ':' + ordinal;
  };
  const observe = (scope, runId, options) => scheduledWorkflowGatewayRequest(
    endpoint,
    '/v1/workflows/' + encodeURIComponent(contract) + '/runs/' + encodeURIComponent(runId),
    { admissionHeader: scope.context.admission, signal: options?.signal ?? scope.context.signal },
  ).then((observation) => {
    if (!observation || typeof observation !== 'object' || typeof observation.phase !== 'string') {
      throw new Error('Workflow gateway returned an invalid observation.');
    }
    return observation;
  });
  const result = async (scope, runId, options = {}) => {
    const timeoutMs = options.timeoutMs ?? 30_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
      throw new Error('Workflow observation timeout must be an integer from 1 to 120000 milliseconds.');
    }
    const startedAt = Date.now();
    while (true) {
      const signal = options.signal ?? scope.context.signal;
      if (signal?.aborted) throw signal.reason ?? new Error('Workflow result observation was cancelled.');
      const observation = await observe(scope, runId, options);
      if (observation.phase === 'Succeeded') return validateOutput(observation.result);
      if (['Failed', 'Cancelled', 'TimedOut'].includes(observation.phase)) {
        throw new Error(observation.error?.message ?? 'Workflow ' + contract + ' completed in terminal phase ' + observation.phase + '.');
      }
      if (Date.now() - startedAt >= timeoutMs) throw new Error('Workflow ' + contract + ' result observation timed out.');
      await new Promise(resolve => setTimeout(resolve, Math.min(options.pollIntervalMs ?? 250, 2_000)));
    }
  };
  const runHandle = (scope, runId, idempotencyKey) => {
    const reference = Object.freeze({ provider: 'workflow', workflow: contract, run: runId });
    return Object.freeze({
      id: runId,
      reference,
      workflowRevision: revision,
      __idempotencyKey: idempotencyKey,
      result: options => result(scope, runId, options),
      observe: async options => Object.freeze({ ...(await observe(scope, runId, options)), reference, workflowRevision: revision }),
      cancel: options => scheduledWorkflowGatewayRequest(
        endpoint,
        '/v1/workflows/' + encodeURIComponent(contract) + '/runs/' + encodeURIComponent(runId),
        { method: 'DELETE', idempotencyKey: 'cancel:' + runId, admissionHeader: scope.context.admission, signal: options?.signal ?? scope.context.signal },
      ).then(() => undefined),
    });
  };
  const start = async (input, metadata) => {
    const scope = occurrenceScope();
    const value = validateInput(input);
    const idempotencyKey = runKey(scope, value, metadata);
    const run = await startScheduledWorkflowRun(endpoint, contract, value, idempotencyKey, scope.context);
    return runHandle(scope, run.id, idempotencyKey);
  };
  const run = async (input, metadata, resultOptions) => (await start(input, metadata)).result(resultOptions);
  const attach = async (reference, admittedAt) => {
    const scope = occurrenceScope();
    const runId = typeof reference === 'string'
      ? (() => {
          const normalized = reference.trim();
          if (!normalized || normalized !== reference) throw new Error('Workflow attachment requires a retained provider run ID.');
          return normalized;
        })()
      : (() => {
          if (!reference || typeof reference !== 'object' || reference.provider !== 'workflow' || reference.workflow !== contract || typeof reference.run !== 'string' || !reference.run.trim()) {
            throw new Error('Workflow ' + contract + ' cannot attach reference ' + JSON.stringify(reference) + '.');
          }
          return reference.run;
        })();
    const observation = await observe(scope, runId);
    if (admittedAt !== undefined) {
      const parsed = new Date(admittedAt);
      if (typeof admittedAt !== 'string' || !admittedAt || Number.isNaN(parsed.getTime())) {
        throw new Error('Workflow attachment requires a valid retained admittedAt timestamp.');
      }
      if (new Date(observation.admittedAt).toISOString() !== parsed.toISOString()) {
        throw new Error('Workflow attachment admission time does not match the retained run.');
      }
    }
    return runHandle(scope, runId, undefined);
  };
  const unavailable = (operation) => () => {
    throw new Error('Workflow ' + contract + '.' + operation + '(...) is not available from a schedule handler; declare the schedule in the application graph.');
  };
  return Object.assign(run, {
    kind: kind === 'task' ? 'applicationTask' : 'applicationWorkflow',
    definition: Object.freeze({ id: contract, name: contract, version: revision }),
    run,
    start,
    attach,
    schedule: unavailable('schedule'),
    reconcile: unavailable('reconcile'),
  });
}` : ''}

${jobScheduleTargets.length > 0 ? `const scheduledJobAdmission = createSignedEnvelopeCodec({
  purpose: 'archimancy.job-controller-admission/v1',
  keys: staticSignedEnvelopeKeyProvider({
    current: {
      id: 'application-internal-operation',
      key: signedEnvelopeUtf8Key(requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET')),
    },
  }),
  validatePayload: value => validateApplicationAdmissionContextV1(value),
  ${observability ? 'observe: observeApplicationRuntimeIntegrityEnvelope,' : ''}
  maximumEncodedBytes: 32_768,
  maximumLifetimeMs: 60_000,
});

async function startScheduledJob(target, context) {
  const idempotencyKey = context.occurrenceId;
  const endpoint = target.endpointEnvironmentName
    ? new URL('/v1/jobs', requiredEnv(target.endpointEnvironmentName)).toString()
    : target.endpoint;
  let lastFailure;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer ' + requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          apiVersion: 'archimancy.jobControllerRequest/v1alpha1',
          providerNodeId: target.providerNodeId,
          action: 'start',
          job: target.job,
          input: target.input,
          invocation: {
            idempotencyKey,
            admissionEnvelope: await scheduledJobAdmission.sign(
              context.admission,
              { expiresInMs: 60_000 },
            ),
          },
        }),
        signal: AbortSignal.any([context.signal, AbortSignal.timeout(15_000)]),
      });
      const envelope = await response.json().catch(() => ({}));
      const value = envelope?.result;
      if (response.ok && envelope?.ok === true) {
        if (!value || typeof value !== 'object' || value.job !== target.job
          || typeof value.runId !== 'string' || typeof value.admittedAt !== 'string') {
          throw new Error('Job controller returned an invalid scheduled run reference.');
        }
        return Object.freeze({ ...value, occurrenceId: context.occurrenceId });
      }
      if (![502, 503, 504].includes(response.status) || attempt === 3) {
        throw new Error(
          'Scheduled Job controller request failed with HTTP ' + response.status
            + ': ' + String(envelope?.error ?? 'request-failed'),
        );
      }
      lastFailure = new Error('Scheduled Job controller temporarily unavailable.');
    } catch (error) {
      if (context.signal.aborted) throw context.signal.reason ?? error;
      lastFailure = error;
      if (attempt === 3) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(1_000, attempt * 100)));
  }
  throw lastFailure ?? new Error('Scheduled Job controller request failed.');
}` : ''}

${actors.length > 0 || lakehousePublications.length > 0 || lakehouseDatasets.length > 0 ? `function runtimeJsonSchema(schema, exportName) {
  return { kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName }, schema };
}

${actors.length > 0 ? `
const actorWorkloadAuthority = new Map(${emitJson(actorWorkloadAuthority.map((envelope) => [envelope.id, envelope]))});
function runtimeActorKeySchema(schema, exportName) {
  const normalized = normalizeSchema(runtimeJsonSchema(schema, exportName), exportName);
  return {
    json: schema,
    assert(value) {
      const result = normalized.validate(value);
      if (!result.ok) throw createApplicationSchemaValidationFailure(result.error.message, result.error);
      if (typeof result.value !== 'string' || result.value.length === 0) throw new Error(exportName + ' must be a non-empty string.');
      return result.value;
    },
  };
}

${generatedApplicationInternalActorAuthorizationSource({ observability })}

async function authorizeDeliveredApplicationActorAlarm(alarm, binding) {
  const admittedKey = binding.reference(alarm.key).key;
  const declared = binding.protocol[alarm.member]?.input;
  if (!declared) throw new Error('Actor alarm has no runtime input schema.');
  const validation = normalizeSchema(declared, alarm.actor + '.' + alarm.member + '.input').validate(alarm.input);
  if (!validation.ok) throw createApplicationSchemaValidationFailure(validation.error.message, validation.error);
  const admittedInput = validation.value;
  const authority = alarm.authority;
  const receipt = authority?.authorizationReceipt;
  const operationId = 'archimancy://actors/' + alarm.actor + '/operations/' + alarm.member;
  const target = { kind: 'target', model: alarm.actor, identity: { key: admittedKey } };
  if (!receipt || receipt.apiVersion !== 'archimancy.authorizationReceipt/v1alpha1'
    || receipt.operationId !== operationId
    || receipt.inputDigest !== applicationOperationInputDigest(admittedInput)
    || applicationOperationInputDigest(receipt.target) !== applicationOperationInputDigest(target)
    || receipt.trustedContextDigest !== authority.trustedContextDigest) {
    throw new Error('Actor alarm authority does not match the persisted target and input.');
  }
  const revalidated = await operationAuthority.revalidate(
    receipt,
    'execution',
    authority.trustedContextDigest,
  );
  if (!revalidated.allowed) throw new Error(revalidated.code + ': ' + revalidated.message);
  return {
    key: admittedKey,
    input: admittedInput,
    authority,
  };
}

async function authorizeDeliveredApplicationActorRealtime(admission, binding) {
  const admittedKey = binding.reference(admission.key).key;
  const declared = binding.protocol[admission.member]?.input;
  if (!declared) throw new Error('Actor realtime member has no runtime input schema.');
  const validation = normalizeSchema(declared, admission.actor + '.' + admission.member + '.input').validate(admission.input);
  if (!validation.ok) throw createApplicationSchemaValidationFailure(validation.error.message, validation.error);
  const admittedInput = validation.value;
  const connectionReceipt = admission.connection?.authorizationReceipt;
  const trustedContextDigest = admission.connection?.trustedContextDigest;
  if (!connectionReceipt || validateApplicationAuthorizationReceipt(connectionReceipt).length > 0
    || connectionReceipt.trustedContextDigest !== trustedContextDigest
    || connectionReceipt.principal.id !== admission.connection?.principal?.id) {
    throw new Error('Actor realtime callback has no complete signed connection authority.');
  }
  const connectionRevalidation = await operationAuthority.revalidate(
    connectionReceipt,
    'execution',
    trustedContextDigest,
  );
  if (!connectionRevalidation.allowed) throw new Error(connectionRevalidation.code + ': ' + connectionRevalidation.message);
  const operationId = 'archimancy://actors/' + admission.actor + '/operations/' + admission.member;
  const target = { kind: 'target', model: admission.actor, identity: { key: admittedKey } };
  const authorization = await operationAuthority.authorize({
    principal: connectionReceipt.principal,
    operationId,
    target,
    audience: ${JSON.stringify(graph.metadata.name)},
    transport: 'control-plane',
    inputDigest: applicationOperationInputDigest(admittedInput),
    trustedContextDigest,
    targetDigest: applicationOperationInputDigest(target),
  });
  if (!authorization.allowed) throw new Error(authorization.code + ': ' + authorization.message);
  return {
    key: admittedKey,
    input: admittedInput,
    connection: {
      ...admission.connection,
      principal: { id: authorization.receipt.principal.id },
      authorizationReceipt: authorization.receipt,
      trustedContextDigest,
    },
  };
}` : ""}` : ""}

let installationSpec: unknown;
function installationBoolean(value, label) {
  if (typeof value === 'boolean') return value;
  const match = /^\\$\\{schema\\.spec\\.([A-Za-z0-9_.]+)\\}$/.exec(value);
  if (!match?.[1]) throw new Error(\`Generated application object store \${label} has an unsupported enabled expression: \${value}\`);
  installationSpec ??= JSON.parse(requiredEnv('ARCHIMANCY_INSTALLATION_SPEC'));
  let current = installationSpec;
  for (const segment of match[1].split('.')) {
    if (!current || typeof current !== 'object' || Array.isArray(current) || !(segment in current)) {
      throw new Error(\`Generated application object store \${label} enabled path \${match[1]} is missing from ARCHIMANCY_INSTALLATION_SPEC.\`);
    }
    current = current[segment];
  }
  if (typeof current !== 'boolean') throw new Error(\`Generated application object store \${label} enabled path \${match[1]} is not boolean.\`);
  return current;
}

const objectStorageProvider = () => ({
  kind: 's3',
  bucket: requiredEnv('ARCHIMANCY_OBJECT_STORAGE_BUCKET'),
  region: requiredEnv('ARCHIMANCY_OBJECT_STORAGE_REGION'),
  ...(optionalEnv('ARCHIMANCY_OBJECT_STORAGE_PREFIX') ? { prefix: optionalEnv('ARCHIMANCY_OBJECT_STORAGE_PREFIX') } : {}),
  ...(optionalEnv('ARCHIMANCY_OBJECT_STORAGE_ENDPOINT') ? { endpoint: optionalEnv('ARCHIMANCY_OBJECT_STORAGE_ENDPOINT') } : {}),
  forcePathStyle: optionalEnv('ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE') === 'true',
});

const runtimeNamespace = process.env.ARCHIMANCY_NAMESPACE;
function requiredRuntimeNamespace() {
  if (!runtimeNamespace) throw new Error('Missing required environment variable ARCHIMANCY_NAMESPACE');
  return runtimeNamespace;
}

${operationCatalog && identityAuthorityDatabaseEnvironment ? `${localAuthority ? `${generatedLocalWebAuthorityRead(localAuthority)}\n` : ''}const operationAuthoritySql = ${generatedSharedPostgresClient(`requiredEnv(${JSON.stringify(identityAuthorityDatabaseEnvironment)})`)};
const operationAuthority = createApplicationOperationAuthorityRuntime({
  schemaMode: 'verify',
  sql: operationAuthoritySql,
  application: ${JSON.stringify(graph.metadata.name)},
  catalog: ${compressedGeneratedJson(operationCatalog)},
  ${localAuthority ? 'authorityManifest: readLocalWebAuthorityManifest(),' : authorityManifest ? `authorityManifest: ${compressedGeneratedJson(authorityManifest)},` : ''}
});
const capabilityObservationState = new Map();
async function observeApplicationCapability(id, domain, subject, state, reason, evidence = {}) {
  const observationTime = Date.now();
  const previous = capabilityObservationState.get(id);
  if (previous?.state === state && previous?.reason === reason && observationTime - previous.at < 30_000) return;
  capabilityObservationState.set(id, { state, reason, at: observationTime });
  await operationAuthority.observe({
    id,
    domain,
    subject,
    authority: 'provider',
    state,
    ...(reason ? { reason } : {}),
    source: 'application-fetch-gateway',
    evidence,
    observedAt: new Date(observationTime).toISOString(),
    expiresAt: new Date(observationTime + 90_000).toISOString(),
  });
}
async function admitApplicationIdentity(request) {
  const admission = await ${authenticateCallable}(request);
  if (admission === undefined) return undefined;
  const principal = admission.principal;
  const admittedPrincipal = admission?.kind === 'provider-identity-evidence'
    ? (await admitApplicationProviderIdentityEvidence(admission, operationAuthority, undefined, { audience: [${JSON.stringify(graph.metadata.name)}] })).principal
    : await operationAuthority.admitPrincipal({
    id: principal.id,
    identity: principal.identity,
    kind: principal.kind,
    authenticationMethod: principal.authenticationMethod,
    audience: principal.audience,
    ...(principal.expiresAt ? { expiresAt: principal.expiresAt } : {}),
    ...(principal.sessionId ? { sessionId: principal.sessionId } : {}),
    ...(principal.clientId ? { clientId: principal.clientId } : {}),
    ...(principal.flowId ? { flowId: principal.flowId } : {}),
    ...(principal.roles ? { roles: principal.roles } : {}),
    ...(principal.attributes ? { attributes: principal.attributes } : {}),
  }, principal.trustedContextDigest);
  await observeApplicationCapability(
    'identity:provider',
    'identity',
    ${JSON.stringify(identity[0]?.name ?? 'IdentityProvider')},
    'ready',
    undefined,
    { admitted: true },
  );
  return {
    trustedContext: admission.trustedContext,
    principal: admittedPrincipal,
  };
}` : `async function observeApplicationCapability() {}`}
const requestAdmissionObservationState = new Map();
async function observeRequestAdmission(observation) {
  const observationTime = Date.now();
  const previous = requestAdmissionObservationState.get(observation.transport);
  if (previous?.state === observation.state && observationTime - previous.at < 30_000) return;
  requestAdmissionObservationState.set(observation.transport, { state: observation.state, at: observationTime });
  console.info(JSON.stringify({ event: 'archimancy-request-admission', ...observation }));
  ${operationCatalog && identityAuthorityDatabaseEnvironment ? `const observedAt = new Date(observationTime);
  try {
    await operationAuthority.observe({
      id: 'request-admission:' + observation.transport,
      domain: 'gateway',
      subject: 'archimancy://request-admission/' + observation.transport,
      authority: 'canonical',
      state: observation.state === 'admitted' ? 'ready' : 'failed',
      ...(observation.rejectionCode ? { reason: observation.rejectionCode } : {}),
      source: 'archimancy-request-admission',
      evidence: observation,
      observedAt: observedAt.toISOString(),
      expiresAt: new Date(observationTime + 90_000).toISOString(),
    });
  } catch (observationError) {
    console.error(JSON.stringify({
      event: 'archimancy-request-admission-observation-failed',
      error: applicationAdmissionRejectionCodeV1(observationError),
    }));
  }` : ''}
}
${authenticate ? `const applicationIdentitySession = createApplicationIdentitySessionHandler({
  authenticate: (request) => ${admittedAuthenticationCallable}(request),
});` : ""}

${queries.length > 0 || commands.length > 0 ? `const localResourceClients = process.env.ARCHIMANCY_LOCAL_RESOURCE_URL && process.env.ARCHIMANCY_LOCAL_RESOURCE_TOKEN
  ? createArchimancyLocalResourceClients({
      baseUrl: process.env.ARCHIMANCY_LOCAL_RESOURCE_URL,
      token: process.env.ARCHIMANCY_LOCAL_RESOURCE_TOKEN,
    })
  : undefined;` : `const localResourceClients = undefined;`}
const localGateway = ${localGateway};
const objectGateway = ${objectGateway};
const remoteEndpointOwners = new Map(${emitJson([...remoteRoutes.health, ...agentTargets].map(({ nodeId, endpointEnvironmentName }) => [endpointEnvironmentName, nodeId]))});
const materializeRemoteBaseUrl = (baseUrl, endpointEnvironmentName) => {
  const issued = process.env[endpointEnvironmentName];
  // The compiler's execution target, not a runtime deployment-target variable.
  if (${JSON.stringify(options.executionTarget === 'local')} && !issued) {
    const receiver = String(remoteEndpointOwners.get(endpointEnvironmentName) ?? '<unresolved>').slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?');
    throw new Error('LOCAL_RUNTIME_ENDPOINT_PROJECTION_MISSING: ' + endpointEnvironmentName + '; receiver=' + receiver);
  }
  const selected = issued || baseUrl;
  if (!selected.includes(${JSON.stringify(applicationRuntimeNamespaceMarker)})) return selected;
  if (!runtimeNamespace) throw new Error('Missing required environment variable ARCHIMANCY_NAMESPACE');
  return selected.replaceAll(${JSON.stringify(applicationRuntimeNamespaceMarker)}, runtimeNamespace);
};
const remoteRoutes = new Map(${emitJson(remoteRoutes.routes)}.map(([route, baseUrl, endpointEnvironmentName]) => [route, materializeRemoteBaseUrl(baseUrl, endpointEnvironmentName)]));
import { forwardAuthoredHttpRequest } from './http-routing.generated.js';
export { hasApplicationHttpRoute } from './http-routing.generated.js';
export const httpReadPaths = ${emitJson(remoteRoutes.routes.filter(([route]) => route.startsWith('read:') || route.startsWith('read-post:')).map(([route]) => route.slice(route.startsWith('read-post:') ? 10 : 5)))};
const remoteHealth = ${emitJson(remoteRoutes.health.map(receiver => ({ ...receiver, targetWorkloadId: applicationHostHealthWorkloadId(graph, receiver.nodeId) })))}.map(({ name, nodeId, targetWorkloadId, baseUrl, endpointEnvironmentName, path }) => ({ name, targetNodeId: nodeId, targetWorkloadId, baseUrl: materializeRemoteBaseUrl(baseUrl, endpointEnvironmentName), endpointSource: process.env[endpointEnvironmentName] ? 'issued-environment' : 'declared', path }));
const agentGateway = ${agentGateway};
${observability ? generatedApplicationTelemetryRuntimeSource({ application: graph.metadata.name, service: "application-fetch-gateway" }) : ""}
${actors.length > 0 ? `${actorWorkflowTargets.length > 0 ? `function stagedActorWorkflowHandle(kind, contract, inputJsonSchema) {
  const inputSchema = runtimeJsonSchema(inputJsonSchema, contract.id + '.input');
  const start = async (input, metadata) => {
    const validatedInput = normalizeSchema(inputSchema).validate(input);
    if (!validatedInput.ok) {
      throw new Error('Invalid ' + contract.id + '.input: ' + validatedInput.issues.map((issue) => issue.message).join('; '));
    }
    const staged = stageApplicationManagedWorkflowStart({
      kind,
      contract,
      input: validatedInput.value,
      ...(metadata?.idempotencyKey ? { idempotencyKey: metadata.idempotencyKey } : {}),
      ...(metadata ? { metadata } : {}),
    });
    if (!staged) {
      throw new Error('Workflow ' + contract.id + '.start(...) inside an actor binding requires an active actor turn.');
    }
    const unavailable = () => Promise.reject(new Error('Staged workflow start ' + contract.id + ' (' + staged.effectId + ') cannot be observed or cancelled before the surrounding actor turn commits.'));
    return Object.freeze({
      id: staged.effectId,
      reference: Object.freeze({ provider: 'workflow', workflow: contract.id, run: staged.effectId }),
      workflowRevision: contract.version,
      __idempotencyKey: staged.idempotencyKey,
      result: unavailable,
      cancel: unavailable,
      observe: unavailable,
    });
  };
  const unsupported = () => {
    throw new Error('Actor turns cannot synchronously run ' + contract.id + '; use ' + contract.id + '.start(...) to stage a transactional workflow start.');
  };
  return Object.assign(unsupported, { kind: kind === 'task' ? 'applicationTask' : 'applicationWorkflow', run: unsupported, start });
}
const applicationActorWorkflowTargets = new Map(${emitJson(actorWorkflowTargets.map(({ contract, endpoint }) => [contract, endpoint]))});
const deliverApplicationActorWorkflowStart = async (effect) => {
  const declaredEndpoint = applicationActorWorkflowTargets.get(effect.contract.id);
  if (!declaredEndpoint) {
    throw new Error('Actor outbox workflow start references undeclared target ' + effect.contract.id + '.');
  }
  const endpoint = ${workflowGateway?.kind === 'local' ? "resolveArchimancyLocalWorkflowGatewayEndpoint(declaredEndpoint, requiredEnv('ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS'))" : 'declaredEndpoint'};
  const admission = effect.authority?.admission;
  if (!admission) {
    throw new Error('Actor outbox workflow start ' + effect.contract.id + ' requires canonical turn admission.');
  }
  let lastFailure;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      // Refresh the short caller turn deadline for each durable post-commit delivery attempt
      // to match the signed envelope TTL so retries after commit never fail with ADMISSION_DEADLINE_EXPIRED.
      const deliveryAdmission = {
        ...admission,
        deadline: new Date(Date.now() + 60_000).toISOString(),
      };
      const response = await fetch(
        endpoint + '/v1/workflows/' + encodeURIComponent(effect.contract.id) + '/runs',
        {
          method: 'POST',
          headers: {
            accept: 'application/json',
            authorization: 'Bearer ' + await scheduledWorkflowGatewayToken(),
            'content-type': 'application/json',
            'idempotency-key': effect.idempotencyKey,
          },
          body: JSON.stringify({
            input: effect.payload,
            metadata: {
              ...(effect.metadata ?? {}),
              idempotencyKey: effect.idempotencyKey,
              causationId: effect.operationId,
            },
            admission: await scheduledWorkflowAdmission.sign(deliveryAdmission, { expiresInMs: 60_000 }),
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );
      const value = await response.json().catch(() => ({}));
      if (response.ok) return;
      if (![502, 503, 504].includes(response.status) || attempt === 3) {
        throw new Error('Actor workflow gateway start failed with HTTP ' + response.status + ': ' + String(value?.error ?? 'request-failed'));
      }
      lastFailure = new Error('Actor workflow gateway temporarily unavailable.');
    } catch (error) {
      lastFailure = error;
      if (attempt === 3) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(1_000, attempt * 100)));
  }
  throw lastFailure ?? new Error('Actor workflow gateway start failed.');
};
` : ''}const applicationActors = [${actorSources.join(",\n")}];
const applicationActorEventPublisher = createApplicationEventLogPublisherFromEnvironment({
  connectionName: 'application-actor-outbox',
});
const deliverApplicationActorEvent = async (effect) => {
  await applicationActorEventPublisher.publish({
    id: effect.effectId,
    contract: { name: effect.contract.name, version: effect.contract.version },
    payload: effect.payload,
    recordedAt: effect.recordedAt,
    partitionKey: effect.partitionKey,
    causationId: effect.operationId,
  }, 'events');
};
${rivetActors ? `// The selected ActorRuntime.rivet issues ARCHIMANCY_RIVET_*; the workload
// joins that engine and never falls back to local actor state.
const rivetActorEndpoint = optionalEnv('ARCHIMANCY_RIVET_ENDPOINT');
const rivetActorRuntime = rivetActorEndpoint
  ? await (await import('@archimancy/runtime-rivet/actor-runtime')).createRivetApplicationActorRuntime({
      endpoint: rivetActorEndpoint,
      namespace: requiredEnv('ARCHIMANCY_RIVET_NAMESPACE'),
      pool: requiredEnv('ARCHIMANCY_RIVET_POOL'),
      ...(optionalEnv('ARCHIMANCY_RIVET_TOKEN') ? { token: optionalEnv('ARCHIMANCY_RIVET_TOKEN') } : {}),
      deliverAlarm: deliverApplicationActorAlarm,
      deliverEvent: deliverApplicationActorEvent,
      ${actorWorkflowTargets.length > 0 ? 'deliverWorkflowStart: deliverApplicationActorWorkflowStart,' : ''}
    })
  : undefined;
` : 'const rivetActorRuntime = undefined;'}
const localActorRuntime = !rivetActorRuntime && ['local', 'aws-local'].includes(process.env.ARCHIMANCY_DEPLOYMENT_TARGET ?? '')
  ? await createPersistentLocalApplicationActorRuntime({
      path: optionalEnv('ARCHIMANCY_ACTOR_STATE_PATH') ?? '.archimancy/state/actors.json',
      deliverEvent: deliverApplicationActorEvent,
      ${actorWorkflowTargets.length > 0 ? 'deliverWorkflowStart: deliverApplicationActorWorkflowStart,' : ''}
    })
  : undefined;
const celldActorEndpoint = optionalEnv('ARCHIMANCY_ACTOR_ENDPOINT');
const celldActorRuntime = celldActorEndpoint && !rivetActorRuntime
  ? createCelldApplicationActorRuntime({
      endpoint: celldActorEndpoint,
      authorization: requiredEnv('ARCHIMANCY_ACTOR_AUTHORIZATION'),
      deliverEvent: deliverApplicationActorEvent,
      ${actorWorkflowTargets.length > 0 ? 'deliverWorkflowStart: deliverApplicationActorWorkflowStart,' : ''}
    })
  : undefined;
if (!rivetActorRuntime && !localActorRuntime && !celldActorRuntime) {
  throw new Error('Actor application requires ARCHIMANCY_RIVET_ENDPOINT, local actor state or ARCHIMANCY_ACTOR_ENDPOINT.');
}
const disposeActorRuntime = installApplicationActorRuntimeResolver(() => rivetActorRuntime ?? localActorRuntime ?? celldActorRuntime);
// Provider-delivered alarms (the Celld callback route and Rivet schedules)
// pass the same persisted-authority check before their turn runs.
async function deliverApplicationActorAlarm(alarm) {
  const binding = applicationActorById.get(alarm?.actor);
  if (!binding) throw Object.assign(new Error('Unknown actor.'), { code: 'unknown_actor' });
  const admission = await authorizeDeliveredApplicationActorAlarm(alarm, binding);
  return executeApplicationActorAlarm(binding, {
    member: alarm.member,
    key: admission.key,
    input: admission.input,
    idempotencyKey: alarm.idempotencyKey ?? alarm.alarmId,
    authority: admission.authority,
    ...(alarm.telemetry ? { telemetry: alarm.telemetry } : {}),
    ...(alarm.attempt === undefined ? {} : { attempt: alarm.attempt }),
  });
}
const applicationActorById = new Map(applicationActors.map((binding) => [binding.id, binding]));
${operationCatalog ? `function actorWorkloadEnvelopes(actor, member) {
  const subject = 'actor.' + actor + ':' + member;
  return [...actorWorkloadAuthority.values()].filter((envelope) => envelope.workloadIdentity.subject === subject);
}

function actorWorkloadEnvelope(principal, operationId, transport) {
  return [...actorWorkloadAuthority.values()].find((envelope) =>
    envelope.workloadIdentity.id === principal.workloadIdentity.id
    && envelope.operationId === operationId
    && envelope.transports.includes(transport));
}

function actorReceiptMatches(receipt, operationId, target, inputDigest) {
  return receipt.operationId === operationId
    && receipt.inputDigest === inputDigest
    && applicationOperationInputDigest(receipt.target) === applicationOperationInputDigest(target);
}

function boundedActorDeadline(request, sourcePrincipal) {
  if (request.phase === 'enqueue') {
    const scheduledAt = Date.parse(request.scheduledAt ?? '');
    if (!Number.isFinite(scheduledAt)) throw new Error('Actor alarm enqueue requires a valid scheduledAt.');
    const deadline = Math.max(
      scheduledAt + 24 * 60 * 60_000,
      Date.now() + 5 * 60_000,
    );
    return new Date(deadline).toISOString();
  }
  const sourceDeadline = sourcePrincipal.kind === 'execution'
    ? sourcePrincipal.deadline
    : sourcePrincipal.expiresAt;
  const maximum = Date.now() + 5 * 60_000;
  const deadline = sourceDeadline ? Math.min(maximum, Date.parse(sourceDeadline)) : maximum;
  if (!Number.isFinite(deadline) || deadline <= Date.now()) throw new Error('Actor source authority expired before turn admission.');
  return new Date(deadline).toISOString();
}

async function authorizeActorSource(request, sourcePrincipal, sourceReceipt, operationId, target, inputDigest) {
  if (actorReceiptMatches(sourceReceipt, operationId, target, inputDigest)) {
    const revalidated = await operationAuthority.revalidate(sourceReceipt, 'execution', request.current.trustedContextDigest);
    if (!revalidated.allowed) throw new Error(revalidated.code + ': ' + revalidated.message);
    return sourceReceipt;
  }
  if (sourcePrincipal.kind === 'execution') {
    const envelope = actorWorkloadEnvelope(sourcePrincipal, operationId, request.transport);
    if (!envelope) {
      throw new Error('Actor execution has no exact compiled authority for ' + operationId + ' over ' + request.transport + '.');
    }
    const authorized = await operationAuthority.authorizeExecution({
      principal: sourcePrincipal,
      envelope,
      target,
      audience: ${JSON.stringify(graph.metadata.name)},
      transport: request.transport,
      inputDigest,
      trustedContextDigest: request.current.trustedContextDigest,
      currentCancellationRevision: sourcePrincipal.cancellationRevision,
      ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
      targetDigest: applicationOperationInputDigest(target),
    });
    if (!authorized.allowed) throw new Error(authorized.code + ': ' + authorized.message);
    return authorized.receipt;
  }
  const authorized = await operationAuthority.authorize({
    principal: sourcePrincipal,
    operationId,
    target,
    audience: ${JSON.stringify(graph.metadata.name)},
    transport: request.transport,
    inputDigest,
    trustedContextDigest: request.current.trustedContextDigest,
    ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
    targetDigest: applicationOperationInputDigest(target),
  });
  if (!authorized.allowed) throw new Error(authorized.code + ': ' + authorized.message);
  return authorized.receipt;
}

const disposeActorInvocationAuthority = installApplicationActorInvocationAuthorityResolver(async (request) => {
  const sourceAdmission = request.current.admission;
  const sourceReceipt = sourceAdmission?.authorizationReceipt;
  if (!sourceAdmission || !sourceReceipt
    || sourceReceipt.apiVersion !== 'archimancy.authorizationReceipt/v1alpha1'
    || validateApplicationAuthorizationReceipt(sourceReceipt).length > 0
    || sourceReceipt.principal.id !== sourceAdmission.principal.id
    || sourceReceipt.trustedContextDigest !== request.current.trustedContextDigest) {
    throw new Error('Actor effects require a complete canonical source admission and receipt.');
  }
  const operationId = 'archimancy://actors/' + request.actor + '/operations/' + request.member;
  const target = { kind: 'target', model: request.actor, identity: { key: request.key } };
  const inputDigest = applicationOperationInputDigest(request.input);
  const sourcePrincipal = sourceAdmission.principal;
  const sourceAuthorizationReceipt = await authorizeActorSource(
    request,
    sourcePrincipal,
    sourceReceipt,
    operationId,
    target,
    inputDigest,
  );
  const envelopes = actorWorkloadEnvelopes(request.actor, request.member);
  const selfEnvelope = envelopes.find((envelope) =>
    envelope.operationId === operationId && envelope.transports.includes('direct'));
  if (!selfEnvelope || envelopes.length === 0) {
    throw new Error('Actor ' + request.actor + '.' + request.member + ' has no compiled execution authority.');
  }
  const causal = applicationCausalPrincipalContext(sourcePrincipal);
  const keyDigest = applicationOperationInputDigest({ key: request.key });
  const turnId = 'actor_' + applicationOperationInputDigest({
    actor: request.actor,
    member: request.member,
    keyDigest,
    inputDigest,
    idempotencyKey: request.idempotencyKey ?? sourceAuthorizationReceipt.id,
    phase: request.phase,
    scheduledAt: request.scheduledAt,
  });
  const deadline = boundedActorDeadline(request, sourcePrincipal);
  const cancellationRevision = request.phase === 'enqueue'
    ? 'active:actor-alarm:' + turnId
    : sourceAdmission.cancellation?.revision
      ?? (sourcePrincipal.kind === 'execution'
        ? sourcePrincipal.cancellationRevision
        : 'active:actor:' + turnId);
  const executionPrincipal = await operationAuthority.admitExecutionPrincipal({
    executionKind: 'actor',
    executionId: turnId,
    attempt: 1,
    workloadIdentity: selfEnvelope.workloadIdentity,
    ...(selfEnvelope.serviceIdentity ? { serviceIdentity: selfEnvelope.serviceIdentity } : {}),
    executionContext: {
      kind: 'actor',
      actor: request.actor,
      member: request.member,
      keyDigest,
      turnId,
    },
    causalPrincipalId: causal.id,
    causalPrincipal: causal.identity,
    causalGrantIds: causal.grantIds,
    envelopes,
    trustedContextDigest: request.current.trustedContextDigest,
    audience: [${JSON.stringify(graph.metadata.name)}],
    deadline,
    cancellationRevision,
  });
  const actorAuthorization = await operationAuthority.authorizeExecution({
    principal: executionPrincipal,
    envelope: selfEnvelope,
    target,
    audience: ${JSON.stringify(graph.metadata.name)},
    transport: 'direct',
    inputDigest,
    trustedContextDigest: request.current.trustedContextDigest,
    currentCancellationRevision: cancellationRevision,
    ...(request.idempotencyKey ? { idempotencyKey: request.idempotencyKey } : {}),
    targetDigest: applicationOperationInputDigest(target),
    applicationPolicyAllowed: true,
  });
  if (!actorAuthorization.allowed) throw new Error(actorAuthorization.code + ': ' + actorAuthorization.message);
  return createApplicationActorTurnAuthority({
    admission: {
      principal: actorAuthorization.principal,
      trustedContext: sourceAdmission.trustedContext.values,
    },
    operationId,
    correlationId: turnId,
    causationId: sourceAdmission.correlationId,
    deadline,
    cancellation: { revision: cancellationRevision },
    causalPrincipal: { id: causal.id },
    authorizationReceipt: actorAuthorization.receipt,
  });
});
void disposeActorInvocationAuthority;` : ''}
${publicActors.length > 0 ? `const publicApplicationActorById = new Map(${emitJson(publicActorContracts)}.map((contract) => [contract.id, contract]));

async function authorizePublicApplicationActor(request, actor, key, member, input, idempotencyKey) {
  const contract = publicApplicationActorById.get(actor);
  const binding = applicationActorById.get(actor);
  const protocolMember = contract?.members.find((candidate) => candidate.name === member);
  if (!contract || !binding || !protocolMember) return { response: new Response(JSON.stringify({ error: 'unknown_actor_operation' }), { status: 404, headers: { 'content-type': 'application/json' } }) };
  let admittedKey;
  let admittedInput;
  try {
    admittedKey = binding.reference(key).key;
    const declared = binding.protocol[member]?.input;
    if (!declared) throw new Error('Actor protocol member has no runtime input schema.');
    const validation = normalizeSchema(declared, actor + '.' + member + '.input').validate(input);
    if (!validation.ok) throw createApplicationSchemaValidationFailure(validation.error.message, validation.error);
    admittedInput = validation.value;
  } catch (error) {
    return { response: new Response(JSON.stringify({ error: 'invalid_actor_input', message: error instanceof Error ? error.message : String(error) }), { status: 400, headers: { 'content-type': 'application/json' } }) };
  }
  const admission = await admitApplicationIdentity(request);
  const operationId = 'archimancy://actors/' + actor + '/operations/' + member;
  const inputDigest = applicationOperationInputDigest(admittedInput);
  const targetDigest = applicationOperationInputDigest({ actor, key: admittedKey });
  const authorization = await operationAuthority.authorize({
    principal: admission.principal,
    operationId,
    target: { kind: 'target', model: actor, identity: { key: admittedKey } },
    audience: ${JSON.stringify(graph.metadata.name)},
    transport: 'http',
    inputDigest,
    trustedContextDigest: admission.principal.trustedContextDigest,
    idempotencyKey,
    targetDigest,
  });
  if (!authorization.allowed) {
    return { response: new Response(JSON.stringify({ error: authorization.code, message: authorization.message }), { status: 403, headers: { 'content-type': 'application/json' } }) };
  }
  return { contract, binding, protocolMember, key: admittedKey, input: admittedInput, principal: admission.principal, trustedContext: admission.trustedContext ?? {}, receipt: authorization.receipt };
}

function actorConnectionLeaseMilliseconds(value) {
  const match = /^(\\d+)(ms|s|m)$/.exec(value ?? '60s');
  if (!match) throw new Error('Actor connection lease must use ms, s, or m.');
  const milliseconds = Number(match[1]) * (match[2] === 'ms' ? 1 : match[2] === 's' ? 1_000 : 60_000);
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 5_000 || milliseconds > 300_000) throw new Error('Actor connection lease must be from 5s through 5m.');
  return milliseconds;
}

function publicActorWebSocketUrl(endpoint, actor, key, ticket) {
  const url = new URL('/__archimancy/v1/actors/' + encodeURIComponent(actor) + '/' + encodeURIComponent(key) + '/connections', endpoint);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new Error('Actor connection origin must use HTTP(S) or WS(S).');
  url.searchParams.set('ticket', ticket);
  return url.toString();
}` : `const publicApplicationActorById = new Map();`}
void applicationActors;` : ""}
${lakehousePublications.length > 0 || lakehouseDatasets.length > 0 ? `// The runtime publication carries only what executeApplicationLakehousePublication reads.
function runtimeLakehousePublication(event, qualification, rowJsonSchema, transform, partition) {
  const row = normalizeSchema(runtimeJsonSchema(rowJsonSchema, qualification + '.row'), qualification + '.row');
  const append = (value) => {
    const validation = row.validate(value);
    if (!validation.ok) throw createApplicationSchemaValidationFailure(validation.error.message, validation.error);
    return validation.value;
  };
  return {
    kind: 'applicationLakehousePublication',
    event,
    dataset: { name: 'LakehouseDataset', qualification: { name: qualification } },
    transform: (value) => transform(value, { append }),
    ...(partition ? { partition } : {}),
  };
}
const applicationLakehousePublications = [${lakehousePublicationSources.join(",\n")}];
function resolveLocalLakehouseRoot(configuredRoot, qualification) {
  const stateRoot = process.env.ARCHIMANCY_LAKEHOUSE_STATE_ROOT?.trim();
  if (stateRoot && typeof configuredRoot === 'string' && !configuredRoot.startsWith('/') && !/^[A-Za-z]:[/\\\\]/u.test(configuredRoot)) {
    let base = stateRoot;
    while (base.length > 1 && base.endsWith('/')) base = base.slice(0, -1);
    const segment = String(qualification ?? 'dataset').replace(/[^a-z0-9._-]+/giu, '-');
    return base + '/' + segment;
  }
  return configuredRoot;
}
function createLazyLakehouseRuntime(factory) {
  let pending;
  const open = () => {
    if (!pending) {
      pending = Promise.resolve().then(factory).catch((error) => {
        pending = undefined;
        throw error;
      });
    }
    return pending;
  };
  return {
    append: async (request) => (await open()).append(request),
    purgePartitions: async (request) => {
      const runtime = await open();
      if (!runtime.purgePartitions) throw new Error('LakehouseDataset runtime does not support partition purge.');
      return runtime.purgePartitions(request);
    },
    deleteRows: async (request) => {
      const runtime = await open();
      if (!runtime.deleteRows) throw new Error('LakehouseDataset runtime does not support row-level delete.');
      return runtime.deleteRows(request);
    },
    query: async (request) => (await open()).query(request),
    close: async () => {
      const active = pending;
      pending = undefined;
      if (!active) return;
      const runtime = await active.catch(() => undefined);
      if (runtime && typeof runtime.close === 'function') await runtime.close();
    },
  };
}
const localLakehouseRuntimeEntries = ${localLakehouseActivation}
  ? ${emitJson(lakehouseDatasets)}.filter((candidate) => candidate.kind === 'duckdb-dataset' && ${localDatasetPredicate}).map((dataset) => [
      dataset.qualification,
      createLazyLakehouseRuntime(async () => {
        const { createDuckDbApplicationLakehouseRuntime } = await import('@archimancy/runtime-duckdb');
        return createDuckDbApplicationLakehouseRuntime({
          datasetId: dataset.qualification,
          schemaRevision: dataset.schemaRevision,
          schema: runtimeJsonSchema(dataset.rowSchema, dataset.qualification + '.row'),
          cursorKey: requiredEnv(dataset.cursorSecretEnvironment),
          root: resolveLocalLakehouseRoot(dataset.root, dataset.qualification),
          maximumObjectsPerSnapshot: dataset.maximumObjectsPerSnapshot, retainedSnapshots: dataset.retainedSnapshots,
          maximumConcurrentQueries: dataset.maximumConcurrentQueries,
          maximumRows: ${emitJson(lakehouseQueries)}.find((candidate) => candidate.qualification === dataset.qualification && candidate.kind === 'duckdb-queries' && ${localQueryPredicate})?.maximumRows,
          maximumScannedBytes: ${emitJson(lakehouseQueries)}.find((candidate) => candidate.qualification === dataset.qualification && candidate.kind === 'duckdb-queries' && ${localQueryPredicate})?.maximumScannedBytes,
        });
      }),
    ])
  : [];
const localLakehouseRuntimes = new Map(localLakehouseRuntimeEntries);
const localLakehouseQueryRuntime = {
  query(request) {
    const qualification = request.dataset?.qualification?.name;
    const runtime = qualification ? localLakehouseRuntimes.get(qualification) : undefined;
    if (!runtime) throw new Error('No local DuckDB lakehouse runtime is installed for dataset ' + String(qualification ?? '<unqualified>') + '.');
    return runtime.query(request);
  },
};
const disposeLocalLakehousePublicationRuntime = localLakehouseRuntimes.size > 0
  ? installApplicationLakehousePublicationRuntimeResolver((qualification) => localLakehouseRuntimes.get(qualification))
  : undefined;
const disposeLocalLakehouseQueryRuntime = localLakehouseRuntimes.size > 0
  ? installApplicationLakehouseQueryRuntimeResolver(() => localLakehouseQueryRuntime)
  : undefined;
const objectStorageLakehouseRuntimeEntries = ${objectStorageLakehouseActivation}
  ? ${emitJson(lakehouseDatasets)}.filter((candidate) => candidate.kind === 'object-storage-dataset' && ${objectStorageDatasetPredicate}).map((dataset) => {
      const query = ${emitJson(lakehouseQueries)}.find((candidate) => candidate.qualification === dataset.qualification && candidate.kind === 'object-storage-queries' && ${objectStorageQueryPredicate});
      return [dataset.qualification, createLazyLakehouseRuntime(() => createObjectStorageApplicationLakehouseRuntime({
        datasetId: dataset.qualification,
        schemaRevision: dataset.schemaRevision,
        schema: runtimeJsonSchema(dataset.rowSchema, dataset.qualification + '.row'),
        cursorKey: requiredEnv(dataset.cursorSecretEnvironment),
        storage: createS3ApplicationObjectStorageRuntime({
          store: 'lakehouse-' + dataset.qualification,
          provider: {
            ...dataset.storage,
            kind: 's3',
            bucket: process.env.ARCHIMANCY_OBJECT_STORAGE_BUCKET || dataset.storage.bucket,
            region: process.env.ARCHIMANCY_OBJECT_STORAGE_REGION || dataset.storage.region,
            endpoint: process.env.ARCHIMANCY_OBJECT_STORAGE_ENDPOINT || dataset.storage.endpoint,
            prefix: [process.env.ARCHIMANCY_OBJECT_STORAGE_PREFIX || dataset.storage.prefix, dataset.prefix].filter(Boolean).join('/'),
            forcePathStyle: process.env.ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE
              ? process.env.ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE === 'true'
              : dataset.storage.forcePathStyle,
          },
        }),
        maximumRows: query?.maximumRows ?? dataset.maximumRows,
        maximumScannedBytes: query?.maximumScannedBytes ?? dataset.maximumScannedBytes,
        maximumConcurrentQueries: query?.maximumConcurrentQueries ?? dataset.maximumConcurrentQueries,
        forceDeleteUnretainedData: dataset.forceDeleteUnretainedData === true,
      }))];
    })
  : [];
const objectStorageLakehouseRuntimes = new Map(objectStorageLakehouseRuntimeEntries);
const objectStorageLakehouseQueryRuntime = {
  query(request) {
    const qualification = request.dataset?.qualification?.name;
    const runtime = qualification ? objectStorageLakehouseRuntimes.get(qualification) : undefined;
    if (!runtime) throw new Error('No ObjectStorage lakehouse runtime is installed for dataset ' + String(qualification ?? '<unqualified>') + '.');
    return runtime.query(request);
  },
};
const disposeObjectStorageLakehousePublicationRuntime = objectStorageLakehouseRuntimes.size > 0
  ? installApplicationLakehousePublicationRuntimeResolver((qualification) => objectStorageLakehouseRuntimes.get(qualification))
  : undefined;
const disposeObjectStorageLakehouseQueryRuntime = objectStorageLakehouseRuntimes.size > 0
  ? installApplicationLakehouseQueryRuntimeResolver(() => objectStorageLakehouseQueryRuntime)
  : undefined;
${hasAwsLakehouse ? `const awsLakehouseBindingOverrides = process.env.ARCHIMANCY_AWS_LAKEHOUSE_BINDINGS
  ? JSON.parse(process.env.ARCHIMANCY_AWS_LAKEHOUSE_BINDINGS)
  : { datasets: {}, queries: {} };
const awsLakehouseRuntimeEntries = ${awsLakehouseActivation}
  ? ${emitJson(lakehouseDatasets)}.filter((candidate) => candidate.kind === 's3-dataset' && ${awsDatasetPredicate}).map((dataset) => {
      const override = awsLakehouseBindingOverrides.datasets?.[dataset.qualification] ?? {};
      const configuration = {
        datasetId: dataset.qualification,
        bucket: override.bucket ?? dataset.bucket,
        prefix: override.prefix ?? dataset.prefix ?? ('lakehouse/' + dataset.qualification),
        region: override.region ?? dataset.region ?? process.env.AWS_REGION,
        catalogDatabase: override.catalogDatabase ?? dataset.catalog,
        schemaRevision: dataset.schemaRevision,
        forceDeleteUnretainedData: dataset.forceDeleteUnretainedData === true,
        schema: runtimeJsonSchema(dataset.rowSchema, dataset.qualification + '.row'),
        cursorKey: requiredEnv(dataset.cursorSecretEnvironment),
      };
      return [dataset.qualification, { configuration, runtime: createLazyLakehouseRuntime(async () => {
        const { createAwsApplicationLakehouseDatasetRuntime } = await import('@archimancy/runtime-aws/lakehouse');
        return createAwsApplicationLakehouseDatasetRuntime(configuration);
      }) }];
    })
  : [];
const awsLakehouseRuntimes = new Map(awsLakehouseRuntimeEntries);
const awsLakehouseQueryRuntimes = ${awsLakehouseActivation}
  ? new Map(${emitJson(lakehouseQueries)}.filter((candidate) => candidate.kind === 'athena-queries' && ${awsQueryPredicate}).map((query) => {
      const override = awsLakehouseBindingOverrides.queries?.[query.qualification] ?? {};
      let pendingQueryRuntime;
      const openQueryRuntime = async () => {
        if (!pendingQueryRuntime) {
          pendingQueryRuntime = import('@archimancy/runtime-aws/lakehouse').then(({ createAwsApplicationLakehouseQueryRuntime }) =>
            createAwsApplicationLakehouseQueryRuntime({
              workgroup: override.workgroup ?? query.workgroup,
              region: override.region ?? query.region ?? process.env.AWS_REGION,
              maximumConcurrentQueries: query.maximumConcurrentQueries,
              maximumRows: query.maximumRows,
              maximumScannedBytes: query.maximumScannedBytes,
              datasets: Object.fromEntries([...awsLakehouseRuntimes].map(([name, entry]) => [name, entry.configuration])),
            }));
        }
        return pendingQueryRuntime;
      };
      return [query.qualification, { query: async (request) => (await openQueryRuntime()).query(request) }];
    }))
  : new Map();
const disposeAwsLakehousePublicationRuntime = awsLakehouseRuntimes.size > 0
  ? installApplicationLakehousePublicationRuntimeResolver((qualification) => awsLakehouseRuntimes.get(qualification)?.runtime)
  : undefined;
const disposeAwsLakehouseQueryRuntime = awsLakehouseQueryRuntimes.size > 0
  ? installApplicationLakehouseQueryRuntimeResolver((qualification) => awsLakehouseQueryRuntimes.get(qualification) ?? (awsLakehouseQueryRuntimes.size === 1 ? [...awsLakehouseQueryRuntimes.values()][0] : undefined))
  : undefined;` : `const disposeAwsLakehousePublicationRuntime = undefined;
const disposeAwsLakehouseQueryRuntime = undefined;`}
const icebergLakehouseRuntimeEntries = ${icebergLakehouseActivation}
  ? ${emitJson(lakehouseDatasets)}.filter((candidate) => candidate.kind === 'iceberg-dataset' && ${icebergDatasetPredicate}).map((dataset) => {
      const query = ${emitJson(lakehouseQueries)}.find((candidate) => candidate.qualification === dataset.qualification && candidate.kind === 'iceberg-queries' && ${icebergQueryPredicate});
      return [dataset.qualification, createLazyLakehouseRuntime(async () => {
        const resolveConfig = (value, envFallback) => {
          if (envFallback && process.env[envFallback]) return process.env[envFallback];
          if (typeof value === 'string') return value;
          if (value && typeof value === 'object' && value.kind === 'config' && typeof value.reference === 'string') return requiredEnv(value.reference);
          return '';
        };
        const resolveTableName = (value, qualification) => {
          const scopedEnv = 'ARCHIMANCY_ICEBERG_TABLE_' + String(qualification).toUpperCase().replace(/[^A-Z0-9]+/gu, '_').replace(/^_+|_+$/gu, '');
          if (process.env[scopedEnv]) return process.env[scopedEnv];
          const configured = resolveConfig(value);
          if (configured) return configured;
          if (icebergLakehouseDatasetConfigs.length === 1 && process.env.ARCHIMANCY_ICEBERG_TABLE) return process.env.ARCHIMANCY_ICEBERG_TABLE;
          return qualification;
        };
        const cfg = query?.icebergCatalog ?? dataset.icebergCatalog ?? { kind: 'local-directory' };
        let catalog;
        let namespace;
        let table;
        let remoteRegion;
        let remoteStorage;
        if (cfg.kind === 's3-tables') {
          const tableBucketArn = resolveConfig(cfg.tableBucketArn, 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN');
          const region = resolveConfig(cfg.region, 'ARCHIMANCY_ICEBERG_CATALOG_REGION') || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || '';
          const endpoint = resolveConfig(cfg.endpoint, 'ARCHIMANCY_ICEBERG_CATALOG_URI') || undefined;
          namespace = (resolveConfig(cfg.namespace, 'ARCHIMANCY_ICEBERG_NAMESPACE') || 'default').split('.');
          table = resolveTableName(cfg.table, dataset.qualification);
          catalog = createS3TablesIcebergRestCatalogClient({ tableBucketArn, region, ...(endpoint ? { endpoint } : {}) });
          remoteRegion = region || undefined;
          remoteStorage = createIcebergS3ObjectStorage({ ...(remoteRegion ? { region: remoteRegion } : {}) });
        } else if (cfg.kind === 'rest') {
          const uri = resolveConfig(cfg.uri, 'ARCHIMANCY_ICEBERG_CATALOG_URI');
          const warehouse = resolveConfig(cfg.warehouse, 'ARCHIMANCY_ICEBERG_WAREHOUSE');
          namespace = (resolveConfig(cfg.namespace, 'ARCHIMANCY_ICEBERG_NAMESPACE') || 'default').split('.');
          table = resolveTableName(cfg.table, dataset.qualification);
          const rawAuth = cfg.auth ?? { kind: 'none' };
          const auth = rawAuth.kind === 'sigv4'
            ? { kind: 'sigv4', region: resolveConfig(rawAuth.region, 'ARCHIMANCY_ICEBERG_CATALOG_REGION') || process.env.AWS_REGION || 'us-east-1', ...(rawAuth.signingName ? { signingName: rawAuth.signingName } : {}) }
            : rawAuth.kind === 'oauth2'
              ? { kind: 'oauth2', credentialSecretEnvironment: rawAuth.credentialSecretEnvironment, ...(rawAuth.scope ? { scope: rawAuth.scope } : {}), ...(rawAuth.tokenEndpoint ? { tokenEndpoint: resolveConfig(rawAuth.tokenEndpoint) } : {}) }
              : rawAuth;
          catalog = createIcebergRestCatalogClient({ uri, warehouse, ...(cfg.prefix ? { prefix: cfg.prefix } : {}), auth });
          remoteRegion = auth.kind === 'sigv4' ? auth.region : (process.env.ARCHIMANCY_ICEBERG_CATALOG_REGION || process.env.AWS_REGION || undefined);
          remoteStorage = createIcebergS3ObjectStorage({ ...(remoteRegion ? { region: remoteRegion } : {}) });
        } else {
          namespace = (resolveConfig(cfg.namespace, 'ARCHIMANCY_ICEBERG_NAMESPACE') || 'default').split('.');
          table = resolveTableName(cfg.table, dataset.qualification);
          catalog = createLocalDirectoryIcebergCatalog({ root: resolveLocalLakehouseRoot(resolveConfig(cfg.root, 'ARCHIMANCY_ICEBERG_WAREHOUSE_ROOT') || dataset.root, dataset.qualification) });
        }
        const engineCfg = query?.icebergEngine ?? dataset.icebergEngine ?? { kind: 'duckdb' };
        const engine = engineCfg.kind === 'polars'
          ? createPolarsIcebergLakehouseEngine({ ...(engineCfg.pythonBin ? { pythonBin: engineCfg.pythonBin } : {}) })
          : await (async () => {
              const { createDuckDbIcebergLakehouseEngine } = await import('@archimancy/runtime-duckdb/iceberg');
              return createDuckDbIcebergLakehouseEngine({
                ...(engineCfg.threads ? { threads: engineCfg.threads } : {}),
                ...(engineCfg.memoryLimit ? { memoryLimit: engineCfg.memoryLimit } : {}),
                ...(engineCfg.extensionDirectory ? { extensionDirectory: engineCfg.extensionDirectory } : {}),
                ...(remoteRegion ? { region: remoteRegion } : {}),
                ...(remoteStorage ? { remoteStorage } : {}),
              });
            })();
        return createIcebergApplicationLakehouseRuntime({
          datasetId: dataset.qualification,
          namespace,
          table,
          schemaRevision: dataset.schemaRevision,
          schema: runtimeJsonSchema(dataset.rowSchema, dataset.qualification + '.row'),
          cursorKey: requiredEnv(dataset.cursorSecretEnvironment),
          catalog,
          engine,
          ...(remoteStorage ? { remoteStorage } : {}),
          maximumRows: query?.maximumRows ?? dataset.maximumRows,
          maximumScannedBytes: query?.maximumScannedBytes ?? dataset.maximumScannedBytes,
          maximumConcurrentQueries: query?.maximumConcurrentQueries ?? dataset.maximumConcurrentQueries,
          ...(dataset.maximumObjectsPerSnapshot ? { maximumObjectsPerSnapshot: dataset.maximumObjectsPerSnapshot } : {}),
          ...(dataset.retainedSnapshots ? { retainedSnapshots: dataset.retainedSnapshots } : {}),
        });
      })];
    })
  : [];
const icebergLakehouseRuntimes = new Map(icebergLakehouseRuntimeEntries);
const icebergLakehouseQueryRuntime = {
  query(request) {
    const qualification = request.dataset?.qualification?.name;
    const runtime = qualification ? icebergLakehouseRuntimes.get(qualification) : undefined;
    if (!runtime) throw new Error('No Iceberg lakehouse runtime is installed for dataset ' + String(qualification ?? '<unqualified>') + '.');
    return runtime.query(request);
  },
};
const disposeIcebergLakehousePublicationRuntime = icebergLakehouseRuntimes.size > 0
  ? installApplicationLakehousePublicationRuntimeResolver((qualification) => icebergLakehouseRuntimes.get(qualification))
  : undefined;
const disposeIcebergLakehouseQueryRuntime = icebergLakehouseRuntimes.size > 0
  ? installApplicationLakehouseQueryRuntimeResolver(() => icebergLakehouseQueryRuntime)
  : undefined;
void disposeLocalLakehousePublicationRuntime;
void disposeLocalLakehouseQueryRuntime;
void disposeObjectStorageLakehousePublicationRuntime;
void disposeObjectStorageLakehouseQueryRuntime;
void disposeAwsLakehousePublicationRuntime;
void disposeAwsLakehouseQueryRuntime;
void disposeIcebergLakehousePublicationRuntime;
void disposeIcebergLakehouseQueryRuntime;

export async function executeApplicationLakehouseEvent(envelope) {
  const eventId = envelope?.contract?.name && envelope?.contract?.version
    ? envelope.contract.name + '.' + envelope.contract.version
    : undefined;
  if (!eventId || !envelope?.id) throw new Error('Lakehouse event admission requires an envelope id and versioned contract.');
  const matching = applicationLakehousePublications.filter((publication) => publication.event.id === eventId);
  if (matching.length === 0) throw new Error('No lakehouse publication consumes event ' + eventId + '.');
  return Promise.all(matching.map((publication) => executeApplicationLakehousePublication(publication, envelope)));
}` : ""}
${actors.length > 0 || lakehousePublications.length > 0 || schedules.length > 0 ? `function authorizedInternalAdmission(request) {
  const authorization = request.headers.get('authorization') ?? '';
  const prefix = 'Bearer ';
  if (!authorization.startsWith(prefix)) return false;
  return nodeConstantTimeTextEqual(
    authorization.slice(prefix.length),
    requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
  );
}` : ""}
${schedules.length > 0 ? `
const applicationScheduleBindings = [${scheduleSources.join(",\n")}];
const applicationSchedules = applicationScheduleBindings.map((entry) => entry.handle);
const defaultApplicationScheduleBindings = applicationScheduleBindings.filter((entry) => entry.schedulerNodeId === 'provider.scheduler');
const defaultApplicationSchedules = defaultApplicationScheduleBindings.map((entry) => entry.handle);
const scheduleInvocationScope = new AsyncLocalStorage();
installApplicationInvocationAdmissionResolver(() => scheduleInvocationScope.getStore());
let scheduleAdmissionObservationState;
let scheduleAdmissionObservationAt = 0;
async function observeScheduleAdmission(state, admission, error) {
  const observationTime = Date.now();
  if (state === scheduleAdmissionObservationState && observationTime - scheduleAdmissionObservationAt < 30_000) return;
  scheduleAdmissionObservationState = state;
  scheduleAdmissionObservationAt = observationTime;
  const evidence = createApplicationAdmissionObservationV1({
    state,
    boundary: 'execution',
    ...(admission ? { admission } : { transport: 'schedule' }),
    ...(error ? { rejectionCode: applicationAdmissionRejectionCodeV1(error) } : {}),
  });
  console.info(JSON.stringify({ event: 'archimancy-schedule-admission', ...evidence }));
  ${operationCatalog && identityAuthorityDatabaseEnvironment ? `const observedAt = new Date();
  try {
    await operationAuthority.observe({
      id: 'schedule-admission',
      domain: 'workflow',
      subject: admission?.operation?.id ?? 'archimancy://schedules/admission',
      authority: 'canonical',
      state: state === 'admitted' ? 'ready' : 'failed',
      ...(evidence.rejectionCode ? { reason: evidence.rejectionCode } : {}),
      source: 'archimancy-schedule-admission',
      evidence,
      observedAt: observedAt.toISOString(),
      expiresAt: new Date(observedAt.getTime() + 90_000).toISOString(),
    });
  } catch (observationError) {
    console.error(JSON.stringify({
      event: 'archimancy-schedule-admission-observation-failed',
      error: applicationAdmissionRejectionCodeV1(observationError),
    }));
  }` : ''}
}
const scheduleAdmissionRunner = Object.freeze({
  async run(admission, invoke) {
    await observeScheduleAdmission('admitted', admission);
    return scheduleInvocationScope.run(admission, invoke);
  },
});
const fixedSchedules = defaultApplicationSchedules.filter((entry) => entry.definition.configuration === 'fixed');
const localScheduleRuntime = process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'local' && defaultApplicationSchedules.length > 0
  ? await installLocalApplicationScheduleRuntime({
      applicationId: ${JSON.stringify(graph.metadata.name)},
      schedulerNodeId: 'provider.scheduler',
      environmentId: process.env.ARCHIMANCY_ENVIRONMENT_ID ?? 'local',
      schedules: fixedSchedules,
      admissionRunner: scheduleAdmissionRunner,
      onError: (error) => console.error('Archimancy local schedule runtime failed', error),
    })
  : undefined;
void localScheduleRuntime;
${targetScheduleRuntimeSource}
` : ""}
const agentHealth = ${emitJson(agentTargets)}.map(({ name, nodeId, baseUrl, endpointEnvironmentName }) => ({ name: \`agent:\${name}\`, targetNodeId: nodeId, targetWorkloadId: 'runtime:agent:' + nodeId, baseUrl: materializeRemoteBaseUrl(baseUrl, endpointEnvironmentName), endpointSource: process.env[endpointEnvironmentName] ? 'issued-environment' : 'declared' }));

// Closed transport observations only; never emit error messages, codes or URLs.
const remoteProbeFailureClass = (error, requestSignal, timeoutSignal) => {
  if (requestSignal.aborted) return 'request-aborted';
  if (timeoutSignal.aborted) return 'timeout';
  try {
  let failure = error;
  for (let depth = 0; depth < 4 && failure && typeof failure === 'object'; depth++) {
    const code = Object.getOwnPropertyDescriptor(failure, 'code')?.value;
    if (code === 'ECONNREFUSED') return 'refused';
    if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return 'dns';
    if (['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)) return 'timeout';
    if (['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID', 'ERR_SSL_WRONG_VERSION_NUMBER'].includes(code)) return 'tls';
    if (['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'].includes(code)) return 'reset';
    if (['EHOSTUNREACH', 'ENETUNREACH'].includes(code)) return 'unreachable';
    if (code === 'ERR_INVALID_URL') return 'invalid-target';
    failure = Object.getOwnPropertyDescriptor(failure, 'cause')?.value;
  }
  } catch { /* An observation cannot replace the transport failure. */ }
  return 'unknown';
};
const remoteProbeTarget = (baseUrl, path, endpointSource) => {
  try {
    const target = new URL(path, baseUrl);
    return { endpointSource, probePath: path, probePort: Number(target.port || (target.protocol === 'https:' ? 443 : 80)),
      probeHostClass: ['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname) ? 'loopback' : target.hostname.includes('.svc') ? 'service-dns' : 'other' };
  } catch { return { endpointSource, probePath: path }; }
};

const publicGatewayBasePath = ${JSON.stringify(publicBasePath ?? null)};
const hidePublicFrameworkRoutes = ${JSON.stringify(hideFrameworkRoutes)};
const objectPublicationMounts = ${JSON.stringify(objectPublicationMounts)};
function isExternalGatewayRequest(request) {
  return request.headers.has('x-forwarded-host')
    || request.headers.has('x-forwarded-proto')
    || request.headers.has('x-forwarded-for')
    || request.headers.has('cloudfront-viewer-address')
    || request.headers.has('via');
}
function isInternalOnlyGatewayPath(pathname) {
  const normalized = pathname.replace(/\\/+$/u, '') || '/';
  if (
    normalized === '/healthz'
    || normalized === '/readyz'
    || normalized === '/live'
    || normalized === '/ready'
    || normalized === '/-/healthz'
    || normalized === '/-/readyz'
    || normalized === '/__archimancy/v1/healthz'
    || normalized === '/__archimancy/v1/readyz'
    || normalized === '/__archimancy/v1/readyz/local'
    || normalized === '/__archimancy/v1/internal'
    || normalized.startsWith('/__archimancy/v1/internal/')
    || normalized === '/__archimancy/internal'
    || normalized.startsWith('/__archimancy/internal/')
    || normalized === '/internal'
    || normalized.startsWith('/internal/')
  ) return true;
  if (publicGatewayBasePath) {
    if (
      normalized === publicGatewayBasePath + '/healthz'
      || normalized === publicGatewayBasePath + '/readyz'
      || normalized === publicGatewayBasePath + '/internal'
      || normalized.startsWith(publicGatewayBasePath + '/internal/')
    ) return true;
  }
  return false;
}
function stripPublicBasePath(pathname) {
  if (publicGatewayBasePath && (pathname === publicGatewayBasePath || pathname.startsWith(publicGatewayBasePath + '/'))) {
    return pathname.slice(publicGatewayBasePath.length) || '/';
  }
  if (pathname === '/__archimancy/v1' || pathname.startsWith('/__archimancy/v1/')) {
    return pathname.slice('/__archimancy/v1'.length) || '/';
  }
  return undefined;
}
function isConfiguredIdentityProviderCallbackPath(pathname) {
  return ${identityHttp
    ? "pathname.startsWith('/__archimancy/v1/identity/oauth/') || pathname.startsWith('/__archimancy/v1/identity/account/')"
    : 'false'};
}
const REMOTE_OBSERVATION_REFRESH_MIN_INTERVAL_MS = 15_000;
let remoteObservationRefreshInFlight = null;
let lastRemoteObservationRefreshStartedAt = 0;
// Gate /__archimancy/v1/readyz/local on one successful full dependency check per
// process so a misconfigured rollout cannot replace healthy pods before ever
// reaching its remote backends, then latch open permanently.
let initialRemoteConvergenceSucceeded = remoteHealth.length === 0 && agentHealth.length === 0;
function readEngineCapabilities() {
  return [${rivetActors ? `
    rivetActorRuntime?.readiness?.(),` : ''}${rivetScheduleBindings.length > 0 ? `
    ...[...rivetScheduleRuntimes.values()].map((runtime) => runtime.readiness?.()),` : ''}
  ].filter((capability) => capability !== undefined);
}
function recordLocalCapabilityObservations(objectStorageReady, engineCapabilities) {
  return Promise.all([
    ...${JSON.stringify(objectStorageProviderNames)}.map((subject) => observeApplicationCapability(
      'object-storage-provider:' + subject,
      'objectStore',
      subject,
      objectStorageReady ? 'ready' : 'degraded',
      objectStorageReady ? undefined : 'readiness-check-failed',
    )),
    ...${JSON.stringify(objectStores.map((store) => store.name))}.map((subject) => observeApplicationCapability(
      'object-store:' + subject,
      'objectStore',
      subject,
      objectStorageReady ? 'ready' : 'degraded',
      objectStorageReady ? undefined : 'readiness-check-failed',
    )),
    ...engineCapabilities.map((capability) => observeApplicationCapability(
      'engine:' + capability.capability,
      'provider',
      capability.capability,
      capability.state === 'ready' ? 'ready' : 'degraded',
      capability.state === 'ready' ? undefined : 'engine-' + capability.state,
      { attempts: capability.attempts, since: capability.since, ...(capability.lastFailure ? { lastFailure: capability.lastFailure } : {}) },
    )),
  ]);
}
function recordGatewayCapabilityObservations(ready) {
  return Promise.all(
    ${JSON.stringify(gatewayObservationSubjects)}.map((subject) => observeApplicationCapability(
      'gateway:' + subject,
      'gateway',
      subject,
      ready ? 'ready' : 'degraded',
      ready ? undefined : 'dependency-not-ready',
    )),
  );
}
function probeRemoteDependencies(requestSignal) {
  return Promise.all([
    ...remoteHealth,
    ...agentHealth.map((dependency) => ({ ...dependency, path: '/readyz' })),
  ].map(async ({ name, targetNodeId, targetWorkloadId, baseUrl, path, endpointSource }) => {
    const timeoutSignal = AbortSignal.timeout(1_000);
    const target = remoteProbeTarget(baseUrl, path, endpointSource);
    try {
      const response = await fetch(new URL(path, baseUrl), {
        signal: requestSignal ? AbortSignal.any([requestSignal, timeoutSignal]) : timeoutSignal,
      });
      return { name, targetNodeId, targetWorkloadId, ...target, ready: response.ok, lastHttpStatus: response.status, observedAtUnixMs: Date.now(), ...(response.ok ? {} : { probeFailureClass: 'status' }) };
    } catch (error) {
      return { name, targetNodeId, targetWorkloadId, ...target, ready: false, lastHttpStatus: null, observedAtUnixMs: Date.now(), outcome: 'unavailable', probeFailureClass: remoteProbeFailureClass(error, requestSignal, timeoutSignal) };
    }
  }));
}
function triggerRemoteObservationRefresh(localReady) {
  const now = Date.now();
  if (remoteObservationRefreshInFlight !== null) return;
  if (lastRemoteObservationRefreshStartedAt !== 0 && now - lastRemoteObservationRefreshStartedAt < REMOTE_OBSERVATION_REFRESH_MIN_INTERVAL_MS) return;
  lastRemoteObservationRefreshStartedAt = now;
  remoteObservationRefreshInFlight = (async () => {
    try {
      const remoteResults = await probeRemoteDependencies(undefined);
      const ready = localReady && remoteResults.every((dependency) => dependency.ready);
      await recordGatewayCapabilityObservations(ready);
    } catch {
      // Background observation refresh must never affect readiness or emit unhandled rejections.
    } finally {
      remoteObservationRefreshInFlight = null;
    }
  })();
  void remoteObservationRefreshInFlight.catch(() => {});
}
${localMcpApprovals?.external ? `const localMcpBrowserOAuth = createLocalMcpOAuthRoutes(${authenticateCallable});\n` : ''}const applicationGatewayCore = {
  async handle(request) {
    // Standalone callers must bound body bytes upstream; request.signal cannot preempt synchronous schema validation.
    // See docs/json-schema-validation-budget.md. This handler does not install an independent body cap.
    const url = new URL(request.url);
    const externalRequest = isExternalGatewayRequest(request);
    if (externalRequest && isInternalOnlyGatewayPath(url.pathname)) {
      return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }
    if (externalRequest && hidePublicFrameworkRoutes && url.pathname.startsWith('/__archimancy/') && !isConfiguredIdentityProviderCallbackPath(url.pathname) && !remoteRoutes.has('webhook:' + url.pathname)) {
      return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }
${localMcpApprovals?.external ? `    const oauthResponse = await localMcpBrowserOAuth(request);
    if (oauthResponse !== undefined) return oauthResponse;
` : ''}${localMcpApprovals ? `    const approvalResponse = await handleLocalMcpApprovalPage(request);
    if (approvalResponse !== undefined) return approvalResponse;
` : ''}    const authoredResponse = forwardAuthoredHttpRequest(request, remoteRoutes, forwardRemoteRequest);
    if (authoredResponse !== undefined) return authoredResponse;
    if (url.pathname === '/__archimancy/v1/healthz') {
      // Liveness answers only whether this process can serve requests. Coupling
      // it to downstream gateways turns a dependency outage into a restart
      // storm and prevents those dependencies from recovering under pressure.
      return new Response(JSON.stringify({ live: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.pathname === '/__archimancy/v1/readyz/local') {
      // Local readiness gates on remote dependencies only until the full dependency
      // check succeeds once in this process. After latching, it answers solely from
      // in-process gateways/object storage so a later dependency restart cannot flip
      // healthy frontend pods to 503 and trigger load-balancer deregistration.
      // Local capability observations are refreshed synchronously, while remote
      // gateway observations refresh via a rate-limited single-flight background probe.
      let localGatewayReady = true;
      let objectStorageReady = true;
      try {
        const localReadyUrl = new URL(url.href);
        localReadyUrl.pathname = '/__archimancy/v1/readyz';
        localGatewayReady = !localGateway || (await localGateway.handle(new Request(localReadyUrl, {
          method: request.method,
          headers: request.headers,
          signal: request.signal,
        }))).ok;
      } catch {
        localGatewayReady = false;
      }
      try {
        await objectGateway?.ready();
      } catch {
        objectStorageReady = false;
      }
      const localReady = localGatewayReady && objectStorageReady;
      const engineCapabilities = readEngineCapabilities();
      const readinessHeaders = { 'content-type': 'application/json' };
      const listenerCheck = process.env.ARCHIMANCY_LOCAL_LISTENER_CHECK;
      await recordLocalCapabilityObservations(objectStorageReady, engineCapabilities);
      if (!initialRemoteConvergenceSucceeded) {
        lastRemoteObservationRefreshStartedAt = Date.now();
        const remoteResults = await probeRemoteDependencies(request.signal);
        const remoteReady = remoteResults.every((dependency) => dependency.ready);
        const ready = localReady && remoteReady;
        if (ready) initialRemoteConvergenceSucceeded = true;
        await recordGatewayCapabilityObservations(ready);
        if (ready && listenerCheck && request.headers.get('x-archimancy-local-listener-check') === listenerCheck) {
          Object.assign(readinessHeaders, { 'x-archimancy-local-listener-check': listenerCheck });
        }
        return new Response(JSON.stringify({
          ready,
          scope: 'local',
          initialConvergenceSatisfied: initialRemoteConvergenceSucceeded,
          localReady,
          objectStorageReady,
          capabilities: engineCapabilities,
          remoteDependencyCount: remoteHealth.length + agentHealth.length,
          pendingRemoteDependencyCount: remoteResults.filter((dependency) => !dependency.ready).length,
        }), { status: ready ? 200 : 503, headers: readinessHeaders });
      }
      if (localReady && listenerCheck && request.headers.get('x-archimancy-local-listener-check') === listenerCheck) {
        Object.assign(readinessHeaders, { 'x-archimancy-local-listener-check': listenerCheck });
      }
      if (remoteHealth.length === 0 && agentHealth.length === 0) {
        await recordGatewayCapabilityObservations(localReady);
      } else {
        triggerRemoteObservationRefresh(localReady);
      }
      return new Response(JSON.stringify({
        ready: localReady,
        scope: 'local',
        initialConvergenceSatisfied: true,
        localReady,
        objectStorageReady,
        capabilities: engineCapabilities,
        remoteDependencyCount: remoteHealth.length + agentHealth.length,
      }), { status: localReady ? 200 : 503, headers: readinessHeaders });
    }
    if (url.pathname === '/__archimancy/v1/readyz') {
      lastRemoteObservationRefreshStartedAt = Date.now();
      const remoteResults = await probeRemoteDependencies(request.signal);
      let localReady = true;
      let objectStorageReady = true;
      try {
        localReady = !localGateway || (await localGateway.handle(request.clone())).ok;
        await objectGateway?.ready();
      } catch {
        localReady = false;
        objectStorageReady = false;
      }
      const ready = localReady && remoteResults.every((dependency) => dependency.ready);
      if (ready) initialRemoteConvergenceSucceeded = true;
      // Engine-backed capabilities attach in the background and never gate serving:
      // the readiness body names each one's own state, and calls that need one that
      // is not attached answer a retryable 503 of their own.
      const engineCapabilities = readEngineCapabilities();
      const readinessHeaders = { 'content-type': 'application/json' };
      const listenerCheck = process.env.ARCHIMANCY_LOCAL_LISTENER_CHECK;
      if (ready && listenerCheck && request.headers.get('x-archimancy-local-listener-check') === listenerCheck) {
        Object.assign(readinessHeaders, { 'x-archimancy-local-listener-check': listenerCheck });
      }
      await Promise.all([
        recordLocalCapabilityObservations(objectStorageReady, engineCapabilities),
        recordGatewayCapabilityObservations(ready),
      ]);
      return new Response(JSON.stringify({ ready, localReady, objectStorageReady, capabilities: engineCapabilities,
        remoteDependencyCount: remoteResults.length,
        pendingRemoteDependencyCount: remoteResults.filter((dependency) => !dependency.ready).length,
        firstPendingDependencyIndex: remoteResults.findIndex((dependency) => !dependency.ready),
        ${operationCatalog && identityAuthorityDatabaseEnvironment ? 'operationAuthorityPhase: operationAuthority.preparationPhase, operationAuthorityWaitPoint: operationAuthority.preparationWaitPoint?.point, operationAuthorityWaitSinceUnixMs: operationAuthority.preparationWaitPoint?.sinceUnixMs,' : ''}
        dependencies: remoteResults.map((dependency) => ({ ...dependency, observationAgeMs: Math.max(0, Date.now() - dependency.observedAtUnixMs) })) }), { status: ready ? 200 : 503, headers: readinessHeaders });
    }
    ${publicActors.length > 0 ? `const publicActorPath = stripPublicBasePath(url.pathname) ?? '';
    const publicActorOperationMatch = /^\\/actors\\/([^/]+)\\/([^/]+)\\/operations\\/([^/]+)$/.exec(publicActorPath);
    if (publicActorOperationMatch && request.method === 'POST') {
      try {
        const authorizationRequest = request.clone();
        const actorId = decodeURIComponent(publicActorOperationMatch[1]);
        const actorKey = decodeURIComponent(publicActorOperationMatch[2]);
        const member = decodeURIComponent(publicActorOperationMatch[3]);
        const body = await request.json();
        const idempotencyKey = typeof body?.idempotencyKey === 'string' && body.idempotencyKey ? body.idempotencyKey : randomUUID();
        const admission = await authorizePublicApplicationActor(authorizationRequest, actorId, actorKey, member, body?.input, idempotencyKey);
        if (admission.response) return admission.response;
        if (admission.protocolMember.kind !== 'command' && admission.protocolMember.kind !== 'message') {
          return new Response(JSON.stringify({ error: 'actor_operation_transport_mismatch' }), { status: 409, headers: { 'content-type': 'application/json' } });
        }
        const callable = admission.binding[member];
        const causal = applicationCausalPrincipalContext(admission.principal);
        const turnAuthority = createApplicationActorTurnAuthority({
          admission: {
            principal: admission.principal,
            trustedContext: admission.trustedContext ?? {},
          },
          operationId: admission.receipt.operationId,
          correlationId: idempotencyKey,
          causalPrincipal: { id: causal.id },
          authorizationReceipt: admission.receipt,
        });
        if (admission.protocolMember.kind === 'command') {
          if (typeof callable !== 'function') throw new Error('Generated actor command is unavailable.');
          const result = await withApplicationActorTurnAuthority(turnAuthority, () => callable(admission.key, admission.input, { idempotencyKey }));
          return new Response(JSON.stringify({ result, authorizationReceiptId: admission.receipt.id }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (!callable || typeof callable.send !== 'function') throw new Error('Generated actor message is unavailable.');
        const receipt = await withApplicationActorTurnAuthority(turnAuthority, () => callable.send(admission.key, admission.input, { idempotencyKey }));
        return new Response(JSON.stringify({ receipt, authorizationReceiptId: admission.receipt.id }), { status: 202, headers: { 'content-type': 'application/json' } });
      } catch (error) {
        if (isApplicationCapabilityUnavailableError(error)) {
          return new Response(JSON.stringify({ error: 'capability_unavailable', capability: error.capability, retryable: true }), { status: 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': String(error.retryAfterSeconds) } });
        }
        console.error('Archimancy public actor operation failed', error);
        return new Response(JSON.stringify({ error: 'actor_operation_failed', message: error instanceof Error ? error.message : String(error) }), { status: 500, headers: { 'content-type': 'application/json' } });
      }
    }
    const publicActorConnectionMatch = /^\\/actors\\/([^/]+)\\/([^/]+)\\/connections$/.exec(publicActorPath);
    if (publicActorConnectionMatch && request.method === 'POST') {
      try {
        if (!celldActorRuntime) return new Response(JSON.stringify({ error: 'actor_realtime_provider_unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } });
        const authorizationRequest = request.clone();
        const actorId = decodeURIComponent(publicActorConnectionMatch[1]);
        const actorKey = decodeURIComponent(publicActorConnectionMatch[2]);
        const body = await request.json();
        const member = typeof body?.member === 'string' ? body.member : '';
        const idempotencyKey = randomUUID();
        const admission = await authorizePublicApplicationActor(authorizationRequest, actorId, actorKey, member, body?.input, idempotencyKey);
        if (admission.response) return admission.response;
        if (admission.protocolMember.kind !== 'connection') {
          return new Response(JSON.stringify({ error: 'actor_connection_transport_mismatch' }), { status: 409, headers: { 'content-type': 'application/json' } });
        }
        const disconnectMember = typeof body?.disconnect?.member === 'string' ? body.disconnect.member : '';
        const disconnectContract = admission.contract.members.find((candidate) => candidate.name === disconnectMember && candidate.kind === 'disconnection');
        const disconnectSchema = admission.binding.protocol[disconnectMember]?.input;
        if (!disconnectContract || !disconnectSchema) return new Response(JSON.stringify({ error: 'invalid_actor_disconnection_member' }), { status: 400, headers: { 'content-type': 'application/json' } });
        const disconnectValidation = normalizeSchema(disconnectSchema, actorId + '.' + disconnectMember + '.input').validate(body?.disconnect?.input);
        if (!disconnectValidation.ok) return new Response(JSON.stringify({ error: 'invalid_actor_disconnection_input', message: disconnectValidation.error.message }), { status: 400, headers: { 'content-type': 'application/json' } });
        const leaseMilliseconds = actorConnectionLeaseMilliseconds(body?.lease);
        const issuedAt = new Date();
        const expiresAt = new Date(Math.min(issuedAt.getTime() + 60_000, admission.principal.expiresAt ? Date.parse(admission.principal.expiresAt) : Number.POSITIVE_INFINITY));
        if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= issuedAt.getTime()) return new Response(JSON.stringify({ error: 'actor_connection_principal_expired' }), { status: 401, headers: { 'content-type': 'application/json' } });
        const connectionId = randomUUID();
        const ticket = await signCelldActorConnectionTicket({
          schemaVersion: 'archimancy.actorConnectionTicket/v1alpha1',
          actor: actorId,
          key: admission.key,
          connectionId,
          connect: { member, input: admission.input },
          disconnect: { member: disconnectMember, input: disconnectValidation.value },
          protocolRevision: admission.contract.protocolRevision,
          causalPrincipalId: admission.principal.kind === 'execution' && admission.principal.causalPrincipalId ? admission.principal.causalPrincipalId : admission.principal.id,
          authorizationReceipt: admission.receipt,
          trustedContextDigest: admission.principal.trustedContextDigest,
          leaseMilliseconds,
          nonce: randomUUID(),
          issuedAt: issuedAt.toISOString(),
          expiresAt: expiresAt.toISOString(),
        }, requiredEnv('ARCHIMANCY_ACTOR_CONNECTION_SIGNING_KEY'));
        return new Response(JSON.stringify({
          connectionId,
          url: publicActorWebSocketUrl(new URL(request.url).origin, actorId, admission.key, ticket),
          expiresAt: expiresAt.toISOString(),
        }), { status: 201, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      } catch (error) {
        console.error('Archimancy public actor connection admission failed', error);
        return new Response(JSON.stringify({ error: 'actor_connection_admission_failed', message: error instanceof Error ? error.message : String(error) }), { status: 500, headers: { 'content-type': 'application/json' } });
      }
    }` : ""}
    ${lakehousePublications.length > 0 ? `if (url.pathname === '/__archimancy/v1/internal/lakehouse/events' && request.method === 'POST') {
      if (!authorizedInternalAdmission(request)) return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } });
      try {
        const manifests = await executeApplicationLakehouseEvent(await request.json());
        return new Response(JSON.stringify({ accepted: true, snapshots: manifests.map(({ snapshotId }) => snapshotId) }), { status: 202, headers: { 'content-type': 'application/json' } });
      } catch (error) {
        console.error('Archimancy lakehouse publication admission failed', error);
        return new Response(JSON.stringify({ error: 'lakehouse_publication_failed' }), { status: 500, headers: { 'content-type': 'application/json' } });
      }
    }` : ""}
    ${schedulesOnly && schedules.length > 0 ? `if (url.pathname === '/__archimancy/v1/internal/schedules/manage' && request.method === 'POST') {
      if (!authorizedInternalAdmission(request)) {
        await observeScheduleAdmission('rejected', undefined, Object.assign(new Error('Schedule management authorization was rejected.'), { code: 'SCHEDULE_MANAGEMENT_AUTHORIZATION_REJECTED' }));
        return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } });
      }
      try {
        const body = await request.json();
        if (body?.apiVersion !== 'archimancy.scheduleManagementRequest/v1alpha1') throw Object.assign(new Error('Schedule management protocol is unsupported.'), { code: 'SCHEDULE_MANAGEMENT_VERSION_INVALID', status: 400 });
        const binding = applicationScheduleBindings.find((candidate) => candidate.schedulerNodeId === body.schedulerNodeId && candidate.handle.definition.id === body.definitionId);
        if (!binding) throw Object.assign(new Error('Schedule management references an unknown definition/provider pair.'), { code: 'SCHEDULE_DEFINITION_UNKNOWN', status: 404 });
        const runtime = generatedScheduleRuntimeFor(binding.schedulerNodeId);
        const handler = applicationScheduleRuntimeHandler(binding.handle);
        let result;
        if (body.action === 'invoke') {
          const callerAdmission = applicationAdmissionInvocationView(validateApplicationAdmissionContextV1WithoutReceipt(body.callerAdmission));
          result = await runtime.invoke({ definition: binding.handle.definition, input: body.input, handler, callerAdmission });
        } else if (body.action === 'configure') {
          const management = validatedScheduleManagement(body.management, body, 'configure');
          result = await runtime.reconcile({ definition: binding.handle.definition, instance: body.instance, handler, management });
        } else if (body.action === 'remove') {
          const management = validatedScheduleManagement(body.management, body, 'remove');
          result = await runtime.remove(
            binding.handle.definition.id,
            body.instanceId,
            management,
            body.fencingRevision !== undefined ? { fencingRevision: body.fencingRevision } : undefined,
          );
        } else {
          throw Object.assign(new Error('Schedule management action is unsupported.'), { code: 'SCHEDULE_MANAGEMENT_ACTION_INVALID', status: 400 });
        }
        return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      } catch (error) {
        await observeScheduleAdmission('rejected', undefined, error);
        console.error(JSON.stringify({ event: 'archimancy-schedule-management-failed', error: applicationAdmissionRejectionCodeV1(error) }));
        const status = Number.isSafeInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
        return new Response(JSON.stringify({ error: error?.code ?? 'schedule_management_failed' }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      }
    }
    if (url.pathname === '/__archimancy/v1/internal/schedules/occurrences' && request.method === 'POST') {
      if (!authorizedInternalAdmission(request)) {
        await observeScheduleAdmission('rejected', undefined, Object.assign(new Error('Schedule internal authorization was rejected.'), { code: 'SCHEDULE_INTERNAL_AUTHORIZATION_REJECTED' }));
        return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } });
      }
      try {
        const admission = await request.json();
        const handle = applicationSchedules.find((candidate) => candidate.definition.id === admission?.definitionId);
        if (!handle) throw Object.assign(new Error('Schedule admission references an unknown definition.'), { code: 'SCHEDULE_DEFINITION_UNKNOWN', status: 404 });
        const receipt = await executeKubernetesApplicationScheduleAdmission({
          databaseUrl: requiredEnv('ARCHIMANCY_SCHEDULE_DATABASE_URL'),
          handle,
          admission,
          ...(admission.deleteAfterCompletion && admission.providerResourceName && kubernetesScheduleRuntime
            ? { removeCompletedOneTime: () => kubernetesScheduleRuntime.removeResource(admission.providerResourceName) }
            : {}),
          admissionRunner: scheduleAdmissionRunner,
        });
        return new Response(JSON.stringify({ accepted: receipt.state !== 'failed', receipt }), { status: receipt.state === 'failed' ? 500 : 200, headers: { 'content-type': 'application/json' } });
      } catch (error) {
        const busy = error?.code === 'SCHEDULE_OCCURRENCE_BUSY';
        const unknown = error?.code === 'SCHEDULE_DEFINITION_UNKNOWN';
        await observeScheduleAdmission('rejected', undefined, error);
        console.error(JSON.stringify({
          event: 'archimancy-kubernetes-schedule-admission-failed',
          error: applicationAdmissionRejectionCodeV1(error),
        }));
        return new Response(JSON.stringify({ error: busy ? 'schedule_occurrence_busy' : unknown ? 'unknown_schedule' : 'schedule_admission_failed' }), { status: busy ? 409 : unknown ? 404 : 500, headers: { 'content-type': 'application/json' } });
      }
    }
    function validatedScheduleManagement(management, body, action) {
      if (!management || typeof management !== 'object'
        || management.apiVersion !== 'archimancy.scheduleManagement/v1alpha1'
        || management.action !== action
        || management.definitionId !== body.definitionId
        || management.instanceId !== (action === 'configure' ? body.instance?.id : body.instanceId)
        || typeof management.revision !== 'string' || management.revision.length === 0
        || typeof management.id !== 'string' || management.id.length === 0
        || typeof management.principalId !== 'string' || management.principalId.length === 0
        || typeof management.authorityRevision !== 'string' || management.authorityRevision.length === 0
        || typeof management.trustedContextDigest !== 'string' || management.trustedContextDigest.length === 0
        || typeof management.correlationId !== 'string' || management.correlationId.length === 0
        || !Number.isFinite(Date.parse(management.admittedAt))) {
        throw Object.assign(new Error('Schedule management receipt is invalid.'), { code: 'SCHEDULE_MANAGEMENT_RECEIPT_INVALID', status: 400 });
      }
      return management;
    }` : ""}
    ${actors.length > 0 ? `if (url.pathname === '/__archimancy/v1/internal/actors/alarms' && request.method === 'POST') {
      if (!authorizedInternalAdmission(request)) return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } });
      try {
        const alarm = await request.json();
        if (!applicationActorById.has(alarm?.actor)) return new Response(JSON.stringify({ error: 'unknown_actor' }), { status: 404, headers: { 'content-type': 'application/json' } });
        const receipt = await deliverApplicationActorAlarm(alarm);
        return new Response(JSON.stringify({ accepted: true, receipt }), { status: 202, headers: { 'content-type': 'application/json' } });
      } catch {
        console.error(JSON.stringify({ event: 'archimancy-actor-alarm-admission-failed', error: 'actor_alarm_failed' }));
        return new Response(JSON.stringify({ error: 'actor_alarm_failed' }), { status: 500, headers: { 'content-type': 'application/json' } });
      }
    }` : ""}
    ${actors.length > 0 ? `if (url.pathname === '/__archimancy/v1/internal/actors/invoke' && request.method === 'POST') {
      if (!authorizedInternalAdmission(request)) return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } });
      let invocation;
      try {
        invocation = await request.json();
        const binding = applicationActorById.get(invocation?.actor);
        if (!binding) return new Response(JSON.stringify({ error: 'unknown_actor' }), { status: 404, headers: { 'content-type': 'application/json' } });
        const member = binding.protocol?.[invocation?.member];
        const expectedKind = invocation?.memberKind === 'command'
          ? 'actorCommand'
          : invocation?.memberKind === 'message'
            ? 'actorMessage'
            : invocation?.memberKind === 'alarm'
              ? 'actorAlarm'
              : undefined;
        if (!expectedKind || member?.kind !== expectedKind) return new Response(JSON.stringify({ error: 'actor_operation_transport_mismatch' }), { status: 409, headers: { 'content-type': 'application/json' } });
        if (typeof invocation?.idempotencyKey !== 'string' || !invocation.idempotencyKey.trim()) return new Response(JSON.stringify({ error: 'actor_idempotency_key_required' }), { status: 400, headers: { 'content-type': 'application/json' } });
        const admission = await authorizeInternalApplicationActor(invocation, binding);
        if (admission.response) return admission.response;
        if (expectedKind === 'actorAlarm' && (typeof invocation.scheduledAt !== 'string' || !Number.isFinite(Date.parse(invocation.scheduledAt)))) return new Response(JSON.stringify({ error: 'invalid_actor_alarm_timestamp' }), { status: 400, headers: { 'content-type': 'application/json' } });
        const executed = await executeApplicationActorInvocation(binding, {
          member: invocation.member,
          memberKind: invocation.memberKind,
          key: admission.key,
          input: admission.input,
          idempotencyKey: invocation.idempotencyKey,
          ...(invocation.scheduledAt ? { scheduledAt: invocation.scheduledAt } : {}),
          authority: admission.authority,
          ...(invocation.telemetry ? { telemetry: invocation.telemetry } : {}),
        });
        return new Response(JSON.stringify({
          ...(expectedKind === 'actorCommand' ? { result: executed.result } : { receipt: executed.receipt }),
          authorizationReceiptId: admission.authorizationReceiptId,
        }), { status: expectedKind === 'actorCommand' ? 200 : 202, headers: { 'content-type': 'application/json' } });
      } catch (cause) {
        const rawCode = cause && typeof cause === 'object' ? Reflect.get(cause, 'code') : undefined;
        const safeCode = typeof rawCode === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/u.test(rawCode) ? rawCode : undefined;
        const safeName = cause instanceof Error && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(cause.name) ? cause.name : undefined;
        console.error(JSON.stringify({
          event: 'archimancy-internal-actor-invocation-failed',
          error: 'actor_invocation_failed',
          ...(typeof invocation?.actor === 'string' ? { actor: invocation.actor } : {}),
          ...(typeof invocation?.member === 'string' ? { member: invocation.member } : {}),
          cause: cause instanceof Error
            ? { name: cause.name, message: cause.message, ...(safeCode ? { code: safeCode } : {}) }
            : { name: 'UnknownError', message: String(cause) },
        }));
        return new Response(JSON.stringify({
          error: 'actor_invocation_failed',
          ...(safeCode ? { code: safeCode } : {}),
          ...(safeName ? { errorName: safeName } : {}),
        }), { status: 500, headers: { 'content-type': 'application/json' } });
      }
    }` : ""}
    ${actors.length > 0 ? `if (url.pathname === '/__archimancy/v1/internal/actors/realtime' && request.method === 'POST') {
      if (!authorizedInternalAdmission(request)) return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { 'content-type': 'application/json' } });
      try {
        const admission = await request.json();
        const binding = applicationActorById.get(admission?.actor);
        if (!binding) return new Response(JSON.stringify({ error: 'unknown_actor' }), { status: 404, headers: { 'content-type': 'application/json' } });
        const authorized = await authorizeDeliveredApplicationActorRealtime(admission, binding);
        const receipt = await executeApplicationActorRealtime(binding, {
          kind: admission.kind,
          member: admission.member,
          key: authorized.key,
          input: authorized.input,
          connection: authorized.connection,
          idempotencyKey: admission.idempotencyKey,
        });
        return new Response(JSON.stringify({ accepted: true, receipt }), { status: 202, headers: { 'content-type': 'application/json' } });
      } catch {
        console.error(JSON.stringify({ event: 'archimancy-actor-realtime-admission-failed', error: 'actor_realtime_failed' }));
        return new Response(JSON.stringify({ error: 'actor_realtime_failed' }), { status: 500, headers: { 'content-type': 'application/json' } });
      }
    }` : ""}
    ${authenticate ? `if ((url.pathname === '/__archimancy/v1/identity/session' || (publicGatewayBasePath && url.pathname === publicGatewayBasePath + '/identity/session')) && request.method === 'GET') {
      return applicationIdentitySession(request);
    }` : ""}
    ${identityHttp ? `if (url.pathname.startsWith('/__archimancy/v1/identity/') || (publicGatewayBasePath && url.pathname.startsWith(publicGatewayBasePath + '/identity/'))
      // The account pages a person opens (sign-in, registration) live at the application's public account path.
      || url.pathname.startsWith(${JSON.stringify(`${applicationPublicPagePaths(graph.metadata.publicRoutes).account}/`)})) {
      return ${identityHttpCallable}(request, Object.freeze({
        accountPath: ${JSON.stringify(applicationPublicPagePaths(graph.metadata.publicRoutes).account)},
        ...(publicGatewayBasePath ? { basePath: publicGatewayBasePath, identityBasePath: publicGatewayBasePath + '/identity' } : {}),
      }));
    }` : ""}
    ${
			hasRemoteQueries
				? `const multiplexResponse = await proxyApplicationQueryMultiplex(request, {
      ...(publicGatewayBasePath ? { basePath: publicGatewayBasePath } : {}),
      resolve(query) {
        const remoteBaseUrl = remoteRoutes.get(\`query:\${query}\`);
        if (remoteBaseUrl) return { id: \`remote:\${remoteBaseUrl}\`, handle: (targetRequest) => forwardRemoteRequest(targetRequest, remoteBaseUrl) };
        if (localGateway) return { id: 'local', handle: (targetRequest) => localGateway.handle(targetRequest) };
        return undefined;
      },
      onUpstreamError(error, targets) { console.error('Archimancy query multiplex upstream failure', { error, targets }); },
    });
    if (multiplexResponse) return multiplexResponse;`
				: ""
		}
    const agentResponse = agentGateway ? await agentGateway.handle(request.clone()) : undefined;
    if (agentResponse) return agentResponse;
    const route = applicationGatewayRoute(url.pathname, url.searchParams);
    if (objectGateway && route?.startsWith('object:')) return objectGateway.handle(request);
    const remoteBaseUrl = route ? remoteRoutes.get(route) : undefined;
    if (remoteBaseUrl) {
      return forwardRemoteRequest(request, remoteBaseUrl, route.startsWith('webhook:'));
    }
    if (localGateway) return localGateway.handle(request);
    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
  },
};

export const gateway = ${observability ? `{
  handle(request) {
    const url = new URL(request.url);
    const route = applicationGatewayRoute(url.pathname, url.searchParams) ?? (url.pathname.startsWith('/__archimancy/') ? 'framework' : 'unmatched');
    const boundaryKind = route.startsWith('command:') || route.startsWith('runtime:') || route.startsWith('object:') ? 'operation'
      : route.startsWith('webhook:') || route.startsWith('stream:') || route.startsWith('signal:') ? 'event'
      : 'http';
    return runApplicationTelemetryBoundary({
      kind: boundaryKind,
      identity: route === 'unmatched' || route === 'framework' ? request.method.toLowerCase() + ':' + route : route,
      attributes: { 'http.request.method': request.method, 'url.path': url.pathname.slice(0, 512) },
    }, () => applicationGatewayCore.handle(request));
  },
}` : "applicationGatewayCore"};

function applicationGatewayRoute(pathname, searchParams) {
  if (remoteRoutes.has('webhook:' + pathname)) return 'webhook:' + pathname;
  for (const mount of objectPublicationMounts) {
    if (pathname.startsWith(mount.prefix + '/')) return \`object:\${mount.storeName}\`;
  }
  const stripped = stripPublicBasePath(pathname);
  const parts = (stripped ?? pathname).split('/').filter(Boolean);
  if (parts[0] === 'queries' && parts[1]) return \`query:\${decodeURIComponent(parts[1])}\`;
  if (parts[0] === 'commands' && parts[1]) return \`command:\${decodeURIComponent(parts[1])}\`;
  if (parts[0] === 'streams' && parts[1]) return \`stream:\${decodeURIComponent(parts[1])}\`;
  if (parts[0] === 'signals' && parts[1]) return \`signal:\${decodeURIComponent(parts[1])}\`;
  if (parts[0] === 'runtime') {
    const runtimeOperation = parts[1]
      ? decodeURIComponent(parts[1])
      : (parts.length === 1 ? searchParams?.get('operation') || undefined : undefined);
    if (runtimeOperation?.startsWith('objectStore.')) return \`object:\${runtimeOperation}\`;
    if (runtimeOperation) return \`runtime:\${runtimeOperation}\`;
  }
  if (parts[0] === 'objects' && parts[1]) return \`object:\${decodeURIComponent(parts[1])}\`;
  return undefined;
}

// Connection-level headers describe the inbound hop only. A forwarded chunked
// request keeps its streamed body but not its transfer-encoding, which fetch refuses.
const forwardedHopHeaders = ['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'accept-encoding'];
async function forwardRemoteRequest(request, remoteBaseUrl, preservePath = false) {
  const startedAt = performance.now();
  const url = new URL(request.url);
  const stripped = !preservePath ? stripPublicBasePath(url.pathname) : undefined;
  const remotePath = (stripped ?? url.pathname) || '/';
  const forwarded = new Request(new URL(remotePath + url.search, remoteBaseUrl), request);
  for (const name of forwardedHopHeaders) forwarded.headers.delete(name);
  ${observability && hasRemoteQueries ? `forwarded.headers.delete(applicationTelemetryCarrierHeaderName);
  const telemetry = captureApplicationTelemetryContext();
  const encodedTelemetry = telemetry ? encodeApplicationTelemetryCarrier(telemetry) : undefined;
  if (encodedTelemetry) forwarded.headers.set(applicationTelemetryCarrierHeaderName, encodedTelemetry);` : ''}
  // The runtime's own fetch keeps connections to internal services alive, so forwarding
  // needs no extra transport package in the application's dependency closure.
  let response;
  try {
    response = await fetch(forwarded);
  } catch (error) {
    // An unreachable, restarting or slow internal service is a transient upstream
    // failure: answer with a JSON body the client can act on, never an HTML 500.
    let failure = error;
    let timedOut = false;
    try {
      for (let depth = 0; depth < 4 && failure && typeof failure === 'object'; depth++) {
        const name = failure.name;
        const code = failure.code;
        if (name === 'AbortError' || name === 'TimeoutError'
          || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(code)) {
          timedOut = true;
          break;
        }
        failure = failure.cause;
      }
    } catch { /* Classification cannot replace the transport failure. */ }
    const status = timedOut ? 504 : 503;
    const code = timedOut ? 'upstream_timeout' : 'upstream_unavailable';
    // Closed observation: no message, URL or credential.
    console.error(JSON.stringify({ event: 'archimancy-upstream-forward-failure', status, error: code, callerAborted: request.signal.aborted }));
    return new Response(JSON.stringify({ error: code, retryable: true }), {
      status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': '1' },
    });
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (response.status === 101 || contentType.includes('text/event-stream')) {
    return response;
  }
  const headers = new Headers();
  const decoded = response.headers.has('content-encoding');
  for (const [name, value] of response.headers.entries()) {
    const key = name.toLowerCase();
    if (key === 'set-cookie') continue;
    if (decoded && (key === 'content-encoding' || key === 'content-length')) continue;
    headers.append(name, value);
  }
  if (typeof response.headers.getSetCookie === 'function') {
    for (const cookie of response.headers.getSetCookie()) headers.append('set-cookie', cookie);
  }
  const durationMs = Math.max(0, performance.now() - startedAt).toFixed(1);
  headers.append('server-timing', 'upstream;dur=' + durationMs);
  return new Response(request.method === 'HEAD' ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

${publicationQueries.size > 0 ? `async function resolveObjectPublication(query, audience, store, request, publicationId, admission) {
  const remoteBaseUrl = remoteRoutes.get('publication-query:' + query);
  // The publication authority is an internal gateway: it accepts only a signed
  // workload admission for this exact lookup, never the requester's own credentials.
  // An unauthenticated requester is vouched for by this store's publication operation, which the
  // gateway admits only for a query declared public to anonymous readers.
  const headers = new Headers({ 'content-type': 'application/json', accept: 'application/json' });
  for (const name of ['traceparent', 'tracestate', 'x-request-id']) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const input = { publicationId };
  const issuedAt = Date.now();
  const signed = await signApplicationHttpQueryAdmission({
    admissionSecret: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'), audience, query, input,
    admission: admission ?? { anonymous: { operationId: 'archimancy://objects/' + store + '/publication' } },
    issuedAt, expiresAt: admission ? applicationHttpQueryAdmissionExpiry(admission, issuedAt, 15_000) : issuedAt + 15_000,
  });
  for (const [name, value] of Object.entries(signed)) headers.set(name, value);
  const lookup = new Request(new URL('/__archimancy/v1/queries/' + encodeURIComponent(query) + '/snapshot', request.url), {
    method: 'POST', headers, body: JSON.stringify({ input }), signal: request.signal, redirect: 'error',
  });
  const response = await forwardRemoteRequest(lookup, remoteBaseUrl);
  if (response.status === 401 || response.status === 403 || response.status === 404) {
    await response.body?.cancel();
    return undefined;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Object publication lookup failed.');
  }
  const snapshot = await response.json();
  if (snapshot?.kind !== 'snapshot' || (snapshot.protocol !== 'archimancy.query/v1alpha1' && snapshot.protocol !== 'query/v1') || snapshot.query !== query) {
    throw new Error('Object publication lookup response was invalid.');
  }
  return snapshot.value;
}` : ''}

export const handleArchimancyRequest = (request) => gateway.handle(request);
${schedules.length > 0 || observability || identityPrivateRuntime || lakehousePublications.length > 0 || lakehouseDatasets.length > 0 || actors.length > 0 ? `export async function closeArchimancyGateway() {
  ${actors.length > 0 ? `disposeActorRuntime();${rivetActors ? " await rivetActorRuntime?.close();" : ""}` : ""}
  ${schedules.length > 0 ? `
  ${schedulesOnly ? `${options.executionTarget === 'local' ? '' : `disposeAwsScheduleRuntime?.();
  disposeKubernetesScheduleRuntime?.();`}
  ${hatchetScheduleBindings.length > 0 ? 'disposeHatchetScheduleRuntime?.();' : ''}
  ${rivetScheduleBindings.length > 0 ? 'disposeRivetScheduleRuntime?.();' : ''}` : ""}
  await Promise.all([
    ...(localScheduleRuntime ? [localScheduleRuntime.stop()] : []),
    ${schedulesOnly ? `...(awsScheduleRunner ? [awsScheduleRunner.stop()] : []),
    ...(awsScheduleRuntime ? [awsScheduleRuntime.close()] : []),
    ...(kubernetesScheduleRuntime ? [kubernetesScheduleRuntime.close()] : []),
    ${hatchetScheduleBindings.length > 0 ? '...[...hatchetScheduleRuntimes.values()].map((runtime) => runtime.close()),' : ''}
    ${rivetScheduleBindings.length > 0 ? '...[...rivetScheduleRuntimes.values()].map((runtime) => runtime.close()),' : ''}` : ""}
  ]);
  ` : ""}
  ${lakehousePublications.length > 0 || lakehouseDatasets.length > 0 ? `
  disposeLocalLakehousePublicationRuntime?.(); disposeLocalLakehouseQueryRuntime?.();
  disposeObjectStorageLakehousePublicationRuntime?.(); disposeObjectStorageLakehouseQueryRuntime?.();
  disposeAwsLakehousePublicationRuntime?.(); disposeAwsLakehouseQueryRuntime?.();
  disposeIcebergLakehousePublicationRuntime?.(); disposeIcebergLakehouseQueryRuntime?.();
  await Promise.all([
    ...[...localLakehouseRuntimes.values()].map(runtime => runtime.close?.()),
    ...[...objectStorageLakehouseRuntimes.values()].map(runtime => runtime.close?.()),
    ...[...icebergLakehouseRuntimes.values()].map(runtime => runtime.close?.()),
  ]);
  ` : ''}
  ${observability ? "await closeApplicationTelemetryRuntime();" : ""}
  ${identityPrivateRuntime ? `for (const watch of privateProviderFileWatches.values()) clearInterval(watch);
  await Promise.all(providerPrivateSqlClients.map((sql) => sql.end({ timeout: 5 })));` : ''}
}` : "export async function closeArchimancyGateway() {}"}
`);
	files['http-routing.generated.ts'] = generatedApplicationHttpRoutingModule(remoteRoutes.routes, {
		...(publicBasePath ? { basePath: publicBasePath } : {}),
		...(objectPublicationPaths.length > 0 ? { publicationPaths: objectPublicationPaths } : {}),
		// The identity provider serves the account pages a person opens at this path.
		pagePaths: [
			...(identityHttp ? [{ path: applicationPublicPagePaths(publicRoutes).account, option: 'publicRoutes.accountPath' }] : []),
			...(operationCatalog?.operations.some((operation) => operation.authority.approval)
				? [{ path: applicationPublicPagePaths(publicRoutes).approvals, option: 'publicRoutes.approvalsPath' }] : []),
		],
	});
	if (publicRoutes || objectPublicationPaths.length > 0) {
		files['public-routes.generated.json'] = `${JSON.stringify({
			...(publicBasePath ? { basePath: publicBasePath } : {}),
			...(publicRoutes?.mcpBasePath ? { mcpBasePath: publicRoutes.mcpBasePath } : {}),
			hideFrameworkRoutes,
			opaqueQuerySlugs,
			publicationPaths: objectPublicationPaths,
		}, null, 2)}\n`;
	}
	// These are the same exact semantic receivers used by routing/readiness,
	// not a scan of arbitrary nodeId properties or guessed service URLs.
	for (const receiver of [...remoteRoutes.health, ...agentTargets]) {
		scheduleRuntimeEndpoints.set(receiver.nodeId, {
			nodeId: receiver.nodeId, environmentName: receiver.endpointEnvironmentName,
		});
	}
	if (localMcpApprovals && !scheduleRuntimeEndpoints.has(localMcpApprovals.receiver.nodeId)) {
		const receiver = localMcpApprovals.receiver;
		scheduleRuntimeEndpoints.set(receiver.nodeId, {
			nodeId: receiver.nodeId, environmentName: receiver.environmentName, requiredAt: 'invocation',
		});
	}
	for (const server of localMcpApprovals?.external ? localMcpApprovals.servers : []) {
		scheduleRuntimeEndpoints.set(server.id, {
			nodeId: server.id, environmentName: applicationRuntimeEndpointEnvironmentName(server.id), requiredAt: 'invocation',
		});
	}
	return { entrypoint: "gateway.generated.ts", files,
		// The host hydrates this exact identity closure as well as object stores.
		// A private alias resolves to its actual selected constructor receiver;
		// qualified catalog siblings and schedules-only gateways do not execute it.
		executionNodeIds: [...new Set([
			...objectStores.map(({ id }) => id),
			...(identity[0] ? [identityPrivateRuntime?.binding.provider.nodeId ?? identity[0].id] : []),
		])].sort(),
		...(scheduleRuntimeEndpoints.size > 0 ? { runtimeEndpoints: [...scheduleRuntimeEndpoints.values()] } : {}),
	};
}

function applicationFetchGatewayNamespace(graph: ApplicationGraph): string {
	const host = graph.nodes.find((node): node is ApplicationProviderNode =>
		node.kind === 'provider'
		&& node.interface === 'ApplicationHost'
		&& !node.config?.qualification);
	const hostNamespace = objectConfig(objectConfig(host?.config).host).namespace;
	return applicationGraphStringValue(hostNamespace)
		?? applicationGraphStringValue(graph.metadata.namespace)
		?? 'default';
}

function applicationRemoteGatewayRoutes(
	graph: ApplicationGraph,
	gateways: readonly ApplicationGatewayNode[],
	publicationQueries: ReadonlySet<string>,
): {
	readonly routes: readonly (readonly [string, string, string])[];
	readonly health: readonly ApplicationRemoteHealthContract[];
} {
	const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
	const exposedGateways = new Set(gateways.map(gateway => gateway.id));
	const publicationGateways = graph.nodes.filter((node): node is ApplicationGatewayNode =>
		node.kind === 'gateway' && node.materialization === 'generatedDeployment' && !exposedGateways.has(node.id)
		&& node.queries.some(query => publicationQueries.has(query.nodeId)));
	const routes = new Map<string, { readonly baseUrl: string; readonly endpointEnvironmentName: string }>();
	const health: ApplicationRemoteHealthContract[] = [];
	const httpReceivers = new Map<string, string>();
	for (const gateway of gateways) {
		if (gateway.visibility !== 'internal' || gateway.inference !== 'http-query-dependencies') continue;
		for (const query of gateway.queries) {
			if (httpReceivers.has(query.nodeId)) {
				throw new Error(`Generated application query ${query.nodeId} has multiple inferred HTTP receivers.`);
			}
			httpReceivers.set(query.nodeId, gateway.id);
		}
	}
	for (const gateway of [...gateways, ...publicationGateways]) {
		if (!gateway.deployment)
			throw new Error(
				`Generated application gateway ${gateway.id} has no deployment contract.`,
			);
		const service = kubernetesName(`${graph.metadata.name}-${gateway.name}`);
		const namespace = applicationGatewayRuntimeNamespace(
			gateway.deployment.namespace,
			gateway.id,
		);
		const baseUrl = `http://${service}.${namespace}.svc:${gateway.deployment.port}`;
		const endpointEnvironmentName = applicationRuntimeEndpointEnvironmentName(gateway.id);
		health.push({ nodeId: gateway.id, name: gateway.name, baseUrl, endpointEnvironmentName, path: "/ready" });
		for (const query of gateway.queries) {
			const node = nodes.get(query.nodeId);
			if (node?.kind !== "query")
				throw new Error(
					`Generated application gateway ${gateway.id} references missing query ${query.nodeId}.`,
				);
			if (publicationQueries.has(node.id)) {
				if (gateway.visibility !== 'internal' || node.httpReads?.length) {
					throw new Error(`Object publication query ${node.id} must have no public query or HTTP route.`);
				}
				add(`publication-query:${node.publicId ?? `${node.name}.${node.version}`}`, baseUrl, gateway.id);
			}
			if (!exposedGateways.has(gateway.id)) continue;
			// Explicit query publication can coexist with the inferred HTTP receiver.
			// Its GET aliases keep that receiver's placement; the public query API
			// remains on the public gateway with its own admission boundary.
			const receiver = httpReceivers.get(node.id);
			for (const read of gateway.visibility !== 'internal' && receiver && receiver !== gateway.id
				? [] : node.httpReads ?? []) {
				if (read.path === '/-/healthz' || read.path.startsWith('/__archimancy/')) {
					throw new Error(`HTTP GET alias ${read.path} conflicts with an application host reserved route.`);
				}
				add(`${read.method === 'POST' ? 'read-post' : 'read'}:${read.path}`, baseUrl, gateway.id);
			}
			// An authored GET alias does not publish the receiver's private query API.
			if (gateway.visibility !== 'internal') {
			const internalQueryId = node.publicId ?? `${node.name}.${node.version}`;
			add(
				`query:${internalQueryId}`,
				baseUrl,
				gateway.id,
			);
			const publicSlug = resolveApplicationPublicQuerySlug(
				internalQueryId,
				node.publicRoute ?? node.authority?.publicRoute,
				graph.metadata.publicRoutes?.opaqueQuerySlugs ?? Boolean(graph.metadata.publicRoutes?.basePath),
			);
			if (publicSlug && publicSlug !== internalQueryId) {
				add(`query:${publicSlug}`, baseUrl, gateway.id);
			}
			}
		}
		if (!exposedGateways.has(gateway.id)) continue;
		for (const command of gateway.commands) {
			const node = nodes.get(command.command.nodeId);
			if (node?.kind !== "command")
				throw new Error(
					`Generated application gateway ${gateway.id} references missing command ${command.command.nodeId}.`,
				);
			add(`command:${node.name}`, baseUrl, gateway.id);
		}
		for (const subscription of gateway.subscriptions) {
			const node = nodes.get(subscription.nodeId);
			if (node?.kind !== "subscription")
				throw new Error(
					`Generated application gateway ${gateway.id} references missing subscription ${subscription.nodeId}.`,
				);
			add(`stream:${node.name}`, baseUrl, gateway.id);
			const stream = nodes.get(node.source.nodeId);
			if (stream?.kind !== "stream")
				throw new Error(
					`Generated application gateway ${gateway.id} subscription ${node.id} references missing stream ${node.source.nodeId}.`,
				);
			if (stream.signal) {
				add(`signal:${stream.signal.id}`, baseUrl, gateway.id);
			}
		}
	}
	return {
		routes: [...routes.entries()].map(([route, target]) => [route, target.baseUrl, target.endpointEnvironmentName] as const).sort(([left], [right]) =>
			left.localeCompare(right),
		),
		health: health.sort((left, right) => left.name.localeCompare(right.name)),
	};

	function add(route: string, baseUrl: string, owner: string): void {
		const existing = routes.get(route);
		if (existing && existing.baseUrl !== baseUrl)
			throw new Error(
				`Generated application route ${route} is exposed by multiple gateways, including ${owner}.`,
			);
		routes.set(route, { baseUrl, endpointEnvironmentName: applicationRuntimeEndpointEnvironmentName(owner) });
	}
}

function applicationPublishedHttpRoutes(
	graph: ApplicationGraph,
): {
	readonly routes: readonly (readonly [string, string, string])[];
	readonly health: readonly ApplicationRemoteHealthContract[];
} {
	const routes: (readonly [string, string, string])[] = [];
	const health = new Map<
		string,
		ApplicationRemoteHealthContract
	>();
	for (const server of graph.nodes.filter(
		(node): node is ApplicationServerNode => node.kind === "server",
	)) {
		const exposed = server.routes.filter(
			(route) =>
				route.functionNative?.publication?.boundary === "entrypoint-export"
				|| Boolean(route.functionNative?.webhookAuthentication),
		);
		if (exposed.length === 0) continue;
		const namespace = applicationGatewayRuntimeNamespace(
			server.deployment?.namespace ??
				graph.metadata.namespace ??
				applicationFetchServerNamespace(server) ??
				"default",
			server.id,
		);
		const baseUrl = `http://${kubernetesName(server.name)}.${namespace}.svc:${server.deployment?.port ?? 80}`;
		const endpointEnvironmentName = applicationRuntimeEndpointEnvironmentName(server.id);
		health.set(server.id, {
			nodeId: server.id,
			name: `http:${server.name}`,
			baseUrl,
			endpointEnvironmentName,
			path: "/readyz",
		});
		for (const route of exposed) {
			if (route.functionNative?.webhookAuthentication) {
				routes.push([`webhook:${route.path}`, baseUrl, endpointEnvironmentName]);
				continue;
			}
			const id = applicationOperationId({
				domain: "http",
				owner: server.name,
				operation: route.id,
			});
			routes.push([`runtime:${id}`, baseUrl, endpointEnvironmentName]);
			routes.push([`http:${route.method}:${route.path}`, baseUrl, endpointEnvironmentName]);
		}
	}
	return {
		routes: routes.sort(([left], [right]) => left.localeCompare(right)),
		health: [...health.values()].sort((left, right) =>
			left.name.localeCompare(right.name),
		),
	};
}

function mergeRemoteRouteContracts(
	...contracts: readonly {
		readonly routes: readonly (readonly [string, string, string])[];
		readonly health: readonly ApplicationRemoteHealthContract[];
	}[]
): {
	readonly routes: readonly (readonly [string, string, string])[];
	readonly health: readonly ApplicationRemoteHealthContract[];
} {
	const routes = new Map<string, { readonly baseUrl: string; readonly endpointEnvironmentName: string }>();
	const health = new Map<string, ApplicationRemoteHealthContract>();
	for (const contract of contracts) {
		for (const [route, baseUrl, endpointEnvironmentName] of contract.routes) {
			const existing = routes.get(route);
			if (existing && (existing.baseUrl !== baseUrl || existing.endpointEnvironmentName !== endpointEnvironmentName)) {
				throw new Error(
					`Generated application route ${route} resolves to both ${existing} and ${baseUrl}.`,
				);
			}
			routes.set(route, { baseUrl, endpointEnvironmentName });
		}
		for (const dependency of contract.health) {
			health.set(`${dependency.name}\0${dependency.baseUrl}`, dependency);
		}
	}
	return {
		routes: [...routes.entries()].map(([route, target]) => [route, target.baseUrl, target.endpointEnvironmentName] as const).sort(([left], [right]) =>
			left.localeCompare(right),
		),
		health: [...health.values()].sort((left, right) =>
			`${left.name}\0${left.baseUrl}`.localeCompare(
				`${right.name}\0${right.baseUrl}`,
			),
		),
	};
}

interface ApplicationRemoteHealthContract {
	readonly nodeId: string;
	readonly name: string;
	readonly baseUrl: string;
	readonly endpointEnvironmentName: string;
	readonly path: "/ready" | "/readyz";
}

function applicationFetchServerNamespace(
	server: ApplicationServerNode,
): string | undefined {
	const workload = server.generatedResources?.find(
		(candidate) => candidate.role === "workload",
	)?.resource;
	return workload &&
		"namespace" in workload &&
		typeof workload.namespace === "string"
		? workload.namespace
		: undefined;
}

function applicationGatewayRuntimeNamespace(
	value: unknown,
	gatewayId: string,
): string {
	const namespace = applicationGraphStringValue(value);
	if (!namespace)
		throw new Error(
			`Generated application gateway ${gatewayId} has no deployment namespace.`,
		);
	if (namespace === "${schema.spec.name}")
		return applicationRuntimeNamespaceMarker;
	if (namespace.startsWith("${")) {
		throw new Error(
			`Generated application gateway ${gatewayId} uses unsupported dynamic namespace ${namespace}; installation-scoped gateways must use app.installation.spec.name.`,
		);
	}
	return namespace;
}

function applicationAgentGatewayTargets(
	graph: ApplicationGraph,
	agents: readonly ApplicationAIAgentNode[],
): readonly {
	readonly name: string;
	readonly nodeId: string;
	readonly baseUrl: string;
	readonly endpointEnvironmentName: string;
	readonly workloadIdentityId: string;
	readonly serviceIdentityId: string;
	readonly audience: readonly string[];
	readonly timeoutMs: number;
}[] {
	if (agents.length === 0) return [];
	const catalog = compileApplicationOperationCatalog(graph);
	const authority = compileApplicationWorkloadAuthority(graph, catalog);
	return agents
		.map((agent) => {
			const envelopes = authority.filter(
				(envelope): envelope is ApplicationWorkloadAuthorityEnvelope =>
					envelope.workloadIdentity.subject === agent.id &&
					envelope.serviceIdentity?.id === agent.serviceIdentity.id,
			);
			const workloadIdentities = new Set(
				envelopes.map((envelope) => envelope.workloadIdentity.id),
			);
			if (envelopes.length === 0 || workloadIdentities.size !== 1) {
				throw new Error(
					`Generated application agent gateway ${agent.id} requires one compiled workload identity.`,
				);
			}
			const provider = graph.nodes.find(
				(node): node is ApplicationProviderNode =>
					node.kind === "provider" && node.id === agent.inference.nodeId,
			);
			const providerConfig = objectConfig(provider?.config?.ai);
			const namespace = applicationGatewayRuntimeNamespace(
				graph.metadata.namespace ?? providerConfig.namespace ?? "default",
				agent.id,
			);
			return {
				name: agent.name,
				nodeId: agent.id,
				baseUrl: `http://${kubernetesName(agent.name)}.${namespace}.svc:${agent.deployment.port}`,
				endpointEnvironmentName: applicationRuntimeEndpointEnvironmentName(agent.id),
				workloadIdentityId: [...workloadIdentities][0]!,
				serviceIdentityId: agent.serviceIdentity.id,
				audience: [
					...new Set(
						envelopes.flatMap((envelope) => envelope.audiences),
					),
				].sort(),
				timeoutMs: agent.budgets.timeoutMs,
			};
		})
		.sort((left, right) => left.name.localeCompare(right.name));
}

function applicationFetchGatewayNamespaceSource(namespace: string): string {
	return namespace === "${schema.spec.name}"
		? "requiredRuntimeNamespace()"
		: JSON.stringify(namespace);
}


function kubernetesName(value: string): string {
	return normalizeKubernetesName(value, {
		emptyMessage: (raw) => `Generated application service name ${JSON.stringify(raw)} is invalid.`,
	});
}

function applicationScheduleHost(
	graph: ApplicationGraph,
	override?: {
		readonly name: string;
		readonly namespace: string;
		readonly port: number;
	},
): {
	readonly namespace: string;
	readonly admissionEndpoint: string;
	readonly serviceAccountName: string;
} {
	if (override) {
		return {
			namespace: override.namespace,
			admissionEndpoint: `http://${kubernetesName(override.name)}.${override.namespace}.svc:${override.port}/__archimancy/v1/internal/schedules/occurrences`,
			serviceAccountName: kubernetesName(override.name),
		};
	}
	const provider = graph.nodes.find((node): node is ApplicationProviderNode =>
		node.kind === "provider" && node.interface === "ApplicationHost" && !node.config?.qualification,
	);
	const host = objectConfig(provider?.config?.host);
	const namespace = applicationGraphStringValue(host.namespace)
		?? applicationGraphStringValue(graph.metadata.namespace)
		?? "default";
	const name = kubernetesName(stringConfig(host.name) || `${graph.metadata.name}-app`);
	const port = typeof host.port === "number" && Number.isSafeInteger(host.port) && host.port > 0 ? host.port : 3000;
	return {
		namespace,
		admissionEndpoint: `http://${name}.${namespace}.svc:${port}/__archimancy/v1/internal/schedules/occurrences`,
		serviceAccountName: name,
	};
}

function applicationDurableWorkflowGatewayEndpoint(
	graph: ApplicationGraph,
	targetKind: "workflow" | "task",
	targetId: string,
	label: string,
	hostOverride?: {
		readonly name: string;
		readonly namespace: string;
		readonly port: number;
	},
): string {
	const handlers = graph.nodes.filter(
		(node) => targetKind === "workflow"
			? node.kind === "workflowHandler" && node.workflow.nodeId === targetId
			: node.kind === "taskHandler" && node.task.nodeId === targetId,
	);
	const handlerIds = new Set(handlers.map(({ id }) => id));
	const workers = graph.nodes.filter(
		(node) => node.kind === "workflowWorker"
			&& node.handlers.some((handler) => handlerIds.has(handler.nodeId)),
	);
	if (workers.length !== 1) {
		throw new Error(
			`${label} workflow target ${targetId} must resolve to exactly one workflow worker; found ${workers.length}.`,
		);
	}
	const worker = workers[0];
	if (!worker || worker.kind !== "workflowWorker") {
		throw new Error(`${label} workflow target ${targetId} has no workflow worker.`);
	}
	const providerNamespace = workflowEngineWorkerNamespace(
		graph.nodes.find((node) => node.id === worker.workflowEngine.nodeId),
	);
	const host = applicationScheduleHost(graph, hostOverride);
	const namespace = providerNamespace ?? host.namespace;
	if (namespace !== host.namespace) {
		throw new Error(
			`${label} runs in ${host.namespace}, but workflow ${targetId} runs in ${namespace}; the private workflow gateway requires a shared namespace.`,
		);
	}
	// The worker's gateway admits exactly this endpoint identity (Local resolves it by key).
	return applicationWorkflowGatewayEndpoint(worker);
}

function applicationScheduleWorkflowGatewayEndpoint(
	graph: ApplicationGraph,
	schedule: ApplicationScheduleNode,
	hostOverride?: {
		readonly name: string;
		readonly namespace: string;
		readonly port: number;
	},
): string {
	if (schedule.target?.kind !== "durableStart" || schedule.target.durable.kind === "job") {
		throw new Error(`Schedule ${schedule.definition.id} has no workflow execution target.`);
	}
	return applicationDurableWorkflowGatewayEndpoint(
		graph,
		schedule.target.durable.kind,
		schedule.target.durable.nodeId,
		`Schedule ${schedule.definition.id}`,
		hostOverride,
	);
}

function applicationScheduleJobControllerTarget(
	graph: ApplicationGraph,
	schedule: ApplicationScheduleNode,
	hostOverride?: {
		readonly name: string;
		readonly namespace: string;
		readonly port: number;
	},
): {
	readonly endpoint?: string;
	readonly endpointEnvironmentName?: string;
	readonly providerNodeId: string;
	readonly job: string;
} {
	if (schedule.target?.kind !== "durableStart" || schedule.target.durable.kind !== "job") {
		throw new Error(`Schedule ${schedule.definition.id} has no Job execution target.`);
	}
	const jobNodeId = schedule.target.durable.nodeId;
	const job = graph.nodes.find(
		(node): node is ApplicationJobNode =>
			node.kind === "job" && node.id === jobNodeId,
	);
	if (!job) {
		throw new Error(
			`Schedule ${schedule.definition.id} references missing Job ${schedule.target.durable.nodeId}.`,
		);
	}
	const providerEdge = graph.edges.find(
		(edge) => edge.to.nodeId === job.id && edge.relationship === "provides",
	);
	const provider = providerEdge
		? graph.nodes.find((node) => node.id === providerEdge.from.nodeId)
		: undefined;
	if (
		provider?.kind !== "provider"
		|| provider.interface !== "JobRuntime"
		|| !["kubernetes-job-runtime", "local-job-runtime"].includes(provider.implementation)
	) {
		throw new Error(
			`Schedule ${schedule.definition.id} Job ${job.id} requires a supported Kubernetes or local durable JobRuntime provider.`,
		);
	}
	if (provider.implementation === "local-job-runtime") {
		const config = objectConfig(provider.config?.jobRuntime ?? provider.config);
		if (config.persistence !== "application-database") {
			throw new Error(`Schedule ${schedule.definition.id} requires application-database Job persistence.`);
		}
		return {
			endpointEnvironmentName: applicationRuntimeEndpointEnvironmentName(provider.id),
			providerNodeId: provider.id,
			job: job.name,
		};
	}
	const host = applicationScheduleHost(graph, hostOverride);
	const namespace = applicationGraphStringValue(provider.config?.namespace)
		?? applicationGraphStringValue(graph.metadata.namespace)
		?? host.namespace;
	if (namespace !== host.namespace) {
		throw new Error(
			`Schedule ${schedule.definition.id} runs in ${host.namespace}, but Job ${job.id} runs in ${namespace}; the private Job controller requires a shared namespace.`,
		);
	}
	return {
		endpoint: `http://${kubernetesName(`${graph.metadata.name}-jobs`)}.${namespace}.svc:8091/v1/jobs`,
		providerNodeId: provider.id,
		job: job.name,
	};
}

function objectStoreGatewaySource(store: ApplicationObjectStoreNode, publicationQueryId: { readonly route: string; readonly audience: string } | undefined): string {
	return `{
    name: ${JSON.stringify(store.name)},
    enabled: process.env.ARCHIMANCY_OBJECT_STORAGE_ENABLED !== 'false' && installationBoolean(${JSON.stringify(store.enabled ?? true)}, ${JSON.stringify(store.name)}),
    mode: ${JSON.stringify(store.objectMode)},
    maxObjectBytes: ${JSON.stringify(store.maxObjectBytes)},
    contentTypes: ${JSON.stringify(store.contentTypes)},
    browser: ${JSON.stringify(store.browserAccess)},
    ${store.publicationPath ? `publicationPath: ${JSON.stringify(store.publicationPath)},` : ''}
    ${publicationQueryId ? `publication: (request, publicationId, admission) => resolveObjectPublication(${JSON.stringify(publicationQueryId.route)}, ${JSON.stringify(publicationQueryId.audience)}, ${JSON.stringify(store.name)}, request, publicationId, admission),` : ''}
    runtime: createS3ApplicationObjectStorageRuntime({ store: ${JSON.stringify(store.name)}, provider: objectStorageProvider()${store.compression ? `, compression: ${JSON.stringify(store.compression)}` : ''} }),
  }`;
}

function graphActorCallback(
	files: Record<string, string>,
	imports: string[],
	actor: ApplicationActorNode,
	member: string,
	role: string,
	callback: ApplicationSerializedCallbackContract,
): string {
	const prefix = `${member}:`;
	const providerBindings = (actor.providerBindings ?? [])
		.filter((binding) => binding.identifier.startsWith(prefix))
		.map((binding) => ({
			...binding,
			identifier: binding.identifier.slice(prefix.length),
		}));
	const workflowBindings = (actor.workflowBindings ?? [])
		.filter((binding) => binding.handler === member)
		.map((binding) => ({
			path: binding.alias,
			value: `stagedActorWorkflowHandle(${JSON.stringify(binding.kind)}, ${JSON.stringify({
				id: binding.contract.id,
				name: binding.contract.name,
				version: binding.contract.version,
			})}, ${JSON.stringify(binding.contract.input.jsonSchema)})`,
		}));
	if (providerBindings.length === 0 && workflowBindings.length === 0) {
		return graphCallback(files, imports, actor.id, role, callback);
	}
	return graphManagedProviderCallback(
		files,
		imports,
		actor.id,
		role,
		callback,
		providerBindings,
		`Application actor ${actor.definition.id}.${member}`,
		workflowBindings,
	);
}

function graphScheduleCallback(
	files: Record<string, string>,
	imports: string[],
	schedule: ApplicationScheduleNode,
	callback: ApplicationSerializedCallbackContract,
	handleBindings: readonly { readonly path: string; readonly value: string }[],
): string {
	const providerBindings = (schedule.providerBindings ?? []).filter(
		(binding) =>
			binding.operation !== undefined
			|| !(
				binding.placement === 'objectStore'
				&& binding.provider.interface === 'ObjectStorage'
			),
	);
	if (providerBindings.length === 0 && handleBindings.length === 0) {
		return graphCallback(files, imports, schedule.id, 'schedule', callback);
	}
	const bound = graphManagedProviderCallback(
		files,
		imports,
		schedule.id,
		'schedule',
		callback,
		providerBindings,
		`Application schedule ${schedule.definition.id}`,
		handleBindings,
	);
	// Bound workflow and view handles act under the occurrence that invokes the handler.
	return scheduleBindsOccurrenceHandles(schedule) ? `scheduledHandleCallback(${bound})` : bound;
}

/**
 * The workflow and task handles a schedule handler captures, each injected as a handle that starts its run through
 * the private workflow gateway under the occurrence's admission, as a route's captured handle does.
 */
function scheduleWorkflowHandleBindings(
	graph: ApplicationGraph,
	schedule: ApplicationScheduleNode,
	emitJson: (value: unknown) => string,
	hostOverride?: {
		readonly name: string;
		readonly namespace: string;
		readonly port: number;
	},
): readonly { readonly path: string; readonly value: string }[] {
	return (schedule.workflowBindings ?? []).map((binding) => {
		const target = graph.nodes.find((node) => node.id === binding.target.nodeId);
		if (target?.kind !== binding.kind) {
			throw new Error(`Schedule ${schedule.definition.id} captures ${binding.identifier}, but ${binding.kind} ${binding.target.nodeId} is not registered by the application.`);
		}
		const endpoint = applicationDurableWorkflowGatewayEndpoint(
			graph,
			binding.kind,
			binding.target.nodeId,
			`Schedule ${schedule.definition.id}`,
			hostOverride,
		);
		const contract = `${binding.contract.name}.${binding.contract.version}`;
		return {
			path: binding.identifier,
			value: `scheduledWorkflowHandle(${JSON.stringify(binding.kind)}, ${JSON.stringify(contract)}, ${JSON.stringify(binding.contract.version)}, ${emitJson(binding.contract.input.jsonSchema)}, ${emitJson(binding.contract.output.jsonSchema)}, ${JSON.stringify(endpoint)})`,
		};
	});
}

function scheduleBindsOccurrenceHandles(schedule: ApplicationScheduleNode): boolean {
	return (schedule.workflowBindings?.length ?? 0) > 0 || (schedule.queryBindings?.length ?? 0) > 0;
}

/**
 * The views a schedule handler captures, each injected as a query operation whose snapshots the schedule-control
 * worker's view module runs against the application database under the occurrence's admission.
 */
function scheduleViewHandleBindings(
	graph: ApplicationGraph,
	schedule: ApplicationScheduleNode,
	imports: string[],
	views: GeneratedApplicationFetchGatewayOptions['scheduleViews'],
): readonly { readonly path: string; readonly value: string }[] {
	const bindings = schedule.queryBindings ?? [];
	if (bindings.length === 0) return [];
	if (!views) {
		throw new Error(`Schedule ${schedule.definition.id} reads view ${bindings[0]?.query.nodeId}, which only the generated schedule-control worker runs. Run schedules through schedule control (ARCHIMANCY_SCHEDULE_MANAGEMENT_ENDPOINT) instead of the web host.`);
	}
	const statement = `import { scheduledViewHandle } from ${JSON.stringify(views.module)};`;
	if (!imports.includes(statement)) imports.push(statement);
	return bindings.map((binding) => {
		const query = graph.nodes.find((node) => node.id === binding.query.nodeId);
		if (query?.kind !== 'query') {
			throw new Error(`Schedule ${schedule.definition.id} captures ${binding.identifier}, but view ${binding.query.nodeId} is not registered by the application.`);
		}
		return {
			path: binding.identifier,
			value: `scheduledViewHandle(${JSON.stringify(query.id)}, () => scheduledHandleOccurrence(${JSON.stringify(`View ${query.publicId ?? `${query.name}.${query.version}`}`)}).context)`,
		};
	});
}

function graphManagedProviderCallback(
	files: Record<string, string>,
	imports: string[],
	owner: string,
	role: string,
	callback: ApplicationSerializedCallbackContract,
	providerBindings: readonly ApplicationCallableProviderBinding[],
	label: string,
	additionalInjected: readonly { readonly path: string; readonly value: string }[] = [],
): string {
	const injected = [
		...providerBindings.map((binding) =>
			providerOperationBinding(imports, label, binding)),
		...additionalInjected,
	];
	const injectedIdentifiers = injected
		.map(({ path }) => path.split('.')[0])
		.filter((identifier): identifier is string => Boolean(identifier))
		.filter((identifier, index, values) => values.indexOf(identifier) === index);
	const replacedCapturedIdentifiers = injectedIdentifiers.filter((identifier) =>
		injected.some(({ path }) => path === identifier)
		|| capturedApplicationInjectFacade(
			callback.dependencies?.source,
			identifier,
		));
	const digest = createHash("sha256")
		.update(`${owner}:${role}`)
		.digest("hex")
		.slice(0, 12);
	const file = `${role}-${digest}.generated.ts`;
	const factory = `createCallback_${role.replace(/[^A-Za-z0-9_$]+/g, "_")}_${digest}`;
	files[file] = generatedCallbackFactoryModule({
		source: callback.source,
		...(callback.dependencies ? { dependencies: callback.dependencies } : {}),
		injectedIdentifiers,
		injectedBindingPaths: injected.map(({ path }) => path),
		replacedCapturedIdentifiers,
		exportName: "createCallback",
	});
	imports.push(
		`import { createCallback as ${factory} } from './${file.replace(/\.ts$/, ".js")}';`,
	);
	return `${factory}(${nestedProviderBindingsSource(injected, label)})`;
}

function providerOperationBinding(
	imports: string[],
	label: string,
	binding: ApplicationCallableProviderBinding,
): { readonly path: string; readonly value: string } {
	assertFetchGatewayDoesNotCapturePrivateProvider(label, binding);
	const runtime = binding.operation?.runtime;
	if (!binding.operation || !runtime) {
		throw new Error(
			`${label} provider binding ${binding.identifier} has no public static runtime operation. Define the operation in the provider runtime contract; generated workers never replay authoring-time provider selection.`,
		);
	}
	assertGeneratedWorkerProviderOperation(binding, label);
	if (
		!/^(?:@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._/-]*|[a-z0-9][a-z0-9._/-]*)$/u.test(
			runtime.module,
		)
		|| runtime.module.includes('..')
		|| !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(runtime.export)
	) {
		throw new Error(
			`${label} provider binding ${binding.identifier} has an invalid public runtime export ${runtime.module}#${runtime.export}.`,
		);
	}
	const segments = binding.identifier.split('.');
	if (
		segments.length === 0
		|| segments.some((segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(segment))
	) {
		throw new Error(
			`${label} provider binding ${binding.identifier} is not a static JavaScript binding path.`,
		);
	}
	const variable = `providerOperation_${createHash("sha256")
		.update(`${runtime.module}:${runtime.export}`)
		.digest("hex")
		.slice(0, 12)}`;
	const statement = `import { ${runtime.export} as ${variable} } from ${JSON.stringify(runtime.module)};`;
	if (!imports.includes(statement)) imports.push(statement);
	return {
		path: binding.identifier,
		value: generatedApplicationProviderOperationValue(binding, variable),
	};
}

function nestedProviderBindingsSource(
	entries: readonly { readonly path: string; readonly value: string }[],
	label: string,
): string {
	interface BindingTree {
		direct?: string;
		readonly children: Map<string, BindingTree>;
	}
	const roots = new Map<string, BindingTree>();
	for (const entry of entries) {
		const segments = entry.path.split('.');
		let siblings = roots;
		let node: BindingTree | undefined;
		for (const segment of segments) {
			node = siblings.get(segment);
			if (!node) {
				node = { children: new Map() };
				siblings.set(segment, node);
			}
			siblings = node.children;
		}
		if (!node) throw new Error(`${label} provider binding ${entry.path} is empty.`);
		if (node.direct && node.direct !== entry.value) {
			throw new Error(`${label} provider binding ${entry.path} resolves to multiple runtime operations.`);
		}
		node.direct = entry.value;
	}
	return render(roots);

	function render(nodes: ReadonlyMap<string, BindingTree>): string {
		return `{ ${[...nodes.entries()].map(([key, node]) => {
			if (node.direct && node.children.size > 0) {
				throw new Error(`${label} provider binding ${key} is both a callable and an object namespace.`);
			}
			return `${JSON.stringify(key)}: ${node.direct ?? render(node.children)}`;
		}).join(', ')} }`;
	}
}

function graphCallback(
	files: Record<string, string>,
	imports: string[],
	owner: string,
	role: string,
	callback: ApplicationSerializedCallbackContract,
): string {
	if (
		callback.unresolved &&
		callback.unresolved.length > 0 &&
		!callback.dependencies
	) {
		throw new Error(
			`Generated application Fetch gateway ${owner} ${role} callback has unresolved captures: ${callback.unresolved.join(", ")}.`,
		);
	}
	const digest = createHash("sha256")
		.update(`${owner}:${role}`)
		.digest("hex")
		.slice(0, 12);
	const file = `${role}-${digest}.generated.ts`;
	const variable = `createCallback_${role.replace(/[^A-Za-z0-9_$]+/g, "_")}_${digest}`;
	files[file] = generatedCallbackFactoryModule({
		source: callback.source,
		...(callback.dependencies ? { dependencies: callback.dependencies } : {}),
		injectedIdentifiers: [],
		exportName: "createCallback",
	});
	imports.push(
		`import { createCallback as ${variable} } from './${file.replace(/\.ts$/, ".js")}';`,
	);
	return `${variable}()`;
}

function graphProfiledCallback(
	files: Record<string, string>,
	imports: string[],
	owner: string,
	role: string,
	profile: ApplicationProfiledCallbackContract,
): string {
	const branches = Object.entries(profile.cases).map(
		([variant, callback]) =>
			[
				variant,
				graphCallback(
					files,
					imports,
					owner,
					`${role}-${variant}`,
					callback,
				),
			] as const,
	);
	const fallback = graphCallback(
		files,
		imports,
		owner,
		`${role}-default`,
		profile.default,
	);
	return branches.reduceRight(
		(otherwise, [variant, callback]) =>
			`(process.env.ARCHIMANCY_PROFILE_VARIANT === ${JSON.stringify(variant)} ? ${callback} : ${otherwise})`,
		fallback,
	);
}

function requiredCrd(
	graph: ApplicationGraph,
	id: string,
	owner: string,
): ApplicationCrdNode {
	const node = graph.nodes.find(
		(candidate): candidate is ApplicationCrdNode =>
			candidate.kind === "crd" && candidate.id === id,
	);
	if (!node)
		throw new Error(
			`Generated application Fetch gateway ${owner} references missing Kubernetes model ${id}.`,
		);
	return node;
}

function objectConfig(value: unknown): Readonly<Record<string, unknown>> {
	return value && typeof value === "object" && !Array.isArray(value)
		// typecast: the object/array guard establishes the compiler-owned JSON configuration record boundary.
		? (value as Readonly<Record<string, unknown>>)
		: {};
}

function stringConfig(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function serializedCallbackConfig(
	config: Readonly<Record<string, unknown>>,
	prefix: string,
): ApplicationSerializedCallbackContract {
	const source = stringConfig(config[`${prefix}Source`]);
	if (!source)
		throw new Error(
			`Generated application Fetch gateway ${prefix} callback has no serialized source.`,
		);
	const dependencies = objectConfig(config[`${prefix}Dependencies`]);
	const location = objectConfig(config[`${prefix}Location`]);
	const unresolved = config[`${prefix}Unresolved`];
	return {
		source,
		...(stringConfig(dependencies.source) &&
		stringConfig(dependencies.resolveDir)
			? {
					dependencies: {
						source: stringConfig(dependencies.source),
						resolveDir: stringConfig(dependencies.resolveDir),
					},
				}
			: {}),
		...(stringConfig(location.file) &&
		Number.isSafeInteger(location.line) &&
		Number.isSafeInteger(location.column)
			? {
					location: {
						file: stringConfig(location.file),
						line: Number(location.line),
						column: Number(location.column),
					},
				}
			: {}),
		...(Array.isArray(unresolved) &&
		unresolved.every((value) => typeof value === "string")
			? { unresolved }
			: {}),
	};
}

function profiledCallbackConfig(
	value: unknown,
	prefix: string,
): ApplicationProfiledCallbackContract | undefined {
	const profile = objectConfig(value);
	if (Object.keys(profile).length === 0) return undefined;
	const selector = stringConfig(profile.selector);
	const cases = objectConfig(profile.cases);
	const fallback = objectConfig(profile.default);
	if (!selector || Object.keys(cases).length === 0 || Object.keys(fallback).length === 0) {
		throw new Error(
			`Generated application Fetch gateway ${prefix} profile is incomplete.`,
		);
	}
	return {
		selector,
		cases: Object.fromEntries(
			Object.entries(cases).map(([variant, callback]) => [
				variant,
				serializedCallbackConfig(
					objectConfig(callback),
					prefix,
				),
			]),
		),
		default: serializedCallbackConfig(fallback, prefix),
	};
}

/** Exact emitted receiver kind; this identity is diagnostic, never a new endpoint or grant. */
function applicationHostHealthWorkloadId(graph: ApplicationGraph, nodeId: string): string {
  const node = graph.nodes.find(candidate => candidate.id === nodeId);
  if (!node || !['gateway', 'server', 'agent'].includes(node.kind)) throw new Error('APPLICATION_HOST_HEALTH_TARGET_UNSUPPORTED');
  return 'runtime:' + applicationRuntimeArtifactId({ nodeId, role: node.kind === 'gateway' ? 'reactive' : node.kind === 'server' ? 'http' : 'agent' });
}
