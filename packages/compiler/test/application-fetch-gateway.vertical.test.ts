// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createServer } from 'node:http';
import { runInNewContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { AI } from "@archimancy/ai";
import {
	actor,
	ActorRuntime,
	app,
	applicationGraphFor,
	event,
	IdentityProvider,
	Lakehouse,
	LakehouseDataset,
	LakehouseQuery,
	ObjectStorage,
	Observability,
} from "@archimancy/archimancy";
import { entity, type } from "@archimancy/archimancy/dsl";
import { applicationHttpQueryAdmissionExpiry, signApplicationHttpQueryAdmission } from "@archimancy/archimancy/query-runtime";
import {
	type ApplicationDeterministicIdentityOptions,
	createDeterministicApplicationAdmission,
} from "@archimancy/identity";
import { pgTable, text } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import {
	applicationFacadeManifest,
	generatedApplicationFacadeSource,
} from "../src/application-facade/index.js";
import { applicationGraphWithEntrypointPublicSurface } from "../src/application-facade/public-surface.js";
import { generatedApplicationFetchGatewayModules } from "../src/application-fetch-gateway/index.js";
import { captureDiscoveredApplicationProfileAuthority } from "../src/application-profile-authority.js";
import { applicationImplementationPlansForComposition } from "../src/pipeline/application-artifacts.js";

/** The emitted forwarder and the base-path helper it calls, exactly as generated. */
function generatedForwarder(source: string, fetchImpl: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>) {
	const slice = (from: string, through: string) => {
		const start = source.indexOf(from);
		expect(start).toBeGreaterThan(-1);
		return source.slice(start, source.indexOf("\n}\n", source.indexOf(through, start)) + 3);
	};
	const strip = slice("function stripPublicBasePath", "function stripPublicBasePath");
	const forward = slice("const forwardedHopHeaders", "function forwardRemoteRequest");
	// typecast: the emitted JavaScript function is untyped; its call signature is fixed by the generator.
	return new Function("fetch", `const publicGatewayBasePath = undefined;\n${strip}\n${forward}\nreturn forwardRemoteRequest;`)(fetchImpl) as
		(request: Request, baseUrl: string) => Promise<Response>;
}

describe("application host Fetch gateway", () => {
	it('routes object publications to the declared internal query without exposing that query', async () => {
		const rows = pgTable('publication', { id: text('id').primaryKey() });
		const application = app('object-publications');
		application.provide(IdentityProvider, IdentityProvider.deterministic(identityOptions('reader')));
		application.provide(ObjectStorage, ObjectStorage.s3({ bucket: 'test-objects', region: 'us-east-1' }));
		const database = application.database.postgres('publications', { schema: { rows } });
		const Publication = application.model(rows, { name: 'Publication', database });
		const lookup = Publication.view('lookup', {
			input: type({ publicationId: 'string' }),
			output: type({ publicationId: 'string', audience: "'public' | 'private'", revision: 'string', key: 'string',
				size: 'number', contentType: 'string', sha256: 'string' }).or('null'),
			database, authorize: () => true, run: async () => null,
		}).lookup.public();
		application.objectStore('publications', { maxObjectBytes: 4096, contentTypes: ['image/png'], publication: lookup });
		application.gateway('publication-authority', {
			visibility: 'internal', queries: [lookup], commands: [Publication.create],
			deployment: { namespace: 'test', port: 8080, cursorSecret: { name: 'cursor', key: 'key' } },
		});
		const graph = applicationGraphFor(application.composition);
		if (!graph) throw new Error('Expected an application graph.');
		const source = generatedApplicationFetchGatewayModules(graph)?.files['gateway.generated.ts'] ?? '';
		expect(source).toContain('resolveObjectPublication("Publication.lookup", "gateway.publication-authority", "publications", request, publicationId, admission)');
		expect(source).toContain('["publication-query:Publication.lookup",');
		expect(source).not.toContain('["query:Publication.lookup",');
		expect(source).not.toContain('["command:models.Publication.create.v1",');
		const exposed = { ...graph, nodes: graph.nodes.map(node => node.kind === 'gateway' ? { ...node, visibility: 'public' as const } : node) };
		expect(() => generatedApplicationFetchGatewayModules(exposed)).toThrow('must have no public query or HTTP route');

		const start = source.indexOf('async function resolveObjectPublication');
		const end = source.indexOf('\n}\n', start) + 3;
		expect(start).toBeGreaterThan(-1);
		const responses = [Response.json({ kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: 'Publication.lookup', value: null }),
			new Response(null, { status: 403 })];
		async function forward(request: Request, target: string) {
			expect(target).toBe('https://worker.example');
			expect(new URL(request.url).pathname).toBe('/__archimancy/v1/queries/Publication.lookup/snapshot');
			expect(request.method).toBe('POST');
			expect(request.redirect).toBe('error');
			expect(request.headers.has('cookie')).toBe(false);
			expect(request.headers.has('if-none-match')).toBe(false);
			expect(await request.json()).toEqual({ input: { publicationId: 'one' } });
			return responses.shift();
		}
		// Run the emitted function against an internal query response, as the app host does.
		const resolvePublication = new Function('remoteRoutes', 'forwardRemoteRequest', 'requiredEnv', 'signApplicationHttpQueryAdmission',
			'applicationHttpQueryAdmissionExpiry', `${source.slice(start, end)}\nreturn resolveObjectPublication;`)(
			new Map([['publication-query:Publication.lookup', 'https://worker.example']]), forward,
			(name: string) => { expect(name).toBe('ARCHIMANCY_INTERNAL_OPERATION_SECRET'); return 'x'.repeat(64); },
			signApplicationHttpQueryAdmission, applicationHttpQueryAdmissionExpiry,
		);
		const request = new Request('https://app.example/mounted', { method: 'HEAD', headers: { cookie: 'session=test', 'if-none-match': '"old"' } });
		await expect(resolvePublication('Publication.lookup', 'gateway.publication-authority', 'publications', request, 'one')).resolves.toBeNull();
		await expect(resolvePublication('Publication.lookup', 'gateway.publication-authority', 'publications', request, 'one')).resolves.toBeUndefined();
	});

	it("installs local and AWS lakehouse providers from one fluent target binding", () => {
		const application = app("portable-lakehouse-host");
		const History = LakehouseDataset.named("history");
		const Queries = LakehouseQuery.named("history-queries");
		application.provide(History)
			.local(() => Lakehouse.duckdbDataset({ root: ".archimancy/state/history" }))
			.aws(() => Lakehouse.s3Dataset({ bucket: "managed", prefix: "history", catalog: "history", region: "us-east-1" }));
		application.provide(Queries)
			.local(() => Lakehouse.duckdbQueries())
			.aws(() => Lakehouse.athenaQueries({ workgroup: "history", region: "us-east-1", resultLocation: "s3://managed/results/" }));
		const Changed = event("history.changed.v1", { payload: type({ id: "string", value: "number" }) });
		const publication = Changed.publish(History, type({ id: "string", value: "number" }), (change, output) => output.append(change));
		const base = applicationGraphFor(application.composition);
		if (!base) throw new Error("Expected portable lakehouse graph.");
		const graph = applicationGraphWithEntrypointPublicSurface(base, { operationIds: [], modelNames: [], lakehousePublications: [publication.graphNode] });
		const source = generatedApplicationFetchGatewayModules(graph)?.files["gateway.generated.ts"] ?? "";
		expect(source).toContain("createDuckDbApplicationLakehouseRuntime");
		expect(source).toContain("await import('@archimancy/runtime-duckdb')");
		expect(source).not.toContain("from '@archimancy/runtime-duckdb';");
		expect(source).toContain("from '@archimancy/archimancy/lakehouse-runtime'");
		expect(source).toContain("runtimeLakehousePublication(");
		expect(source).not.toContain("createApplicationLakehousePublication");
		expect(source).not.toContain("LakehouseDataset.named");
		expect(source).toContain("createAwsApplicationLakehouseDatasetRuntime");
		expect(source).toContain("createAwsApplicationLakehouseQueryRuntime");
		expect(source).toContain('"targets":["local"]');
		expect(source).toContain('"targets":["aws"]');
		expect(source).toContain("process.env.ARCHIMANCY_DEPLOYMENT_TARGET === 'aws-local'");
	});
	it("installs a provider-neutral ObjectStorage lakehouse for Kubernetes", () => {
		const application = app("portable-object-lakehouse");
		const History = LakehouseDataset.named("history");
		const Queries = LakehouseQuery.named("history");
		const storage = ObjectStorage.s3({
			name: "objects",
			bucket: "logical-history",
			region: "us-east-1",
			endpoint: "http://rook-rgw.history.svc:80",
			forcePathStyle: true,
			credentialsSecret: {
				apiVersion: "v1",
				kind: "Secret",
				name: "history-objects",
				namespace: "portable-object-lakehouse",
			},
			ownership: "external",
		});
		application.provide(ObjectStorage, storage);
		application.provide(History)
			.local(() => Lakehouse.duckdbDataset({ root: ".archimancy/state/history" }))
			.kubernetes(() => Lakehouse.objectStorageDataset({
				storage,
				prefix: "lakehouse/history",
				maximumRowsPerQuery: 500,
				maximumScannedBytes: 1_000_000,
			}));
		application.provide(Queries)
			.local(() => Lakehouse.duckdbQueries())
			.kubernetes(() => Lakehouse.objectStorageQueries({
				maximumRows: 500,
				maximumScannedBytes: 1_000_000,
			}));
		const Changed = event("history.object.changed.v1", {
			payload: type({ id: "string", value: "number" }),
		});
		const publication = Changed.publish(
			History,
			type({ id: "string", value: "number" }),
			(change, output) => output.append(change),
		);
		const base = applicationGraphFor(application.composition);
		if (!base) throw new Error("Expected object lakehouse graph.");
		const graph = applicationGraphWithEntrypointPublicSurface(base, {
			operationIds: [],
			modelNames: [],
			lakehousePublications: [publication.graphNode],
		});
		const source = generatedApplicationFetchGatewayModules(graph)?.files["gateway.generated.ts"] ?? "";
		expect(source).toContain("createObjectStorageApplicationLakehouseRuntime");
		expect(source).toContain("createS3ApplicationObjectStorageRuntime");
		expect(source).toContain("object-storage-dataset");
		expect(source).toContain("object-storage-queries");
		expect(source).not.toContain("CHIRP_HISTORY_");
	});
	it("installs one local DuckDB authority and internal event admission for typed lakehouse publications", () => {
		const application = app("lakehouse-host");
		const History = LakehouseDataset.named("history");
		application.provide(
			History,
			Lakehouse.duckdbDataset({
				root: ".archimancy/state/history",
				cursorSecretEnvironment: "HISTORY_CURSOR_SECRET",
				schemaRevision: "v2",
			}),
		);
		const Changed = event("history.changed.v1", {
			payload: type({ id: "string", value: "number" }),
		});
		const publication = Changed.publish(
			History,
			type({ id: "string", value: "number" }),
			(change, output) => output.append(change),
		);
		const base = applicationGraphFor(application.composition);
		if (!base) throw new Error("Expected lakehouse application graph.");
		const graph = applicationGraphWithEntrypointPublicSurface(base, {
			operationIds: [],
			modelNames: [],
			lakehousePublications: [publication.graphNode],
		});
		const source =
			generatedApplicationFetchGatewayModules(graph)?.files[
				"gateway.generated.ts"
			] ?? "";
		expect(source).toContain("createDuckDbApplicationLakehouseRuntime");
		expect(source).toContain("await import('@archimancy/runtime-duckdb')");
		expect(source).not.toContain("from '@archimancy/runtime-duckdb';");
		expect(source).toContain("installApplicationLakehousePublicationRuntimeResolver");
		expect(source).toContain("/__archimancy/v1/internal/lakehouse/events");
		expect(source).toContain('cursorKey: requiredEnv(dataset.cursorSecretEnvironment)');
		expect(source).toContain('"cursorSecretEnvironment":"HISTORY_CURSOR_SECRET"');
		expect(source).toContain('"schemaRevision":"v2"');
		expect(source).toContain("const localLakehouseRuntimeEntries = true");
		expect(source).not.toContain("ARCHIMANCY_DEPLOYMENT_TARGET");
	});

	it("activates direct ObjectStorage and S3 lakehouse providers without deployment-target authority", () => {
		const storage = ObjectStorage.s3({
			name: "history-objects",
			bucket: "history-objects",
			region: "us-east-1",
			endpoint: "http://objects.example.test",
			forcePathStyle: true,
			credentialsSecret: {
				apiVersion: "v1",
				kind: "Secret",
				name: "history-objects",
				namespace: "lakehouse",
			},
			ownership: "external",
		});
		// typecast: retain provider-family literals while exercising the shared lowering path.
		const cases = [
			{
				name: "object-storage",
				dataset: Lakehouse.objectStorageDataset({ storage }),
				queries: Lakehouse.objectStorageQueries(),
				activation: "const objectStorageLakehouseRuntimeEntries = true",
			},
			{
				name: "s3",
				dataset: Lakehouse.s3Dataset({
					bucket: "history",
					catalog: "history",
					region: "us-east-1",
				}),
				queries: Lakehouse.athenaQueries({
					workgroup: "history",
					region: "us-east-1",
					resultLocation: "s3://history/results/",
				}),
				activation: "const awsLakehouseRuntimeEntries = true",
			},
		] as const;

		for (const provider of cases) {
			const application = app(`direct-${provider.name}-lakehouse`);
			const History = LakehouseDataset.named("history");
			application.provide(History, provider.dataset);
			application.provide(LakehouseQuery.named("history"), provider.queries);
			const Changed = event(`history.${provider.name}.changed.v1`, {
				payload: type({ id: "string" }),
			});
			const publication = Changed.publish(
				History,
				type({ id: "string" }),
				(change, output) => output.append(change),
			);
			const base = applicationGraphFor(application.composition);
			if (!base) throw new Error(`Expected ${provider.name} lakehouse graph.`);
			const graph = applicationGraphWithEntrypointPublicSurface(base, {
				operationIds: [],
				modelNames: [],
				lakehousePublications: [publication.graphNode],
			});
			const source = generatedApplicationFetchGatewayModules(graph)?.files["gateway.generated.ts"] ?? "";
			expect(source).toContain(provider.activation);
			expect(source).not.toContain("ARCHIMANCY_DEPLOYMENT_TARGET");
		}
	});

	it("reconstructs actor definitions and installs the persistent local runtime automatically", () => {
		const application = app("actor-host");
		const Counter = application.actor("counter.v1", {
			key: type("string"),
			state: type({ count: "number.integer >= 0" }),
			protocol: {
				increment: actor.command({
					input: type({ by: "number.integer > 0" }),
					output: type({ count: "number.integer >= 0" }),
				}),
			},
		});
		Counter.on.initialize(() => ({ count: 0 }));
		Counter.on.increment(async (current, input) => {
			const state = await current.state();
			const next = { count: state.count + input.by };
			await current.setState(next);
			return next;
		});
		const graph = applicationGraphFor(application.composition);
		if (!graph) throw new Error("Expected actor application graph.");
		const source = generatedApplicationFetchGatewayModules(graph)?.files["gateway.generated.ts"] ?? "";
		expect(source).toContain("createPersistentLocalApplicationActorRuntime");
		expect(source).toContain("from '@archimancy/archimancy/actor-runtime'");
		expect(source).not.toContain("from '@archimancy/archimancy';");
		expect(source).toContain("installApplicationActorRuntimeResolver");
		expect(source).toContain("runtimeActorKeySchema");
		expect(source).toContain("/__archimancy/v1/internal/actors/invoke");
		expect(source).toContain("executeApplicationActorInvocation");
		expect(source).toContain("invocation.telemetry");
		expect(source).toContain("alarm.attempt");
		expect(source).toContain("authorizeInternalApplicationActor");
		expect(source).toContain("operationAuthority.authorize");
		expect(source).toContain("Invalid or expired internal actor execution principal");
		expect(source).toContain('binding.on["increment"]');
		expect(source).toContain(".archimancy/state/actors.json");
		// Without ActorRuntime.rivet the bundle never references the Rivet SDK.
		expect(source).not.toContain("@archimancy/runtime-rivet");
		expect(source).toContain("const rivetActorRuntime = undefined;");
		expect(source).toContain("authorizeDeliveredApplicationActorAlarm(alarm, binding)");

		// A selected ActorRuntime.rivet hosts the actors and their alarms through
		// the same delivered-alarm authorization, with no local-state fallback.
		application.provide(ActorRuntime, ActorRuntime.rivet({ endpoint: "http://127.0.0.1:6420" }));
		const rivetGraph = applicationGraphFor(application.composition);
		if (!rivetGraph) throw new Error("Expected Rivet actor application graph.");
		const rivetSource = generatedApplicationFetchGatewayModules(rivetGraph)?.files["gateway.generated.ts"] ?? "";
		expect(rivetSource).toContain("import('@archimancy/runtime-rivet/actor-runtime')");
		expect(rivetSource).toContain("deliverAlarm: deliverApplicationActorAlarm");
		expect(rivetSource).toContain("const localActorRuntime = !rivetActorRuntime &&");
		expect(rivetSource).toContain("await rivetActorRuntime?.close()");
	});

	it("includes the Rivet actor runtime in profile-agnostic web gateways when an authored assembly profile selects ActorRuntime.rivet", () => {
		const application = app("profiled-actor-service");
		const Counter = application.actor("counter.v1", {
			key: type("string"),
			state: type({ count: "number" }),
			protocol: {
				increment: actor.command({ input: type({ by: "number" }), output: type({ count: "number" }) }),
			},
		});
		Counter.on.initialize(() => ({ count: 0 }));
		Counter.on.increment(async (current, input) => {
			const state = await current.state();
			const next = { count: state.count + input.by };
			await current.setState(next);
			return next;
		});
		application.profile("production", (profile) => {
			profile.provide(ActorRuntime, ActorRuntime.rivet({ namespace: "production", pool: "actors" }));
		});
		const graph = applicationGraphFor(application.composition);
		const plans = applicationImplementationPlansForComposition(application.composition);
		if (!graph || !plans) throw new Error("Expected profiled actor application graph and plans.");
		captureDiscoveredApplicationProfileAuthority(graph, plans);
		const source = generatedApplicationFetchGatewayModules(graph)?.files["gateway.generated.ts"] ?? "";
		expect(source).toContain("import('@archimancy/runtime-rivet/actor-runtime')");
		expect(source).toContain("const localActorRuntime = !rivetActorRuntime &&");
	});

	it("publishes only exported actors through signed canonical-authority admission", () => {
		const application = app("actor-browser");
		const authorityTable = pgTable("actor_authority", { id: text("id").primaryKey() });
		const database = application.database.postgres("application", { schema: { authorityTable } });
		application.model(authorityTable, { name: "ActorAuthority", database });
		application.provide(IdentityProvider, IdentityProvider.deterministic(identityOptions("member")));
		const Workspace = application.actor("workspace.v1", {
			key: type("string"),
			state: type({ title: "string" }),
			protocol: {
				rename: actor.command({ input: type({ title: "string" }), output: type({ title: "string" }) }),
				observe: actor.message(type({ at: "string" })),
				connect: actor.connection(type({ agent: "string" })),
				cursor: actor.connectionMessage(type({ position: "number.integer >= 0" })),
				disconnect: actor.disconnection(type({ agent: "string" })),
				updated: actor.broadcast(type({ title: "string" })),
			},
		});
		Workspace.rename.public();
		Workspace.observe.send.public();
		Workspace.connect.public();
		Workspace.on.initialize(() => ({ title: "Untitled" }));
		Workspace.on.rename(async (turn, input) => { await turn.setState(input); return input; });
		Workspace.on.observe(() => undefined);
		Workspace.on.cursor(() => undefined);
		const base = applicationGraphFor(application.composition);
		if (!base) throw new Error("Expected actor application graph.");
		const graph = applicationGraphWithEntrypointPublicSurface(base, { operationIds: [], modelNames: [], actorIds: [Workspace.id] });
		const actorExports = [{ name: "Workspace", actorId: Workspace.id }];
		const source = generatedApplicationFetchGatewayModules(graph, { actorExports })?.files["gateway.generated.ts"] ?? "";
		expect(source).toContain("signCelldActorConnectionTicket");
		expect(source).toContain("authorizePublicApplicationActor");
		expect(source).toContain("ARCHIMANCY_ACTOR_CONNECTION_SIGNING_KEY");
		expect(source).toContain("publicActorWebSocketUrl(new URL(request.url).origin");
		expect(source).not.toContain("ARCHIMANCY_ACTOR_PUBLIC_ENDPOINT");
		expect(source).toContain("archimancy://actors/");
		expect(source).toContain("operationAuthority.authorizeExecution");
		expect(source).toContain("operationAuthority.revalidate");
		expect(source).toContain("authorizeDeliveredApplicationActorRealtime");
		expect(source).toContain("authorizationReceipt: admission.receipt");
		expect(source).toContain("authorizationReceipt: authorization.receipt");
		expect(source).toContain("validateApplicationAuthorizationReceipt(connectionReceipt)");
		expect(source).toContain("transport: 'control-plane'");
		expect(source).not.toContain("authorizationReceiptId: admission.receipt.id,");
		expect(source).toContain("Actor alarm authority does not match the persisted target and input");
		expect(source).toContain("installApplicationActorInvocationAuthorityResolver");
		expect(source).toContain("applicationCausalPrincipalContext");
		expect(source).toContain("actorWorkloadEnvelopes");
		expect(source).toContain("executionKind: 'actor'");
		expect(source).toContain('serviceIdentity: selfEnvelope.serviceIdentity');
		expect(source).toContain("principal: actorAuthorization.principal");
		expect(source).toContain("request.phase === 'enqueue'");
		expect(source).toContain("return createApplicationActorTurnAuthority({");
		expect(source).not.toContain("connectionSigningKey:");
		const manifest = applicationFacadeManifest(graph, { actorExports });
		expect(manifest.actors).toEqual([expect.objectContaining({ id: "workspace.v1", exportNames: ["Workspace"] })]);
		expect(generatedApplicationFacadeSource(manifest, "browser")).toContain("createApplicationActorClient");
	});

	it("automatically installs the selected OpenTelemetry runtime around HTTP boundaries", () => {
		const application = app("observed", { namespace: "observed-system" });
		application.provide(IdentityProvider, IdentityProvider.deterministic(identityOptions("member")));
		application.provide(Observability, Observability.local());
		const graph = applicationGraphFor(application.composition);
		if (!graph) throw new Error("Expected observed application graph.");
		const source = generatedApplicationFetchGatewayModules(graph)?.files["gateway.generated.ts"];
		expect(source).toContain("startApplicationOpenTelemetryRuntime");
		expect(source).toContain("OTEL_EXPORTER_OTLP_ENDPOINT");
		expect(source).toContain("installApplicationTelemetryRuntimeResolver");
		expect(source).toContain("runApplicationTelemetryBoundary");
		expect(source).toContain("applicationGatewayCore.handle(request)");
		expect(source).toContain('service: "application-fetch-gateway"');
		expect(source).toContain("await closeApplicationTelemetryRuntime()");
	});

	it("publishes exported typed HTTP closures as direct browser callables while keeping sibling routes private", () => {
		const assistant = app("assistant", { namespace: "assistant-system" });
		assistant.provide(
			IdentityProvider,
			IdentityProvider.deterministic(identityOptions("visitor")),
		);
		const http = assistant.http("public-assistant");
		http.post(
			"internal",
			"/internal",
			{ input: type({}), output: type({ ok: "boolean" }), internal: true },
			async () => ({ ok: true }),
		);
		http.webhook(
			"provider-event",
			"/webhooks/provider",
			{
				event: type({ id: "string > 0" }),
				output: type({ received: "true" }),
				authenticate: async (request) => ({
					id: new TextDecoder().decode(request.body),
				}),
			},
				async () => ({ received: true }) satisfies { readonly received: true },
		);
		const ask = http.post(
			"ask",
			"/ask",
			{
				input: type({ question: "string > 0" }),
				output: type({ answer: "string" }),
			},
			async ({ input }) => ({ answer: input.question }),
		);
		ask.public();
		const base = applicationGraphFor(assistant.composition);
		if (!base) throw new Error("Expected typed HTTP application graph.");
		const operationId = "archimancy://http/public-assistant/operations/ask";
		const graph = applicationGraphWithEntrypointPublicSurface(base, {
			operationIds: [operationId],
			modelNames: [],
		});
		const manifest = applicationFacadeManifest(graph, {
			operationExports: [{ name: "PublicAssistant", operationId }],
		});
		expect(manifest.operations).toEqual([
			expect.objectContaining({
				id: operationId,
				name: "ask",
				owner: "public-assistant",
				exportNames: ["PublicAssistant"],
			}),
		]);
		const facade = generatedApplicationFacadeSource(manifest, "browser");
		expect(facade).toContain("export const PublicAssistant = createApplicationRuntimeOperation");
		const modules = generatedApplicationFetchGatewayModules(graph);
		const gateway = modules?.files["gateway.generated.ts"];
		const published = graph.nodes.find(node => node.kind === 'server' && node.name === 'public-assistant');
		if (!published) throw new Error('Missing authored HTTP receiver');
		expect(modules?.executionNodeIds).not.toContain(published.id);
		expect(modules?.runtimeEndpoints).toContainEqual({ nodeId: published.id,
			environmentName: applicationRuntimeEndpointEnvironmentName(published.id) });
		expect(gateway).toContain(`runtime:${operationId}`);
		expect(gateway).toContain('http:POST:/ask');
		expect(gateway).not.toContain('http:POST:/internal');
		expect(gateway).not.toContain(
			"archimancy://http/public-assistant/operations/internal",
		);
		expect(gateway).toContain(
			'["webhook:/webhooks/provider","http://public-assistant.assistant-system.svc:80","ARCHIMANCY_RUNTIME_ENDPOINT_',
		);
		expect(gateway).toContain(
			"remoteRoutes.has('webhook:' + pathname)",
		);
		expect(gateway).toContain(
			"!remoteRoutes.has('webhook:' + url.pathname)",
		);
		expect(gateway).toContain(
			"forwardRemoteRequest(request, remoteBaseUrl, route.startsWith('webhook:'))",
		);
		expect(gateway).toContain(
			"http://public-assistant.assistant-system.svc:80",
		);
		expect(gateway).toContain('"path":"/readyz"');
	});

	it("generates a provider-neutral public session facade for an identity-only application", () => {
		const account = app("account", { namespace: "account-system" });
		account.provide(
			IdentityProvider,
			IdentityProvider.deterministic({
				...identityOptions("member"),
				roles: ["workspace-owner"],
				trustedContext: {
					workspaceId: "workspace-private",
				},
			}),
		);
		const graph = applicationGraphFor(account.composition);
		if (!graph) throw new Error("Expected account application graph.");

		const modules = generatedApplicationFetchGatewayModules(graph);
		const source = modules?.files["gateway.generated.ts"];
		expect(modules).toBeDefined();
		expect(source).toContain(
			"import { createApplicationIdentitySessionHandler } from '@archimancy/identity/server';",
		);
		expect(source).toContain(
			"url.pathname === '/__archimancy/v1/identity/session'",
		);
		expect(source).toContain(
			"const applicationIdentitySession = createApplicationIdentitySessionHandler({",
		);
		expect(source).not.toContain("roles: principal.roles");
		expect(source).not.toContain("attributes: principal.attributes");
		expect(source).not.toContain(
			"trustedContextDigest: principal.trustedContextDigest",
		);
		expect(source).not.toContain("catalogRevision: principal.catalogRevision");
		expect(source).not.toContain(
			"authorityRevision: principal.authorityRevision",
		);
	});

	it("re-admits identity-provider roles through canonical application-operator grants", () => {
		const account = app("operator-account", { namespace: "operator-system" });
		const records = pgTable("operator_records", {
			id: text("id").primaryKey(),
		});
		const database = account.database.postgres("application", {
			schema: { records },
		});
		const Record = account.model(records, { name: "Record", database });
		account.provide(
			IdentityProvider,
			IdentityProvider.deterministic({
				...identityOptions("local-developer"),
				roles: ["application-operator"],
			}),
		);
		account.role("application-operator")
			.can(Record.delete.all())
			.bootstrap({
				id: "identity:deterministic:local-developer",
				kind: "human",
				issuer: "archimancy://operator-account/identity/deterministic",
				subject: "local-developer",
			});
		const graph = applicationGraphFor(account.composition);
		if (!graph) throw new Error("Expected operator application graph.");

		const source = generatedApplicationFetchGatewayModules(graph)?.files[
			"gateway.generated.ts"
		];
		expect(source).toContain(
			"import { createApplicationOperationAuthorityRuntime, admitApplicationProviderIdentityEvidence } from '@archimancy/operations';",
		);
		expect(source).toContain(
			"leaseApplicationPostgresClient(requiredEnv(\"ARCHIMANCY_DATABASE_APPLICATION_URL\"))",
		);
		expect(source).toContain("async function admitApplicationIdentity(request)");
		expect(source).toContain("const admittedPrincipal = admission?.kind === 'provider-identity-evidence'");
		expect(source).toContain("await operationAuthority.admitPrincipal({");
		expect(source).toContain('observeApplicationCapability');
		expect(source).toContain("source: 'application-fetch-gateway'");
		expect(source).toContain("'identity:provider'");
		const authorityDocuments = [...(source ?? '').matchAll(/generatedJsonInflate\(Buffer\.from\("([A-Za-z0-9+/=]+)", 'base64'\)/g)]
			.map(([, encoded]) => JSON.parse(gunzipSync(Buffer.from(encoded!, 'base64')).toString('utf8')));
		expect(authorityDocuments.some((document) => JSON.stringify(document).includes('roleBootstraps'))).toBe(true);
		expect(source).toContain("authenticate: (request) => admitApplicationIdentity(request)");
	});

	it("routes the complete framework identity protocol through the selected provider callback", () => {
		const account = app("account-http", { namespace: "account-system" });
		account.provide(
			IdentityProvider,
			{
				...IdentityProvider.deterministic(identityOptions("member")),
				handle: async () =>
					Response.json({
						protocol: "archimancy.identityHttp/v1alpha1",
						kind: "account",
					}),
			},
		);
		const graph = applicationGraphFor(account.composition);
		if (!graph) throw new Error("Expected account application graph.");

		const source =
			generatedApplicationFetchGatewayModules(graph)?.files[
				"gateway.generated.ts"
			];
		expect(source).toContain(
			"url.pathname.startsWith('/__archimancy/v1/identity/')",
		);
		expect(source).toContain("identity-http");
	});

	it("generates authenticated logical object-store routes without exposing provider credentials", () => {
		const chirp = app("chirp", {
			apiVersion: "applications.chirp.dev/v1alpha1",
			kind: "ChirpInstallation",
			spec: type({ name: "string", features: { media: "boolean" } }),
			status: type({ ready: "boolean" }),
			namespace: (spec) => spec.name,
		});
		chirp.provide(
			IdentityProvider,
			IdentityProvider.fromEvidence(async () => ({
				kind: "provider-identity-evidence" as const,
				principal: {
					id: "viewer", kind: "human" as const, authenticationMethod: "provider-evidence",
					identity: { id: "provider:viewer", kind: "human" as const, issuer: "https://identity.example.test", subject: "viewer" },
					audience: ["chirp"],
				},
				trustedContext: {},
			})),
		);
		const authorityRows = pgTable("chirp_object_authority", { id: text("id").primaryKey() });
		const authorityDatabase = chirp.database.postgres("application", { schema: { authorityRows } });
		chirp.model(authorityRows, { name: "ChirpObjectAuthority", database: authorityDatabase });
		chirp.provide(
			ObjectStorage,
			ObjectStorage.s3({
				name: "media",
				bucket: "chirp-media",
				region: "us-east-1",
				endpoint: "http://rook-rgw.chirp.svc:80",
				forcePathStyle: true,
				credentialsSecret: {
					apiVersion: "v1",
					kind: "Secret",
					name: "chirp-media",
					namespace: "chirp",
				},
				ownership: "external",
			}),
		);
		chirp.objectStore("attachments", {
			maxObjectBytes: 25_000_000,
			contentTypes: ["image/png"],
			mode: "immutable",
			enabled: chirp.installation.spec.features.media,
			browser: { upload: "signed", download: "signed", ttlSeconds: 600 },
		});
		const graph = applicationGraphFor(chirp.composition);
		if (!graph) throw new Error("Expected Chirp object-store graph.");
		const modules = generatedApplicationFetchGatewayModules(graph);
		const source = modules?.files["gateway.generated.ts"];
		expect(modules?.executionNodeIds).toEqual(graph.nodes.filter(node => node.kind === 'objectStore'
			|| (node.kind === 'provider' && node.interface === 'IdentityProvider' && !node.config?.qualification)).map(node => node.id).sort());
		expect(modules?.executionNodeIds.length).toBeGreaterThan(0);
		expect(generatedApplicationFetchGatewayModules(graph, { surface: 'schedules' })?.executionNodeIds ?? []).toEqual([]);
		expect(source).toContain(
			"createS3ApplicationObjectStorageRuntime",
		);
		expect(source).toContain('name: "attachments"');
		expect(source).toContain(
			'installationBoolean("${schema.spec.features.media}", "attachments")',
		);
		expect(source).toContain(
			"JSON.parse(requiredEnv('ARCHIMANCY_INSTALLATION_SPEC'))",
		);
		expect(source).toContain("route?.startsWith('object:')");
		expect(source).toContain(
			"bucket: requiredEnv('ARCHIMANCY_OBJECT_STORAGE_BUCKET')",
		);
		expect(source).not.toContain("chirp-media");
		expect(source).not.toContain("AWS_SECRET_ACCESS_KEY");
		expect(source?.match(/authenticate: \(request\) => admitApplicationIdentity\(request\)/gu)).toHaveLength(2);
	});

	it("uses the unqualified identity binding without counting its named profile source twice", () => {
		const research = app("research", { namespace: "research-system" });
		research.provide(
			IdentityProvider,
			IdentityProvider.deterministic(identityOptions("researcher")),
		);
		research.provide(
			ObjectStorage,
			ObjectStorage.s3({
				name: "objects",
				bucket: "research-objects",
				region: "us-east-1",
				endpoint: "https://objects.example.test",
				credentialsSecret: {
					apiVersion: "v1",
					kind: "Secret",
					name: "object-credentials",
					namespace: "research-system",
				},
				ownership: "external",
			}),
		);
		research.objectStore("artifacts", {
			maxObjectBytes: 1024,
			contentTypes: ["application/json"],
			mode: "immutable",
			browser: { upload: "signed", download: "signed" },
		});
		const baseGraph = applicationGraphFor(research.composition);
		if (!baseGraph) throw new Error("Expected research application graph.");
		const identity = baseGraph.nodes.find(
			(node) =>
				node.kind === "provider"
				&& node.interface === "IdentityProvider",
		);
		if (!identity || identity.kind !== "provider") {
			throw new Error("Expected research identity provider.");
		}
		const graph = {
			...baseGraph,
			nodes: [
				...baseGraph.nodes,
				{
					...identity,
					id: "provider.identity-provider.v1alpha1.primary",
					config: {
						...identity.config,
						qualification: {
							apiVersion: "archimancy.providerQualification/v1alpha1",
							capability: "IdentityProvider",
							name: "primary",
							compatibilityRevision: "v1alpha1",
							key: "IdentityProvider@v1alpha1:primary",
						},
					},
				},
			],
		};

		expect(
			graph.nodes.filter(
				(node) =>
					node.kind === "provider"
					&& node.interface === "IdentityProvider",
			),
		).toHaveLength(2);
		expect(
			generatedApplicationFetchGatewayModules(graph)?.files[
				"gateway.generated.ts"
			],
		).toContain("createS3ApplicationObjectStorageRuntime");
		const membership = generatedApplicationFetchGatewayModules(graph)?.executionNodeIds ?? [];
		expect(membership).toContain(identity.id);
		expect(membership).not.toContain('provider.identity-provider.v1alpha1.primary');
		expect(generatedApplicationFetchGatewayModules(graph, { surface: 'schedules' })?.executionNodeIds ?? []).toEqual([]);
	});

	it("selects profiled identity authentication in the generated web host", () => {
		const research = app("profiled-research", {
			namespace: "research-system",
		});
		research.provide(
			IdentityProvider,
			IdentityProvider.deterministic(identityOptions("researcher")),
		);
		research.provide(
			ObjectStorage,
			ObjectStorage.s3({
				name: "objects",
				bucket: "research-objects",
				region: "us-east-1",
				endpoint: "https://objects.example.test",
				credentialsSecret: {
					apiVersion: "v1",
					kind: "Secret",
					name: "object-credentials",
					namespace: "research-system",
				},
				ownership: "external",
			}),
		);
		research.objectStore("artifacts", {
			maxObjectBytes: 1024,
			contentTypes: ["application/json"],
			mode: "immutable",
			browser: { upload: "signed", download: "signed" },
		});
		const baseGraph = applicationGraphFor(research.composition);
		if (!baseGraph) throw new Error("Expected profiled research graph.");
		const graph = {
			...baseGraph,
			nodes: baseGraph.nodes.map((node) =>
				node.kind === "provider"
				&& node.interface === "IdentityProvider"
				? {
						...node,
						config: {
							...node.config,
							identity: {
								authenticationProfile: {
									selector: "schema.spec.profile",
									cases: {
										starter: {
											authenticationSource:
												'async () => ({ principal: { id: "starter" } })',
										},
										dedicated: {
											authenticationSource:
												'async () => ({ principal: { id: "dedicated" } })',
										},
									},
									default: {
										authenticationSource:
											'async () => ({ principal: { id: "external" } })',
									},
								},
							},
						},
					}
				: node,
			),
		};

		const modules = generatedApplicationFetchGatewayModules(graph);
		const source = modules?.files["gateway.generated.ts"];
		expect(source).toContain("ARCHIMANCY_PROFILE_VARIANT");
		expect(source).toContain('"starter"');
		expect(source).toContain('"dedicated"');
		expect(Object.values(modules?.files ?? {}).join("\n")).toContain(
			'principal: { id: "external" }',
		);
	});

	it("routes relational operations to their generated internal gateway behind the same origin", () => {
		const posts = pgTable("posts", {
			id: text("id").primaryKey(),
			body: text("body").notNull(),
			revision: text("revision").notNull(),
		});
		const chirp = app("chirp", { namespace: "chirp" });
		chirp.provide(Observability, Observability.local());
		const database = chirp.database.postgres("chirp", { schema: { posts } });
		const Post = chirp.model(posts, { name: "Post", database });
		const TimelinePost = Post.view("timeline", {
			input: type({}),
			output: type({
				id: "string",
				body: "string",
				revision: "string",
			}).array(),
			database,
			authorize: () => true,
			run: async () => [],
		});
		chirp.gateway("web", {
			queries: [TimelinePost.timeline],
			commands: [Post.create, Post.update, Post.delete],
			authorizeCommand: () => true,
			deployment: {
				namespace: "chirp",
				port: 8080,
				cursorSecret: { name: "chirp-cursor", key: "key" },
				authenticate: async () => createDeterministicApplicationAdmission(identityOptions("viewer")),
			},
		});
		const graph = applicationGraphFor(chirp.composition);
		if (!graph) throw new Error("Expected Chirp application graph.");

		const readGraph = { ...graph, nodes: graph.nodes.map(node => node.kind === 'query'
			? { ...node, httpReads: [{ server: 'posts', name: 'read', path: '/posts' }] } : node) };
		const readSource = generatedApplicationFetchGatewayModules(readGraph)?.files['gateway.generated.ts'];
		expect(readSource).toContain('["read:/posts","http://chirp-web.chirp.svc:8080","ARCHIMANCY_RUNTIME_ENDPOINT_');
		expect(readSource).toContain('export const httpReadPaths = ["/posts"]');
		const internalReadGraph = { ...readGraph, nodes: readGraph.nodes.map(node => node.kind === 'gateway'
			// typecast: Preserve the internal gateway discriminator while deriving a modified graph fixture.
			? { ...node, visibility: 'internal' as const, commands: [], subscriptions: [] } : node) };
		const internalReadModules = generatedApplicationFetchGatewayModules(internalReadGraph);
		expect(internalReadModules?.files['gateway.generated.ts']).toContain('["read:/posts","http://chirp-web.chirp.svc:8080","ARCHIMANCY_RUNTIME_ENDPOINT_');
		expect(internalReadModules?.files['gateway.generated.ts']).not.toContain('["query:Post.timeline",');
		expect(internalReadModules?.files['http-routing.generated.ts']).toContain('const reads = new Set(["/posts"])');
		const publicGateway = readGraph.nodes.find(node => node.kind === 'gateway');
		if (publicGateway?.kind !== 'gateway') throw new Error('Missing query gateway');
		const receiver = { ...publicGateway, id: 'gateway.posts-receiver', name: 'posts-receiver',
			// typecast: Closed fixture discriminators preserve the inferred internal receiver while testing duplicate placement.
			visibility: 'internal' as const, inference: 'http-query-dependencies' as const, commands: [], subscriptions: [] };
		const dualGraph = { ...readGraph, nodes: [...readGraph.nodes, receiver] };
		const dualSource = generatedApplicationFetchGatewayModules(dualGraph)?.files['gateway.generated.ts'];
		expect(dualSource).toContain('["read:/posts","http://chirp-posts-receiver.chirp.svc:8080","ARCHIMANCY_RUNTIME_ENDPOINT_');
		expect(dualSource).not.toContain('["read:/posts","http://chirp-web.');
		expect(dualSource).toContain('["query:Post.timeline","http://chirp-web.chirp.svc:8080","ARCHIMANCY_RUNTIME_ENDPOINT_');
		expect(() => generatedApplicationFetchGatewayModules({ ...dualGraph,
			nodes: [...dualGraph.nodes, { ...receiver, id: 'gateway.other-receiver', name: 'other-receiver' }],
		})).toThrow('multiple inferred HTTP receivers');
		const { inference: _inference, ...authoredReceiver } = receiver;
		expect(() => generatedApplicationFetchGatewayModules({ ...dualGraph,
			nodes: [...dualGraph.nodes, { ...authoredReceiver, id: 'gateway.authored-receiver', name: 'authored-receiver' }],
		})).toThrow('exposed by multiple gateways');
		const unaliasedInternalGraph = { ...graph, nodes: graph.nodes.map(node => node.kind === 'gateway'
			// typecast: Preserve the internal gateway discriminator while deriving a modified graph fixture.
			? { ...node, visibility: 'internal' as const, commands: [], subscriptions: [] } : node) };
		expect(generatedApplicationFetchGatewayModules(unaliasedInternalGraph)?.files['gateway.generated.ts'] ?? '')
			.not.toContain('["query:Post.timeline",');

		expect(readSource).toContain('forwardAuthoredHttpRequest(request, remoteRoutes, forwardRemoteRequest)');
		expect(() => generatedApplicationFetchGatewayModules({ ...graph, nodes: graph.nodes.map(node => node.kind === 'query'
			? { ...node, httpReads: [{ server: 'posts', name: 'read', path: '/__archimancy/v1/identity' }] } : node) })).toThrow('reserved route');
		const modules = generatedApplicationFetchGatewayModules(graph);
		expect(modules).toBeDefined();
		expect(modules?.files["gateway.generated.ts"]).toContain(
			'["query:Post.timeline","http://chirp-web.chirp.svc:8080","ARCHIMANCY_RUNTIME_ENDPOINT_',
		);
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"pathname.slice('/__archimancy/v1'.length)",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"url.pathname === '/__archimancy/v1/healthz'",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"JSON.stringify({ live: true })",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"fetch(new URL(path, baseUrl), {",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"const timeoutSignal = AbortSignal.timeout(1_000);",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"AbortSignal.any([requestSignal, timeoutSignal])",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"dependencies: remoteResults",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain("catch (error)");
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"proxyApplicationQueryMultiplex(request",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"remoteRoutes.get(`query:${query}`)",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"forwardRemoteRequest(targetRequest, remoteBaseUrl)",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"forwarded.headers.delete(applicationTelemetryCarrierHeaderName)",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain(
			"const encodedTelemetry = telemetry ? encodeApplicationTelemetryCarrier(telemetry) : undefined",
		);
		expect(modules?.files["gateway.generated.ts"]).toContain("? 'operation'");
		expect(modules?.files["gateway.generated.ts"]).toContain("? 'event'");
		expect(modules?.files["gateway.generated.ts"]).toContain(": 'http';");
		expect(modules?.files["gateway.generated.ts"]).not.toContain(
			"route.startsWith('query:') ? 'query'",
		);
		expect(modules?.files["gateway.generated.ts"]).not.toContain(
			"createArchimancyKubernetesGateway({",
		);
		expect(modules?.files["gateway.generated.ts"]).not.toContain(
			"new AsyncLocalStorage()",
		);
	});

	it("forwards a chunked request body to a remote receiver without its connection headers", async () => {
		const posts = pgTable("posts", { id: text("id").primaryKey() });
		const chirp = app("chirp", { namespace: "chirp" });
		const database = chirp.database.postgres("chirp", { schema: { posts } });
		const Post = chirp.model(posts, { name: "Post", database });
		const Timeline = Post.view("timeline", { input: type({}), output: type({ id: "string" }).array(), database,
			authorize: () => true, run: async () => [] });
		chirp.gateway("web", { queries: [Timeline.timeline], commands: [], authorizeCommand: () => true,
			deployment: { namespace: "chirp", port: 8080, cursorSecret: { name: "chirp-cursor", key: "key" },
				authenticate: async () => createDeterministicApplicationAdmission(identityOptions("viewer")) } });
		const graph = applicationGraphFor(chirp.composition);
		if (!graph) throw new Error("Expected Chirp application graph.");
		const source = generatedApplicationFetchGatewayModules(graph)?.files["gateway.generated.ts"] ?? "";
		// The generated forwarder exactly as emitted, run against a loopback receiver.
		const forwardRemoteRequest = generatedForwarder(source, fetch);
		let received: Record<string, string | undefined> = {};
		const server = createServer((request, response) => {
			const chunks: Buffer[] = [];
			request.on("data", chunk => chunks.push(chunk));
			request.on("end", () => {
				received = { path: request.url, body: Buffer.concat(chunks).toString("utf8"),
					transferEncoding: String(request.headers["transfer-encoding"]) };
				response.end("ok");
			});
		});
		await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
		try {
			const address = server.address();
			if (!address || typeof address === "string") throw new Error("no port");
			const stream = new ReadableStream({ start(controller) {
				controller.enqueue(new TextEncoder().encode('{"input":')); controller.enqueue(new TextEncoder().encode("{}}")); controller.close();
			} });
			// typecast: Node fetch needs `duplex` for a streamed body; the DOM RequestInit typing omits it.
			const inbound = new Request("http://app.test/__archimancy/v1/queries/Post.timeline/snapshot", {
				method: "POST", body: stream, duplex: "half", headers: { "content-type": "application/json", "transfer-encoding": "chunked", connection: "keep-alive" },
			} as RequestInit);
			const response = await forwardRemoteRequest(inbound, `http://127.0.0.1:${address.port}`);
			expect(response.status).toBe(200);
			expect(received.path).toBe("/queries/Post.timeline/snapshot");
			expect(received.body).toBe('{"input":{}}');
		} finally {
			await new Promise(done => server.close(done));
		}
	});

	it("answers an unreachable or aborted upstream with a retryable JSON error", async () => {
		const posts = pgTable("posts", { id: text("id").primaryKey() });
		const chirp = app("chirp", { namespace: "chirp" });
		const database = chirp.database.postgres("chirp", { schema: { posts } });
		const Post = chirp.model(posts, { name: "Post", database });
		const Timeline = Post.view("timeline", { input: type({}), output: type({ id: "string" }).array(), database,
			authorize: () => true, run: async () => [] });
		chirp.gateway("web", { queries: [Timeline.timeline], commands: [], authorizeCommand: () => true,
			deployment: { namespace: "chirp", port: 8080, cursorSecret: { name: "chirp-cursor", key: "key" },
				authenticate: async () => createDeterministicApplicationAdmission(identityOptions("viewer")) } });
		const graph = applicationGraphFor(chirp.composition);
		if (!graph) throw new Error("Expected Chirp application graph.");
		const source = generatedApplicationFetchGatewayModules(graph)?.files["gateway.generated.ts"] ?? "";
		const forwarderWith = (fetchImpl: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>) => generatedForwarder(source, fetchImpl);
		// A port nobody listens on: the connection is refused.
		const closed = createServer();
		await new Promise<void>(done => closed.listen(0, "127.0.0.1", done));
		const address = closed.address();
		if (!address || typeof address === "string") throw new Error("no port");
		await new Promise(done => closed.close(done));
		const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			const refused = await forwarderWith(fetch)(new Request("http://app.test/v1/items", { method: "POST", body: "{}" }),
				`http://127.0.0.1:${address.port}`);
			expect(refused.status).toBe(503);
			expect(refused.headers.get("content-type")).toBe("application/json");
			expect(await refused.json()).toEqual({ error: "upstream_unavailable", retryable: true });
			const aborted = await forwarderWith(async () => { throw new DOMException("This operation was aborted", "AbortError"); })(
				new Request("http://app.test/v1/items"), "http://127.0.0.1:1");
			expect(aborted.status).toBe(504);
			expect(await aborted.json()).toEqual({ error: "upstream_timeout", retryable: true });
			expect(JSON.stringify(logged.mock.calls)).not.toContain("127.0.0.1");
		} finally {
			logged.mockRestore();
		}
	});

	it("routes both replay and action requests for a gateway-owned durable signal", () => {
		const chirp = app("chirp", { namespace: "chirp" });
		chirp.provide(
			IdentityProvider,
			IdentityProvider.deterministic(identityOptions("moderator")),
		);
		chirp.database.postgres("chirp", { schema: {} });
		const ReviewDecision = chirp.workflow.signal(
			"review-decision.v1",
			{
				input: type({ postId: "string" }),
				actions: {
					approve: type({ "comment?": "string" }),
					reject: type({ reason: "string" }),
				},
			},
		);
		const ReviewRequests = ReviewDecision.subscribe("review-requests", {
			delivery: "sse",
			authorize: ({ principal }) =>
				principal.kind !== 'anonymous' && principal.identity.subject === "moderator",
		});
		chirp.gateway("moderation", {
			subscriptions: [ReviewRequests],
			authorizeCommand: () => true,
			deployment: {
				namespace: "chirp",
				port: 8080,
				cursorSecret: { name: "chirp-cursor", key: "key" },
				authenticate: async () =>
					createDeterministicApplicationAdmission(
						identityOptions("moderator"),
					),
			},
		});
		const graph = applicationGraphFor(chirp.composition);
		if (!graph) throw new Error("Expected Chirp signal graph.");

		const source =
			generatedApplicationFetchGatewayModules(graph)?.files[
				"gateway.generated.ts"
			];
		expect(source).toContain(
			'["stream:review-requests","http://chirp-moderation.chirp.svc:8080","ARCHIMANCY_RUNTIME_ENDPOINT_',
		);
		expect(source).toContain(
			'["signal:review-decision.v1","http://chirp-moderation.chirp.svc:8080","ARCHIMANCY_RUNTIME_ENDPOINT_',
		);
		expect(source).toContain(
			"if (parts[0] === 'signals' && parts[1])",
		);
	});

	it("routes authenticated TanStack AI requests through a signed per-run agent admission", () => {
		const notes = pgTable("research_notes", {
			id: text("id").primaryKey(),
			body: text("body").notNull(),
		});
		const research = app("research", { namespace: "research-system" });
		research.provide(
			IdentityProvider,
			IdentityProvider.fromEvidence(async () => ({
				kind: "provider-identity-evidence" as const,
				principal: {
					id: "researcher", kind: "human" as const, authenticationMethod: "provider-evidence",
					identity: { id: "provider:researcher", kind: "human" as const, issuer: "https://identity.example.test", subject: "researcher" },
					audience: ["research"],
				},
				trustedContext: {},
			})),
		);
		research.provide(
			AI,
			AI.deterministic({ fixture: { response: "ready" } }),
		);
		research.provide(Observability, Observability.local());
		const database = research.database.postgres("application", {
			schema: { notes },
		});
		const Note = research.model(notes, { name: "Note", database });
		const identity = research.serviceIdentity("researcher");
		research.agent(
			"researcher",
			{
				identity,
				model: AI.model("fast", {
					capabilities: [AI.chat, AI.tools, AI.streaming],
				}),
				instructions: "Use the declared note operation.",
				tools: [Note.create],
			},
			async (request, context) => ({
				threadId: request.threadId,
				runId: context.runId,
			}),
		);
		identity.can(Note.create);
		research.gateway("agent-tools", {
			commands: [Note.create, Note.update, Note.delete],
			authorizeCommand: () => true,
			deployment: {
				namespace: "research-system",
				cursorSecret: { name: "research-cursor", key: "key" },
				authenticate: async () =>
					createDeterministicApplicationAdmission({
						...identityOptions("researcher"),
						application: "research",
						audience: ["research"],
					}),
			},
		});
		const graph = applicationGraphFor(research.composition);
		if (!graph) throw new Error("Expected research application graph.");

		const source =
			generatedApplicationFetchGatewayModules(graph)?.files[
				"gateway.generated.ts"
			];
		expect(source).toContain(
			"createApplicationAIAgentGateway",
		);
		expect(source).toContain("captureApplicationTelemetryContext");
		expect(source).toContain(
			"captureTelemetry: () => captureApplicationTelemetryContext()",
		);
		expect(source).toContain(
			"http://researcher.research-system.svc:3000",
		);
		expect(source).toContain(
			"identity:research:workload:aiAgent.researcher",
		);
		expect(source).toContain(
			"requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET')",
		);
		expect(source).not.toContain("applicationAdmittedContextDigest");
		expect(source).toContain(
			"const admission = await admitApplicationIdentity(request);",
		);
		expect(source?.match(/authenticate: \(request\) => admitApplicationIdentity\(request\)/gu)).toHaveLength(1);
		expect(source).toContain(
			"agentGateway.handle(request.clone())",
		);
		expect(source).toContain("observeAdmission: observeRequestAdmission");
		expect(source).toContain("id: 'request-admission:' + observation.transport");
		expect(source).toContain("authority: 'canonical'");
		expect(source).toContain("expiresAt: new Date(observationTime + 90_000).toISOString()");
		expect(source).toContain(
			"path: '/readyz'",
		);
		expect(source).not.toContain("Bearer ");
	});

	it("does not duplicate remotely assigned Kubernetes queries in the web host", () => {
		const chirp = app("chirp", { namespace: "chirp" });
		chirp.provide(
			IdentityProvider,
			IdentityProvider.deterministic(identityOptions("moderator")),
		);
		const PolicyResource = chirp.crd(
			entity("ModerationPolicy", {
				spec: type({ maxRisk: "number" }),
				status: type({ "phase?": "'Ready' | 'Invalid'" }),
			}),
			{ apiVersion: "chirp.example/v1alpha1" },
		);
		const Policy = PolicyResource.view("current", {
			input: type({}),
			output: type({ name: "string", maxRisk: "number" }).array(),
			authorize: ({ principal }) => principal.kind !== 'anonymous' && principal.identity.subject === "moderator",
			kubernetes: {
				namespace: "chirp",
				project: ({ value }) => ({
					name: value.metadata.name,
					maxRisk: value.spec.maxRisk,
				}),
				pageSize: 10,
				maxPages: 2,
				maxItems: 10,
			},
			budgets: { maxRows: 10, maxResultBytes: 16_000, timeoutMs: 2_000 },
		});
		chirp.gateway("administration", {
			queries: [Policy.current],
			authorizeCommand: () => true,
			deployment: {
				namespace: "chirp",
				port: 8080,
				cursorSecret: { name: "chirp-cursor", key: "key" },
				authenticate: async () => createDeterministicApplicationAdmission(identityOptions("moderator")),
			},
		});
		const graph = applicationGraphFor(chirp.composition);
		if (!graph) throw new Error("Expected Chirp application graph.");

		const source =
			generatedApplicationFetchGatewayModules(graph)?.files[
				"gateway.generated.ts"
			];
		expect(source).toContain(
			'["query:ModerationPolicy.current","http://chirp-administration.chirp.svc:8080","ARCHIMANCY_RUNTIME_ENDPOINT_',
		);
		expect(source).not.toContain("@archimancy/server/kubernetes-gateway");
		expect(source).toContain("const localGateway = undefined;");
	});

	it("bounds request-derived Kubernetes model namespaces to the ApplicationHost namespace", () => {
		const guestbook = app("guestbook", { namespace: "guestbook" });
		guestbook.provide(Observability, Observability.local());
		guestbook.provide(
			IdentityProvider,
			IdentityProvider.fromEvidence(async () => ({
				kind: "provider-identity-evidence" as const,
				principal: {
					id: "author", kind: "human" as const, authenticationMethod: "provider-evidence",
					identity: { id: "provider:author", kind: "human" as const, issuer: "https://identity.example.test", subject: "author" },
					audience: ["guestbook"],
				},
				trustedContext: { namespace: "guestbook" },
			})),
		);
		const authorityRows = pgTable("guestbook_authority", { id: text("id").primaryKey() });
		const authorityDatabase = guestbook.database.postgres("application", { schema: { authorityRows } });
		guestbook.model(authorityRows, { name: "GuestBookAuthority", database: authorityDatabase });
		const Entries = guestbook.crd(
			entity("GuestBookEntry", {
				spec: type({ message: "string" }),
				status: type({ "phase?": "'Published'" }),
			}),
			{
				apiVersion: "guestbook.example/v1alpha1",
				create: {
					authorize: () => true,
					place: ({ context }) => ({
						namespace: String(context.namespace),
						generateName: "entry-",
					}),
				},
			},
		);
		Entries.view(
			{
				input: type({}),
				output: type({ message: "string" }).array(),
				authorize: () => true,
				select: {
					namespace: (_input, { context }) => String(context.namespace),
					where: (entry) => entry.status?.phase === "Published",
					limit: () => 20,
				},
			},
			function published(entry) {
				return { message: entry.spec.message };
			},
		);
		const graph = applicationGraphFor(guestbook.composition);
		if (!graph) throw new Error("Expected GuestBook application graph.");

		const source =
			generatedApplicationFetchGatewayModules(graph)?.files[
				"gateway.generated.ts"
			];
		expect(source).toContain("allowedNamespaces: [requiredRuntimeNamespace()]");
		expect(source).toContain(
			"...(localResourceClients ? {} : { inCluster: true })",
		);
		expect(source).toContain(
			"const runtimeNamespace = process.env.ARCHIMANCY_NAMESPACE",
		);
		expect(source).toContain("commands: [{");
		expect(source).toContain("queries: [{");
		expect(source).toContain("modelTelemetry: {");
		expect(source).toContain("kind: 'model'");
		expect(source).toContain("execution: 'model:' + instance");
		expect(source).toContain(
			"Archimancy Kubernetes application-host request failed",
		);
		expect(source).toContain(
			"(request.input, { input: request.input, context: request.context })",
		);
		expect(source).toContain(
			"(request.value, { input: request.input, context: request.context })",
		);
		expect(source?.match(/authenticate: \(request\) => admitApplicationIdentity\(request\)/gu)).toHaveLength(2);
	});

	it("resolves installation-scoped gateway namespaces from the runtime environment", () => {
		const posts = pgTable("posts", {
			id: text("id").primaryKey(),
			body: text("body").notNull(),
			revision: text("revision").notNull(),
		});
		const chirp = app("chirp", {
			apiVersion: "applications.chirp.dev/v1alpha1",
			kind: "ChirpInstallation",
			spec: type({ name: "string" }),
			status: type({ ready: "boolean" }),
			namespace: (spec) => spec.name,
		});
		const database = chirp.database.postgres("chirp", { schema: { posts } });
		const Post = chirp.model(posts, { name: "Post", database });
		const TimelinePost = Post.view("timeline", {
			input: type({}),
			output: type({
				id: "string",
				body: "string",
				revision: "string",
			}).array(),
			database,
			authorize: () => true,
			run: async () => [],
		});
		chirp.gateway("web", {
			queries: [TimelinePost.timeline],
			commands: [Post.create, Post.update, Post.delete],
			authorizeCommand: () => true,
			deployment: {
				namespace: chirp.installation.spec.name,
				port: 8080,
				cursorSecret: { name: "chirp-cursor", key: "key" },
				authenticate: async () => createDeterministicApplicationAdmission(identityOptions("viewer")),
			},
		});
		const graph = applicationGraphFor(chirp.composition);
		if (!graph)
			throw new Error("Expected installable Chirp application graph.");

		const source =
			generatedApplicationFetchGatewayModules(graph)?.files[
				"gateway.generated.ts"
			];
		expect(source).toContain(
			"http://chirp-web.__ARCHIMANCY_RUNTIME_NAMESPACE__.svc:8080",
		);
		expect(source).toContain(
			"const runtimeNamespace = process.env.ARCHIMANCY_NAMESPACE",
		);
		expect(source).toContain(
			'selected.replaceAll("__ARCHIMANCY_RUNTIME_NAMESPACE__", runtimeNamespace)',
		);
		expect(source).not.toContain("__KUBERNETES_REF___schema___spec.name__");
	});

	it("keeps an unassigned model view out of the public application host and facade", () => {
		const posts = pgTable("posts", {
			id: text("id").primaryKey(),
			body: text("body").notNull(),
			revision: text("revision").notNull(),
		});
		const chirp = app("chirp", { namespace: "chirp" });
		const database = chirp.database.postgres("chirp", { schema: { posts } });
		const Post = chirp.model(posts, { name: "Post", database });
		Post.view("timeline", {
			input: type({}),
			output: type({
				id: "string",
				body: "string",
				revision: "string",
			}).array(),
			database,
			authorize: () => true,
			run: async () => [],
		});
		const graph = applicationGraphFor(chirp.composition);
		if (!graph) throw new Error("Expected Chirp application graph.");

		const source =
			generatedApplicationFetchGatewayModules(graph)?.files[
				"gateway.generated.ts"
			];
		expect(source ?? "").not.toContain("query:Post.timeline");
		expect(applicationFacadeManifest(graph).models).toEqual([]);
	});

	it("keeps an unassigned custom model command out of the public application host and facade", () => {
		const posts = pgTable("posts", {
			id: text("id").primaryKey(),
			body: text("body").notNull(),
			revision: text("revision").notNull(),
		});
		const chirp = app("chirp", { namespace: "chirp" });
		const database = chirp.database.postgres("chirp", { schema: { posts } });
			const Post = chirp.model(posts, { name: "Post", database });
		chirp.gateway("web", {
			commands: [Post.create, Post.update, Post.delete],
			authorizeCommand: () => true,
			deployment: {
				namespace: "chirp",
				port: 8080,
				cursorSecret: { name: "chirp-cursor", key: "key" },
				authenticate: async () => createDeterministicApplicationAdmission(identityOptions("viewer")),
			},
		});
		const graph = applicationGraphFor(chirp.composition);
		if (!graph) throw new Error("Expected Chirp application graph.");

		const source =
			generatedApplicationFetchGatewayModules(graph)?.files[
				"gateway.generated.ts"
			];
		expect(source).not.toContain("command:posts.publish.v1");
		expect(
			applicationFacadeManifest(graph)
				.models.find((model) => model.name === "Post")
				?.operations.map((operation) => operation.name),
		).toEqual(["create", "delete", "update"]);
	});

	it("materializes an internal gateway without publishing its routes or model facade", () => {
		const receipts = pgTable("receipts", {
			id: text("id").primaryKey(),
			revision: text("revision").notNull(),
		});
		const chirp = app("chirp", { namespace: "chirp" });
		const database = chirp.database.postgres("chirp", {
			schema: { receipts },
		});
		const Receipt = chirp.model(receipts, {
			name: "EngagementBatch",
			database,
		});
		chirp.gateway("system", {
			visibility: "internal",
			commands: [Receipt.create],
			authorizeCommand: () => true,
			deployment: {
				namespace: "chirp",
				port: 8080,
				cursorSecret: { name: "chirp-cursor", key: "key" },
				authenticate: async () =>
					createDeterministicApplicationAdmission(
						identityOptions("processor"),
					),
			},
		});
		const graph = applicationGraphFor(chirp.composition);
		if (!graph) throw new Error("Expected Chirp application graph.");

		expect(graph.nodes).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					kind: "gateway",
					name: "system",
					visibility: "internal",
					materialization: "generatedDeployment",
				}),
			]),
		);
		const source =
			generatedApplicationFetchGatewayModules(graph)?.files[
				"gateway.generated.ts"
			];
		expect(source ?? "").not.toContain("chirp-system.chirp.svc");
		expect(source ?? "").not.toContain("command:EngagementBatch.create");
		const publishedSource = generatedApplicationFetchGatewayModules(graph, {
			modelExports: [{
				name: "EngagementBatch",
				modelName: "EngagementBatch",
			}],
		})?.files["gateway.generated.ts"];
		expect(publishedSource).toContain("chirp-system.chirp.svc:8080");
		expect(publishedSource).toContain(
			"command:models.EngagementBatch.create.v1",
		);
		expect(applicationFacadeManifest(graph).models).toEqual([]);
		expect(
			applicationFacadeManifest(graph, {
				modelExports: [{
					name: "EngagementBatch",
					modelName: "EngagementBatch",
				}],
			}).models,
		).toEqual(expect.arrayContaining([
			expect.objectContaining({
				name: "EngagementBatch",
				operations: expect.arrayContaining([
					expect.objectContaining({
						id: "models.EngagementBatch.create.v1",
						name: "create",
					}),
				]),
			}),
		]));
	});

	it("forwards declared object store compression into generated S3 runtime bindings", () => {
		const application = app("compressed-objects-host");
		application.provide(IdentityProvider, IdentityProvider.deterministic(identityOptions("reader")));
		application.provide(
			ObjectStorage,
			ObjectStorage.s3({
				bucket: "compressed-objects",
				region: "us-east-1",
				ownership: "external",
			}),
		);
		application.objectStore("ephemeral-payloads", {
			maxObjectBytes: 5_000_000,
			contentTypes: ["application/json", "text/html"],
			compression: "zstd",
			retention: { expireAfterDays: 14 },
		});
		const graph = applicationGraphFor(application.composition);
		if (!graph) throw new Error("Expected compressed objects graph.");
		const source = generatedApplicationFetchGatewayModules(graph)?.files["gateway.generated.ts"] ?? "";
		expect(source).toContain('createS3ApplicationObjectStorageRuntime({ store: "ephemeral-payloads", provider: objectStorageProvider(), compression: "zstd" })');
	});

	it("serves /__archimancy/v1/readyz/local without waiting on remote probes while refreshing capability observations", async () => {
		const rows = pgTable("local_readyz_rows", { id: text("id").primaryKey() });
		const sample = app("local-readyz-host", { namespace: "neutral-ns" });
		sample.provide(IdentityProvider, IdentityProvider.deterministic(identityOptions("reader")));
		sample.provide(
			ObjectStorage,
			ObjectStorage.s3({
				name: "objects",
				bucket: "local-readyz-objects",
				region: "us-east-1",
				ownership: "external",
			}),
		);
		sample.objectStore("media", {
			maxObjectBytes: 1024,
			contentTypes: ["application/json"],
		});
		const database = sample.database.postgres("main", { schema: { rows } });
		const Item = sample.model(rows, { name: "Item", database });
		const ItemView = Item.view("list", {
			input: type({}),
			output: type({ id: "string" }).array(),
			database,
			authorize: () => true,
			run: async () => [],
		});
		sample.gateway("backend", {
			queries: [ItemView.list],
			commands: [Item.create],
			authorizeCommand: () => true,
			deployment: {
				namespace: "neutral-ns",
				port: 8080,
				cursorSecret: { name: "local-readyz-cursor", key: "key" },
				authenticate: async () => createDeterministicApplicationAdmission(identityOptions("reader")),
			},
		});
		const graph = applicationGraphFor(sample.composition);
		if (!graph) throw new Error("Expected local readyz graph.");
		const source = generatedApplicationFetchGatewayModules(graph)?.files["gateway.generated.ts"] ?? "";
		const helpersStart = source.indexOf("const REMOTE_OBSERVATION_REFRESH_MIN_INTERVAL_MS = 15_000;");
		const helpersEnd = source.indexOf("const applicationGatewayCore = {");
		const start = source.indexOf("if (url.pathname === '/__archimancy/v1/readyz/local')");
		const fullStart = source.indexOf("if (url.pathname === '/__archimancy/v1/readyz')", start);
		const readyzFullClose = "status: ready ? 200 : 503, headers: readinessHeaders });";
		const closeIndex = fullStart === -1 ? -1 : source.indexOf(readyzFullClose, fullStart);
		if (helpersStart === -1 || helpersEnd === -1 || start === -1 || fullStart === -1 || closeIndex === -1) {
			throw new Error("Missing emitted readyz helpers or handlers.");
		}
		const end = source.indexOf("}", closeIndex + readyzFullClose.length);
		const helpersSource = source.slice(helpersStart, helpersEnd);
		const readyzSource = source.slice(start, end + 1);
		expect(readyzSource).toContain("url.pathname === '/__archimancy/v1/readyz/local'");
		expect(readyzSource).toContain("url.pathname === '/__archimancy/v1/readyz'");

		// Ensure the /__archimancy/v1/readyz/local branch never awaits fetch or duplicates the control anchor.
		const localBranch = readyzSource.slice(0, readyzSource.indexOf("if (url.pathname === '/__archimancy/v1/readyz')"));
		expect(localBranch).not.toContain("fetch(");
		expect(localBranch).not.toContain("ready, localReady, objectStorageReady,");

		const createHarness = (options: {
			readonly listenerCheck?: string;
			readonly localStatus?: number;
			readonly objectReadyRejects?: boolean;
			readonly remoteHealth?: readonly unknown[];
			readonly fetchImpl: () => Promise<Response>;
			readonly now?: () => number;
		}) => {
			const observations: Array<{ readonly key: string; readonly kind: string; readonly subject: string; readonly status: string; readonly reason: string | undefined }> = [];
			const localPaths: string[] = [];
			const state = {
				localStatus: options.localStatus ?? 200,
				objectReadyRejects: options.objectReadyRejects ?? false,
				fetchCalls: 0,
			};
			const FakeDate = options.now
				? new Proxy(Date, {
					get(target, property, receiver) {
						if (property === "now") {
							return options.now;
						}
						return Reflect.get(target, property, receiver);
					},
				})
				: Date;
			const remoteHealth = options.remoteHealth ?? [{ name: "backend", targetNodeId: "gateway.backend", targetWorkloadId: "neutral-ns-backend", baseUrl: "http://backend.neutral-ns.svc:8080", path: "/__archimancy/v1/readyz", endpointSource: "runtime-endpoint" }];
			const handle = runInNewContext(
				`${helpersSource}
				(async (request) => {
					const url = new URL(request.url);
					${readyzSource}
					return undefined;
				})`,
				{
					URL,
					Request,
					Response,
					AbortSignal,
					Date: FakeDate,
					Math,
					JSON,
					Object,
					Promise,
					process: { env: options.listenerCheck ? { ARCHIMANCY_LOCAL_LISTENER_CHECK: options.listenerCheck } : {} },
					remoteHealth,
					agentHealth: [],
					remoteProbeTarget: (baseUrl: string, path: string, endpointSource: string) => ({ baseUrl, path, endpointSource }),
					remoteProbeFailureClass: () => "unavailable",
					observeApplicationCapability: async (key: string, kind: string, subject: string, status: string, reason?: string) => {
						observations.push({ key, kind, subject, status, reason });
					},
					operationAuthority: { preparationPhase: "ready", preparationWaitPoint: undefined },
					fetch: async () => {
						state.fetchCalls += 1;
						return options.fetchImpl();
					},
					localGateway: {
						handle: async (req: Request) => {
							const reqPath = new URL(req.url).pathname;
							localPaths.push(reqPath);
							// Match real @archimancy/archimancy gateway contract: only /__archimancy/v1/readyz succeeds.
							if (reqPath !== "/__archimancy/v1/readyz") return new Response("not found", { status: 404 });
							return new Response(JSON.stringify({ ready: state.localStatus === 200 }), { status: state.localStatus });
						},
					},
					objectGateway: {
						ready: async () => {
							if (state.objectReadyRejects) throw new Error("object store unavailable");
						},
					},
				},
			) as (request: Request) => Promise<Response>;
			const probe = async (pathname: string, header?: string) => {
				const response = await handle(
					new Request(
						`http://host.internal${pathname}`,
						header ? { headers: { "x-archimancy-local-listener-check": header } } : undefined,
					),
				);
				return { response, body: await response.json() };
			};
			return { probe, observations, localPaths, state };
		};

		const flushMicrotasks = async () => {
			for (let i = 0; i < 6; i += 1) await Promise.resolve();
		};

		// 1. Startup gate -> latch -> immune to subsequent hung/failing outage (with single-flight + 15s rate limit).
		let nowMs = 1_000;
		let releaseHungRemote!: () => void;
		let remoteResponse: (() => Promise<Response>) = async () => new Response("down", { status: 503 });
		const harness = createHarness({
			listenerCheck: "listener-token",
			now: () => nowMs,
			fetchImpl: () => remoteResponse(),
		});

		// 1a. Before initial convergence, failing remote keeps /readyz/local at 503 and does not echo listener header.
		const unreadyStartup = await harness.probe("/__archimancy/v1/readyz/local", "listener-token");
		expect(unreadyStartup.response.status).toBe(503);
		expect(unreadyStartup.response.headers.has("x-archimancy-local-listener-check")).toBe(false);
		expect(harness.localPaths).toEqual(["/__archimancy/v1/readyz"]);
		expect(harness.state.fetchCalls).toBe(1);
		expect(unreadyStartup.body).toMatchObject({
			ready: false,
			scope: "local",
			initialConvergenceSatisfied: false,
			localReady: true,
			objectStorageReady: true,
			capabilities: [],
			remoteDependencyCount: 1,
			pendingRemoteDependencyCount: 1,
		});
		expect(harness.observations.some((obs) => obs.key.startsWith("object-storage-provider:") && obs.status === "ready")).toBe(true);
		expect(harness.observations.some((obs) => obs.key.startsWith("object-store:") && obs.status === "ready")).toBe(true);
		expect(harness.observations.some((obs) => obs.key.startsWith("gateway:") && obs.status === "degraded" && obs.reason === "dependency-not-ready")).toBe(true);

		// 1b. Remote becomes healthy -> /readyz/local returns 200, echoes listener header, and latches permanently.
		remoteResponse = async () => new Response("ok", { status: 200 });
		const converged = await harness.probe("/__archimancy/v1/readyz/local", "listener-token");
		expect(converged.response.status).toBe(200);
		expect(converged.response.headers.get("x-archimancy-local-listener-check")).toBe("listener-token");
		expect(harness.state.fetchCalls).toBe(2);
		expect(converged.body).toMatchObject({
			ready: true,
			scope: "local",
			initialConvergenceSatisfied: true,
			localReady: true,
			objectStorageReady: true,
			capabilities: [],
			remoteDependencyCount: 1,
			pendingRemoteDependencyCount: 0,
		});
		expect(harness.observations.filter((obs) => obs.key.startsWith("gateway:")).at(-1)).toMatchObject({ status: "ready", reason: undefined });

		// 1c. Advance past 15s and make remote hung/failing: /readyz/local STILL returns 200 immediately without waiting.
		nowMs += 15_001;
		remoteResponse = () => new Promise<Response>((resolve) => {
			releaseHungRemote = () => resolve(new Response("down", { status: 503 }));
		});
		const afterOutage = await harness.probe("/__archimancy/v1/readyz/local", "listener-token");
		expect(afterOutage.response.status).toBe(200);
		expect(afterOutage.response.headers.get("x-archimancy-local-listener-check")).toBe("listener-token");
		expect(afterOutage.body).toMatchObject({
			ready: true,
			scope: "local",
			initialConvergenceSatisfied: true,
			localReady: true,
			objectStorageReady: true,
			remoteDependencyCount: 1,
		});
		expect(harness.state.fetchCalls).toBe(3);

		// Single-flight: second immediate probe must NOT start a second overlapping remote fetch.
		const concurrentLocal = await harness.probe("/__archimancy/v1/readyz/local");
		expect(concurrentLocal.response.status).toBe(200);
		expect(harness.state.fetchCalls).toBe(3);

		// Release hung failing remote -> background refreshes gateway:* to degraded with zero unhandled rejections.
		releaseHungRemote();
		await flushMicrotasks();
		expect(harness.observations.filter((obs) => obs.key.startsWith("gateway:")).at(-1)).toMatchObject({ status: "degraded", reason: "dependency-not-ready" });

		// Rate limit prevents another background refresh inside 15s after the previous probe settled.
		await harness.probe("/__archimancy/v1/readyz/local");
		expect(harness.state.fetchCalls).toBe(3);

		// 1d. Local and object storage failures STILL return 503 after latching.
		harness.state.localStatus = 503;
		const localDownAfterLatch = await harness.probe("/__archimancy/v1/readyz/local", "listener-token");
		expect(localDownAfterLatch.response.status).toBe(503);
		expect(localDownAfterLatch.response.headers.has("x-archimancy-local-listener-check")).toBe(false);
		expect(localDownAfterLatch.body).toMatchObject({ ready: false, scope: "local", initialConvergenceSatisfied: true, localReady: false, objectStorageReady: true });

		harness.state.localStatus = 200;
		harness.state.objectReadyRejects = true;
		const storageDownAfterLatch = await harness.probe("/__archimancy/v1/readyz/local", "listener-token");
		expect(storageDownAfterLatch.response.status).toBe(503);
		expect(storageDownAfterLatch.response.headers.has("x-archimancy-local-listener-check")).toBe(false);
		expect(storageDownAfterLatch.body).toMatchObject({ ready: false, scope: "local", initialConvergenceSatisfied: true, localReady: false, objectStorageReady: false });
		expect(harness.observations.filter((obs) => obs.key.startsWith("object-store:")).at(-1)).toMatchObject({ status: "degraded" });

		// 2. Full /__archimancy/v1/readyz succeeding first latches /__archimancy/v1/readyz/local.
		let fullNowMs = 1_000;
		let fullMode: "ok" | "hung" = "ok";
		let releaseFullHung!: () => void;
		const fullFirst = createHarness({
			now: () => fullNowMs,
			fetchImpl: () => fullMode === "ok"
				? Promise.resolve(new Response("ok", { status: 200 }))
				: new Promise<Response>((resolve) => {
					releaseFullHung = () => resolve(new Response("down", { status: 503 }));
				}),
		});
		const fullOk = await fullFirst.probe("/__archimancy/v1/readyz");
		expect(fullOk.response.status).toBe(200);
		expect(fullFirst.state.fetchCalls).toBe(1);
		fullNowMs += 15_001;
		fullMode = "hung";
		const localAfterFullLatch = await fullFirst.probe("/__archimancy/v1/readyz/local");
		expect(localAfterFullLatch.response.status).toBe(200);
		expect(localAfterFullLatch.body).toMatchObject({ ready: true, scope: "local", initialConvergenceSatisfied: true, localReady: true });
		expect(fullFirst.state.fetchCalls).toBe(2);
		releaseFullHung();
		await flushMicrotasks();

		// Full /__archimancy/v1/readyz still rejects on remote failure.
		const failingFull = createHarness({
			fetchImpl: async () => { throw new Error("backend restarting"); },
		});
		const fullDuringOutage = await failingFull.probe("/__archimancy/v1/readyz");
		expect(fullDuringOutage.response.status).toBe(503);
		expect(failingFull.state.fetchCalls).toBe(1);
		expect(fullDuringOutage.body).toMatchObject({
			ready: false,
			localReady: true,
			objectStorageReady: true,
			remoteDependencyCount: 1,
			pendingRemoteDependencyCount: 1,
			firstPendingDependencyIndex: 0,
		});

		// 3. Zero remote dependencies immediately satisfy initialConvergenceSatisfied: true with zero fetches.
		const noRemotes = createHarness({
			remoteHealth: [],
			fetchImpl: async () => { throw new Error("unexpected remote fetch"); },
		});
		const noRemotesLocal = await noRemotes.probe("/__archimancy/v1/readyz/local");
		expect(noRemotesLocal.response.status).toBe(200);
		expect(noRemotes.state.fetchCalls).toBe(0);
		expect(noRemotesLocal.body).toMatchObject({
			ready: true,
			scope: "local",
			initialConvergenceSatisfied: true,
			localReady: true,
			objectStorageReady: true,
			remoteDependencyCount: 0,
		});
		expect(noRemotes.observations.some((obs) => obs.key.startsWith("gateway:") && obs.status === "ready")).toBe(true);
	});
});

function identityOptions(
	subject: string,
	trustedContext: Record<string, string> = {},
): ApplicationDeterministicIdentityOptions {
	return {
		mode: "starter",
		application: "test",
		subject,
		catalogRevision: "catalog-test-v1",
		authorityRevision: "authority-test-v1",
		trustedContext,
		admittedAt: "2026-01-01T00:00:00.000Z",
	};
}
